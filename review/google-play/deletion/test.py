"""Run from the repo root with Python 3 and installed PostgreSQL 16 tools on PATH.
Only a temporary Unix socket, no external connection settings or existing data.
"""
from pathlib import Path
import os
import runpy
import subprocess
import tempfile

here = Path(__file__).resolve().parent
root = here.parents[2]
with tempfile.TemporaryDirectory(prefix='rf-pg-', dir='/tmp') as tmp:
    env = dict(LC_ALL='en_US.UTF-8', PATH=os.environ['PATH'], PGHOST=tmp, PGPORT='54513', PGDATABASE='postgres',
               PGOPTIONS='-c client_min_messages=warning -c statement_timeout=8000')
    def run(*args, sql=None):
        subprocess.run(args, env=env, input=sql, text=True, check=True, timeout=40,
                       stdout=subprocess.DEVNULL)
    def query(sql):
        run('psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', sql=sql)
    data = tmp + '/data'
    run('initdb', '--no-locale', '-E', 'UTF8', '-A', 'trust', '-D', data)
    try:
        run('pg_ctl', '-D', data, '-o', "-c listen_addresses='' -k " + tmp + " -p 54513",
        '-l', tmp + '/log', 'start')
    except subprocess.CalledProcessError:
        print(Path(tmp, 'log').read_text())
        raise
    try:
        query("""CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
CREATE SCHEMA extensions;
CREATE SCHEMA storage;
CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb, created_at timestamptz DEFAULT now(), email_confirmed_at timestamptz, deleted_at timestamptz, banned_until timestamptz);
CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid REFERENCES auth.users ON DELETE CASCADE,not_after timestamptz);
CREATE TABLE auth.identities(id uuid PRIMARY KEY,user_id uuid REFERENCES auth.users ON DELETE CASCADE);
CREATE TABLE auth.refresh_tokens(user_id text,revoked boolean);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb $$;
CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE storage.objects(id uuid PRIMARY KEY, bucket_id text, name text, owner uuid, owner_id text, metadata jsonb);
CREATE FUNCTION storage.foldername(text) RETURNS text[] LANGUAGE sql AS $$SELECT string_to_array($1, '/')$$;
GRANT USAGE ON SCHEMA auth,extensions,storage,public TO anon,authenticated,service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon,authenticated,service_role;
SET search_path=public,extensions;
CREATE PUBLICATION supabase_realtime;""")
        migrations = sorted((root / 'supabase/migrations').glob('*.sql'))
        for migration in migrations:
            query(migration.read_text())
        print(len(migrations), 'local migrations applied to empty PG with auth/storage stubs')
        def catalog(proposed):
            script=(here/'Hosted-check.sql').read_text()
            p=subprocess.run(['psql','-XqAt','-v','ON_ERROR_STOP=1'],input='BEGIN READ ONLY;\n'+script+'\nROLLBACK;',text=True,env=env,capture_output=True,timeout=8)
            assert p.returncode==0,p.stderr
            output=p.stdout
            assert len(output.splitlines())==7 and 'EXPECTED COLUMN NAMES FOUND' in output,output
            assert output.count("PRESENT WITH EXPECTED CALLERS")==2*proposed and output.count('GUARD MARKERS FOUND')==2*proposed,output
            assert (('NO APP ROLE ACCESS FOUND' in output) and ('safeguards|PRESENT' in output))==proposed,output
            assert proposed or ('MISSING' in output and output.count('CHECK OLD PATH')==2)
            print('Read-only schema check matched','proposal' if proposed else 'baseline')
        catalog(False)
        # Fixture grants match all visible rows. Only this disposable instance gets these defaults.
        query("""GRANT EXECUTE ON FUNCTION public.delete_own_account(), public.prepare_account_deletion(), public.case_team_posts_guard() TO service_role;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon,authenticated,service_role;""")
        def read(sql):
            return subprocess.run(['psql','-XqAt','-v','ON_ERROR_STOP=1'],input='BEGIN READ ONLY;\n'+sql+'\nROLLBACK;',env=env,text=True,capture_output=True,check=True,timeout=10).stdout.strip()
        def deny(sql,reason):
            p=subprocess.run(['psql','-XqAt','-v','ON_ERROR_STOP=1'],input=sql,env=env,text=True,capture_output=True,timeout=12)
            assert p.returncode and reason in p.stderr,p.stderr
        def state():
            return read("""SELECT p.oid,pg_get_functiondef(p.oid),proowner,proacl::text
            FROM pg_proc p WHERE pronamespace='public'::regnamespace AND proname IN
            ('account_deletion_check','case_team_posts_guard','delete_own_account','prepare_account_deletion') ORDER BY p.oid;""")
        observed=read((here/'Check-permissions.sql').read_text())
        assert observed.splitlines()==['account_deletion_check(uuid)|definer|f|f|f|f|f',
            'case_team_posts_guard()|invoker|f|f|t|t|f',
            'delete_own_account()|definer|f|t|t|t|f',
            'prepare_account_deletion()|definer|f|t|t|t|f'],observed
        print('All four screenshot rows reproduced, including direct grants')
        saved=state()
        apply=(here/'proposal.sql').read_text()
        undo=(here/'rollback.sql').read_text()
        for change in ['REVOKE EXECUTE ON FUNCTION public.prepare_account_deletion() FROM service_role;',
                       'GRANT EXECUTE ON FUNCTION public.delete_own_account() TO anon;',
                       'ALTER FUNCTION public.case_team_posts_guard() SET search_path=pg_catalog;',
                       'GRANT EXECUTE ON FUNCTION public.delete_own_account() TO service_role WITH GRANT OPTION;']:
            deny(apply.replace('DO $compat$',change+'\nDO $compat$',1),'Compatibility mismatch')
            assert state()==saved
        print('Four precondition changes refused with no residual state')
        query(apply)
        catalog(True)
        guarded=state()
        for role in ('authenticated','service_role'):
            for fn in ('prepare_account_deletion','delete_own_account'):
                deny('SET ROLE '+role+'; SELECT public.'+fn+'();','request deletion at referralfit.com/support')
        print('Legacy stop verified for both authenticated and service_role on both functions')
        deny(undo.replace('DO $compat$', 'REVOKE EXECUTE ON FUNCTION public.delete_own_account() FROM service_role;\nDO $compat$',1),'Compatibility mismatch')
        assert state()==guarded
        query(undo)
        assert state()==saved and read((here/'Check-permissions.sql').read_text())==observed
        catalog(False)
        print('Rollback drift rejected. Clean rollback preserved OIDs, definitions, owner and full ACL arrays for all four routines')
        test = (here / 'test.sql').read_text()
        query(test)
        print('Baseline reproduced retained email, seed archival and identity snapshots')
        query((here / 'proposal.sql').read_text())
        catalog(True)
        query((here / 'review-test.sql').read_text())
        print('Reviewed erasure and access checks passed')
        runpy.run_path(str(here/'workflow-test.py'))['exercise'](env, here)
        assert read("SELECT count(*) FROM rf_erasure.requests WHERE status='closed';")=='1'
        deny(undo,'Outstanding deletion requests')
        assert state()==guarded
        assert read("SELECT count(*) FROM rf_erasure.requests WHERE status='closed';")=='1'
        print('Rollback refused while closed ticket retained, row preserved')
    finally:
        run('pg_ctl', '-D', data, '-m', 'fast', 'stop')
