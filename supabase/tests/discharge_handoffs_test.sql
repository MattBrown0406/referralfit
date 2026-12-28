-- Focused coverage for 20261208140000_discharge_handoffs.sql (discharge and
-- aftercare handoffs from a program back to the practice that placed the
-- client). Run after a local migration reset with: supabase test db
--
-- This file is never pasted into production.

BEGIN;
SELECT plan(73);

-- Actors
--   pa1  owner of practice A          pa2  staff of practice A (assignee of K1)
--   pb1  owner of practice B
--   cd1  Director of Cedar House (L1)  ca1  Admissions at L1   cm1  Marketing at L1
--   xd1  Director of Pine Ridge (L2)
-- Practice A: partner PA1 (L1), PA2 (L2); case K1 (placed, assigned to pa2)
--   R1  K1 -> PA1, admitted                 (placed with Cedar House)
--   R2  K2 -> PA1, not recorded as admitted (not placed)
--   R3  K1 -> PA2, admitted                 (placed with Pine Ridge)
-- Practice B: partner PB1 (L1); case KB (closed, unassigned)
--   RB  KB -> PB1, outcome Placed, admitted not answered (placed with Cedar House)
INSERT INTO auth.users (id, email)
VALUES
  ('d5a10000-0000-0000-0000-0000000000d5', 'discharge-pa1@example.test'),
  ('d5a20000-0000-0000-0000-0000000000d5', 'discharge-pa2@example.test'),
  ('d5b10000-0000-0000-0000-0000000000d5', 'discharge-pb1@example.test'),
  ('d5c10000-0000-0000-0000-0000000000d5', 'discharge-cd1@example.test'),
  ('d5c20000-0000-0000-0000-0000000000d5', 'discharge-ca1@example.test'),
  ('d5c30000-0000-0000-0000-0000000000d5', 'discharge-cm1@example.test'),
  ('d5d10000-0000-0000-0000-0000000000d5', 'discharge-xd1@example.test');

SELECT set_config('test.org_a', org_id::text, true) FROM public.org_members WHERE user_id = 'd5a10000-0000-0000-0000-0000000000d5';
SELECT set_config('test.org_b', org_id::text, true) FROM public.org_members WHERE user_id = 'd5b10000-0000-0000-0000-0000000000d5';
UPDATE public.org_members SET org_id = current_setting('test.org_a')::uuid, role = 'member', display_name = 'Staff'
 WHERE user_id = 'd5a20000-0000-0000-0000-0000000000d5';
UPDATE public.orgs SET name = 'Rivera Interventions' WHERE id = current_setting('test.org_a')::uuid;
UPDATE public.orgs SET name = 'Bay Coaching' WHERE id = current_setting('test.org_b')::uuid;

INSERT INTO public.global_partners (id, name, organization, types, city, state, status, verified_at)
VALUES
  ('d5e10000-0000-0000-0000-0000000000d5', 'Admissions', 'Cedar House', ARRAY['Inpatient'], 'Bend', 'OR', 'active', now()),
  ('d5e20000-0000-0000-0000-0000000000d5', 'Admissions', 'Pine Ridge', ARRAY['Inpatient'], 'Salem', 'OR', 'active', now()),
  ('d5e30000-0000-0000-0000-0000000000d5', 'Intake', 'Harbor Sober Living', ARRAY['Sober Living'], 'Bend', 'OR', 'active', now());
INSERT INTO public.center_members (user_id, global_partner_id, role, joined_via)
VALUES ('d5c10000-0000-0000-0000-0000000000d5', 'd5e10000-0000-0000-0000-0000000000d5', 'director', 'claim'),
       ('d5d10000-0000-0000-0000-0000000000d5', 'd5e20000-0000-0000-0000-0000000000d5', 'director', 'claim');
INSERT INTO public.center_members (user_id, global_partner_id, role, joined_via)
VALUES ('d5c20000-0000-0000-0000-0000000000d5', 'd5e10000-0000-0000-0000-0000000000d5', 'admissions', 'invite'),
       ('d5c30000-0000-0000-0000-0000000000d5', 'd5e10000-0000-0000-0000-0000000000d5', 'marketing', 'invite');

INSERT INTO public.partners (id, owner_id, name, organization, types, global_partner_id)
VALUES
  ('d5f10000-0000-0000-0000-0000000000d5', 'd5a10000-0000-0000-0000-0000000000d5', 'Admissions', 'Cedar House', ARRAY['Inpatient'], 'd5e10000-0000-0000-0000-0000000000d5'),
  ('d5f20000-0000-0000-0000-0000000000d5', 'd5a10000-0000-0000-0000-0000000000d5', 'Admissions', 'Pine Ridge', ARRAY['Inpatient'], 'd5e20000-0000-0000-0000-0000000000d5'),
  ('d5f30000-0000-0000-0000-0000000000d5', 'd5b10000-0000-0000-0000-0000000000d5', 'Admissions', 'Cedar House', ARRAY['Inpatient'], 'd5e10000-0000-0000-0000-0000000000d5');
INSERT INTO public.cases (id, owner_id, title, status, assigned_to)
VALUES
  ('d5010000-0000-0000-0000-0000000000d5', 'd5a10000-0000-0000-0000-0000000000d5', 'Rivera family', 'placed', 'd5a20000-0000-0000-0000-0000000000d5'),
  ('d5020000-0000-0000-0000-0000000000d5', 'd5a10000-0000-0000-0000-0000000000d5', 'Other family', 'intervention', NULL),
  ('d5030000-0000-0000-0000-0000000000d5', 'd5b10000-0000-0000-0000-0000000000d5', 'Bay family', 'closed', NULL);
INSERT INTO public.referrals (id, owner_id, partner_id, direction, referred_on, client_label, outcome, admitted, admitted_on, case_id)
VALUES
  ('d5110000-0000-0000-0000-0000000000d5', 'd5a10000-0000-0000-0000-0000000000d5', 'd5f10000-0000-0000-0000-0000000000d5', 'outbound',
   current_date - 25, 'JR, 34M', 'Placed', true, current_date - 20, 'd5010000-0000-0000-0000-0000000000d5'),
  ('d5120000-0000-0000-0000-0000000000d5', 'd5a10000-0000-0000-0000-0000000000d5', 'd5f10000-0000-0000-0000-0000000000d5', 'outbound',
   current_date - 5, 'Other', 'Pending', NULL, NULL, 'd5020000-0000-0000-0000-0000000000d5'),
  ('d5130000-0000-0000-0000-0000000000d5', 'd5a10000-0000-0000-0000-0000000000d5', 'd5f20000-0000-0000-0000-0000000000d5', 'outbound',
   current_date - 60, 'JR, 34M', 'Placed', true, current_date - 58, 'd5010000-0000-0000-0000-0000000000d5'),
  ('d5140000-0000-0000-0000-0000000000d5', 'd5b10000-0000-0000-0000-0000000000d5', 'd5f30000-0000-0000-0000-0000000000d5', 'outbound',
   current_date - 40, 'Bay client', 'Placed', NULL, NULL, 'd5030000-0000-0000-0000-0000000000d5');

INSERT INTO public.notification_preferences (user_id, push_enabled)
VALUES ('d5a10000-0000-0000-0000-0000000000d5', true), ('d5a20000-0000-0000-0000-0000000000d5', true),
       ('d5b10000-0000-0000-0000-0000000000d5', true);
INSERT INTO public.push_tokens (expo_push_token, user_id, platform)
VALUES ('ExponentPushToken[dischargepa1aa]', 'd5a10000-0000-0000-0000-0000000000d5', 'ios'),
       ('ExponentPushToken[dischargepa2bb]', 'd5a20000-0000-0000-0000-0000000000d5', 'ios'),
       ('ExponentPushToken[dischargepb1cc]', 'd5b10000-0000-0000-0000-0000000000d5', 'ios');

-- The handoff the tests send, with fields to override.
CREATE FUNCTION pg_temp.ho(p_extra jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'id', 'd5210000-0000-0000-0000-0000000000d5',
    'discharged_on', current_date::text,
    'discharge_type', 'completed',
    'next_level_of_care', 'Sober living',
    'next_provider', 'Harbor Sober Living, Bend',
    'next_listing_id', 'd5e30000-0000-0000-0000-0000000000d5',
    'aftercare_plan', 'IOP three evenings a week, weekly therapy, daily meetings.',
    'appointments', jsonb_build_array(jsonb_build_object('on', (current_date + 3)::text, 'with', 'Dr. Lee, outpatient psychiatry')),
    'family_recommendations', 'Join the family group on Thursdays.',
    'contact_name', 'Dana, Admissions',
    'contact_phone', '(541) 555-0100',
    'release_attested', true
  ) || p_extra
$$;
GRANT EXECUTE ON FUNCTION pg_temp.ho(jsonb) TO authenticated;

-- The latest admitted referral determines the stage. Test the complete transition
-- without changing the records used by the remaining discharge tests.
SAVEPOINT stage_test;
INSERT INTO public.family_assessments(id,case_id,status,submitted_at)
 VALUES('d5aa0000-0000-0000-0000-0000000000d5','d5010000-0000-0000-0000-0000000000d5','submitted',now());
UPDATE public.referrals SET admitted_on=current_date WHERE id='d5110000-0000-0000-0000-0000000000d5';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','d5a10000-0000-0000-0000-0000000000d5',true);
DO $$
BEGIN
 assert public.assessment_care_stage('d5aa0000-0000-0000-0000-0000000000d5')='admission';
 perform set_config('request.jwt.claim.sub','d5c10000-0000-0000-0000-0000000000d5',true);
 assert public.assessment_care_stage('d5aa0000-0000-0000-0000-0000000000d5') is null;
 perform public.set_planned_discharge('d5110000-0000-0000-0000-0000000000d5',current_date+5);
 perform set_config('request.jwt.claim.sub','d5a10000-0000-0000-0000-0000000000d5',true);
 assert public.assessment_care_stage('d5aa0000-0000-0000-0000-0000000000d5')='transition';
 perform set_config('request.jwt.claim.sub','d5c10000-0000-0000-0000-0000000000d5',true);
 perform public.send_discharge_handoff('d5110000-0000-0000-0000-0000000000d5',pg_temp.ho('{}'));
 perform set_config('request.jwt.claim.sub','d5a10000-0000-0000-0000-0000000000d5',true);
 assert public.assessment_care_stage('d5aa0000-0000-0000-0000-0000000000d5')='aftercare';
END $$;
ROLLBACK TO stage_test;

-- ===========================================================================
-- 1. Schema and grants
-- ===========================================================================

SELECT ok((SELECT bool_and(c.relrowsecurity) FROM pg_class c
            WHERE c.oid IN ('public.discharge_plans'::regclass, 'public.discharge_handoffs'::regclass,
                            'public.discharge_handoff_notes'::regclass)), 'RLS is on for all three tables');
SELECT ok(NOT EXISTS (SELECT 1 FROM unnest(ARRAY['public.discharge_plans', 'public.discharge_handoffs', 'public.discharge_handoff_notes']) t(name),
                             unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p(priv)
                       WHERE has_table_privilege('authenticated', t.name, p.priv) OR has_table_privilege('anon', t.name, p.priv)),
          'clients reach the tables only through functions');
SELECT ok(NOT has_function_privilege('anon', 'public.send_discharge_handoff(uuid, jsonb)', 'EXECUTE')
          AND NOT has_function_privilege('anon', 'public.list_program_placements()', 'EXECUTE')
          AND NOT has_function_privilege('anon', 'public.placement_discharge_outcomes()', 'EXECUTE')
          AND NOT has_function_privilege('authenticated', 'public.discharge_placements(uuid, uuid)', 'EXECUTE')
          AND NOT has_function_privilege('authenticated', 'public.discharge_push_enqueue(uuid, jsonb)', 'EXECUTE')
          AND has_function_privilege('authenticated', 'public.send_discharge_handoff(uuid, jsonb)', 'EXECUTE')
          AND has_function_privilege('service_role', 'public.placement_discharge_outcomes()', 'EXECUTE'),
          'anon calls nothing; helpers are internal; the RPCs are for signed-in users');
SELECT ok((SELECT pg_get_constraintdef(oid) LIKE '%discharge_handoff%' AND pg_get_constraintdef(oid) LIKE '%placement_response%'
                  AND pg_get_constraintdef(oid) LIKE '%new_lead%'
             FROM pg_constraint WHERE conname = 'notification_outbox_kind_check'),
          'the outbox accepts the new kind and keeps the others');
SELECT is((SELECT column_default FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'notification_preferences' AND column_name = 'discharge_handoff'),
          'true', 'the push preference is on by default');

-- ===========================================================================
-- 2. Who sees which clients
-- ===========================================================================

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'd5c10000-0000-0000-0000-0000000000d5', true);
SELECT is((SELECT array_agg(referral_id ORDER BY referral_id) FROM public.list_program_placements()),
          ARRAY['d5110000-0000-0000-0000-0000000000d5', 'd5140000-0000-0000-0000-0000000000d5']::uuid[],
          'the Director sees clients placed with Cedar House by both practices, admitted or recorded Placed');
SELECT is((SELECT row(practice_name, client_label, admitted_on, planned_discharge_on, handoff)::text
             FROM public.list_program_placements() WHERE referral_id = 'd5110000-0000-0000-0000-0000000000d5'),
          row('Rivera Interventions', 'J.', current_date - 20, NULL::date, NULL::jsonb)::text,
          'with the practice''s name, initials made from its label for the client (20261208180000) and the admit date');

SELECT set_config('request.jwt.claim.sub', 'd5c20000-0000-0000-0000-0000000000d5', true);
SELECT is((SELECT count(*)::int FROM public.list_program_placements()), 2, 'Admissions sees the same clients');

SELECT set_config('request.jwt.claim.sub', 'd5c30000-0000-0000-0000-0000000000d5', true);
SELECT throws_ok($$ SELECT * FROM public.list_program_placements() $$, '42501', NULL, 'Marketing cannot list clients');
SELECT throws_ok($$ SELECT public.set_planned_discharge('d5110000-0000-0000-0000-0000000000d5', current_date + 5) $$,
                 '42501', NULL, 'Marketing cannot set a planned discharge date');
SELECT throws_ok($$ SELECT public.send_discharge_handoff('d5110000-0000-0000-0000-0000000000d5', pg_temp.ho('{}')) $$,
                 '42501', NULL, 'Marketing cannot send a handoff');

SELECT set_config('request.jwt.claim.sub', 'd5d10000-0000-0000-0000-0000000000d5', true);
SELECT is((SELECT array_agg(referral_id) FROM public.list_program_placements()),
          ARRAY['d5130000-0000-0000-0000-0000000000d5']::uuid[], 'another program sees only its own placement');
SELECT throws_ok($$ SELECT public.send_discharge_handoff('d5110000-0000-0000-0000-0000000000d5', pg_temp.ho('{}')) $$,
                 'P0002', NULL, 'another program cannot send for a client placed elsewhere');
SELECT throws_ok($$ SELECT public.set_planned_discharge('d5110000-0000-0000-0000-0000000000d5', current_date + 5) $$,
                 'P0002', NULL, 'nor plan its discharge');

SELECT set_config('request.jwt.claim.sub', 'd5a10000-0000-0000-0000-0000000000d5', true);
SELECT throws_ok($$ SELECT * FROM public.list_program_placements() $$, '42501', NULL, 'a practice member is not a program');
SELECT throws_ok($$ SELECT public.send_discharge_handoff('d5110000-0000-0000-0000-0000000000d5', pg_temp.ho('{}')) $$,
                 '42501', NULL, 'a practice cannot send a handoff to itself');

SELECT set_config('request.jwt.claim.sub', 'd5c20000-0000-0000-0000-0000000000d5', true);
SELECT throws_ok($$ SELECT public.set_planned_discharge('d5120000-0000-0000-0000-0000000000d5', current_date + 5) $$,
                 'P0002', NULL, 'a referral not recorded as admitted is not a placement');

-- ===========================================================================
-- 3. A planned discharge date
-- ===========================================================================

SELECT is(public.set_planned_discharge('d5110000-0000-0000-0000-0000000000d5', current_date + 5), current_date + 5,
          'Admissions sets a planned discharge date');
SELECT is(public.set_planned_discharge('d5110000-0000-0000-0000-0000000000d5', current_date + 5), current_date + 5,
          'setting the same date again is a no-op');
SELECT throws_ok($$ SELECT public.set_planned_discharge('d5110000-0000-0000-0000-0000000000d5', current_date + 400) $$,
                 '22023', 'Pick a planned discharge date from today to a year from now.', 'a date more than a year out is refused');
SELECT is((SELECT planned_discharge_on FROM public.list_program_placements() WHERE referral_id = 'd5110000-0000-0000-0000-0000000000d5'),
          current_date + 5, 'the program sees its planned date');

RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.case_events
            WHERE case_id = 'd5010000-0000-0000-0000-0000000000d5' AND kind = 'system'
              AND body = 'Cedar House plans to discharge the client on ' || to_char(current_date + 5, 'Mon FMDD, YYYY') || '.'
              AND owner_id = 'd5a10000-0000-0000-0000-0000000000d5' AND actor_id IS NULL),
          1, 'the timeline says so once, written as the practice with no program account on it');
SET LOCAL ROLE authenticated;

SELECT set_config('request.jwt.claim.sub', 'd5a20000-0000-0000-0000-0000000000d5', true);
SELECT is((SELECT row(case_id, program_name, planned_on, assigned_to)::text FROM public.upcoming_planned_discharges()),
          row('d5010000-0000-0000-0000-0000000000d5'::uuid, 'Cedar House', current_date + 5,
              'd5a20000-0000-0000-0000-0000000000d5'::uuid)::text,
          'staff see it among upcoming discharges (for Today)');
SELECT is((SELECT row(program_name, planned_discharge_on, handoff)::text FROM public.list_case_discharges('d5010000-0000-0000-0000-0000000000d5')),
          row('Cedar House', current_date + 5, NULL::jsonb)::text, 'and on the case');

SELECT set_config('request.jwt.claim.sub', 'd5b10000-0000-0000-0000-0000000000d5', true);
SELECT is((SELECT count(*)::int FROM public.list_case_discharges('d5010000-0000-0000-0000-0000000000d5')), 0,
          'another practice sees nothing on the case');
SELECT is((SELECT count(*)::int FROM public.upcoming_planned_discharges()), 0, 'nor among its upcoming discharges');

-- ===========================================================================
-- 4. Sending the handoff: validation
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', 'd5c20000-0000-0000-0000-0000000000d5', true);
SELECT throws_ok($$ SELECT public.send_discharge_handoff('d5110000-0000-0000-0000-0000000000d5', pg_temp.ho('{"release_attested": false}')) $$,
                 '22023', 'Confirm the client signed a release that lets you share this with the referring practice.',
                 'the release attestation is required');
SELECT throws_ok($$ SELECT public.send_discharge_handoff('d5110000-0000-0000-0000-0000000000d5',
                     pg_temp.ho(jsonb_build_object('discharged_on', (current_date + 3)::text))) $$,
                 '22023', 'The discharge date cannot be in the future. Set a planned discharge date instead.', 'a future discharge date is refused');
SELECT throws_ok($$ SELECT public.send_discharge_handoff('d5110000-0000-0000-0000-0000000000d5', pg_temp.ho('{"discharge_type": "escaped"}')) $$,
                 '22023', 'Choose the type of discharge', 'an unknown type is refused');
SELECT throws_ok($$ SELECT public.send_discharge_handoff('d5110000-0000-0000-0000-0000000000d5', pg_temp.ho('{"aftercare_plan": "  "}')) $$,
                 '22023', 'Enter the aftercare plan', 'the aftercare plan is required');
SELECT throws_ok($$ SELECT public.send_discharge_handoff('d5110000-0000-0000-0000-0000000000d5',
                     pg_temp.ho('{"appointments": [{"on": "2026-12-20", "with": ""}]}')) $$,
                 '22023', 'Each follow-up appointment needs a date and who it is with', 'an appointment needs a date and who');
SELECT throws_ok($$ SELECT public.send_discharge_handoff('d5110000-0000-0000-0000-0000000000d5', pg_temp.ho('{"contact_phone": "call us"}')) $$,
                 '22023', 'Enter a phone number for questions', 'a contact phone is required');
SELECT is((SELECT count(*)::int FROM public.list_case_discharges('d5010000-0000-0000-0000-0000000000d5') WHERE handoff IS NOT NULL), 0,
          'nothing was sent by a refused attempt');

-- ===========================================================================
-- 5. Sending the handoff: the practice receives it
-- ===========================================================================

SELECT is(public.send_discharge_handoff('d5110000-0000-0000-0000-0000000000d5', pg_temp.ho('{}')),
          'd5210000-0000-0000-0000-0000000000d5'::uuid, 'Admissions sends the handoff with the id the portal made');

RESET ROLE;
SELECT is((SELECT row(release_attested_by, release_attested_at IS NOT NULL, global_partner_id, discharge_type)::text
             FROM public.discharge_handoffs WHERE id = 'd5210000-0000-0000-0000-0000000000d5'),
          row('d5c20000-0000-0000-0000-0000000000d5'::uuid, true, 'd5e10000-0000-0000-0000-0000000000d5'::uuid, 'completed')::text,
          'who attested the release and when are stored, with the sending program');
SELECT is((SELECT status FROM public.cases WHERE id = 'd5010000-0000-0000-0000-0000000000d5'), 'aftercare',
          'a placed case moves to aftercare');
SELECT is((SELECT count(*)::int FROM public.case_events
            WHERE case_id = 'd5010000-0000-0000-0000-0000000000d5' AND referral_id = 'd5110000-0000-0000-0000-0000000000d5'
              AND ((kind = 'system' AND body = 'Discharge handoff from Cedar House: successful completion, '
                                              || to_char(current_date, 'Mon FMDD, YYYY') || '. The aftercare plan is on the case file.')
                OR (kind = 'status_change' AND body = 'placed ' || chr(8594) || ' aftercare (discharged from Cedar House)'))),
          2, 'the timeline has the handoff and the status change');
SELECT is((SELECT row(f.title, f.due_on, f.status, f.kind, f.assigned_to, f.owner_id, f.org_id)::text
             FROM public.follow_ups f JOIN public.discharge_handoffs h ON h.follow_up_id = f.id
            WHERE h.id = 'd5210000-0000-0000-0000-0000000000d5'),
          row('Call the family about the aftercare plan', current_date + 1, 'open', 'follow_up', NULL::uuid,
              'd5a10000-0000-0000-0000-0000000000d5'::uuid, current_setting('test.org_a')::uuid)::text,
          'a follow-up due the next day, on the case, belonging to whoever has the case');
SELECT is((SELECT array_agg(user_id) FROM public.notification_outbox WHERE kind = 'discharge_handoff'),
          ARRAY['d5a20000-0000-0000-0000-0000000000d5']::uuid[], 'the push goes to the case''s assignee only');
SELECT is((SELECT row(title, body, (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(data) k))::text
             FROM public.notification_outbox WHERE kind = 'discharge_handoff'),
          row('Discharge handoff', 'A program sent a discharge and aftercare update. Open ReferralFit to read it.',
              ARRAY['case_id', 'discharge_handoff_id', 'kind', 'user_id'])::text,
          'generic copy and ids only: no program, client or family in the push');

SET LOCAL ROLE authenticated;
SELECT is(public.send_discharge_handoff('d5110000-0000-0000-0000-0000000000d5', pg_temp.ho('{}')),
          'd5210000-0000-0000-0000-0000000000d5'::uuid, 'a replay returns the handoff already sent');
SELECT throws_ok($$ SELECT public.send_discharge_handoff('d5110000-0000-0000-0000-0000000000d5',
                     pg_temp.ho('{"id": "d5220000-0000-0000-0000-0000000000d5"}')) $$,
                 '22023', 'A discharge handoff was already sent for this client. Add a note to correct or add to it.',
                 'a second handoff for the same client is refused');
SELECT throws_ok($$ SELECT public.set_planned_discharge('d5110000-0000-0000-0000-0000000000d5', current_date + 9) $$,
                 '22023', 'The discharge handoff was already sent for this client.', 'the plan cannot change after the handoff');

RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.follow_ups WHERE case_id = 'd5010000-0000-0000-0000-0000000000d5'
            AND title = 'Call the family about the aftercare plan'), 1, 'a replay made no second follow-up');

-- ===========================================================================
-- 6. Append-only
-- ===========================================================================

SELECT throws_ok($$ UPDATE public.discharge_handoffs SET aftercare_plan = 'Changed' WHERE id = 'd5210000-0000-0000-0000-0000000000d5' $$,
                 '42501', 'A sent discharge handoff cannot be changed. Add a note instead.', 'a sent handoff cannot be edited, even by the database owner');
SELECT throws_ok($$ DELETE FROM public.discharge_handoffs WHERE id = 'd5210000-0000-0000-0000-0000000000d5' $$,
                 '42501', 'A sent discharge handoff cannot be deleted.', 'nor deleted on its own');

-- ===========================================================================
-- 7. The practice reads and acknowledges it
-- ===========================================================================

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'd5a20000-0000-0000-0000-0000000000d5', true);
SELECT is((SELECT row(program_name, handoff ->> 'aftercare_plan', handoff ->> 'next_listing_name',
                      handoff -> 'appointments' -> 0 ->> 'with', handoff ->> 'contact_phone')::text
             FROM public.list_case_discharges('d5010000-0000-0000-0000-0000000000d5')),
          row('Cedar House', 'IOP three evenings a week, weekly therapy, daily meetings.', 'Harbor Sober Living',
              'Dr. Lee, outpatient psychiatry', '(541) 555-0100')::text,
          'staff read the handoff on the case');
SELECT is((SELECT count(*)::int FROM public.upcoming_planned_discharges()), 0, 'a sent handoff leaves the upcoming list');
SELECT ok(public.acknowledge_discharge_handoff('d5210000-0000-0000-0000-0000000000d5') IS NOT NULL, 'staff mark it received');
SELECT is(public.acknowledge_discharge_handoff('d5210000-0000-0000-0000-0000000000d5'),
          (SELECT received_at FROM public.list_case_discharges('d5010000-0000-0000-0000-0000000000d5') x,
                  LATERAL (SELECT (x.handoff ->> 'received_at')::timestamptz AS received_at) r),
          'again returns the first time');
SELECT is((SELECT received_by FROM public.list_case_discharges('d5010000-0000-0000-0000-0000000000d5')),
          'd5a20000-0000-0000-0000-0000000000d5'::uuid, 'the practice sees who marked it received');

SELECT set_config('request.jwt.claim.sub', 'd5b10000-0000-0000-0000-0000000000d5', true);
SELECT throws_ok($$ SELECT public.acknowledge_discharge_handoff('d5210000-0000-0000-0000-0000000000d5') $$,
                 'P0002', NULL, 'another practice cannot acknowledge it');

SELECT set_config('request.jwt.claim.sub', 'd5c10000-0000-0000-0000-0000000000d5', true);
SELECT ok((SELECT (handoff ->> 'received_at') IS NOT NULL AND practice_name = 'Rivera Interventions'
             FROM public.list_program_placements() WHERE referral_id = 'd5110000-0000-0000-0000-0000000000d5'),
          'the program sees it was received by the practice');
SELECT ok(NOT (SELECT handoff ? 'received_by' FROM public.list_program_placements() WHERE referral_id = 'd5110000-0000-0000-0000-0000000000d5'),
          'but not which person at the practice');

-- ===========================================================================
-- 8. Notes: corrections after the fact
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', 'd5c30000-0000-0000-0000-0000000000d5', true);
SELECT throws_ok($$ SELECT public.add_discharge_handoff_note('d5210000-0000-0000-0000-0000000000d5', 'Marketing note') $$,
                 '42501', NULL, 'Marketing cannot add a note');
SELECT set_config('request.jwt.claim.sub', 'd5d10000-0000-0000-0000-0000000000d5', true);
SELECT throws_ok($$ SELECT public.add_discharge_handoff_note('d5210000-0000-0000-0000-0000000000d5', 'Not ours') $$,
                 'P0002', NULL, 'another program cannot add a note');
SELECT set_config('request.jwt.claim.sub', 'd5c10000-0000-0000-0000-0000000000d5', true);
SELECT is(public.add_discharge_handoff_note('d5210000-0000-0000-0000-0000000000d5', 'Psychiatry moved to Dec 20.',
                                            'd5310000-0000-0000-0000-0000000000d5'),
          'd5310000-0000-0000-0000-0000000000d5'::uuid, 'the Director adds a correction');
SELECT is((SELECT handoff -> 'notes' -> 0 ->> 'body' FROM public.list_program_placements()
            WHERE referral_id = 'd5110000-0000-0000-0000-0000000000d5'), 'Psychiatry moved to Dec 20.', 'it shows under the handoff');

RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.case_events WHERE case_id = 'd5010000-0000-0000-0000-0000000000d5'
            AND body = 'Note from Cedar House on the discharge handoff: Psychiatry moved to Dec 20.'), 1,
          'the note is on the practice''s timeline');
SELECT is((SELECT count(*)::int FROM public.notification_outbox WHERE kind = 'discharge_handoff'
            AND user_id = 'd5a20000-0000-0000-0000-0000000000d5'), 1,
          'the push still waiting covers the note (no second push queued)');
SELECT throws_ok($$ UPDATE public.discharge_handoff_notes SET body = 'Edited' WHERE id = 'd5310000-0000-0000-0000-0000000000d5' $$,
                 '42501', 'A discharge note cannot be changed. Add another note instead.', 'a note cannot be edited');
SELECT throws_ok($$ DELETE FROM public.discharge_handoff_notes WHERE id = 'd5310000-0000-0000-0000-0000000000d5' $$,
                 '42501', 'A discharge note cannot be deleted. Add another note instead.', 'nor deleted');

-- ===========================================================================
-- 9. A case that is not placed, unassigned
-- ===========================================================================

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'd5c10000-0000-0000-0000-0000000000d5', true);
SELECT lives_ok($$ SELECT public.send_discharge_handoff('d5140000-0000-0000-0000-0000000000d5', pg_temp.ho(
                     '{"id": "d5230000-0000-0000-0000-0000000000d5", "discharge_type": "ama", "appointments": [],
                       "next_listing_id": null}')) $$,
                'the Director sends a handoff to the other practice');
RESET ROLE;
SELECT is((SELECT status FROM public.cases WHERE id = 'd5030000-0000-0000-0000-0000000000d5'), 'closed',
          'a case that is not placed keeps its status');
SELECT is((SELECT count(*)::int FROM public.follow_ups WHERE case_id = 'd5030000-0000-0000-0000-0000000000d5'
            AND title = 'Call the family about the aftercare plan' AND status = 'open'), 1, 'it still gets the follow-up');
SELECT is((SELECT array_agg(user_id) FROM public.notification_outbox WHERE kind = 'discharge_handoff'
            AND data ->> 'case_id' = 'd5030000-0000-0000-0000-0000000000d5'),
          ARRAY['d5b10000-0000-0000-0000-0000000000d5']::uuid[], 'an unassigned case pushes every member of that practice');

-- ===========================================================================
-- 10. The read for outcome reports
-- ===========================================================================

-- The server only since 20261208180000 (nothing in the app or portal calls it).
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'd5a10000-0000-0000-0000-0000000000d5', true);
SELECT throws_ok($$ SELECT * FROM public.placement_discharge_outcomes() $$, '42501', NULL, 'a practice member cannot call it');
SELECT set_config('request.jwt.claim.sub', 'd5c20000-0000-0000-0000-0000000000d5', true);
SELECT throws_ok($$ SELECT * FROM public.placement_discharge_outcomes() $$, '42501', NULL, 'nor can a program');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT is((SELECT array_agg(row(referral_id, discharge_type, case_id IS NOT NULL)::text ORDER BY referral_id)
             FROM public.placement_discharge_outcomes()),
          ARRAY[row('d5110000-0000-0000-0000-0000000000d5'::uuid, 'completed', true)::text,
                row('d5130000-0000-0000-0000-0000000000d5'::uuid, NULL::text, true)::text,
                row('d5140000-0000-0000-0000-0000000000d5'::uuid, 'ama', true)::text],
          'the server reads every placement with its discharge');
SELECT ok(has_function_privilege('service_role', 'public.placement_discharge_outcomes()', 'EXECUTE')
          AND NOT has_function_privilege('authenticated', 'public.placement_discharge_outcomes()', 'EXECUTE'),
          'service role only');

-- ===========================================================================
-- 11. Deleting the referral takes the handoff with it, only when the whole
--     workspace goes (20261208190000, A-5)
-- ===========================================================================

RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT throws_ok($$ DELETE FROM public.referrals WHERE id = 'd5110000-0000-0000-0000-0000000000d5' $$,
                 '22023', 'A program sent discharge details for this referral, so it stays on the case.',
                 'a referral with discharge details is not deleted on its own');
SELECT set_config('referralfit.workspace_delete', 'on', true);
SELECT lives_ok($$ DELETE FROM public.referrals WHERE id = 'd5110000-0000-0000-0000-0000000000d5' $$,
                'the workspace deletion deletes it');
SELECT is((SELECT count(*)::int FROM public.discharge_handoffs WHERE referral_id = 'd5110000-0000-0000-0000-0000000000d5')
          + (SELECT count(*)::int FROM public.discharge_handoff_notes WHERE handoff_id = 'd5210000-0000-0000-0000-0000000000d5')
          + (SELECT count(*)::int FROM public.discharge_plans WHERE referral_id = 'd5110000-0000-0000-0000-0000000000d5'),
          0, 'the handoff, its notes and the plan went with it');

SELECT * FROM finish();
ROLLBACK;
