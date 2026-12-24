"""Copies only fixture inputs. Run using Xcode Python with -IBS. No ambient PG variables."""
from pathlib import Path
import os, sys, tempfile, shutil, subprocess
base=Path(__file__).resolve().parents[3]
pg=Path('/opt/homebrew/opt/postgresql@16/bin')
assert (pg/'pg_ctl').exists()
with tempfile.TemporaryDirectory(prefix='rf-sql-',dir='/private/tmp') as work:
    t=Path(work)
    for rel in ['review/google-play/deletion','supabase/migrations']:
        shutil.copytree(base/rel,t/'backend'/rel)
    runner=t/'backend/review/google-play/deletion/test.py'
    fixture=runner.read_text().replace("dir='/tmp'", "dir=os.environ['TMPDIR']").replace("prefix='rf-pg-'","prefix='db-'")
    fixture=fixture.replace("PATH=os.environ['PATH']", "PATH=os.environ['PATH'],HOME=tmp,TMPDIR=tmp")
    fixture=fixture.replace("migrations = sorted", """query(\"\"\"DO $$ BEGIN
         ASSERT current_setting('listen_addresses')='';
         ASSERT inet_server_addr() IS NULL;
         ASSERT (SELECT count(*) FROM pg_namespace WHERE nspname IN ('cron','net','vault'))=0;
         END $$;\"\"\")
        migrations = sorted""")
    here=Path(__file__).resolve().parent
    migration=base/'supabase/migrations/20261221170000_content_safety.sql'
    # This harness starts from the schema before the safeguards and adds them itself.
    for name in ['20261221170000_content_safety.sql','20261224120000_account_erasure_requests.sql']:
        (t/'backend/supabase/migrations'/name).unlink()
    shutil.copyfile(here/'rollback-empty.sql',runner.with_name('safety-rollback.sql'))
    shutil.copyfile(here/'verify-safety.sql',runner.with_name('verify-safety.sql'))
    shutil.copyfile(migration, runner.with_name('safety.sql'))
    shutil.copyfile(here/'safety-test.sql', runner.with_name('safety-test.sql'))
    fixture=fixture.replace('        saved=state()', '''        query((here/'safety.sql').read_text())
        query((here/'safety-rollback.sql').read_text())
        assert read("SELECT to_regnamespace('rf_safety') IS NULL;")=='t'
        query((here/'safety.sql').read_text())
        flags=read((here/'verify-safety.sql').read_text())
        assert flags.count('|OK')==4,flags
        print(flags)
        query((here/'safety-test.sql').read_text())
        deny((here/'safety-rollback.sql').read_text().replace("LOCK TABLE", "GRANT rf_content_reviewer TO authenticated; LOCK TABLE",1),'Preserve reports')
        print('Reviewer rollback guard, post redaction, notification suppression and retention passed')
        print('Report, actor block, unblock, scope, privilege, session, triage, deduplication and rollback passed')
        saved=state()''')
    review=runner.with_name('review-test.sql')
    x=review.read_text().replace("  SET LOCAL ROLE authenticated;",'''  PERFORM public.content_safety_action(boss,'post',(SELECT id FROM case_team_posts WHERE author_id=u LIMIT 1),cid,'block',NULL,NULL);
  PERFORM public.content_safety_action(boss,'post',(SELECT id FROM case_team_posts WHERE author_id=u LIMIT 1),cid,'report','user',NULL);
  SET LOCAL ROLE authenticated;''',1)
    x=x.replace("  PERFORM pg_temp.open_session(u);",'''  PERFORM pg_temp.open_session(u);
  PERFORM public.content_safety_action(u,'ai',NULL,NULL,'report','danger','draft');
  ASSERT (SELECT count(*) FROM rf_safety.reports)=2;''',1).replace('END $test$;', '''  ASSERT NOT EXISTS(SELECT FROM rf_safety.blocks);
  ASSERT NOT EXISTS(SELECT FROM rf_safety.reports);
END $test$;''')
    review.write_text(x)
    runner.write_text(fixture)
    f=runner.with_name('workflow-test.py')
    f.write_text(f.read_text().replace("'/tmp/rf-pg-'",repr(work+'/db-')))
    sb=f"""(version 1)(allow default)
(deny network*)
(allow network* (local unix-socket (subpath "{t}")) (remote unix-socket (subpath "{t}")))
(deny appleevent-send)
(deny file-write* (require-not (subpath "{t}")))
(allow file-write-data (literal "/dev/null"))
(deny file-read-data (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/folders"))
(allow file-read-data (subpath "{t}"))
"""
    gate="""import ctypes,sys,os
sb=ctypes.CDLL('/usr/lib/libsandbox.dylib')
for op in (b'network-inbound',b'network-outbound'):
 n=sb.sandbox_check(os.getpid(),op,0)
 print(op.decode(),n,flush=True)
 if n!=1: sys.exit(90)
os.execv(sys.executable,[sys.executable,'-IBSu',sys.argv[1]])"""
    env=dict(HOME=work,TMPDIR=work,PATH=str(pg)+':/usr/bin:/bin',LC_ALL='en_US.UTF-8')
    cmd=['/usr/bin/sandbox-exec','-p',sb,sys.executable,'-IBS','-c',gate,str(runner)]
    run=subprocess.run(cmd,env=env,stdin=subprocess.DEVNULL,cwd=t)
    print('SQL runner exit',run.returncode)
assert not t.exists()
print('Temporary tree removed')
sys.exit(run.returncode if run.returncode>=0 else 128-run.returncode)
