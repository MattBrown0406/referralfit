"""Fictional roles and rows only. Called by test.py inside its private cluster."""
import json
import select
import subprocess
import uuid
from contextlib import contextmanager


def exercise(env, here):
    if not env['PGHOST'].startswith('/tmp/rf-pg-'):
        raise RuntimeError("Only test.py's socket")
    cmd = ['psql', '-XqAt', '-v', 'ON_ERROR_STOP=1']

    def sql(statement, as_role=None, deny=None):
        actor = 'SET SESSION AUTHORIZATION ' + as_role + ';' if as_role else ''
        p = subprocess.run(cmd, env=env, text=True, input=actor + statement, capture_output=True, timeout=12)
        if deny:
            assert p.returncode and deny in p.stderr, (statement, p.stdout, p.stderr)
        elif p.returncode:
            raise AssertionError((statement, p.stderr))
        return p.stdout.strip()

    @contextmanager
    def concurrent(statement):
        with subprocess.Popen(cmd, env=env, text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as p:
            try:
                p.stdin.write("BEGIN; " + statement + "; SELECT 'locked';\n")
                p.stdin.flush()
                assert select.select([p.stdout], [], [], 5)[0] and p.stdout.readline().strip() == 'locked'
                yield
            finally:
                p.communicate('ROLLBACK;\n', timeout=5)
                assert p.returncode == 0

    def key():
        return str(uuid.uuid4())

    def refs(names):
        return {name: key() for name in names.split()}

    reader, checker = 'fixture_reader', 'fixture_checker'
    # Fictional session identities inside the disposable socket-only server.
    # CONNECTION LIMIT 0. No password or usable operator connection.
    sql("""CREATE ROLE fixture_reader LOGIN CONNECTION LIMIT 0 IN ROLE rf_erasure_reviewer;
    CREATE ROLE fixture_second LOGIN CONNECTION LIMIT 0 IN ROLE rf_erasure_reviewer;
    CREATE ROLE fixture_checker LOGIN CONNECTION LIMIT 0 IN ROLE rf_erasure_verifier;
    CREATE ROLE fixture_both LOGIN CONNECTION LIMIT 0 IN ROLE rf_erasure_reviewer,rf_erasure_verifier;""")
    u, sess, c, g, other = (key() for _ in range(5))
    sql(f"""INSERT INTO auth.users(id,email) VALUES('{u}','review@example.test'),('{other}','independent@example.test');
    INSERT INTO auth.identities VALUES(gen_random_uuid(),'{u}');
    INSERT INTO auth.sessions VALUES('{sess}','{u}',NULL);
    INSERT INTO cases(id,owner_id,title,status) VALUES('{c}','{u}','Test','inquiry');
    INSERT INTO global_partners(id,name,created_by,status) VALUES('{g}','Independent','{other}','active');""")
    org = sql(f"SELECT org_id FROM org_members WHERE user_id='{u}'")
    sql(f"""INSERT INTO practice_calendars(org_id,practitioner,token)
      VALUES ('{org}','{u}','fixture-retire'),((SELECT org_id FROM org_members WHERE user_id='{other}'),'{other}','fixture-keep');
    INSERT INTO day_review_recordings(user_id,recorder,recording_id)
      VALUES ('{u}','fieldy','fake-one'),('{u}','plaud','fake-two'),('{other}','plaud','fake-three');
    INSERT INTO push_tokens(expo_push_token,user_id,platform)
      VALUES('ExpoPushToken[fictional_retire]','{u}','ios'),('ExpoPushToken[fictional_keep]','{other}','ios');""")
    who = f"SET request.jwt.claim.sub='{u}';"
    claims = dict(sub=u, exp=4000000000, session_id=sess)
    def client(data, deny=None):
        return sql(who + f"""SET request.jwt.claims='{json.dumps(data)}';
           SELECT public.request_account_erasure('{u}','{org}',true)->>'status';""", 'authenticated', deny)
    for bad in ({}, dict(claims, exp=1), dict(claims, session_id=key()), dict(claims, sub=other)):
        client(bad, 'Sign in again')
    assert client(claims) == 'pending'
    assert client(claims) == 'pending'
    sql(f"DELETE FROM auth.sessions WHERE user_id='{u}'")
    client(claims, 'Sign in again')
    sql(f"UPDATE auth.users SET banned_until=now()+interval '2 days' WHERE id='{u}'")
    j = sql(f"SELECT id FROM rf_erasure.requests WHERE subject='{u}'")
    sql((here/'rollback.sql').read_text(), deny='Outstanding deletion requests')
    for role in ['authenticated','anon','service_role','fixture_both']:
        sql('SELECT * FROM rf_erasure.queue()', role, 'Dedicated' if role=='fixture_both' else 'permission denied')
    for role in [reader, checker]:
        sql("SELECT * FROM rf_erasure.requests", role, 'permission denied')
        sql("SELECT rf_erasure.finish(NULL,NULL)", role, 'permission denied')
    sql('SELECT rf_erasure.approve(NULL,NULL,NULL)',reader,'permission denied')
    sql('SELECT rf_erasure.submit(NULL,NULL,NULL,NULL)',checker,'permission denied')

    def ticket():
        return json.loads(sql(f"SELECT to_jsonb(q) FROM rf_erasure.queue() q WHERE request_id='{j}'", reader))
    def call(fn, actor=reader, args='', token=None, deny=None):
        t = token or ticket()['token']
        return sql(f"SELECT rf_erasure.{fn}('{j}','{t}'{args})",actor,deny)
    def health():
        return json.loads(sql("SELECT rf_erasure.health()",reader))
    def release():
        return call('allow_review',checker,',gen_random_uuid()')
    def claim():
        call('claim')
        if ticket()['stage']=='reviewing':
            assert json.loads(call('inspect'))['items'] is None
            release()
    def packet():
        # Only these fabricated records have a known independent source.
        obj = json.loads(call('inspect'))
        assert not obj['files'] and 'Independent' not in str(obj)
        items = obj['items']
        for item in items.values():
            item.update(action='independent',evidence=key())
        return items
    def cutoff(deadline='clock_timestamp()',deny=None):
        return call('record_cutoff',args=f",{deadline},gen_random_uuid()",deny=deny)
    def submit(items, post=False, deny=None, auto=True):
        if not post and auto and ticket()['stage']=='reviewing' and not json.loads(call('inspect'))['expiry_ref']:
            cutoff()
        pre = 'identity consent storage sessions processors records retention freeze backups offline aliases outboxes links logs restore_filter'
        after = 'auth storage processors devices backups records object_versions restore_filter outboxes links logs third_party_decisions'
        result=call('submit',args=f",'{json.dumps(items)}','{json.dumps(refs(after if post else pre))}'",deny=deny)
        if post and not deny:
            approve(deny='Independent pre-notice')
            call('allow_notice',reader,',gen_random_uuid()',deny='permission denied')
            pre=key()
            result=call('allow_notice',checker,f",'{pre}'")
            call('approve',checker,f",'{pre}'",deny='New evidence')
            assert json.loads(call('inspect',checker))['notice_authorized']
        return result
    def approve(**kw):
        return call('approve',checker,',gen_random_uuid()',**kw)

    sql(f"INSERT INTO case_documents(id,owner_id,case_id,label,storage_path) VALUES(gen_random_uuid(),'{u}','{c}','Legacy','moved/migrated.pdf')")
    when = ticket()['received']
    old = ticket()['token']
    with concurrent(f"UPDATE rf_erasure.requests SET issue='test' WHERE id='{j}'"):
        call('claim',token=old,deny='could not obtain lock')
    call('claim')
    call('claim','fixture_second',token=old,deny='Reload queue')
    call('inspect','fixture_second',deny='Unavailable')
    call('inspect',checker,deny='Unavailable')
    call('claim','fixture_second',deny='Unavailable')
    for actor in ('anon','authenticated','service_role'):
        sql('SELECT rf_erasure.health()',actor,'permission denied')
    assert health()['sweep_due'] and health()['open']==1
    assert not any(k in str(health()) for k in (u,j,org))
    sql('SELECT rf_erasure.sweep()',checker)
    assert not health()['sweep_due']
    assert json.loads(call('inspect'))['items'] is None
    call('allow_review',reader,',gen_random_uuid()',deny='permission denied')
    cutoff(deny='Verify access freeze')
    release()
    call('allow_review',checker,',gen_random_uuid()',deny='Independent scope')
    sql('REVOKE rf_erasure_verifier FROM fixture_checker')
    assert json.loads(call('inspect'))['items'] is None
    sql('GRANT rf_erasure_verifier TO fixture_checker')
    sql(f"UPDATE rf_erasure.requests SET inventory_until=now()-interval '1 second' WHERE id='{j}'")
    assert json.loads(call('inspect'))['items'] is None and health()['expired_access']==1
    sql('SELECT rf_erasure.sweep()',checker)
    assert health()['unassigned']==1 and health()['needs_help']==1
    claim()
    print('Approval gate, current role, expired inventory scope, least-data monitoring and sweep passed')
    call('submit',args=",'{}','{}'",deny='Distinct evidence')
    approve(deny='Independent current')
    sql('ALTER ROLE fixture_reader NOLOGIN')
    sql('SELECT * FROM rf_erasure.queue()',reader,'Dedicated operator')
    sql('ALTER ROLE fixture_reader LOGIN')
    cutoff("now()-interval '1 day'",'Verify access freeze')
    submit(packet(),deny='Verify access cutoff',auto=False)
    cutoff("now()+interval '10 minutes'")
    submit(packet(),deny='Verify access cutoff',auto=False)
    cutoff(deny='Verify access freeze')
    claim()
    sql(f"INSERT INTO auth.refresh_tokens VALUES('{u}',false)")
    cutoff(deny='Verify access freeze')
    sql(f"DELETE FROM auth.refresh_tokens WHERE user_id='{u}'")
    print('Revoked login, missing, stale, future and overwritten cutoffs and active refresh blocked')
    sql(f"INSERT INTO storage.objects(id,bucket_id,name) VALUES(gen_random_uuid(),'case-documents','{u}/{c}/file')")
    other_case = key()
    sql(f"""INSERT INTO cases(id,owner_id,title,status) VALUES('{other_case}','{other}','Other','inquiry');
    INSERT INTO case_documents(id,owner_id,case_id,label,storage_path)
    VALUES(gen_random_uuid(),'{other}','{other_case}','Shared','{u}/{c}/file');""")
    files = json.loads(call('inspect'))['files']
    assert len(files)==1 and files[0]['shared_reference'] and 'name' not in files[0]
    submit({},deny='Recheck scope')
    sql(f"DELETE FROM storage.objects WHERE name='{u}/{c}/file'")
    items = packet()
    submit(items)
    assert approve()=='blocked_recheck'
    sql(f"UPDATE case_documents SET storage_path='{other}/{other_case}/new' WHERE case_id='{other_case}'")
    claim()
    items = packet()
    submit({},deny='Review every record')
    bad = json.loads(json.dumps(items))
    bad['global_partners:'+g]['action']='unknown'
    submit(bad,deny='Unresolved')
    submit(items)
    assert json.loads(call('inspect',checker))['decisions']==items
    sql("REVOKE rf_erasure_reviewer FROM fixture_reader")
    assert json.loads(sql("SELECT rf_erasure.health()",checker))['lost_assignment']==1
    approve(token=sql("SELECT token FROM rf_erasure.queue()",checker),deny='Independent current')
    sql("GRANT rf_erasure_reviewer TO fixture_reader")
    with concurrent(f"UPDATE global_partners SET name='Temporary' WHERE id='{g}'"):
        assert approve()=='blocked_busy'
    assert ticket()['stage']=='blocked'
    claim()
    submit(packet())
    sql(f"UPDATE global_partners SET name='Independent revision' WHERE id='{g}'")
    assert approve()=='blocked_recheck'
    assert sql(f"SELECT count(*) FROM auth.users WHERE id='{u}'")=='1'
    claim()
    submit(packet())
    sql(f"UPDATE org_members SET role='member' WHERE user_id='{u}'")
    assert approve()=='blocked_recheck'
    sql(f"UPDATE org_members SET role='owner' WHERE user_id='{u}'")
    claim()
    submit(packet())
    sql(f"INSERT INTO auth.sessions VALUES('{sess}','{u}',NULL)")
    assert approve()=='blocked_recheck'
    sql(f"DELETE FROM auth.sessions WHERE user_id='{u}'")
    claim()
    submit(packet())
    sql(f"INSERT INTO auth.refresh_tokens VALUES('{u}',true)")
    assert approve()=='blocked_recheck'  # late Auth failure rolls back case deletion
    assert sql(f"SELECT count(*) FROM cases WHERE id='{c}'")=='1'
    sql(f"DELETE FROM auth.refresh_tokens WHERE user_id='{u}'")
    claim()
    submit(packet())
    sql(f"UPDATE rf_erasure.requests SET updated_at=now()-interval '25 hours' WHERE id='{j}'")
    approve(deny='Independent current')
    sql('SELECT rf_erasure.sweep()',checker)
    assert ticket()['issue_code']=='stale'
    claim()
    old = submit(packet())
    with concurrent(f"SELECT 'locked' FROM auth.users WHERE id='{u}' FOR UPDATE"):
        assert approve()=='blocked_busy'
    claim()
    submit(packet())
    sql("INSERT INTO integration_webhook_events(provider,external_event_id,payload) VALUES('square','test-late','{}')")
    assert approve()=='blocked_recheck'
    assert sql(f"SELECT count(*) FROM auth.users WHERE id='{u}'")=='1'
    sql("DELETE FROM integration_webhook_events WHERE external_event_id='test-late'")
    sql('''INSERT INTO integration_webhook_events(provider,external_event_id,payload)
           VALUES('square','test-only','{"legacy":"REVIEW@example.test"}')''')
    claim()
    submit(packet())
    assert approve()=='blocked_recheck'
    assert sql(f"SELECT count(*) FROM auth.users WHERE id='{u}'")=='1'
    sql("DELETE FROM integration_webhook_events WHERE external_event_id='test-only'")
    claim()
    # A fictional mixed listing has a separately attributable description.
    mixed=packet()
    mixed['global_partners:'+g].update(action='clear',fields=['description'])
    old = submit(mixed)
    assert approve()=='verification_required'
    approve(token=old,deny='Reload queue')
    assert ticket()['stage']=='verifying' and ticket()['received']==when
    assert sql(f"SELECT count(*) FROM auth.users WHERE id='{u}'")=='0'
    client(claims, 'Sign in again')
    for table,subject in [('practice_calendars','practitioner'),('day_review_recordings','user_id'),('push_tokens','user_id')]:
        assert sql(f"SELECT count(*) FROM {table} WHERE {subject}='{u}'")=='0'
        assert sql(f"SELECT count(*) FROM {table} WHERE {subject}='{other}'")=='1'
    print('Calendar, both recorder markers and iOS push references removed while controls survived')
    assert sql(f"SELECT name FROM global_partners WHERE id='{g}'")=='Independent revision'
    call('hold',args=",'processors'")
    assert ticket()['issue_code']=='processors'
    submit({},True,'Reclaim')
    claim()
    submit({},True)
    sql(f"INSERT INTO storage.objects(id,bucket_id,name) VALUES(gen_random_uuid(),'assessment-files','{c}/late')")
    assert not json.loads(call('inspect',checker))['notice_authorized']
    assert approve()=='blocked_verification'
    assert ticket()['stage']=='verifying'
    sql(f"DELETE FROM storage.objects WHERE name='{c}/late'")
    claim()
    submit({},True)
    sql("INSERT INTO storage.objects(id,bucket_id,name) VALUES(gen_random_uuid(),'case-documents','moved/migrated.pdf')")
    assert not json.loads(call('inspect',checker))['notice_authorized']
    assert approve()=='blocked_verification'
    claim()
    assert len(json.loads(call('inspect'))['files'])==1
    sql("DELETE FROM storage.objects WHERE name='moved/migrated.pdf'")
    submit({},True)
    sql(f"INSERT INTO auth.refresh_tokens VALUES('{u}',false)")
    assert not json.loads(call('inspect',checker))['notice_authorized']
    assert approve()=='blocked_verification'
    claim()
    sql(f"DELETE FROM auth.refresh_tokens WHERE user_id='{u}'")
    submit({},True)
    assert health()['confirmations']==1
    sql(f"UPDATE rf_erasure.requests SET notice_until=now()-interval '1 second' WHERE id='{j}'")
    assert health()['expired_notice']==1
    approve(deny='Independent pre-notice')
    sql('SELECT rf_erasure.sweep()',checker)
    assert ticket()['stage']=='verifying'
    claim()
    submit({},True)
    call('hold',checker,",'delivery'")
    print('No premature closure, delivery proof reuse, expiry, delivery failure and retry passed')
    assert ticket()['stage']=='verifying'
    claim()
    submit({},True)
    late=key()
    sql(f"INSERT INTO global_partners(id,name,status,created_by) VALUES('{late}','Late detached copy','archived','{other}')")
    assert not json.loads(call('inspect',checker))['notice_authorized']
    assert approve()=='blocked_verification'
    claim()
    assert json.loads(call('inspect'))['inventory_changed']
    submit({},True,'Verification outstanding')
    sql(f"DELETE FROM global_partners WHERE id='{late}'")
    stale=refs('auth storage processors devices backups records')
    call('submit',args=f",'{json.dumps({})}','{json.dumps(stale)}'",deny='Distinct evidence')
    submit({},True)
    print('Residual webhook, nonstandard late file, new archived listing and incomplete post proof blocked')
    # Concurrent post-review edit prevents a final receipt even before commit.
    with concurrent(f"UPDATE global_partners SET description='Concurrent copy' WHERE id='{g}'"):
        assert approve()=='blocked_busy'
    claim()
    submit({},True)
    assert approve()=='closed'
    assert sql(f"SELECT inventory_proof IS NULL AND notice_proof IS NULL AND notice_guard IS NULL AND prior_subject IS NULL AND prior_cases IS NULL AND expiry_ref IS NULL AND access_deadline IS NULL AND reviewed_digest IS NULL AND prior_paths IS NULL AND evidence IS NULL AND org_id IS NULL FROM rf_erasure.requests WHERE id='{j}'")=='t'
    call('claim',deny='Unavailable')
    sql(f"UPDATE rf_erasure.requests SET updated_at=now()-interval '8 days' WHERE id='{j}'")
    assert health()['purge_due']==1
    assert sql('SELECT rf_erasure.sweep()',checker)=='1'
    assert health()['purge_due']==0 and health()['open']==0
    print('Separate operators, revoked access, competing writers, rollback, evidence, retries and delayed cleanup passed')

    # Separate test of verified support intake for a person with no practice.
    orphan = key()
    sql(f"INSERT INTO auth.users(id,email) VALUES('{orphan}','orphan@example.test')")
    sql(f"DELETE FROM orgs WHERE id=(SELECT org_id FROM org_members WHERE user_id='{orphan}');"
        f"UPDATE auth.users SET banned_until=now()+interval '2 days' WHERE id='{orphan}'")
    j=sql(f"SELECT rf_erasure.intake('{orphan}',NULL,false,now()-interval '2 days',gen_random_uuid())",reader)
    assert health()['day_old']==1 and health()['unassigned']==1
    when=ticket()['received']
    claim()
    call('hold',args=",'scope'")
    claim()
    assert ticket()['stage']=='action_required' and json.loads(call('inspect'))['items'] is None
    submit({},deny='Reclaim')
    call('reconfirm',args=f",'{org}',true,gen_random_uuid()",deny='Verify scope')
    j=call('reconfirm',args=",NULL,false,gen_random_uuid()")
    assert ticket()['received']==when and ticket()['stage']=='pending'
    claim()
    items=packet()
    assert sql(f"SELECT count(*) FROM case_documents WHERE case_id='{other_case}'")=='1'
    submit(items)
    assert approve()=='verification_required'
    submit({},True)
    assert approve()=='closed'
    print('Verified account-only intake without a practice passed')
