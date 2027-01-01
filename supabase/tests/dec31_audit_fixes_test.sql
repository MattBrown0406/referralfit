-- The December 31 audit fixes: a practice joining another keeps its
-- intervention history, release edits from an earlier app version keep program
-- access, evening admissions count, and a repeated benefits request is refused
-- or reopened with a readable message.
BEGIN;
SELECT plan(18);
INSERT INTO auth.users (id,email) VALUES
 ('dec31000-0000-0000-0000-000000000001','solo31@example.test'),
 ('dec31000-0000-0000-0000-000000000002','host31@example.test'),
 ('dec31000-0000-0000-0000-000000000003','director31@example.test'),
 ('dec31000-0000-0000-0000-000000000004','admissions31@example.test');
SELECT set_config('test.solo',(SELECT org_id::text FROM public.org_members WHERE user_id='dec31000-0000-0000-0000-000000000001'),true);
SELECT set_config('test.host',(SELECT org_id::text FROM public.org_members WHERE user_id='dec31000-0000-0000-0000-000000000002'),true);
UPDATE public.orgs SET name='Solo practice' WHERE id=current_setting('test.solo')::uuid;
INSERT INTO public.global_partners (id,name,organization,types,city,state,status,verified_at) VALUES
 ('dec32000-0000-0000-0000-000000000001','Admissions','Example House',ARRAY['Inpatient'],'Bend','OR','active',now());
INSERT INTO public.center_members (user_id,global_partner_id,role,joined_via) VALUES
 ('dec31000-0000-0000-0000-000000000003','dec32000-0000-0000-0000-000000000001','director','claim');
INSERT INTO public.center_members (user_id,global_partner_id,role,joined_via) VALUES
 ('dec31000-0000-0000-0000-000000000004','dec32000-0000-0000-0000-000000000001','admissions','invite');
SELECT set_config('request.jwt.claim.sub','dec31000-0000-0000-0000-000000000002',true);
INSERT INTO public.partners(id,owner_id,name,organization,global_partner_id,types,regions) VALUES
 ('dec33000-0000-0000-0000-000000000002','dec31000-0000-0000-0000-000000000002','Admissions','Example House','dec32000-0000-0000-0000-000000000001',ARRAY['Inpatient'],ARRAY['OR']);
SELECT set_config('request.jwt.claim.sub','dec31000-0000-0000-0000-000000000001',true);
INSERT INTO public.partners(id,owner_id,name,organization,global_partner_id,types,regions) VALUES
 ('dec33000-0000-0000-0000-000000000001','dec31000-0000-0000-0000-000000000001','Admissions','Example House','dec32000-0000-0000-0000-000000000001',ARRAY['Inpatient'],ARRAY['OR']);
INSERT INTO public.partners(id,owner_id,name,organization,types,regions) VALUES
 ('dec33000-0000-0000-0000-000000000003','dec31000-0000-0000-0000-000000000001','Admissions','Other House',ARRAY['Inpatient'],ARRAY['OR']);
INSERT INTO public.cases(id,owner_id,title,status) VALUES
 ('dec34000-0000-0000-0000-000000000001','dec31000-0000-0000-0000-000000000001','Test family','engaged');
INSERT INTO public.referrals(id,owner_id,partner_id,case_id,direction,referred_on,client_label) VALUES
 ('dec35000-0000-0000-0000-000000000001','dec31000-0000-0000-0000-000000000001','dec33000-0000-0000-0000-000000000001','dec34000-0000-0000-0000-000000000001','outbound',current_date,'x');
INSERT INTO public.family_assessments(id,case_id,created_by,status,submitted_at,consent_at,answers,
 program_permission,program_permission_org,program_permission_practice)
 SELECT 'dec36000-0000-0000-0000-000000000001','dec34000-0000-0000-0000-000000000001',
 'dec31000-0000-0000-0000-000000000001','submitted',now(),now(),'{"fullName":"Example Client","dateOfBirth":"1992-02-29"}',
 true,current_setting('test.solo')::uuid,'Solo practice';

CREATE FUNCTION pg_temp.release(extra jsonb) RETURNS uuid LANGUAGE sql AS $$
 SELECT public.save_case_release(jsonb_build_object(
 'id','dec37000-0000-0000-0000-000000000001','case_id','dec34000-0000-0000-0000-000000000001',
 'signer_name','Example Client','client_signed',true,'recipient_kind','listing',
 'recipient_listing_id','dec32000-0000-0000-0000-000000000001','share_assessment',true,
 'purpose','Evaluate placement','signed_how','paper','signed_on',current_date,'expires_on',current_date+30) || extra)
$$;
CREATE FUNCTION pg_temp.shared() RETURNS text LANGUAGE sql AS $$
 SELECT public.assessment_delivery('dec36000-0000-0000-0000-000000000001','list')#>>'{history,0,active}'
$$;
SET LOCAL ROLE authenticated;

-- Releases
SELECT lives_ok($$SELECT pg_temp.release('{"program_use":"clinical"}')$$,'a release that allows clinical review is saved');
SELECT lives_ok($$SELECT public.assessment_delivery('dec36000-0000-0000-0000-000000000001','send',
 'dec32000-0000-0000-0000-000000000001','dec37000-0000-0000-0000-000000000001','clinical',true,
 (x->>'release_updated')::timestamptz,x->>'program')
 FROM jsonb_array_elements(public.assessment_delivery('dec36000-0000-0000-0000-000000000001','list')->'programs') x$$,
 'the assessment is shared under it');
SELECT lives_ok($$SELECT pg_temp.release('{"note":"Filed"}')$$,'an earlier app version edits only the note');
SELECT is(pg_temp.shared(),'true','the program keeps its access');
SELECT lives_ok($$SELECT pg_temp.release('{"note":"Filed","share_assessment":false,"share_progress":true}')$$,
 'an earlier app version stops sharing the assessment');
SELECT is(pg_temp.shared(),'false','and program access ends');

-- Benefits requests
SELECT lives_ok($$SELECT public.request_vob('{"id":"dec38000-0000-0000-0000-000000000001","case_id":"dec34000-0000-0000-0000-000000000001","partner_id":"dec33000-0000-0000-0000-000000000003"}')$$,
 'the first request is saved');
SELECT lives_ok($$SELECT public.request_vob('{"id":"dec38000-0000-0000-0000-000000000001","case_id":"dec34000-0000-0000-0000-000000000001","partner_id":"dec33000-0000-0000-0000-000000000003"}')$$,
 'sending the same one again is harmless');
SELECT throws_ok($$SELECT public.request_vob('{"id":"dec38000-0000-0000-0000-000000000002","case_id":"dec34000-0000-0000-0000-000000000001","partner_id":"dec33000-0000-0000-0000-000000000003"}')$$,
 '22023','This program already has an open benefits request on this case. Refresh to see it.','an earlier app version is told it was already asked');
SELECT lives_ok($$SELECT public.update_vob_status('dec38000-0000-0000-0000-000000000001','{"status":"not_accepted"}',gen_random_uuid());
 SELECT public.request_vob('{"id":"dec38000-0000-0000-0000-000000000003","case_id":"dec34000-0000-0000-0000-000000000001","partner_id":"dec33000-0000-0000-0000-000000000003"}')$$,
 'it can be asked again after an answer');
SELECT throws_ok($$SELECT public.update_vob_status('dec38000-0000-0000-0000-000000000001','{"status":"pending"}',gen_random_uuid())$$,
 '22023','A newer request to this program is still open. Record the answer there.','reopening the old one explains why it cannot');

-- Intervention desk
SELECT is(public.intervention_desk('event','dec34000-0000-0000-0000-000000000001',
 jsonb_build_object('value','accepted','version',0,'today',current_date-1))->>'due',current_date::text,
 'the next contact is the day after the member''s own day');
RESET ROLE;
UPDATE rf_exchange.pathway SET at=(current_date::timestamp + interval '2 hours') AT TIME ZONE 'UTC' WHERE case_id='dec34000-0000-0000-0000-000000000001';
UPDATE public.referrals SET admitted=true,admitted_on=current_date-1 WHERE id='dec35000-0000-0000-0000-000000000001';
SET LOCAL ROLE authenticated;
SELECT is(public.intervention_desk('brief')#>>'{cases,0,admitted}',(current_date-1)::text,
 'an admission on the local day of an evening event counts');
SELECT lives_ok($$SELECT public.intervention_desk('verify',NULL,'{"key":"insurance","value":"conflict","partner":"dec33000-0000-0000-0000-000000000001"}')$$,
 'a program is marked as disputed');
SELECT set_config('request.jwt.claim.sub','dec31000-0000-0000-0000-000000000002',true);
SELECT public.create_org_invite();
RESET ROLE;
SELECT set_config('test.code',(SELECT code FROM public.org_invites WHERE org_id=current_setting('test.host')::uuid),true);
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','dec31000-0000-0000-0000-000000000001',true);
SELECT lives_ok($$SELECT public.accept_org_invite(current_setting('test.code'))$$,'the solo practice joins another');
SELECT set_config('request.jwt.claim.sub','dec31000-0000-0000-0000-000000000002',true);
SELECT is(jsonb_array_length(public.intervention_desk('read','dec34000-0000-0000-0000-000000000001')->'history'),1,
 'the joined practice reads the case''s intervention history');
SELECT isnt(public.intervention_desk('event','dec34000-0000-0000-0000-000000000001','{"value":"completed","version":1}'),NULL,
 'and can add to it');
SELECT is(public.intervention_desk('alerts')->'dec33000-0000-0000-0000-000000000002','["insurance"]'::jsonb,
 'the dispute follows the program to the kept copy');
SELECT * FROM finish();
ROLLBACK;
