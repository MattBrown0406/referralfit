-- Only the disposable test.py database. Test-only defaults stand for the
-- independent origins in these EXPLICITLY FICTIONAL fixtures. Never ship them.
BEGIN;
SET LOCAL plpgsql.check_asserts=on;

CREATE FUNCTION pg_temp.fixture_plan(j uuid) RETURNS jsonb LANGUAGE SQL AS $$
 SELECT jsonb_build_object('request',id,'subject',subject,'org',org_id,'sole',sole,
   'external_review',true,'items',coalesce((SELECT jsonb_object_agg(kind||':'||row_id,
   jsonb_build_object('revision',revision,'action','independent','evidence','fixture-only','record_review','mock-clinical-review'))
   FROM rf_erasure.inventory),'{}')) FROM rf_erasure.requests WHERE id=j
$$;
CREATE FUNCTION pg_temp.expect_block(j uuid,p jsonb,reason text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    PERFORM rf_erasure.finish(j,p);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%'||reason||'%' THEN RAISE; END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Expected block %',reason;
END $$;
CREATE FUNCTION pg_temp.open_session(u uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE sid uuid:=gen_random_uuid();
BEGIN
  INSERT INTO auth.sessions(id,user_id) VALUES(sid,u);
  PERFORM set_config('request.jwt.claim.sub',u::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('session_id',sid,'sub',u,'exp',extract(epoch from now())+600)::text,true);
END $$;
DO $test$
DECLARE
  u uuid:=gen_random_uuid(); teammate uuid:=gen_random_uuid(); boss uuid:=gen_random_uuid();
  other_user uuid:=gen_random_uuid(); home uuid; team uuid; j uuid; j2 uuid;
  g uuid:=gen_random_uuid(); shared uuid:=gen_random_uuid(); old uuid:=gen_random_uuid();
  independent uuid:=gen_random_uuid(); seed uuid; pcopy uuid:=gen_random_uuid(); detached uuid:=gen_random_uuid();
  mixed uuid:=gen_random_uuid(); cr uuid:=gen_random_uuid(); cid uuid:=gen_random_uuid();
  claim uuid:=gen_random_uuid(); version_id uuid:=gen_random_uuid(); extra uuid:=gen_random_uuid();
  rec jsonb; p jsonb; first_time text; original jsonb;
BEGIN
  ASSERT NOT has_schema_privilege('authenticated','rf_erasure','USAGE');
  ASSERT NOT has_table_privilege('authenticated','rf_erasure.requests','SELECT');
  ASSERT NOT has_function_privilege('authenticated','rf_erasure.finish(uuid,jsonb)','EXECUTE');
  ASSERT NOT has_function_privilege('service_role','rf_erasure.finish(uuid,jsonb)','EXECUTE');
  ASSERT NOT has_function_privilege('anon','public.request_account_erasure(uuid,uuid,boolean)','EXECUTE');
  ASSERT has_function_privilege('authenticated','public.request_account_erasure(uuid,uuid,boolean)','EXECUTE');
  INSERT INTO auth.users(id,email,email_confirmed_at) VALUES (u,'depart@example.test',now()),
    (teammate,'teammate@example.test',now()),(boss,'boss@example.test',now()),(other_user,'staff@example.test',now());
  SELECT org_id INTO STRICT home FROM org_members WHERE user_id=u;
  SELECT org_id INTO STRICT team FROM org_members WHERE user_id=boss;
  DELETE FROM orgs WHERE id=(SELECT org_id FROM org_members WHERE user_id=teammate);
  INSERT INTO org_members(org_id,user_id,role) VALUES(team,teammate,'member');
  INSERT INTO cases(id,owner_id,title,status) VALUES(cid,boss,'Other practice','inquiry'),(gen_random_uuid(),u,'Private','inquiry');
  INSERT INTO case_team_posts(id,case_id,org_id,from_home,author_org_id,author_org_name,author_id,author_name,scope,body)
    VALUES(gen_random_uuid(),cid,team,false,home,'Solo practice',u,'Solo person','other','Shared case record'),
          (gen_random_uuid(),cid,team,true,team,'Team',teammate,'Member name','other','Home record');
  INSERT INTO global_partners(id,name,organization,email,description,status,created_by,owner_org_id,beds_male,beds_updated_by)
    VALUES(g,'Contributed','Practice','depart@example.test','Author words','active',u,home,3,u),
          (shared,'Other program','Provider','unrelated@example.test','Departing edit','active',boss,team,2,teammate),
          (old,'Earlier name','','depart@example.test','Old text','archived',u,NULL,NULL,NULL),
          (independent,'Independent','','staff@example.test','Other text','active',other_user,NULL,NULL,NULL);
  UPDATE global_partners SET merged_into=shared WHERE id=old;
  UPDATE global_partners SET admissions_contact_name='Personal',admissions_contact_phone='5551234567',
    website='https://example.test',npi='1234567890',coaching_note='Private detail',review_note='author',
    phone='5551112222',types=ARRAY['Detox'] WHERE id=g;
  SELECT to_jsonb(x) INTO original FROM global_partners x WHERE id=independent;
  INSERT INTO partners(id,owner_id,name,email,global_partner_id,note,local_overrides) VALUES
    (pcopy,boss,'Imported','depart@example.test',g,'Keep local note',ARRAY['note']),
    (detached,boss,'Unlinked','depart@example.test',NULL,'Separate edit','{}'),
    (mixed,boss,'Independent override','unrelated@example.test',shared,'Departing edit',ARRAY['name']);
  INSERT INTO platform_admins(user_id) VALUES(u);
  INSERT INTO partners(owner_id,name,phone,types) VALUES(u,'Seed program','5415550198',ARRAY['Inpatient']);
  SELECT global_partner_id INTO STRICT seed FROM partners WHERE name='Seed program';
  ASSERT seed IS NOT NULL;
  INSERT INTO listing_bed_updates(global_partner_id,beds_male,updated_by) VALUES(g,4,u),(shared,2,teammate),(shared,5,boss);
  INSERT INTO directory_review_requests(id,kind,global_partner_id,org_id,requested_by,proposed,status) VALUES
    (version_id,'identity_edit',shared,team,u,'{"name":"Author suggestion"}','approved'),
    (gen_random_uuid(),'profile_conflict',old,home,u,'{"phone":"5551112222"}','pending');
  INSERT INTO directory_review_requests(kind,global_partner_id,org_id,requested_by,proposed,status)
    VALUES('identity_edit',shared,home,boss,'{"name":"Other source"}','approved');
  INSERT INTO center_claim_requests(id,org_id,global_partner_id,requested_by,payload)
    VALUES(claim,team,shared,u,'{"name":"Claimant"}');
  INSERT INTO program_credentials(id,global_partner_id,kind,identifier,issuing_state,created_by,updated_by)
    VALUES(cr,g,'state_license','ABC','CA',u,u);
  INSERT INTO program_credential_listing_notes(credential_id,note) VALUES(cr,'Author credential');
  INSERT INTO center_staff_invites(id,global_partner_id,role,label,email,expires_at,token_hash)
    VALUES(extra,g,'marketing','Personal','Depart@example.test',now()+interval '1 day','a'),
          (gen_random_uuid(),shared,'marketing','Other','boss@example.test',now()+interval '1 day','b');

  PERFORM set_config('request.jwt.claim.sub','',true);
  BEGIN PERFORM request_account_erasure(u,home,true); RAISE EXCEPTION 'accepted unsigned';
  EXCEPTION WHEN SQLSTATE '28000' THEN NULL; END;
  PERFORM pg_temp.open_session(boss);
  SET LOCAL ROLE authenticated;
  BEGIN PERFORM request_account_erasure(u,home,true); RAISE EXCEPTION 'accepted other user';
  EXCEPTION WHEN SQLSTATE '28000' THEN NULL; END;
  BEGIN PERFORM account_erasure_status(u); RAISE EXCEPTION 'leaked status';
  EXCEPTION WHEN SQLSTATE '28000' THEN NULL; END;
  BEGIN PERFORM prepare_account_deletion(); RAISE EXCEPTION 'legacy preflight';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
  BEGIN PERFORM delete_own_account(); RAISE EXCEPTION 'legacy bypass';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
  ASSERT request_account_erasure(boss,team,false)->>'status'='action_required';
  RESET ROLE;

  -- A member leaves. Their own history goes, other staff and the workspace survive.
  PERFORM pg_temp.open_session(teammate);
  first_time:=request_account_erasure(teammate,NULL,false)->>'requested_at';
  ASSERT account_erasure_status(teammate)->>'status'='action_required';
  ASSERT request_account_erasure(teammate,team,false)->>'requested_at'=first_time;
  ASSERT EXISTS(SELECT FROM rf_erasure.work_queue WHERE first_review_target=requested_at + interval '24 hours');
  ASSERT request_account_erasure(teammate,team,false)->>'status'='pending';
  PERFORM set_config('request.jwt.claim.sub','',true);
  DELETE FROM auth.sessions WHERE user_id=teammate;
  UPDATE rf_erasure.requests SET status='reviewing' WHERE subject=teammate RETURNING id INTO j2;
  PERFORM pg_temp.expect_block(j2,pg_temp.fixture_plan(j2) #- ARRAY['items','case_team_posts:'||
    (SELECT id FROM case_team_posts WHERE author_id=teammate),'record_review'],'shared clinical');
  PERFORM rf_erasure.finish(j2,pg_temp.fixture_plan(j2));
  ASSERT NOT EXISTS(SELECT FROM auth.users WHERE id=teammate);
  ASSERT EXISTS(SELECT FROM cases WHERE id=cid);
  ASSERT EXISTS(SELECT FROM global_partners WHERE id=shared AND beds_male IS NULL);
  ASSERT EXISTS(SELECT FROM case_team_posts WHERE body='Home record' AND author_name='Former member' AND author_org_name='Team');
  ASSERT (SELECT count(*) FROM listing_bed_updates WHERE global_partner_id=shared)=1;

  -- Stale team-owner confirmation must not expand into deletion of the practice.
  UPDATE rf_erasure.requests SET status='reviewing' WHERE subject=boss RETURNING id INTO j2;
  PERFORM pg_temp.expect_block(j2,pg_temp.fixture_plan(j2),'Reconfirm changed workspace');
  ASSERT EXISTS(SELECT FROM orgs WHERE id=team);
  UPDATE rf_erasure.requests SET status='blocked' WHERE id=j2;
  PERFORM pg_temp.open_session(boss);
  ASSERT account_erasure_status(boss)->>'status'='blocked';
  PERFORM set_config('request.jwt.claim.sub','',true);
  INSERT INTO center_members(global_partner_id,user_id,role,joined_via) VALUES(g,u,'director','claim'),(g,other_user,'marketing','invite');
  PERFORM pg_temp.open_session(u);
  SET LOCAL ROLE authenticated;
  rec:=request_account_erasure(u,home,true);
  ASSERT rec->>'status'='action_required';
  ASSERT account_erasure_status(u)=rec;
  ASSERT request_account_erasure(u,NULL,false)=rec;
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub','',true);
  DELETE FROM auth.sessions WHERE user_id=u;
  UPDATE rf_erasure.requests SET status='reviewing' WHERE subject=u RETURNING id INTO j;
  PERFORM pg_temp.expect_block(j,pg_temp.fixture_plan(j),'only Director');
  DELETE FROM center_members WHERE user_id=other_user;
  INSERT INTO storage.objects(id,bucket_id,name) VALUES
    (gen_random_uuid(),'org-logos',home||'/a.png'),(gen_random_uuid(),'case-documents',u||'/unlinked/example.jpg'),
    (gen_random_uuid(),'assessment-files',(SELECT id FROM cases WHERE org_id=home)||'/a/b.jpg'),
    (gen_random_uuid(),'org-logos',team||'/other.png');
  ASSERT (SELECT count(*) FROM rf_erasure.remaining_objects WHERE request_id=j)=3;
  PERFORM pg_temp.expect_block(j,pg_temp.fixture_plan(j),'Storage review');
  -- Simulated external cleanup only in this stub catalog.
  DELETE FROM storage.objects WHERE id IN (SELECT id FROM rf_erasure.remaining_objects WHERE request_id=j);
  p:=pg_temp.fixture_plan(j);
  PERFORM pg_temp.expect_block(j,p #- ARRAY['items','global_partners:'||g],'inventory changed');
  PERFORM pg_temp.expect_block(j,jsonb_set(p,ARRAY['items','global_partners:'||g,'revision'],'"stale"'),'stale evidence');
  PERFORM pg_temp.expect_block(j,jsonb_set(p,ARRAY['items','global_partners:'||g,'action'],'"unknown"'),'unresolved');
  PERFORM pg_temp.expect_block(j,p,'Separate evidence');
  PERFORM pg_temp.expect_block(j,p||'{"external_review":false}'::jsonb,'review incomplete');
  PERFORM pg_temp.expect_block(j,jsonb_set(p,ARRAY['items','global_partners:'||g,'revision'],'"bad"'),'stale evidence');
  ASSERT EXISTS(SELECT FROM auth.users WHERE id=u);
  ASSERT EXISTS(SELECT FROM directory_review_requests WHERE id=version_id);

  FOREACH rec IN ARRAY ARRAY[to_jsonb('global_partners:'||g),to_jsonb('global_partners:'||old),
    to_jsonb('global_partners:'||seed),to_jsonb('program_credentials:'||cr),to_jsonb('center_staff_invites:'||extra)]
  LOOP
    p:=jsonb_set(p,ARRAY['items',rec#>>'{}','action'],'"erase"');
  END LOOP;
  p:=jsonb_set(p,ARRAY['items','global_partners:'||shared,'independent_source'],'"program-record"');
  p:=jsonb_set(p,ARRAY['items','partners:'||pcopy,'independent_source'],'"practice-note"');
  p:=jsonb_set(p,ARRAY['items','partners:'||mixed,'independent_source'],'"local-override"');
  PERFORM pg_temp.expect_block(j,p,'credential note cascade');
  p:=jsonb_set(p,ARRAY['items','program_credential_listing_notes:'||cr,'action'],'"erase"');
  p:=jsonb_set(p,ARRAY['items','global_partners:'||shared,'action'],'"clear"');
  p:=jsonb_set(p,ARRAY['items','global_partners:'||shared,'fields'],'["description"]');
  p:=jsonb_set(p,ARRAY['items','partners:'||pcopy,'action'],'"clear"');
  p:=jsonb_set(p,ARRAY['items','partners:'||pcopy,'fields'],'["name","email"]');
  p:=jsonb_set(p,ARRAY['items','partners:'||mixed,'action'],'"clear"');
  p:=jsonb_set(p,ARRAY['items','partners:'||mixed,'fields'],'["note"]');
  PERFORM pg_temp.expect_block(j,jsonb_set(p,ARRAY['items','global_partners:'||shared,'action'],'"erase"'),'Another practice');
  PERFORM pg_temp.expect_block(j,jsonb_set(p,ARRAY['items','partners:'||mixed,'fields'],'["owner_id"]'),'Unsupported field');
  PERFORM pg_temp.expect_block(j,p,'residual contact');
  ASSERT EXISTS(SELECT FROM global_partners WHERE id=g AND name='Contributed');
  p:=jsonb_set(p,ARRAY['items','partners:'||detached,'action'],'"clear"');
  p:=jsonb_set(p,ARRAY['items','partners:'||detached,'fields'],'["email"]');
  PERFORM rf_erasure.finish(j,p);
  ASSERT NOT EXISTS(SELECT FROM auth.users WHERE id=u);
  ASSERT NOT EXISTS(SELECT FROM orgs WHERE id=home);
  ASSERT EXISTS(SELECT FROM rf_erasure.requests WHERE id=j AND status='verifying' AND subject IS NULL);
  ASSERT NOT EXISTS(SELECT FROM program_credential_listing_notes WHERE credential_id=cr);
  ASSERT NOT EXISTS(SELECT FROM directory_review_requests WHERE requested_by=u OR id=version_id OR global_partner_id=old);
  ASSERT EXISTS(SELECT FROM directory_review_requests WHERE requested_by=boss AND org_id IS NULL
      AND proposed->>'name'='Other source');
  ASSERT NOT EXISTS(SELECT FROM center_claim_requests WHERE id=claim);
  ASSERT NOT EXISTS(SELECT FROM listing_bed_updates WHERE global_partner_id=g);
  ASSERT (SELECT count(*) FROM global_partners WHERE id IN(g,old,seed) AND status='archived'
    AND name='Removed' AND email='' AND description='' AND admissions_contact_name='' AND coaching_note=''
    AND npi IS NULL AND phone_digits='' AND website_domain='' AND beds_updated_by IS NULL AND created_by IS NULL)=3;
  ASSERT EXISTS(SELECT FROM global_partners WHERE id=shared AND status='active' AND name='Other program' AND description='');
  ASSERT EXISTS(SELECT FROM global_partners x WHERE id=independent AND to_jsonb(x)=original);
  ASSERT EXISTS(SELECT FROM partners WHERE id=pcopy AND email='' AND name='Removed' AND note='Keep local note' AND global_partner_id IS NULL);
  ASSERT EXISTS(SELECT FROM partners WHERE id=detached AND email='' AND note='Separate edit');
  ASSERT EXISTS(SELECT FROM partners WHERE id=mixed AND note='' AND name='Independent override' AND global_partner_id=shared);
  ASSERT EXISTS(SELECT FROM center_staff_invites WHERE label='Other');
  ASSERT EXISTS(SELECT FROM case_team_posts WHERE body='Shared case record' AND author_name='Former member' AND author_org_name='Former practice');
  ASSERT EXISTS(SELECT FROM storage.objects WHERE name=team||'/other.png');
  BEGIN PERFORM rf_erasure.finish(j,p); RAISE EXCEPTION 'replayed job';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Scope or review incomplete' THEN RAISE; END IF; END;
END $test$;
ROLLBACK;
