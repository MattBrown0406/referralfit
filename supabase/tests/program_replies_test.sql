-- Exercise the real practice, listing, enrollment and admissions checks together.
BEGIN;
SELECT plan(13);
INSERT INTO auth.users (id,email) VALUES
 ('aca10000-0000-0000-0000-000000000001','referrer@example.test'),
 ('aca10000-0000-0000-0000-000000000002','director@example.test'),
 ('aca10000-0000-0000-0000-000000000003','admissions@example.test'),
 ('aca10000-0000-0000-0000-000000000004','marketing@example.test'),
 ('aca10000-0000-0000-0000-000000000005','other-director@example.test');
SELECT set_config('test.practice',org_id::text,true) FROM public.org_members
 WHERE user_id='aca10000-0000-0000-0000-000000000001';
UPDATE public.orgs SET name='Example practice' WHERE id=current_setting('test.practice')::uuid;
INSERT INTO public.global_partners (id,name,organization,types,city,state,status,verified_at) VALUES
 ('aca20000-0000-0000-0000-000000000001','Admissions','Example House',ARRAY['Inpatient'],'Bend','OR','active',now()),
 ('aca20000-0000-0000-0000-000000000002','Admissions','Other House',ARRAY['Inpatient'],'Salem','OR','active',now());
INSERT INTO public.center_members (user_id,global_partner_id,role,joined_via) VALUES
 ('aca10000-0000-0000-0000-000000000002','aca20000-0000-0000-0000-000000000001','director','claim'),
 ('aca10000-0000-0000-0000-000000000005','aca20000-0000-0000-0000-000000000002','director','claim');
INSERT INTO public.center_members (user_id,global_partner_id,role,joined_via) VALUES
 ('aca10000-0000-0000-0000-000000000003','aca20000-0000-0000-0000-000000000001','admissions','invite'),
 ('aca10000-0000-0000-0000-000000000004','aca20000-0000-0000-0000-000000000001','marketing','invite');
INSERT INTO public.cases(id,owner_id,title,status)
 VALUES ('aca30000-0000-0000-0000-000000000001','aca10000-0000-0000-0000-000000000001','Test family','placed');
INSERT INTO public.family_assessments(id,case_id,created_by,status,submitted_at,consent_at,answers,
 program_permission,program_permission_org,program_permission_practice)
 VALUES ('aca40000-0000-0000-0000-000000000001','aca30000-0000-0000-0000-000000000001',
 'aca10000-0000-0000-0000-000000000001','submitted',now(),now(),
 '{"fullName":"Example Client","dateOfBirth":"1992-02-29","insurancePolicyNumber":"TEST","primarySubstances":"excluded"}',
 true,current_setting('test.practice')::uuid,'Example practice');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','aca10000-0000-0000-0000-000000000001',true);
SELECT is(public.save_case_release(jsonb_build_object(
 'id','aca50000-0000-0000-0000-000000000001','case_id','aca30000-0000-0000-0000-000000000001',
 'signer_name','Example Client','client_signed',true,'recipient_kind','listing',
 'recipient_listing_id','aca20000-0000-0000-0000-000000000001','share_assessment',true,
 'purpose','Verify benefits','program_use','insurance','signed_how','paper',
 'signed_on',current_date,'expires_on',current_date+30)),
 'aca50000-0000-0000-0000-000000000001'::uuid,'practice can record insurance release');
SELECT set_config('test.delivery',public.assessment_delivery(
 'aca40000-0000-0000-0000-000000000001','send','aca20000-0000-0000-0000-000000000001',
 'aca50000-0000-0000-0000-000000000001','insurance',true,
 (public.assessment_delivery('aca40000-0000-0000-0000-000000000001','list')#>>'{programs,0,release_updated}')::timestamptz,
 'Example House')#>>'{history,0,id}',true);
SELECT ok(current_setting('test.delivery')::uuid IS NOT NULL,'delivery created with practice timeline event');

SELECT set_config('request.jwt.claim.sub','aca10000-0000-0000-0000-000000000004',true);
SELECT throws_ok($$SELECT public.program_inbox()$$,'42501',NULL,'marketing cannot open the inbox');
SELECT set_config('request.jwt.claim.sub','aca10000-0000-0000-0000-000000000005',true);
SELECT throws_ok($$SELECT public.program_inbox(current_setting('test.delivery')::uuid)$$,
 '42501',NULL,'other program cannot read');
SELECT throws_ok($$SELECT public.reply_to_assessment(current_setting('test.delivery')::uuid,0,NULL,'checking')$$,
 '42501',NULL,'other program cannot reply');

SELECT set_config('request.jwt.claim.sub','aca10000-0000-0000-0000-000000000003',true);
SELECT is(public.program_inbox(current_setting('test.delivery')::uuid)->'answers',
 '{"fullName":"Example Client","dateOfBirth":"1992-02-29","insurancePolicyNumber":"TEST"}'::jsonb,
 'admissions receives identity and insurance without clinical answers');
SELECT throws_ok($$SELECT public.reply_to_assessment(current_setting('test.delivery')::uuid,0,'accepted','checking')$$,
 '22023',NULL,'insurance grant prevents clinical decisions');
SELECT is(public.reply_to_assessment(current_setting('test.delivery')::uuid,0,NULL,'in_network',NULL,0),1,
 'admissions can reply with a zero estimate');
SELECT set_config('request.jwt.claim.sub','aca10000-0000-0000-0000-000000000002',true);
SELECT throws_ok($$SELECT public.reply_to_assessment(current_setting('test.delivery')::uuid,0,NULL,'checking')$$,
 'PT409',NULL,'director cannot overwrite an unseen revision');

SELECT set_config('request.jwt.claim.sub','aca10000-0000-0000-0000-000000000001',true);
SELECT is((public.placement_comparison('aca40000-0000-0000-0000-000000000001')#>>'{0,reply,estimate}')::numeric,
 0::numeric,'practice sees zero estimate');
SELECT is(public.assessment_delivery('aca40000-0000-0000-0000-000000000001','withdraw')->>'permission',
 'withdrawn','practice records withdrawal');
SELECT is(public.placement_comparison('aca40000-0000-0000-0000-000000000001')#>'{0,reply}',
 'null'::jsonb,'ended share retains history without returning the old response');
SELECT set_config('request.jwt.claim.sub','aca10000-0000-0000-0000-000000000003',true);
SELECT throws_ok($$SELECT public.reply_to_assessment(current_setting('test.delivery')::uuid,1,NULL,'checking')$$,
 '42501',NULL,'withdrawal prevents further replies');
SELECT * FROM finish();
ROLLBACK;
