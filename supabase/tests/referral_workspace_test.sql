BEGIN;
SELECT plan(21);
INSERT INTO auth.users(id,email) VALUES ('a8100000-0000-0000-0000-0000000000f8','ref-work@example.test');
SELECT set_config('request.jwt.claim.sub','a8100000-0000-0000-0000-0000000000f8',true);
SET LOCAL ROLE authenticated;
INSERT INTO public.partners(id,name,organization,types,email) VALUES ('f8100000-0000-0000-0000-0000000000f8','Intake','Test Program',ARRAY['Inpatient'],'intake@example.test');
INSERT INTO public.cases(id,title) VALUES ('f8500000-0000-0000-0000-0000000000f8','Test family');
INSERT INTO public.referrals(id,partner_id,case_id,direction) VALUES ('f8a10000-0000-0000-0000-0000000000f8','f8100000-0000-0000-0000-0000000000f8','f8500000-0000-0000-0000-0000000000f8','inbound');
CREATE FUNCTION pg_temp.desk() RETURNS jsonb LANGUAGE sql AS $$
 SELECT public.referral_workspace(public.current_org_id(),date_trunc('quarter',now())::date)
$$;
CREATE FUNCTION pg_temp.act(action text) RETURNS void LANGUAGE sql AS $$
 SELECT public.partner_update_action(public.current_org_id(),'f8a10000-0000-0000-0000-0000000000f8','f8500000-0000-0000-0000-0000000000f8','f8100000-0000-0000-0000-0000000000f8','received','e7a10000-0000-0000-0000-0000000000e7','intake@example.test',action,(pg_temp.desk()#>>'{updates,0,version}')::timestamptz)
$$;
SELECT is(pg_temp.desk()#>>'{updates,0,milestone}','received','the open referral appears');
SELECT throws_ok($$SELECT pg_temp.act('review')$$,'P0001','Check recipient and release','no release');
SELECT throws_ok($$SELECT public.referral_workspace(gen_random_uuid(),current_date)$$,'P0001','Check workspace and quarter','other workspace');
SELECT public.save_partner_work(public.current_org_id(),'f8100000-0000-0000-0000-0000000000f8','preference','email','Weekdays');
SELECT is(pg_temp.desk()#>>'{preferences,f8100000-0000-0000-0000-0000000000f8,channel}','email','preference saved');
SELECT public.save_partner_work(public.current_org_id(),'f8100000-0000-0000-0000-0000000000f8','review','Discuss admissions','',date_trunc('quarter',now())::date,current_date+1);
SELECT is((SELECT count(*)::int FROM public.follow_ups WHERE kind='partner_promise' AND assigned_to=auth.uid()),1,'one owned promise');
SELECT is(pg_temp.desk()#>>'{reviews,f8100000-0000-0000-0000-0000000000f8,action}','Discuss admissions','quarter action');
SELECT public.save_case_release(jsonb_build_object('id','e7a10000-0000-0000-0000-0000000000e7','case_id','f8500000-0000-0000-0000-0000000000f8','client_signed',true,
 'signer_name','Test family','signer_relationship','self','recipient_kind','partner','recipient_partner_id','f8100000-0000-0000-0000-0000000000f8',
 'share_progress',true,'purpose','Coordinate updates','signed_on',current_date,'expires_on',current_date+60,'signed_how','paper'));
SELECT lives_ok($$SELECT pg_temp.act('review')$$,'authorized draft');
SELECT throws_ok($$SELECT pg_temp.act('review')$$,'P0001','Already handled or in review','double open blocked');
SELECT pg_temp.act('cancel');
SELECT is((SELECT count(*)::int FROM public.touches),0,'dismissed composer is not a contact');
UPDATE public.partners SET email='elsewhere@example.test';
SELECT throws_ok($$SELECT pg_temp.act('review')$$,'P0001','Check recipient and release','address changed');
UPDATE public.partners SET email='intake@example.test';
SELECT pg_temp.act('review');
UPDATE public.cases SET status='placed';
SELECT is(jsonb_array_length(pg_temp.desk()->'updates'),2,'new milestone and outstanding receipt coexist');
SELECT ok(EXISTS(SELECT FROM jsonb_array_elements(pg_temp.desk()->'updates') AS item
 WHERE item->>'milestone'='received' AND item->>'state'='review' AND item->>'mine'='true'
 AND item->>'release_id' IS NULL AND item->>'email'=''),'old review only allows receipt confirmation');
SELECT pg_temp.act('sent');
SELECT is(jsonb_array_length(pg_temp.desk()->'updates'),1,'settled old draft leaves the queue');
UPDATE public.cases SET status='inquiry';
SELECT pg_temp.act('sent');
SELECT is((SELECT count(*)::int FROM public.touches),1,'repeat receipt does not double count');
SELECT is(pg_temp.desk()#>>'{updates,0,state}','sent','review settled');
UPDATE public.cases SET status='placed';
SELECT is(pg_temp.desk()#>>'{updates,0,milestone}','admitted','next milestone');
SELECT is(pg_temp.desk()#>>'{updates,0,release_id}',NULL,'progress alone does not authorize attendance');
UPDATE public.cases SET status='inquiry';
SELECT public.revoke_case_release('e7a10000-0000-0000-0000-0000000000e7','Withdrawn');
SELECT is(pg_temp.desk()#>>'{updates,0,release_id}',NULL,'revoked release hidden immediately');
SELECT throws_ok($$SELECT pg_temp.act('review')$$,'P0001','Check recipient and release','revoked release blocks compose');
SELECT ok(NOT has_function_privilege('anon','public.referral_workspace(uuid,date)','EXECUTE'),'no anonymous workspace access');
SELECT ok(NOT has_function_privilege('authenticated','public.partner_update_candidates(uuid,uuid)','EXECUTE'),'internal selector unavailable directly');
SELECT * FROM finish();
ROLLBACK;
