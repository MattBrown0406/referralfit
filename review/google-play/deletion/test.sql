-- Run only with the isolated test harness. Purely fictional fixtures.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
DO $test$
DECLARE
  solo uuid := gen_random_uuid();
  boss uuid := gen_random_uuid();
  member_id uuid := gen_random_uuid();
  home uuid;
  team uuid;
  listing uuid;
  seed uuid;
  ordinary uuid;
  case1 uuid := gen_random_uuid();
  saved jsonb;
  omit text[] := ARRAY['updated_at','owner_org_id','created_by','reviewed_by','beds_updated_by','suggested_by_org_id'];
BEGIN
  ASSERT NOT has_function_privilege('anon','public.delete_own_account()','EXECUTE');
  ASSERT has_function_privilege('authenticated','public.delete_own_account()','EXECUTE');
  PERFORM set_config('request.jwt.claim.sub','',true);
  BEGIN
    PERFORM public.delete_own_account();
    RAISE EXCEPTION 'allowed unsigned caller';
  EXCEPTION WHEN SQLSTATE '28000' THEN NULL;
  END;
  INSERT INTO auth.users(id,email,email_confirmed_at) VALUES
    (solo,'solo@example.test',now()),(boss,'boss@example.test',now()),(member_id,'member@example.test',now());
  SELECT org_id INTO STRICT home FROM org_members WHERE user_id=solo;
  SELECT org_id INTO STRICT team FROM org_members WHERE user_id=boss;
  DELETE FROM orgs WHERE id=(SELECT org_id FROM org_members WHERE user_id=member_id);
  INSERT INTO org_members(org_id,user_id,role,display_name) VALUES(team,member_id,'member','Shared member');
  INSERT INTO org_entitlements(org_id,entitlement,active,rc_app_user_id) VALUES(team,'directory',true,member_id::text)
    ON CONFLICT (org_id,entitlement) DO UPDATE SET rc_app_user_id=excluded.rc_app_user_id,active=true;
  INSERT INTO cases(id,owner_id,title,status) VALUES(case1,boss,'Other practice','inquiry'),(gen_random_uuid(),solo,'Private','inquiry');
  INSERT INTO case_team_posts(id,case_id,org_id,from_home,author_org_id,author_org_name,author_id,author_name,scope,body)
    VALUES(gen_random_uuid(),case1,team,false,home,'Solo practice',solo,'Solo person','other','External post'),
          (gen_random_uuid(),case1,team,true,team,'Team',member_id,'Member name','other','Home post');
  BEGIN
    UPDATE case_team_posts SET author_name='new name' WHERE author_id=solo;
    RAISE EXCEPTION 'post protection failed';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  INSERT INTO partners(owner_id,name,types,phone) VALUES
    (member_id,'Shared partner',ARRAY['Detox'],'5550100'),(solo,'Private partner',ARRAY['Detox'],'5550101');
  INSERT INTO platform_admins(user_id) VALUES(solo);
  INSERT INTO partners(owner_id,name,types,phone) VALUES
    (solo,'Seed listing',ARRAY['Inpatient'],'5415550198'),(solo,'Normal edit',ARRAY['Inpatient'],'5415550197');
  SELECT global_partner_id INTO STRICT seed FROM partners WHERE name='Seed listing';
  SELECT global_partner_id INTO STRICT ordinary FROM partners WHERE name='Normal edit';
  DELETE FROM partners WHERE name='Normal edit';
  ASSERT (SELECT status='archived' FROM global_partners WHERE id=ordinary),'ordinary edits still retire orphan listings';
  INSERT INTO global_partners(name,organization,email,types,phone,status,verified_at,owner_org_id,suggested_by_org_id,created_by,reviewed_by,beds_male,beds_updated_by,beds_updated_at)
    VALUES('Program','Identifying overlap','solo@example.test',ARRAY['Inpatient'],'5415550188','active',now(),home,home,solo,solo,4,solo,now()) RETURNING id INTO listing;
  SELECT to_jsonb(g)-omit INTO saved FROM global_partners g WHERE id=listing;
  INSERT INTO listing_bed_updates(global_partner_id,beds_male,beds_female,updated_by) VALUES(listing,4,2,solo);
  INSERT INTO directory_review_requests(kind,global_partner_id,org_id,requested_by,proposed)
    VALUES('identity_edit',listing,home,solo,'{"name":"Contributed name"}');
  INSERT INTO center_staff_invites(global_partner_id,role,label,email,expires_at,token_hash)
    VALUES(listing,'marketing','Personal','Solo@example.test',now()+interval '1 day','a'),
          (listing,'marketing','Unrelated','boss@example.test',now()+interval '1 day','b');
  INSERT INTO center_members(global_partner_id,user_id,role,joined_via) VALUES(listing,solo,'director','claim'),(listing,boss,'marketing','invite');
  PERFORM set_config('request.jwt.claim.sub',solo::text,true);
  BEGIN
    PERFORM public.prepare_account_deletion();
    RAISE EXCEPTION 'allowed sole director with staff';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM set_config('request.jwt.claim.sub','',true);
  DELETE FROM center_members WHERE user_id=boss;
  PERFORM set_config('request.jwt.claim.sub',boss::text,true);
  BEGIN
    PERFORM public.delete_own_account();
    RAISE EXCEPTION 'allowed owner with members';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM set_config('request.jwt.claim.sub',member_id::text,true);
  PERFORM public.prepare_account_deletion();
  PERFORM public.delete_own_account();
  ASSERT NOT EXISTS(SELECT FROM auth.users WHERE id=member_id);
  ASSERT EXISTS(SELECT FROM partners WHERE name='Shared partner' AND owner_id IS NULL AND org_id=team);
  ASSERT EXISTS(SELECT FROM case_team_posts WHERE body='Home post' AND author_name='Member name' AND author_id IS NULL);
  ASSERT EXISTS(SELECT FROM org_entitlements WHERE org_id=team AND rc_app_user_id=member_id::text);
  PERFORM set_config('request.jwt.claim.sub',solo::text,true);
  PERFORM public.prepare_account_deletion();
  PERFORM public.delete_own_account();
  ASSERT NOT EXISTS(SELECT FROM auth.users WHERE id=solo);
  ASSERT NOT EXISTS(SELECT FROM orgs WHERE id=home);
  ASSERT NOT EXISTS(SELECT FROM partners WHERE org_id=home);
  ASSERT NOT EXISTS(SELECT FROM cases WHERE org_id=home);
  ASSERT EXISTS(SELECT FROM auth.users WHERE id=boss);
  ASSERT EXISTS(SELECT FROM cases WHERE id=case1);
  ASSERT EXISTS(SELECT FROM case_team_posts WHERE author_name='Solo person' AND author_org_name='Solo practice' AND author_id IS NULL AND author_org_id IS NULL);
  ASSERT EXISTS(SELECT FROM center_staff_invites WHERE token_hash='a' AND email='Solo@example.test');
  ASSERT EXISTS(SELECT FROM global_partners WHERE id=seed AND status='archived' AND suggested_by_org_id IS NULL AND created_by IS NULL),'review seed archival behavior';
  ASSERT EXISTS(SELECT FROM global_partners g WHERE id=listing AND to_jsonb(g)-omit=saved AND
    owner_org_id IS NULL AND suggested_by_org_id IS NULL AND created_by IS NULL AND reviewed_by IS NULL AND beds_updated_by IS NULL),'content or attribution mismatch';
  ASSERT EXISTS(SELECT FROM directory_review_requests WHERE global_partner_id=listing AND requested_by IS NULL AND org_id IS NULL AND proposed->>'name'='Contributed name');
  ASSERT EXISTS(SELECT FROM listing_bed_updates WHERE global_partner_id=listing AND beds_male=4 AND updated_by IS NULL);
  ASSERT EXISTS(SELECT FROM global_partners WHERE id=listing AND email='solo@example.test'),'embedded identity conflict must stay visible';
  ASSERT EXISTS(SELECT FROM center_staff_invites WHERE token_hash='b' AND email='boss@example.test' AND revoked_at IS NULL);
  BEGIN
    PERFORM public.delete_own_account();
    RAISE EXCEPTION 'repeated deletion allowed';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
END
$test$;
ROLLBACK;
