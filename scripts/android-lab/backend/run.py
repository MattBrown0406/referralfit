"""Offline fixture. No connection arguments, service starts or persistent state."""
import hashlib
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
PG = Path('/opt/homebrew/opt/postgresql@16/bin')
REVIEWED = 'cb0c21203f2f3e7f0cdc63ed0d1619eb892d54d632401f64cd54c45ce66421d8'


def reviewed():
    files = sorted((ROOT / 'supabase/migrations').glob('*.sql'))
    digest = hashlib.sha256()
    scripts = []
    for f in files:
        content = f.read_bytes()
        digest.update(f.name.encode() + b'\x00' + content + b'\x00')
        scripts.append(content.decode())
    if len(files) != 81 or digest.hexdigest() != REVIEWED:
        raise RuntimeError('Migration set changed. Review all jobs and transports before replay.')
    jobs = sorted(set(re.findall(
        r"'(referralfit-[a-z-]+)'\s*,\s*'[0-9* ]+'\s*,\s*'SELECT public\.(\w+)\(\)'", '\n'.join(scripts))))
    if len(jobs) != 12:
        raise RuntimeError('Reconcile scheduled job inventory')
    return scripts, jobs


def exercise(tmp, scripts, jobs):
    data = tmp / 'db'
    node = shutil.which('node')
    if not node or not all((PG / name).is_file() for name in ['psql','pg_ctl','initdb','createdb']):
        raise RuntimeError('Requires existing Node and PostgreSQL 16 binaries')
    env = dict(PATH=str(PG) + ':/usr/bin:/bin', HOME=str(tmp), LC_ALL='en_US.UTF-8',
               PGHOST=str(tmp), PGPORT='54515', PGDATABASE='rf_lab_fixture',
               PGOPTIONS='-c statement_timeout=8000 -c lock_timeout=1000 -c client_min_messages=warning '
                         '-c rf_lab.purpose=empty-fixture-only')

    def call(name, *args, sql=None, timeout=15):
        return subprocess.run([str(PG/name), *args], check=True, cwd=tmp, env=env, timeout=timeout,
                              text=True, input=sql, stdout=subprocess.PIPE).stdout.strip()

    def query(stmt):
        return call('psql', '-XqAtw', '-v', 'ON_ERROR_STOP=1', sql=stmt)

    call('initdb','-D',str(data),'--no-locale','-E','UTF8','--auth-host=reject','--auth-local=trust')
    flags = ("-c listen_addresses='' -c unix_socket_permissions=0700 -k " + str(tmp)
             + " -p 54515 -c shared_preload_libraries='' -c wal_level=logical"
             + " -c max_logical_replication_workers=0 -c max_worker_processes=0")
    pid = None
    try:
        call('pg_ctl','-D',str(data),'-l',str(tmp/'server.log'),'-o',flags,'-w','-t','8','start')
        pid = int((data/'postmaster.pid').read_text().splitlines()[0])
        call('createdb','-w','--maintenance-db=postgres','rf_lab_fixture')
        if query("""SELECT current_setting('listen_addresses')='' AND inet_server_addr() IS NULL
             AND current_database()='rf_lab_fixture' AND current_setting('max_worker_processes')='0'
             AND NOT EXISTS(SELECT FROM pg_extension WHERE extname<>'plpgsql')
             AND NOT EXISTS(SELECT FROM pg_namespace WHERE nspname IN ('net','cron','vault'))""") != 't':
            raise RuntimeError('Unsafe database conditions')
        query((HERE/'stub.sql').read_text())
        for migration in scripts:
            query(migration)
        print('81 pinned migrations on private socket with no workers or Auth accounts',flush=True)
        query((HERE/'quarantine.sql').read_text())
        for job, fn in jobs:
            if query(f"""SELECT NOT has_function_privilege('anon','public.{fn}()','EXECUTE')
                   AND NOT has_function_privilege('authenticated','public.{fn}()','EXECUTE')
                   AND NOT has_function_privilege('service_role','public.{fn}()','EXECUTE')""") != 't':
                raise RuntimeError('Job still reachable: '+job)
        print('12 scheduled functions denied to all three API roles. No cron/net extension.',flush=True)
        query((HERE/'negative.sql').read_text())
        if query('SELECT rf_lab.assert_closed()') != 't':
            raise RuntimeError('Database guards failed')
        print('DB guards, denied deliveries and webhook writes, drift rollback passed',flush=True)
        subprocess.run([node, str(HERE/'test.mjs')],env=env,cwd=tmp,check=True,timeout=30)
        if query('SELECT rf_lab.assert_closed()') != 't':
            raise RuntimeError('Post-test drift')
    finally:
        if (data/'postmaster.pid').exists():
            call('pg_ctl','-D',str(data),'-w','-t','8','-m','fast','stop')
        if (data/'postmaster.pid').exists() or (tmp/'.s.PGSQL.54515').exists():
            raise RuntimeError('Verify fixture shutdown before removing temporary files')
        if pid is not None:
            try:
                os.kill(pid, 0)  # existence check only
            except ProcessLookupError:
                print('Verified private PostgreSQL process exited', flush=True)
            else:
                raise RuntimeError('Fixture PID is still present. Check the recorded process.')


def stop(signum, frame):
    raise InterruptedError('Local fixture interrupted')


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, stop)
    scripts, jobs = reviewed()
    tmp = Path(tempfile.mkdtemp(prefix='rf-isolated-',dir='/tmp'))
    try:
        exercise(tmp, scripts, jobs)
    finally:
        if (tmp/'db/postmaster.pid').exists() or (tmp/'.s.PGSQL.54515').exists():
            raise RuntimeError('Unconfirmed shutdown. Inspect only ' + str(tmp))
        shutil.rmtree(tmp)
        if tmp.exists():
            raise RuntimeError('Temporary directory cleanup failed')
        print('Verified fixture socket, process marker and temporary directory removed', flush=True)
