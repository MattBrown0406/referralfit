BEGIN;
SELECT no_plan();
INSERT INTO auth.users(id,email,email_confirmed_at) VALUES
 ('a1000000-0000-4000-8000-000000000001','coord@example.test',now()),
 ('a1000000-0000-4000-8000-000000000002','other@example.test',now());
SELECT set_config('request.jwt.claim.sub','a1000000-0000-4000-8000-000000000001',true);
SELECT set_config('test.org',public.current_org_id()::text,true);
SET LOCAL ROLE authenticated;
INSERT INTO public.cases(id,title,status) VALUES ('a1000000-0000-4000-8000-000000000003','Example','consult');
INSERT INTO public.partners(id,name,organization,types) VALUES ('a1000000-0000-4000-8000-000000000004','Test','Center',ARRAY['Inpatient']);
INSERT INTO public.referrals(id,partner_id,case_id,direction) VALUES
 ('a1000000-0000-4000-8000-000000000005','a1000000-0000-4000-8000-000000000004','a1000000-0000-4000-8000-000000000003','outbound');
UPDATE public.cases SET status='engaged' WHERE id='a1000000-0000-4000-8000-000000000003';
SELECT is((SELECT count(*) FROM public.practice_readiness(current_date)),3::bigint,'release, agreement, admission');
SELECT public.review_readiness(public.current_org_id(),auth.uid(),'a1000000-0000-4000-8000-000000000003','agreement',current_date,auth.uid(),current_date,current_date+7,'Review in a week',0);
SELECT is((SELECT review_until FROM public.practice_readiness(current_date) WHERE issue='agreement'),current_date+7,'review returns on date');
SELECT throws_ok($$SELECT public.review_readiness(public.current_org_id(),auth.uid(),'a1000000-0000-4000-8000-000000000003','agreement',current_date,auth.uid(),current_date,null,'',0)$$,'P0001','Refresh case readiness','stale update rejected');
SELECT throws_ok($$SELECT public.review_readiness(public.current_org_id(),auth.uid(),'a1000000-0000-4000-8000-000000000003','agreement',current_date,'a1000000-0000-4000-8000-000000000002',current_date,null,'',1)$$,'P0001','Check the member, review dates and resolution','assignment stays in practice');
SELECT public.approve_case_draft(public.current_org_id(),auth.uid(),'a1000000-0000-4000-8000-000000000003','a1000000-0000-4000-8000-000000000006','Case note','Approved');
SELECT public.approve_case_draft(public.current_org_id(),auth.uid(),'a1000000-0000-4000-8000-000000000003','a1000000-0000-4000-8000-000000000006','Case note','Approved');
SELECT is((SELECT count(*) FROM public.case_events WHERE body LIKE '%Approved'),1::bigint,'idempotent approval');
SELECT public.save_practice_item(public.current_org_id(),auth.uid(),jsonb_build_object('id','a1000000-0000-4000-8000-000000000007','kind','conference','title','Conference','day',current_date-1,'details',jsonb_build_object('end',current_date::text)));
SELECT public.save_practice_item(public.current_org_id(),auth.uid(),jsonb_build_object('id',gen_random_uuid(),'parent_id','a1000000-0000-4000-8000-000000000007','partner_id','a1000000-0000-4000-8000-000000000004','kind','agenda','title','Meeting','day',current_date-1,'done',true,'details',jsonb_build_object('type','Meeting')));
SELECT is(public.conference_results('a1000000-0000-4000-8000-000000000007',6,current_date)->>'cases','0','outbound not counted as a lead');
INSERT INTO public.referrals(partner_id,case_id,direction)
 SELECT 'a1000000-0000-4000-8000-000000000004','a1000000-0000-4000-8000-000000000003','inbound' FROM generate_series(1,2);
SELECT is(public.conference_results('a1000000-0000-4000-8000-000000000007',6,current_date),'{"cases":1,"consults":1,"engagements":1}'::jsonb,'case counted once');
SELECT ok(NOT has_function_privilege('authenticated','public.kipu_access(uuid,uuid,uuid,uuid,jsonb,text)','EXECUTE'),'no direct episode reads');
SELECT ok(NOT has_table_privilege('authenticated','public.kipu_links','SELECT'),'bindings not exposed');
RESET ROLE;
INSERT INTO public.kipu_links(referral_id,practice_id,case_id,partner_id,location_id,episode_id,master_id,approved_through)
 SELECT id,org_id,case_id,partner_id,1,2,gen_random_uuid(),current_date+30 FROM public.referrals WHERE id='a1000000-0000-4000-8000-000000000005';
CREATE FUNCTION pg_temp.gate(expected jsonb DEFAULT NULL,note text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$
 SELECT public.kipu_access(auth.uid(),current_setting('test.org')::uuid,'a1000000-0000-4000-8000-000000000003','a1000000-0000-4000-8000-000000000005',expected,note)
$$;
SELECT is(pg_temp.gate(),null::jsonb,'no release denies');
SET LOCAL ROLE authenticated;
SELECT public.save_case_release(jsonb_build_object('id','a1000000-0000-4000-8000-000000000008','case_id','a1000000-0000-4000-8000-000000000003','signer_name','Test','signer_relationship','self','client_signed',true,'recipient_kind','partner','recipient_partner_id','a1000000-0000-4000-8000-000000000004','share_attendance',true,'share_discharge',true,'share_treatment_plan',true,'purpose','Coordination','signed_on',current_date,'expires_on',current_date+10,'signed_how','paper'));
SELECT is((SELECT count(*) FROM public.practice_readiness(current_date) WHERE issue LIKE 'expiry:%'),1::bigint,'expiring release flagged');
RESET ROLE;
SELECT set_config('test.preview',pg_temp.gate()::text,true);
SELECT is(pg_temp.gate()->>'assessment','false','only authorized data');
SELECT is(pg_temp.gate('{"wrong":true}','Changed'),null::jsonb,'link mismatch blocks import');
SELECT pg_temp.gate(current_setting('test.preview')::jsonb,'Program update');
SELECT pg_temp.gate(current_setting('test.preview')::jsonb,'Program update');
SELECT is((SELECT count(*) FROM public.case_events WHERE body LIKE '%Program update'),1::bigint,'repeat import creates one note');
SELECT set_config('request.jwt.claim.sub','a1000000-0000-4000-8000-000000000002',true);
SELECT is(pg_temp.gate(),null::jsonb,'other organization denied');
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*) FROM public.practice_readiness(current_date)),0::bigint,'private readiness');
SELECT is(public.conference_results('a1000000-0000-4000-8000-000000000007',6,current_date)->>'cases','0','other practice cannot see results');
SELECT throws_ok($$SELECT public.approve_case_draft(public.current_org_id(),auth.uid(),'a1000000-0000-4000-8000-000000000003',gen_random_uuid(),'Case note','Do not save')$$,'P0001','Check the case and draft','cross-practice documentation denied');
SELECT set_config('request.jwt.claim.sub','a1000000-0000-4000-8000-000000000001',true);
SELECT public.revoke_case_release('a1000000-0000-4000-8000-000000000008','Revoked');
RESET ROLE;
SELECT is(pg_temp.gate(current_setting('test.preview')::jsonb,'Unapproved'),null::jsonb,'revocation between preview and save blocks import');
-- A program authorization must never move from a solo practice to a group practice.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','a1000000-0000-4000-8000-000000000002',true);
SELECT set_config('test.invite',code,true) FROM public.create_org_invite();
SELECT set_config('request.jwt.claim.sub','a1000000-0000-4000-8000-000000000001',true);
SELECT public.accept_org_invite(current_setting('test.invite'));
RESET ROLE;
SELECT is((SELECT count(*) FROM public.kipu_links WHERE referral_id='a1000000-0000-4000-8000-000000000005'),0::bigint,'program link removed at practice transfer');
SELECT * FROM finish();
ROLLBACK;
