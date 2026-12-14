BEGIN;
SELECT no_plan();
INSERT INTO auth.users(id,email,email_confirmed_at) VALUES
 ('bd000000-0000-4000-8000-000000000001','planner@example.test',now()),
 ('bd000000-0000-4000-8000-000000000002','other@example.test',now()),
 ('bd000000-0000-4000-8000-000000000003','staff@example.test',now());
SELECT set_config('test.org',(SELECT org_id::text FROM public.org_members WHERE user_id='bd000000-0000-4000-8000-000000000001'),true);
UPDATE public.org_members SET org_id=current_setting('test.org')::uuid, role='member' WHERE user_id='bd000000-0000-4000-8000-000000000003';
SELECT set_config('request.jwt.claim.sub','bd000000-0000-4000-8000-000000000001',true);
SET LOCAL ROLE authenticated;
INSERT INTO public.cases(id,title) VALUES ('bd000000-0000-4000-8000-000000000011','Practice case');
INSERT INTO public.case_contacts(id,case_id,name,email) VALUES ('bd000000-0000-4000-8000-000000000012','bd000000-0000-4000-8000-000000000011','Test person','consent@example.test');
CREATE FUNCTION pg_temp.add_item(body jsonb) RETURNS uuid LANGUAGE sql AS $$
 SELECT public.save_practice_item(public.current_org_id(),auth.uid(),body)
$$;
SELECT set_config('test.event',public.conference_choice(public.current_org_id(),auth.uid(),
 '{"kind":"conference","title":"Winter Symposium","day":"2027-01-31","details":{"end":"2027-02-03","url":"https://addictionandmentalhealth.org/"}}',true)::text,true);
SELECT is((SELECT count(*) FROM public.conference_attendance),1::bigint,'personal selection');
SELECT is(public.conference_choice(public.current_org_id(),auth.uid(),jsonb_build_object('id',current_setting('test.event')),true),current_setting('test.event')::uuid,'idempotent attendance');
SELECT pg_temp.add_item(jsonb_build_object('id',gen_random_uuid(),'parent_id',current_setting('test.event'),'kind','agenda','day','2027-02-02','title','Speaker'));
SELECT throws_ok($$SELECT pg_temp.add_item(jsonb_build_object('id',gen_random_uuid(),'parent_id',current_setting('test.event'),'kind','agenda','day','2027-02-04','title','Outside'))$$,'P0001','Check dates and amounts','agenda during conference only');
SELECT public.conference_choice(public.current_org_id(),auth.uid(),jsonb_build_object('id',current_setting('test.event')),false);
SELECT is((SELECT count(*) FROM public.practice_items WHERE kind='agenda'),1::bigint,'removal preserves agenda');
SELECT is((SELECT count(*) FROM public.conference_attendance),0::bigint,'selection removed');
SELECT public.conference_choice(public.current_org_id(),auth.uid(),jsonb_build_object('id',current_setting('test.event')),true);
SELECT pg_temp.add_item('{"id":"bd000000-0000-4000-8000-000000000021","kind":"expense","day":"2027-01-31","title":"Parking","details":{"amount":"1750"}}');
SELECT is((SELECT count(*) FROM public.practice_items WHERE kind='expense'),1::bigint,'manager expense');
SELECT is((SELECT count(*) FROM public.practice_items WHERE kind='care'),0::bigint,'care starts disabled');
SELECT pg_temp.add_item('{"id":"bd000000-0000-4000-8000-000000000031","case_id":"bd000000-0000-4000-8000-000000000011","kind":"care","day":"2027-01-01","title":"Care","details":{"days":"7,30"}}');
SELECT pg_temp.add_item('{"id":"bd000000-0000-4000-8000-000000000032","parent_id":"bd000000-0000-4000-8000-000000000031","case_id":"bd000000-0000-4000-8000-000000000011","kind":"goal","day":"2027-01-31","title":"Family","details":{"track":"Family","target":"3"}}');
SELECT throws_ok($$SELECT pg_temp.add_item((SELECT to_jsonb(i)||'{"version":0}' FROM public.practice_items i WHERE kind='goal'))$$,'P0001','Refresh before saving','optimistic concurrency');
SELECT pg_temp.add_item((SELECT to_jsonb(i)||'{"done":true}' FROM public.practice_items i WHERE kind='care'));
SELECT throws_ok($$SELECT pg_temp.add_item((SELECT to_jsonb(i) FROM public.practice_items i WHERE kind='goal'))$$,'P0001','Refresh the plan','paused goals protected');
SELECT public.plan_visits(public.current_org_id(),auth.uid(),'bd000000-0000-4000-8000-000000000011',ARRAY[now()+interval '3 days'],'Coaching',60,30,5,true,NULL,'bd000000-0000-4000-8000-000000000012','consent@example.test');
SELECT throws_ok($$SELECT public.plan_visits(public.current_org_id(),auth.uid(),'bd000000-0000-4000-8000-000000000011',ARRAY[now()+interval '2 days',now()+interval '3 days'-interval '40 minutes'],'Intervention',20,0,0,false)$$,'P0001','Appointment or travel overlaps','travel included in conflict');
SELECT is((SELECT count(*) FROM public.practice_visits),1::bigint,'overlap rolls back whole series');
SELECT set_config('test.link',public.change_visit(public.current_org_id(),auth.uid(),(SELECT id FROM public.practice_visits),1,'Link'),true);
SELECT set_config('test.calendar',public.calendar_access(public.current_org_id(),auth.uid(),true),true);
SELECT is(public.visit_offer('bad token'),NULL::jsonb,'no metadata for unknown token');
SELECT ok(NOT has_table_privilege('authenticated','public.visit_access','SELECT'),'access codes private');
SELECT ok(NOT has_function_privilege('anon','public.claim_visit_mail()','EXECUTE'),'no public email queue');
RESET ROLE;
SELECT is((SELECT count(*) FROM public.claim_visit_mail()),0::bigint,'no mail on unaccepted offer');
SET LOCAL ROLE anon;
SELECT is((SELECT count(*) FROM jsonb_object_keys(public.visit_offer(current_setting('test.link')))),2::bigint,'only time and duration shown');
SELECT ok(public.visit_offer(current_setting('test.link'),true) IS NOT NULL,'book through link');
SELECT is(public.visit_offer(current_setting('test.link'),true),NULL::jsonb,'no replay');
RESET ROLE;
SELECT is((SELECT address FROM public.claim_visit_mail()),'consent@example.test','only authorized contact');
SELECT is((SELECT count(*) FROM public.claim_visit_mail()),0::bigint,'no duplicate mail');
SELECT public.visit_mail_sent((SELECT id FROM public.practice_visits LIMIT 1),false);
SELECT is((SELECT count(*) FROM public.calendar_slots(current_setting('test.calendar'))),1::bigint,'calendar sync');
SET LOCAL ROLE authenticated;
SELECT public.calendar_access(public.current_org_id(),auth.uid(),false);
RESET ROLE;
SELECT is((SELECT count(*) FROM public.calendar_slots(current_setting('test.calendar'))),0::bigint,'calendar revoked');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','bd000000-0000-4000-8000-000000000003',true);
SELECT is((SELECT count(*) FROM public.conference_attendance),0::bigint,'teammate shortlist private');
SELECT is((SELECT count(*) FROM public.practice_items WHERE kind='agenda'),1::bigint,'practice shares discussion plans');
SELECT throws_ok($$SELECT public.conference_choice(public.current_org_id(),'bd000000-0000-4000-8000-000000000001',jsonb_build_object('id',current_setting('test.event')),false)$$,'P0001','Workspace changed','cannot impersonate another member');
SELECT is((SELECT count(*) FROM public.practice_items WHERE kind='expense'),0::bigint,'no staff access to expenses');
SELECT throws_ok($$SELECT pg_temp.add_item(jsonb_build_object('id',gen_random_uuid(),'kind','expense','day','2027-01-01','title','Other'))$$,'P0001','Manager only','cannot write as staff');
SELECT set_config('request.jwt.claim.sub','bd000000-0000-4000-8000-000000000002',true);
SELECT is((SELECT count(*) FROM public.practice_items),0::bigint,'no other practice records');
SELECT is((SELECT count(*) FROM public.practice_visits),0::bigint,'other practice visits hidden');
SELECT throws_ok($$SELECT public.conference_choice(public.current_org_id(),auth.uid(),jsonb_build_object('id',current_setting('test.event')),true)$$,'P0001','Select a current conference','foreign conference blocked');
SELECT set_config('request.jwt.claim.sub','bd000000-0000-4000-8000-000000000001',true);
INSERT INTO public.case_engagements(id,case_id,kind,goal,purchased)
VALUES('bd000000-0000-4000-8000-000000000051','bd000000-0000-4000-8000-000000000011','Coaching','Track sessions',1);
SELECT public.plan_visits(public.current_org_id(),auth.uid(),'bd000000-0000-4000-8000-000000000011',
 ARRAY[now()+interval '8 days'],'Coaching',60,0,0,true,'bd000000-0000-4000-8000-000000000051');
SELECT throws_ok($$UPDATE public.case_engagements SET finished=true WHERE id='bd000000-0000-4000-8000-000000000051'$$,
 'P0001','This package has booked sessions. Complete or cancel those appointments first.','reserved sessions protected');
RESET ROLE;
UPDATE public.practice_visits SET starts=now()-interval '5 min' WHERE engagement_id='bd000000-0000-4000-8000-000000000051';
SET LOCAL ROLE authenticated;
SELECT lives_ok($$SELECT public.plan_visits(public.current_org_id(),auth.uid(),'bd000000-0000-4000-8000-000000000011',
 ARRAY[now()+interval '15 minutes'],'Coaching',60,0,0,false,'bd000000-0000-4000-8000-000000000051')$$,'expired offers release the time and session');
RESET ROLE;
UPDATE public.practice_visits SET starts=now()-interval '1 hour' WHERE engagement_id='bd000000-0000-4000-8000-000000000051' AND state='Scheduled';
SET LOCAL ROLE authenticated;
SELECT public.change_visit(public.current_org_id(),auth.uid(),id,version,'Completed') FROM public.practice_visits
 WHERE engagement_id='bd000000-0000-4000-8000-000000000051' AND state='Scheduled';
SELECT is((SELECT used FROM public.case_engagements WHERE id='bd000000-0000-4000-8000-000000000051'),1,'completion consumes just one session');
SELECT * FROM finish();
ROLLBACK;
