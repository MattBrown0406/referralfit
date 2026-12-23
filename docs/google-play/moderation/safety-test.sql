BEGIN;
SET LOCAL plpgsql.check_asserts=on;
DO $test$
DECLARE me uuid:=gen_random_uuid(); another uuid:=gen_random_uuid(); author uuid:=gen_random_uuid();
  team uuid; cid uuid:=gen_random_uuid(); pid uuid:=gen_random_uuid(); other uuid:=gen_random_uuid();
  listing uuid:=gen_random_uuid(); sid uuid:=gen_random_uuid(); receipt uuid; i integer;
BEGIN
  INSERT INTO auth.users(id,email) VALUES(me,'me@example.test'),(another,'other@example.test'),(author,'writer@example.test');
  INSERT INTO auth.sessions(id,user_id) VALUES(sid,me);
  SELECT org_id INTO STRICT team FROM org_members WHERE user_id=me;
  INSERT INTO cases(id,owner_id,title,status) VALUES(cid,me,'Example','inquiry');
  INSERT INTO case_team_posts(id,case_id,org_id,from_home,author_org_id,author_org_name,author_id,author_name,scope,body)
    VALUES(pid,cid,team,false,team,'Practice',author,'Writer','other','One'),
          (other,cid,team,false,team,'Practice',author,'Writer','other','Two');
  INSERT INTO case_team_posts(id,case_id,org_id,from_home,author_org_id,author_org_name,author_id,author_name,scope,body)
    VALUES(cid,cid,team,false,team,'Practice',NULL,'Former member','other','Unlinked');
  INSERT INTO global_partners(id,name,status,created_by) VALUES(listing,'Demo','active',author);
  PERFORM set_config('request.jwt.claim.sub',me::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',me,'session_id',sid,'exp',extract(epoch FROM now())+600)::text,true);
  ASSERT NOT has_schema_privilege('authenticated','rf_safety','USAGE');
  ASSERT NOT has_schema_privilege('service_role','rf_safety','USAGE');
  ASSERT NOT has_function_privilege('anon','public.content_safety_flags(text,uuid[],uuid)','EXECUTE');
  ASSERT NOT has_function_privilege('service_role','public.content_safety_action(uuid,text,uuid,uuid,text,text,text)','EXECUTE');
  SET LOCAL ROLE authenticated;
  ASSERT (SELECT count(*) FROM public.content_safety_flags('post',ARRAY[pid,other],cid) WHERE blockable AND NOT blocked)=2;
  ASSERT NOT (SELECT blockable FROM public.content_safety_flags('post',ARRAY[cid],cid));
  PERFORM public.content_safety_action(me,'post',cid,cid,'block',NULL,NULL);
  ASSERT (SELECT blocked FROM public.content_safety_flags('post',ARRAY[cid],cid));
  ASSERT (SELECT body='Team post hidden' FROM public.list_case_team_posts(cid) WHERE id=cid);
  PERFORM public.content_safety_action(me,'post',cid,cid,'unblock',NULL,NULL);
  ASSERT (SELECT body='Unlinked' FROM public.list_case_team_posts(cid) WHERE id=cid);
  FOR i IN 1..6 LOOP
    BEGIN
      CASE i
        WHEN 1 THEN PERFORM public.content_safety_action(another,'post',pid,cid,'report','user',NULL);
        WHEN 2 THEN PERFORM public.content_safety_action(me,'post',pid,gen_random_uuid(),'block',NULL,NULL);
        WHEN 3 THEN PERFORM public.content_safety_action(me,'listing',pid,NULL,'block',NULL,NULL);
        WHEN 4 THEN PERFORM public.content_safety_action(me,'ai',pid,NULL,'report','danger','draft');
        WHEN 5 THEN PERFORM public.content_safety_action(me,'ai',NULL,NULL,'report','free text','assessment');
        WHEN 6 THEN PERFORM public.content_safety_action(me,'post',pid,cid,'block','user',NULL);
      END CASE;
      ASSERT false,'Invalid action accepted';
    EXCEPTION WHEN raise_exception OR check_violation THEN NULL; END;
  END LOOP;
  receipt:=(public.content_safety_action(me,'post',pid,cid,'report','user',NULL)->>'ticket')::uuid;
  ASSERT receipt IS NOT NULL AND receipt=(public.content_safety_action(me,'post',pid,cid,'report','user',NULL)->>'ticket')::uuid;
  PERFORM public.content_safety_action(me,'post',pid,cid,'block',NULL,NULL);
  ASSERT (SELECT count(*) FROM public.content_safety_flags('post',ARRAY[pid,other],cid) WHERE blocked)=2;
  ASSERT (SELECT count(*) FROM public.list_case_team_posts(cid) WHERE body='Team post hidden' AND author_name='Blocked user')=2;
  RESET ROLE;
  INSERT INTO public.notification_preferences(user_id,push_enabled,case_team_post) VALUES(me,true,true)
    ON CONFLICT(user_id) DO UPDATE SET push_enabled=true,case_team_post=true;
  INSERT INTO public.push_tokens(user_id,expo_push_token,platform) VALUES(me,'ExpoPushToken[fixtureOnly000]','ios');
  PERFORM public.case_team_notify(cid,author,team,false,'other');
  ASSERT NOT EXISTS(SELECT FROM public.notification_outbox WHERE user_id=me AND kind='case_team_post');
  SET LOCAL ROLE authenticated;
  PERFORM public.content_safety_action(me,'post',other,cid,'unblock',NULL,NULL);
  ASSERT NOT EXISTS(SELECT FROM public.content_safety_flags('post',ARRAY[pid,other],cid) WHERE blocked);
  ASSERT (SELECT count(*) FROM public.list_case_team_posts(cid) WHERE body IN ('One','Two'))=2;
  RESET ROLE;
  PERFORM public.case_team_notify(cid,author,team,false,'other');
  ASSERT EXISTS(SELECT FROM public.notification_outbox WHERE user_id=me AND kind='case_team_post');
  SET LOCAL ROLE authenticated;
  PERFORM public.content_safety_action(me,'listing',listing,NULL,'report','privacy',NULL);
  PERFORM public.content_safety_action(me,'listing',listing,NULL,'block',NULL,NULL);
  ASSERT (SELECT blocked FROM public.content_safety_flags('listing',ARRAY[listing],NULL));
  PERFORM public.content_safety_action(me,'ai',NULL,NULL,'report','danger','assessment');
  RESET ROLE;
  SET LOCAL ROLE rf_content_reviewer;
  ASSERT (SELECT count(*) FROM rf_safety.inbox)=3;
  ASSERT NOT has_table_privilege('rf_safety.reports','SELECT');
  PERFORM rf_safety.resolve(receipt,'restricted');
  BEGIN PERFORM rf_safety.resolve(receipt,'corrected'); ASSERT false; EXCEPTION WHEN raise_exception THEN NULL; END;
  ASSERT (SELECT count(*) FROM rf_safety.inbox)=2;
  ASSERT rf_safety.prune_closed()=0;
  RESET ROLE;
  UPDATE rf_safety.reports SET reviewed=now()-interval '31 days' WHERE ticket=receipt;
  SET LOCAL ROLE rf_content_reviewer;
  ASSERT rf_safety.prune_closed()=1;
  ASSERT (SELECT count(*) FROM rf_safety.inbox)=2;
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub','',true);
  UPDATE global_partners SET status='archived' WHERE id=listing;
  ASSERT (SELECT status='archived' FROM global_partners WHERE id=listing); PERFORM set_config('request.jwt.claim.sub',me::text,true);
  ASSERT NOT EXISTS(SELECT FROM public.content_safety_flags('listing',ARRAY[listing],NULL));
  INSERT INTO auth.sessions(id,user_id) VALUES(gen_random_uuid(),another);
  PERFORM set_config('request.jwt.claim.sub',another::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',another,'session_id',(SELECT id FROM auth.sessions WHERE user_id=another),'exp',extract(epoch FROM now())+600)::text,true);
  ASSERT NOT EXISTS(SELECT FROM public.content_safety_flags('post',ARRAY[pid],cid));
  BEGIN PERFORM public.content_safety_action(another,'post',pid,cid,'report','content',NULL); ASSERT false; EXCEPTION WHEN raise_exception THEN NULL; END;
  DELETE FROM auth.sessions WHERE user_id=another;
  BEGIN PERFORM public.content_safety_action(another,'ai',NULL,NULL,'report','danger','draft'); ASSERT false; EXCEPTION WHEN raise_exception THEN NULL; END;
END $test$;
ROLLBACK;
