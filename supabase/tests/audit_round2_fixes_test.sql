-- Focused coverage for 20261208180000_audit_round2_fixes.sql (ReferralFit
-- 1.7, second audit, and Matt's decisions of 2026-12-08).
-- Run after a local migration reset with: supabase test db
--
-- This file is never pasted into production.

BEGIN;
SELECT plan(124);

-- Actors (all ids end in b2)
--   o1 owner of practice A    ad1 admin of A    st1 Staff (member) of A
--   p2 owner of practice P    p3 owner of practice Q
--   qa, qb admins of Q        so1 sole owner of S    j1 sole owner of J
--   cd1 Director, ca1 Admissions, cm1 Marketing of Cedar House (L1)
--   wd1 Director, wa1 Admissions of Willow Creek (L2)
--   jd3 becomes Director of Juniper Ridge (L3)    pad platform admin
--   sm1 signs up with the sample workspace
INSERT INTO auth.users (id, email)
VALUES
  ('b2010000-0000-0000-0000-0000000000b2', 'r2-o1@example.test'),
  ('b2020000-0000-0000-0000-0000000000b2', 'r2-ad1@example.test'),
  ('b2030000-0000-0000-0000-0000000000b2', 'r2-st1@example.test'),
  ('b2040000-0000-0000-0000-0000000000b2', 'r2-p2@example.test'),
  ('b2050000-0000-0000-0000-0000000000b2', 'r2-p3@example.test'),
  ('b2060000-0000-0000-0000-0000000000b2', 'r2-cd1@example.test'),
  ('b2070000-0000-0000-0000-0000000000b2', 'r2-ca1@example.test'),
  ('b2080000-0000-0000-0000-0000000000b2', 'r2-cm1@example.test'),
  ('b2090000-0000-0000-0000-0000000000b2', 'r2-wd1@example.test'),
  ('b20a0000-0000-0000-0000-0000000000b2', 'r2-wa1@example.test'),
  ('b20b0000-0000-0000-0000-0000000000b2', 'r2-pad@example.test'),
  ('b20c0000-0000-0000-0000-0000000000b2', 'r2-jd3@example.test'),
  ('b20d0000-0000-0000-0000-0000000000b2', 'r2-qa@example.test'),
  ('b20e0000-0000-0000-0000-0000000000b2', 'r2-qb@example.test'),
  ('b20f0000-0000-0000-0000-0000000000b2', 'r2-so1@example.test'),
  ('b2100000-0000-0000-0000-0000000000b2', 'r2-j1@example.test');
INSERT INTO auth.users (id, email, raw_user_meta_data)
VALUES ('b2110000-0000-0000-0000-0000000000b2', 'r2-sm1@example.test', '{"practice_name": "Sample Co", "sample_workspace": "1"}');

SELECT set_config('test.org_a', org_id::text, true) FROM public.org_members WHERE user_id = 'b2010000-0000-0000-0000-0000000000b2';
SELECT set_config('test.org_p', org_id::text, true) FROM public.org_members WHERE user_id = 'b2040000-0000-0000-0000-0000000000b2';
SELECT set_config('test.org_q', org_id::text, true) FROM public.org_members WHERE user_id = 'b2050000-0000-0000-0000-0000000000b2';
SELECT set_config('test.org_s', org_id::text, true) FROM public.org_members WHERE user_id = 'b20f0000-0000-0000-0000-0000000000b2';
SELECT set_config('test.org_j', org_id::text, true) FROM public.org_members WHERE user_id = 'b2100000-0000-0000-0000-0000000000b2';
UPDATE public.org_members SET org_id = current_setting('test.org_a')::uuid, role = 'admin' WHERE user_id = 'b2020000-0000-0000-0000-0000000000b2';
UPDATE public.org_members SET org_id = current_setting('test.org_a')::uuid, role = 'member' WHERE user_id = 'b2030000-0000-0000-0000-0000000000b2';
UPDATE public.org_members SET org_id = current_setting('test.org_q')::uuid, role = 'admin'
 WHERE user_id IN ('b20d0000-0000-0000-0000-0000000000b2', 'b20e0000-0000-0000-0000-0000000000b2');
UPDATE public.org_members SET display_name = 'Dana Ruiz' WHERE user_id = 'b2060000-0000-0000-0000-0000000000b2';
UPDATE public.orgs SET name = 'Rivera Interventions' WHERE id = current_setting('test.org_a')::uuid;
INSERT INTO public.platform_admins (user_id) VALUES ('b20b0000-0000-0000-0000-0000000000b2');

INSERT INTO public.global_partners (id, name, organization, types, city, state, status, verified_at, owner_org_id)
VALUES
  ('b2e10000-0000-0000-0000-0000000000b2', 'Admissions', 'Cedar House', ARRAY['Inpatient'], 'Bend', 'OR', 'active', now(), NULL),
  ('b2e20000-0000-0000-0000-0000000000b2', 'Admissions', 'Willow Creek', ARRAY['Inpatient'], 'Salem', 'OR', 'active', now(), NULL),
  ('b2e30000-0000-0000-0000-0000000000b2', 'Admissions', 'Juniper Ridge', ARRAY['Inpatient'], 'Eugene', 'OR', 'active', now(), NULL),
  ('b2e40000-0000-0000-0000-0000000000b2', 'Pat Park', 'Park Therapy', ARRAY['Therapist'], 'Portland', 'OR', 'active', now(),
   current_setting('test.org_p')::uuid),
  ('b2e50000-0000-0000-0000-0000000000b2', 'Quinn Ash', 'Ash Coaching', ARRAY['Interventionist'], 'Portland', 'OR', 'active', now(),
   current_setting('test.org_q')::uuid),
  ('b2e60000-0000-0000-0000-0000000000b2', 'Intake', 'Aspen Clinic', ARRAY['Outpatient'], 'Bend', 'OR', 'active', now(), NULL),
  ('b2e70000-0000-0000-0000-0000000000b2', 'Intake', 'Birch House', ARRAY['Inpatient'], 'Bend', 'OR', 'active', now(), NULL);
INSERT INTO public.center_members (user_id, global_partner_id, role, joined_via)
VALUES ('b2060000-0000-0000-0000-0000000000b2', 'b2e10000-0000-0000-0000-0000000000b2', 'director', 'claim'),
       ('b2090000-0000-0000-0000-0000000000b2', 'b2e20000-0000-0000-0000-0000000000b2', 'director', 'claim');
INSERT INTO public.center_members (user_id, global_partner_id, role, joined_via)
VALUES ('b2070000-0000-0000-0000-0000000000b2', 'b2e10000-0000-0000-0000-0000000000b2', 'admissions', 'invite'),
       ('b2080000-0000-0000-0000-0000000000b2', 'b2e10000-0000-0000-0000-0000000000b2', 'marketing', 'invite'),
       ('b20a0000-0000-0000-0000-0000000000b2', 'b2e20000-0000-0000-0000-0000000000b2', 'admissions', 'invite');

INSERT INTO public.partners (id, owner_id, name, organization, types, global_partner_id)
VALUES
  ('b2f10000-0000-0000-0000-0000000000b2', 'b2010000-0000-0000-0000-0000000000b2', 'Admissions', 'Cedar House', ARRAY['Inpatient'], 'b2e10000-0000-0000-0000-0000000000b2'),
  ('b2f20000-0000-0000-0000-0000000000b2', 'b2010000-0000-0000-0000-0000000000b2', 'Intake', 'Hill Clinic', ARRAY['Outpatient'], NULL),
  ('b2f30000-0000-0000-0000-0000000000b2', 'b2010000-0000-0000-0000-0000000000b2', 'Front desk', 'Cedar House East', ARRAY['Inpatient'], NULL),
  ('b2f40000-0000-0000-0000-0000000000b2', 'b2010000-0000-0000-0000-0000000000b2', 'Admissions', 'Juniper Ridge', ARRAY['Inpatient'], 'b2e30000-0000-0000-0000-0000000000b2'),
  ('b2f50000-0000-0000-0000-0000000000b2', 'b2040000-0000-0000-0000-0000000000b2', 'Admissions', 'Cedar House', ARRAY['Inpatient'], 'b2e10000-0000-0000-0000-0000000000b2'),
  ('b2f60000-0000-0000-0000-0000000000b2', 'b2100000-0000-0000-0000-0000000000b2', 'Admissions', 'Cedar House', ARRAY['Inpatient'], 'b2e10000-0000-0000-0000-0000000000b2'),
  ('b2f70000-0000-0000-0000-0000000000b2', 'b2010000-0000-0000-0000-0000000000b2', 'Admissions', 'Willow Creek', ARRAY['Inpatient'], 'b2e20000-0000-0000-0000-0000000000b2');

-- Cases of practice A: one placement per discharge scenario (M1-M9), the
-- lock cases (KL), the lead source cases (KR, KR2), the outcome report case
-- (KD) and the shared case (KT). J's case KJ.
INSERT INTO public.cases (id, owner_id, title, status)
SELECT ('b2c' || n || '0000-0000-0000-0000-0000000000b2')::uuid, 'b2010000-0000-0000-0000-0000000000b2', 'Case ' || n, 'placed'
  FROM unnest(ARRAY['1', '2', '3', '4', '5', '6', '7', '8', '9', 'a', 'd']) AS n;
INSERT INTO public.cases (id, owner_id, title)
VALUES ('b2cb0000-0000-0000-0000-0000000000b2', 'b2010000-0000-0000-0000-0000000000b2', 'Lead one'),
       ('b2cc0000-0000-0000-0000-0000000000b2', 'b2010000-0000-0000-0000-0000000000b2', 'Lead two'),
       ('b2ce0000-0000-0000-0000-0000000000b2', 'b2010000-0000-0000-0000-0000000000b2', 'Rivera family - son Jordan, 24'),
       ('b2cf0000-0000-0000-0000-0000000000b2', 'b2100000-0000-0000-0000-0000000000b2', 'J family');

CREATE FUNCTION pg_temp.ref(p_id text, p_partner text, p_case text, p_direction text, p_outcome text, p_admitted boolean,
                            p_admitted_on date, p_label text, p_completed boolean, p_completed_on date, p_enrolled boolean)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.referrals (id, owner_id, partner_id, direction, referred_on, client_label, outcome, admitted, admitted_on,
                                completed, completed_on, still_enrolled, case_id)
  VALUES (('b2a' || p_id || '-0000-0000-0000-0000000000b2')::uuid, 'b2010000-0000-0000-0000-0000000000b2',
          ('b2f' || p_partner || '0000-0000-0000-0000-0000000000b2')::uuid, p_direction,
          coalesce(p_admitted_on, current_date) - 1, p_label, p_outcome, p_admitted, p_admitted_on,
          p_completed, p_completed_on, p_enrolled,
          CASE WHEN p_case IS NULL THEN NULL ELSE ('b2c' || p_case || '0000-0000-0000-0000-0000000000b2')::uuid END)
$$;
SELECT pg_temp.ref('10000', '1', '1', 'outbound', 'Placed', true, current_date - 20, 'Quinn Marlow, 27F', NULL, NULL, NULL);
SELECT pg_temp.ref('20000', '1', '2', 'outbound', 'Placed', true, current_date - 20, 'M2', NULL, NULL, NULL);
SELECT pg_temp.ref('30000', '1', '3', 'outbound', 'Placed', true, current_date - 20, 'M3', NULL, NULL, NULL);
SELECT pg_temp.ref('40000', '1', '4', 'outbound', 'Placed', true, current_date - 20, 'M4', NULL, NULL, NULL);
SELECT pg_temp.ref('50000', '1', '5', 'outbound', 'Placed', true, current_date - 20, 'M5', NULL, NULL, NULL);
SELECT pg_temp.ref('60000', '1', '6', 'outbound', 'Placed', true, current_date - 20, 'M6', NULL, NULL, true);
SELECT pg_temp.ref('70000', '1', '7', 'outbound', 'Placed', true, current_date - 20, 'M7', true, current_date - 3, NULL);
SELECT pg_temp.ref('80000', '1', '8', 'outbound', 'Placed', true, current_date - 30, 'M8a', NULL, NULL, NULL);
SELECT pg_temp.ref('81000', '7', '8', 'outbound', 'Placed', true, current_date - 10, 'M8b', NULL, NULL, NULL);
SELECT pg_temp.ref('90000', '1', '9', 'outbound', 'Placed', true, current_date - 400, 'M9', NULL, NULL, NULL);
SELECT pg_temp.ref('a1000', '2', 'a', 'outbound', 'Pending', NULL, NULL, 'L1', NULL, NULL, NULL);
SELECT pg_temp.ref('a2000', '2', 'a', 'outbound', 'Pending', NULL, NULL, 'L2', NULL, NULL, NULL);
SELECT pg_temp.ref('a3000', '1', 'a', 'outbound', 'Placed', NULL, NULL, 'L3', NULL, NULL, NULL);
SELECT pg_temp.ref('a4000', '1', 'a', 'outbound', 'Placed', NULL, NULL, 'L4', NULL, NULL, NULL);
SELECT pg_temp.ref('d1000', '4', 'd', 'outbound', 'Placed', true, current_date, 'D1', NULL, NULL, NULL);
SELECT pg_temp.ref('d2000', '4', NULL, 'outbound', 'Placed', true, current_date, 'D2', NULL, NULL, NULL);
UPDATE public.referrals SET packet_sent_at = now() WHERE id = 'b2aa2000-0000-0000-0000-0000000000b2';

-- Push for the team test: o1, p2 and p3.
INSERT INTO public.notification_preferences (user_id, push_enabled)
SELECT u, true FROM unnest(ARRAY['b2010000-0000-0000-0000-0000000000b2', 'b2040000-0000-0000-0000-0000000000b2',
  'b2050000-0000-0000-0000-0000000000b2']::uuid[]) AS u;
INSERT INTO public.push_tokens (expo_push_token, user_id, platform)
SELECT 'ExponentPushToken[r2' || left(md5(u::text), 12) || ']', u, 'ios'
  FROM unnest(ARRAY['b2010000-0000-0000-0000-0000000000b2', 'b2040000-0000-0000-0000-0000000000b2',
  'b2050000-0000-0000-0000-0000000000b2']::uuid[]) AS u;

-- A discharge handoff, of a type.
CREATE FUNCTION pg_temp.ho(p_type text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'discharged_on', current_date::text, 'discharge_type', p_type,
    'aftercare_plan', 'IOP three evenings a week.', 'contact_name', 'Dana, Admissions',
    'contact_phone', '(541) 555-0100', 'release_attested', true)
$$;
GRANT EXECUTE ON FUNCTION pg_temp.ho(text) TO authenticated;

-- ===========================================================================
-- 1. Initials for the program (D-1)
-- ===========================================================================

SELECT is(ARRAY[public.referral_label_initials('Marlow family - Quinn, 27'), public.referral_label_initials('JR, 34M'),
                public.referral_label_initials('The Rivera family'), public.referral_label_initials('Ana Bea Cruz Dee'),
                public.referral_label_initials('Ana Ruiz ' || chr(8212) || ' mother'), public.referral_label_initials('27, 34'),
                public.referral_label_initials(NULL)],
          ARRAY['M.F.', 'J.', 'R.F.', 'A.B.C.', 'A.R.', '', ''],
          'initials as the app makes them: up to three words before the first dash or comma, small words left out');
SELECT ok(NOT has_function_privilege('authenticated', 'public.referral_label_initials(text)', 'EXECUTE')
          AND NOT has_function_privilege('authenticated', 'public.discharge_fill_outcome(uuid, text, date)', 'EXECUTE')
          AND NOT has_function_privilege('authenticated', 'public.staff_invite_mail_data(jsonb)', 'EXECUTE')
          AND NOT has_function_privilege('anon', 'public.create_center_staff_invite_email(text, text, text)', 'EXECUTE')
          AND has_function_privilege('authenticated', 'public.create_center_staff_invite_email(text, text, text)', 'EXECUTE')
          AND has_function_privilege('authenticated', 'public.resend_center_staff_invite(uuid)', 'EXECUTE')
          AND NOT has_function_privilege('authenticated', 'public.placement_discharge_outcomes()', 'EXECUTE'),
          'helpers are internal; the two invitation RPCs are for signed-in users; the outcome read is the server''s');
SELECT ok((SELECT prosecdef FROM pg_proc WHERE oid = 'public.referrals_placement_lock()'::regprocedure)
          AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'referrals_placement_lock' AND tgrelid = 'public.referrals'::regclass)
          AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'global_partners_placement_channel' AND tgrelid = 'public.global_partners'::regclass),
          'the referral lock and the listing trigger are in place');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2060000-0000-0000-0000-0000000000b2', true);
SELECT is((SELECT client_label FROM public.list_program_placements() WHERE referral_id = 'b2a10000-0000-0000-0000-0000000000b2'),
          'Q.M.', 'the program reads initials, never the practice''s label');
SELECT is((SELECT count(*)::int FROM public.list_program_placements() WHERE client_label ~ '[a-z0-9 ,]'), 0,
          'no program row carries more than initials');

-- ===========================================================================
-- 2. A discharge fills in the practice's outcome (Matt 2026-12-08), D-3
-- ===========================================================================

SELECT lives_ok($$ SELECT public.send_discharge_handoff('b2a10000-0000-0000-0000-0000000000b2', pg_temp.ho('completed')) $$, 'completed');
SELECT lives_ok($$ SELECT public.send_discharge_handoff('b2a20000-0000-0000-0000-0000000000b2', pg_temp.ho('ama')) $$, 'against medical advice');
SELECT lives_ok($$ SELECT public.send_discharge_handoff('b2a30000-0000-0000-0000-0000000000b2', pg_temp.ho('administrative')) $$, 'administrative');
SELECT lives_ok($$ SELECT public.send_discharge_handoff('b2a40000-0000-0000-0000-0000000000b2', pg_temp.ho('stepped_down')) $$, 'stepped down');
SELECT lives_ok($$ SELECT public.send_discharge_handoff('b2a50000-0000-0000-0000-0000000000b2', pg_temp.ho('transferred')) $$, 'transferred');
SELECT lives_ok($$ SELECT public.send_discharge_handoff('b2a60000-0000-0000-0000-0000000000b2', pg_temp.ho('completed')) $$, 'completed after "still enrolled"');
SELECT lives_ok($$ SELECT public.send_discharge_handoff('b2a70000-0000-0000-0000-0000000000b2', pg_temp.ho('ama')) $$, 'ama after a final answer');
SELECT lives_ok($$ SELECT public.send_discharge_handoff('b2a80000-0000-0000-0000-0000000000b2', pg_temp.ho('completed')) $$, 'the earlier of two placements');
SELECT throws_ok($$ SELECT public.send_discharge_handoff('b2a90000-0000-0000-0000-0000000000b2', pg_temp.ho('completed')) $$,
                 'P0002', 'This client is not on your list. The practice may have changed its record.',
                 'D-4: a placement admitted more than a year ago, with no handoff, is outside the program''s window');
SELECT set_config('request.jwt.claim.sub', 'b2070000-0000-0000-0000-0000000000b2', true);
SELECT lives_ok($$ SELECT public.set_planned_discharge('b2aa3000-0000-0000-0000-0000000000b2', current_date + 5) $$,
                'Admissions plans a discharge for the Placed referral still waiting on its admit answer');
RESET ROLE;

CREATE FUNCTION pg_temp.outcome(p_id text) RETURNS text LANGUAGE sql AS $$
  SELECT row(completed, completed_on, still_enrolled, outcome, direction)::text FROM public.referrals
   WHERE id = ('b2a' || p_id || '-0000-0000-0000-0000000000b2')::uuid
$$;
SELECT is(pg_temp.outcome('10000'), row(true, current_date, false, 'Placed', 'outbound')::text,
          'completed: completed, on the discharge date, no longer enrolled; outcome and direction untouched');
SELECT is(pg_temp.outcome('20000'), row(false, NULL::date, false, 'Placed', 'outbound')::text, 'ama: did not complete');
SELECT is(pg_temp.outcome('30000'), row(false, NULL::date, false, 'Placed', 'outbound')::text, 'administrative: did not complete');
SELECT is(pg_temp.outcome('40000'), row(NULL::boolean, NULL::date, true, 'Placed', 'outbound')::text, 'stepped down: still in care');
SELECT is(pg_temp.outcome('50000'), row(NULL::boolean, NULL::date, true, 'Placed', 'outbound')::text, 'transferred: still in care');
SELECT is(pg_temp.outcome('60000'), row(true, current_date, false, 'Placed', 'outbound')::text,
          'a "still enrolled" answer is replaced by the discharge');
SELECT is(pg_temp.outcome('70000'), row(true, current_date - 3, NULL::boolean, 'Placed', 'outbound')::text,
          'a final answer (completed yes or no) is never overwritten');
SELECT is((SELECT count(*)::int FROM public.case_events WHERE case_id = 'b2c10000-0000-0000-0000-0000000000b2' AND kind = 'system'),
          1, 'one timeline line for the handoff, no extra line for the outcome');
SELECT is((SELECT body FROM public.case_events WHERE case_id = 'b2c10000-0000-0000-0000-0000000000b2' AND kind = 'system'),
          'Discharge handoff from Cedar House: successful completion, ' || to_char(current_date, 'Mon FMDD, YYYY')
            || '. The aftercare plan is on the case file.', 'in Matt''s words for the discharge type');
SELECT is(ARRAY[public.discharge_type_label('completed'), public.discharge_type_label('stepped_down'), public.discharge_type_label('transferred'),
                public.discharge_type_label('ama'), public.discharge_type_label('administrative')],
          ARRAY['successful completion', 'stepped down to another level of care', 'transferred',
                'left against medical advice (AMA)', 'administrative discharge'], 'the five discharge labels (Matt 2026-12-08)');

SELECT is((SELECT array_agg(status ORDER BY id) FROM public.cases WHERE id IN ('b2c10000-0000-0000-0000-0000000000b2',
            'b2c20000-0000-0000-0000-0000000000b2', 'b2c30000-0000-0000-0000-0000000000b2', 'b2c40000-0000-0000-0000-0000000000b2',
            'b2c50000-0000-0000-0000-0000000000b2')),
          ARRAY['aftercare', 'aftercare', 'aftercare', 'placed', 'placed'],
          'D-3: completed, ama and administrative move a placed case to aftercare; a step-down or transfer does not');
SELECT is((SELECT status FROM public.cases WHERE id = 'b2c80000-0000-0000-0000-0000000000b2'), 'placed',
          'D-3: not while a later placement on the case (at another program) has no handoff');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2090000-0000-0000-0000-0000000000b2', true);
SELECT lives_ok($$ SELECT public.send_discharge_handoff('b2a81000-0000-0000-0000-0000000000b2', pg_temp.ho('completed')) $$, 'the later one');
RESET ROLE;
SELECT is((SELECT status FROM public.cases WHERE id = 'b2c80000-0000-0000-0000-0000000000b2'), 'aftercare',
          'the case moves when its last placement is discharged');

-- ===========================================================================
-- 3. A referral in the placement record stays as it is (R1, D-2, R5)
-- ===========================================================================

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2010000-0000-0000-0000-0000000000b2', true);
SELECT throws_ok($$ UPDATE public.referrals SET outcome = 'Introduced' WHERE id = 'b2a10000-0000-0000-0000-0000000000b2' $$,
                 '22023', 'A program sent discharge details for this referral, so its direction and outcome stay as they are.',
                 'the outcome of a referral with a handoff cannot change');
SELECT throws_ok($$ UPDATE public.referrals SET direction = 'inbound' WHERE id = 'b2a10000-0000-0000-0000-0000000000b2' $$,
                 '22023', 'A program sent discharge details for this referral, so its direction and outcome stay as they are.',
                 'nor its direction');
SELECT lives_ok($$ UPDATE public.referrals SET note = 'Doing well' WHERE id = 'b2a10000-0000-0000-0000-0000000000b2' $$,
                'its note can change');
SELECT throws_ok($$ UPDATE public.referrals SET outcome = 'Introduced' WHERE id = 'b2aa3000-0000-0000-0000-0000000000b2' $$,
                 '22023', 'A program sent discharge details for this referral, so its direction and outcome stay as they are.',
                 'a planned discharge date locks it too');
SELECT throws_ok($$ UPDATE public.referrals SET outcome = 'Introduced' WHERE id = 'b2aa2000-0000-0000-0000-0000000000b2' $$,
                 '22023', 'This referral is part of the placement record (a packet, an assignment or an admit check), so its direction and outcome stay as they are.',
                 'a referral sent with a packet keeps its outcome');
SELECT lives_ok($$ UPDATE public.referrals SET outcome = 'Placed' WHERE id = 'b2aa2000-0000-0000-0000-0000000000b2' $$,
                'but the admit answer (Placed) is always allowed, as on 1.5 and 1.6');
SELECT lives_ok($$ UPDATE public.referrals SET outcome = 'Introduced', note = 'No bed' WHERE id = 'b2aa1000-0000-0000-0000-0000000000b2' $$,
                'a referral outside the placement record changes freely');
SELECT is((SELECT outcome FROM public.referrals WHERE id = 'b2aa1000-0000-0000-0000-0000000000b2'), 'Introduced', 'and the change is kept');

SELECT throws_ok($$ SELECT public.remove_case_referral('b2a10000-0000-0000-0000-0000000000b2', 'b2c10000-0000-0000-0000-0000000000b2', gen_random_uuid()) $$,
                 '22023', 'A program sent discharge details for this referral, so it stays on the case.',
                 'R1: a referral with a handoff cannot be removed');
SELECT throws_ok($$ SELECT public.remove_case_referral('b2aa3000-0000-0000-0000-0000000000b2', 'b2ca0000-0000-0000-0000-0000000000b2', gen_random_uuid()) $$,
                 '22023', 'A program sent discharge details for this referral, so it stays on the case.',
                 'nor one with a planned discharge date');
SELECT throws_ok($$ SELECT public.remove_case_referral('b2aa4000-0000-0000-0000-0000000000b2', 'b2ca0000-0000-0000-0000-0000000000b2', gen_random_uuid()) $$,
                 '22023', 'The program sees this placement in ReferralFit, so it stays on the case. Change its outcome first if it was not a placement.',
                 'nor a Placed referral the program can see');
SELECT is(public.remove_case_referral('b2aa1000-0000-0000-0000-0000000000b2', 'b2ca0000-0000-0000-0000-0000000000b2', gen_random_uuid()),
          'removed', 'a referral outside the record is removed as before');
SELECT throws_ok($$ SELECT count(*) FROM public.discharge_handoffs $$, '42501', NULL,
                 'the practice cannot read the handoff table directly');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.discharge_handoffs WHERE referral_id = 'b2a10000-0000-0000-0000-0000000000b2'), 1,
          'the handoff is still there');

-- D-2: the handoff stays readable when the referral's partner is no longer
-- the linked one (here: moved to a partner with no listing link).
UPDATE public.referrals SET partner_id = 'b2f30000-0000-0000-0000-0000000000b2' WHERE id = 'b2a10000-0000-0000-0000-0000000000b2';
SELECT set_config('test.ho1', id::text, true) FROM public.discharge_handoffs WHERE referral_id = 'b2a10000-0000-0000-0000-0000000000b2';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2010000-0000-0000-0000-0000000000b2', true);
SELECT is((SELECT row(referral_id, program_name, handoff IS NOT NULL)::text FROM public.list_case_discharges('b2c10000-0000-0000-0000-0000000000b2')),
          row('b2a10000-0000-0000-0000-0000000000b2'::uuid, 'Cedar House', true)::text,
          'D-2: the case still lists the handoff after its partner was unlinked from the listing');
SELECT isnt(public.acknowledge_discharge_handoff(current_setting('test.ho1')::uuid), NULL::timestamptz,
            'and it can be marked received');
SELECT set_config('request.jwt.claim.sub', 'b2040000-0000-0000-0000-0000000000b2', true);
SELECT is((SELECT count(*)::int FROM public.list_case_discharges('b2c10000-0000-0000-0000-0000000000b2')), 0,
          'another practice reads nothing of it');
RESET ROLE;

-- ===========================================================================
-- 4. Referred by links and the lead source (R4, D-1 direction)
-- ===========================================================================

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2010000-0000-0000-0000-0000000000b2', true);
SELECT lives_ok($$ SELECT public.attach_case_referral('b2010000-0000-0000-0000-0000000000b2',
  '{"id": "b2ab1000-0000-0000-0000-0000000000b2", "case_id": "b2cb0000-0000-0000-0000-0000000000b2", "partner_id": "b2f20000-0000-0000-0000-0000000000b2", "direction": "inbound"}',
  '{"id": "b2eb1000-0000-0000-0000-0000000000b2"}') $$, 'Referred by Hill Clinic on a lead with no source');
SELECT is((SELECT row(lead_source, lead_source_detail)::text FROM public.cases WHERE id = 'b2cb0000-0000-0000-0000-0000000000b2'),
          row('Professional referral', 'Hill Clinic')::text, 'it set the lead source');
SELECT throws_ok($$ UPDATE public.referrals SET direction = 'outbound' WHERE id = 'b2ab1000-0000-0000-0000-0000000000b2' $$,
                 '22023', 'Referred by cannot be changed to Referred to. Remove the link and add the partner again as Referred to.',
                 'D-1: a Referred by link never turns into Referred to');
SELECT is(public.remove_case_referral('b2ab1000-0000-0000-0000-0000000000b2', 'b2cb0000-0000-0000-0000-0000000000b2', 'b2ec1000-0000-0000-0000-0000000000b2'),
          'removed', 'the link is removed');
SELECT is((SELECT row(lead_source, lead_source_detail)::text FROM public.cases WHERE id = 'b2cb0000-0000-0000-0000-0000000000b2'),
          row('Unspecified', '')::text, 'R4: the lead source it set goes back to Unspecified');
SELECT is((SELECT body FROM public.case_events WHERE id = 'b2ec1000-0000-0000-0000-0000000000b2'),
          'Removed: Referred by Hill Clinic (lead source set back to Unspecified)', 'and the timeline says so');

SELECT lives_ok($$ SELECT public.attach_case_referral('b2010000-0000-0000-0000-0000000000b2',
  '{"id": "b2ac1000-0000-0000-0000-0000000000b2", "case_id": "b2cc0000-0000-0000-0000-0000000000b2", "partner_id": "b2f20000-0000-0000-0000-0000000000b2", "direction": "inbound"}',
  '{"id": "b2ed1000-0000-0000-0000-0000000000b2"}') $$, 'Referred by on the second lead');
UPDATE public.cases SET lead_source = 'Website' WHERE id = 'b2cc0000-0000-0000-0000-0000000000b2';
SELECT is(public.remove_case_referral('b2ac1000-0000-0000-0000-0000000000b2', 'b2cc0000-0000-0000-0000-0000000000b2', 'b2ee1000-0000-0000-0000-0000000000b2'),
          'removed', 'removed after someone chose another source');
SELECT is((SELECT row(lead_source, b.body)::text FROM public.cases c, public.case_events b
            WHERE c.id = 'b2cc0000-0000-0000-0000-0000000000b2' AND b.id = 'b2ee1000-0000-0000-0000-0000000000b2'),
          row('Website', 'Removed: Referred by Hill Clinic')::text, 'a source someone chose is never changed');
RESET ROLE;

-- ===========================================================================
-- 5. Outcome reports: "still in care" only when the program can send (D-5)
-- ===========================================================================

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2010000-0000-0000-0000-0000000000b2', true);
SELECT is((SELECT row(admitted, still_in_care, unknown_outcome, program_sends_discharges)::text
             FROM public.placement_outcome_report() WHERE partner_id = 'b2f40000-0000-0000-0000-0000000000b2'),
          row(2, 0, 2, false)::text, 'no account at Juniper Ridge can send a discharge: not known, not "still in care"');
RESET ROLE;
INSERT INTO public.center_members (user_id, global_partner_id, role, joined_via)
VALUES ('b20c0000-0000-0000-0000-0000000000b2', 'b2e30000-0000-0000-0000-0000000000b2', 'director', 'claim');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2010000-0000-0000-0000-0000000000b2', true);
SELECT is((SELECT row(admitted, still_in_care, unknown_outcome, program_sends_discharges)::text
             FROM public.placement_outcome_report() WHERE partner_id = 'b2f40000-0000-0000-0000-0000000000b2'),
          row(2, 1, 1, true)::text, 'with a Director: the placement on a case waits on the program; the one without a case is not known');
SELECT is((SELECT row(admitted = still_in_care + completed + stepped_down + left_early + unknown_outcome,
                      completed >= 1, program_sends_discharges)::text
             FROM public.placement_outcome_report() WHERE partner_id = 'b2f10000-0000-0000-0000-0000000000b2'),
          row(true, true, true)::text,
          'Cedar House: each placement counted once; the filled-in outcome never counts twice');
RESET ROLE;

-- ===========================================================================
-- 6. Admins edit the practice's profile (Matt 2026-12-08)
-- ===========================================================================

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2020000-0000-0000-0000-0000000000b2', true);
UPDATE public.orgs SET name = 'Rivera Family Interventions', lead_response_target_minutes = 30 WHERE id = current_setting('test.org_a')::uuid;
SELECT is((SELECT row(name, lead_response_target_minutes)::text FROM public.orgs WHERE id = current_setting('test.org_a')::uuid),
          row('Rivera Family Interventions', 30)::text, 'an admin renames the practice and sets the lead response target');
SELECT isnt(public.rotate_intake_token(), NULL, 'an admin makes a new intake link');
SELECT lives_ok($$ SELECT public.upsert_org_directory_profile('{"name":"Ana Admin","organization":"Riverbend Interventions","types":["Interventionist"]}'::jsonb) $$,
                'an admin manages the directory profile');
SELECT lives_ok($$ SELECT * FROM public.set_listing_coaching((SELECT id FROM public.global_partners WHERE owner_org_id = public.current_org_id()), true, 150, '') $$,
                'and its hourly coaching');
SELECT set_config('request.jwt.claim.sub', 'b2030000-0000-0000-0000-0000000000b2', true);
SELECT throws_ok($$ SELECT public.rotate_intake_token() $$, '42501', 'Only the workspace owner or an admin can make a new intake link',
                 'Staff still cannot');
SELECT throws_ok($$ SELECT public.upsert_org_directory_profile('{"name":"Sam","organization":"Riverbend Interventions","types":["Interventionist"]}'::jsonb) $$,
                 '42501', 'Only the workspace owner or an admin can manage the directory profile', 'nor manage the profile');
UPDATE public.orgs SET name = 'Staff name' WHERE id = current_setting('test.org_a')::uuid;
SELECT is((SELECT name FROM public.orgs WHERE id = current_setting('test.org_a')::uuid), 'Rivera Family Interventions',
          'nor rename the practice');
RESET ROLE;

-- ===========================================================================
-- 7. Marketing confirms beds (Matt 2026-12-08)
-- ===========================================================================

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2080000-0000-0000-0000-0000000000b2', true);
SELECT lives_ok($$ SELECT * FROM public.set_listing_beds('b2e10000-0000-0000-0000-0000000000b2', 2, 1, '', '') $$,
                'Marketing confirms the bed counts');
SELECT throws_ok($$ SELECT * FROM public.list_program_placements() $$, '42501', NULL, 'and still never sees a client');
RESET ROLE;
SELECT ok(public.bed_reminder_eligible('b2080000-0000-0000-0000-0000000000b2', 'b2e10000-0000-0000-0000-0000000000b2'),
          'Marketing gets the bed reminder');

-- ===========================================================================
-- 8. Releases (T-1, T-4) and the case team (T-2)
-- ===========================================================================

CREATE FUNCTION pg_temp.rel(p_extra jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('case_id', 'b2ce0000-0000-0000-0000-0000000000b2', 'signer_name', 'Jordan Rivera', 'client_signed', true,
    'purpose', 'Coordinate care', 'signed_on', (current_date - 1)::text, 'expires_on', (current_date + 90)::text,
    'signed_how', 'paper', 'share_progress', true) || p_extra
$$;
GRANT EXECUTE ON FUNCTION pg_temp.rel(jsonb) TO authenticated;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2010000-0000-0000-0000-0000000000b2', true);
SELECT public.save_case_release(pg_temp.rel('{"id": "b2d10000-0000-0000-0000-0000000000b2", "recipient_kind": "listing", "recipient_listing_id": "b2e40000-0000-0000-0000-0000000000b2"}'));
SELECT public.save_case_release(pg_temp.rel('{"id": "b2d20000-0000-0000-0000-0000000000b2", "recipient_kind": "listing", "recipient_listing_id": "b2e50000-0000-0000-0000-0000000000b2"}'));
SELECT public.save_case_release(pg_temp.rel('{"id": "b2d30000-0000-0000-0000-0000000000b2", "recipient_kind": "listing", "recipient_listing_id": "b2e60000-0000-0000-0000-0000000000b2"}'));
SELECT public.save_case_release(pg_temp.rel(jsonb_build_object('id', 'b2d40000-0000-0000-0000-0000000000b2', 'recipient_kind', 'other',
  'recipient_name', 'Dr. Lee', 'signed_on', (current_date - 100)::text, 'expires_on', (current_date - 10)::text)));
RESET ROLE;
SELECT set_config('referralfit.seed_publish', 'on', true);
UPDATE public.global_partners SET status = 'archived' WHERE id = 'b2e60000-0000-0000-0000-0000000000b2';
SELECT set_config('referralfit.seed_publish', '', true);
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2010000-0000-0000-0000-0000000000b2', true);
SELECT lives_ok($$ SELECT public.save_case_release(pg_temp.rel('{"id": "b2d30000-0000-0000-0000-0000000000b2", "recipient_kind": "listing", "recipient_listing_id": "b2e60000-0000-0000-0000-0000000000b2", "note": "Copy in the file"}')) $$,
                'T-1: a release to a listing no longer live can still be edited when the recipient stays');
SELECT is((SELECT row(recipient_kind, recipient_listing_id, note)::text FROM public.case_releases WHERE id = 'b2d30000-0000-0000-0000-0000000000b2'),
          row('listing', 'b2e60000-0000-0000-0000-0000000000b2'::uuid, 'Copy in the file')::text, 'and keeps its recipient');
SELECT throws_ok($$ SELECT public.save_case_release(pg_temp.rel(jsonb_build_object('id', 'b2d40000-0000-0000-0000-0000000000b2', 'recipient_kind', 'other',
  'recipient_name', 'Dr. Lee', 'signed_on', (current_date - 100)::text, 'expires_on', (current_date + 30)::text))) $$,
                 '42501', 'This release has expired. Record a new release instead.', 'T-4: an expired release cannot be extended');
SELECT lives_ok($$ SELECT public.save_case_release(pg_temp.rel(jsonb_build_object('id', 'b2d40000-0000-0000-0000-0000000000b2', 'recipient_kind', 'other',
  'recipient_name', 'Dr. Lee', 'signed_on', (current_date - 100)::text, 'expires_on', (current_date - 10)::text, 'note', 'Scanned')) ) $$,
                'but its other details can be corrected');

-- T-2: P and Q on the case team.
SELECT is(public.invite_case_team_practice('b2ce0000-0000-0000-0000-0000000000b2', current_setting('test.org_p')::uuid, 'Jordan R.'),
          'invited', 'P invited');
SELECT is(public.invite_case_team_practice('b2ce0000-0000-0000-0000-0000000000b2', current_setting('test.org_q')::uuid), 'invited', 'Q invited');
SELECT set_config('request.jwt.claim.sub', 'b2040000-0000-0000-0000-0000000000b2', true);
SELECT public.respond_case_team_invite('b2ce0000-0000-0000-0000-0000000000b2', true);
SELECT set_config('request.jwt.claim.sub', 'b2050000-0000-0000-0000-0000000000b2', true);
SELECT public.respond_case_team_invite('b2ce0000-0000-0000-0000-0000000000b2', true);
SELECT set_config('request.jwt.claim.sub', 'b2040000-0000-0000-0000-0000000000b2', true);
SELECT lives_ok($$ SELECT public.post_case_team_message('b2b10000-0000-0000-0000-0000000000b2', 'b2ce0000-0000-0000-0000-0000000000b2', 'progress', 'P: attended twice') $$,
                'P posts');
SELECT set_config('request.jwt.claim.sub', 'b2050000-0000-0000-0000-0000000000b2', true);
SELECT is((SELECT count(*)::int FROM public.list_case_team_posts('b2ce0000-0000-0000-0000-0000000000b2')), 0,
          'T-2: Q does not read P''s post');
SELECT is((SELECT last_post_at FROM public.list_shared_cases() WHERE case_id = 'b2ce0000-0000-0000-0000-0000000000b2'), NULL::timestamptz,
          'nor see that P posted');
SELECT set_config('request.jwt.claim.sub', 'b2010000-0000-0000-0000-0000000000b2', true);
SELECT lives_ok($$ SELECT public.post_case_team_message('b2b20000-0000-0000-0000-0000000000b2', 'b2ce0000-0000-0000-0000-0000000000b2', 'progress', 'Home: family meeting Friday') $$,
                'the home practice posts');
SELECT set_config('request.jwt.claim.sub', 'b2050000-0000-0000-0000-0000000000b2', true);
SELECT lives_ok($$ SELECT public.post_case_team_message('b2b30000-0000-0000-0000-0000000000b2', 'b2ce0000-0000-0000-0000-0000000000b2', 'progress', 'Q: session booked') $$,
                'Q posts');
SELECT is((SELECT array_agg(body ORDER BY created_at, body) FROM public.list_case_team_posts('b2ce0000-0000-0000-0000-0000000000b2')),
          ARRAY['Home: family meeting Friday', 'Q: session booked'], 'Q reads the home practice''s posts and its own');
SELECT set_config('request.jwt.claim.sub', 'b2010000-0000-0000-0000-0000000000b2', true);
SELECT is((SELECT count(*)::int FROM public.list_case_team_posts('b2ce0000-0000-0000-0000-0000000000b2')), 3,
          'the home practice reads every post');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.notification_outbox WHERE kind = 'case_team_post'
            AND user_id = 'b2050000-0000-0000-0000-0000000000b2'), 1, 'Q is pushed for the home post only');
SELECT is((SELECT count(*)::int FROM public.notification_outbox WHERE kind = 'case_team_post'
            AND user_id = 'b2010000-0000-0000-0000-0000000000b2'), 1, 'the home practice is pushed for team posts');

-- T-1: J (solo) joins P; J's releases to its copy of Cedar House follow to P's.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2100000-0000-0000-0000-0000000000b2', true);
SELECT public.save_case_release(pg_temp.rel('{"id": "b2d50000-0000-0000-0000-0000000000b2", "case_id": "b2cf0000-0000-0000-0000-0000000000b2", "recipient_kind": "partner", "recipient_partner_id": "b2f60000-0000-0000-0000-0000000000b2"}'));
SELECT public.save_case_release(pg_temp.rel('{"id": "b2d60000-0000-0000-0000-0000000000b2", "case_id": "b2cf0000-0000-0000-0000-0000000000b2", "recipient_kind": "partner", "recipient_partner_id": "b2f60000-0000-0000-0000-0000000000b2"}'));
SELECT public.revoke_case_release('b2d60000-0000-0000-0000-0000000000b2', 'Client asked');
SELECT set_config('request.jwt.claim.sub', 'b2040000-0000-0000-0000-0000000000b2', true);
SELECT set_config('test.code_j', (SELECT code FROM public.create_org_invite()), true);
SELECT set_config('request.jwt.claim.sub', 'b2100000-0000-0000-0000-0000000000b2', true);
SELECT lives_ok($$ SELECT public.accept_org_invite(current_setting('test.code_j')) $$, 'J joins P');
RESET ROLE;
SELECT is((SELECT array_agg(row(recipient_partner_id, revoked_at IS NOT NULL, org_id = current_setting('test.org_p')::uuid)::text ORDER BY id)
             FROM public.case_releases WHERE id IN ('b2d50000-0000-0000-0000-0000000000b2', 'b2d60000-0000-0000-0000-0000000000b2')),
          ARRAY[row('b2f50000-0000-0000-0000-0000000000b2'::uuid, false, true)::text, row('b2f50000-0000-0000-0000-0000000000b2'::uuid, true, true)::text],
          'T-1: both releases (the revoked one too) name P''s Cedar House now');

-- ===========================================================================
-- 9. Invites and account deletion (G-1, G-5)
-- ===========================================================================

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2010000-0000-0000-0000-0000000000b2', true);
SELECT set_config('test.code_a', (SELECT code FROM public.create_org_invite()), true);
SELECT throws_ok($$ SELECT public.prepare_account_deletion() $$, '22023', NULL, 'G-1: an owner with members is refused');
SELECT set_config('request.jwt.claim.sub', 'b20f0000-0000-0000-0000-0000000000b2', true);
SELECT set_config('test.code_s', (SELECT code FROM public.create_org_invite()), true);
SELECT lives_ok($$ SELECT public.prepare_account_deletion() $$, 'a sole owner may go on');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.org_invites WHERE code = current_setting('test.code_a') AND accepted_at IS NULL), 1,
          'the refusal cleared nothing');
SELECT is((SELECT count(*)::int FROM public.org_invites WHERE org_id = current_setting('test.org_s')::uuid), 0,
          'G-1: the sole owner''s open invites were cleared first');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2050000-0000-0000-0000-0000000000b2', true);
SELECT set_config('test.code_q1', (SELECT code FROM public.create_org_invite()), true);
SELECT set_config('request.jwt.claim.sub', 'b20e0000-0000-0000-0000-0000000000b2', true);
SELECT lives_ok($$ SELECT public.delete_own_account() $$, 'an admin of Q deletes their account');
RESET ROLE;
SELECT ok((SELECT expires_at <= now() FROM public.org_invites WHERE code = current_setting('test.code_q1')),
          'G-5: Q''s open invite expired with it');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2050000-0000-0000-0000-0000000000b2', true);
SELECT set_config('test.code_q2', (SELECT code FROM public.create_org_invite()), true);
SELECT set_config('request.jwt.claim.sub', 'b2040000-0000-0000-0000-0000000000b2', true);
SELECT set_config('test.code_p', (SELECT code FROM public.create_org_invite()), true);
SELECT set_config('request.jwt.claim.sub', 'b20d0000-0000-0000-0000-0000000000b2', true);
SELECT lives_ok($$ SELECT public.accept_org_invite(current_setting('test.code_p')) $$, 'the other admin of Q joins P');
RESET ROLE;
SELECT ok((SELECT expires_at <= now() FROM public.org_invites WHERE code = current_setting('test.code_q2')),
          'G-5: Q''s open invite expired when its admin left');
SELECT ok((SELECT expires_at > now() FROM public.org_invites WHERE code = current_setting('test.code_a')),
          'other practices'' invites are untouched');

-- ===========================================================================
-- 10. Program staff invitations by email (Matt 2026-12-08)
-- ===========================================================================

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2060000-0000-0000-0000-0000000000b2', true);
SELECT set_config('test.inv1', (SELECT invite_id::text FROM public.create_center_staff_invite_email('admissions', 'Ana', ' Ana@Cedar.test ')), true);
SELECT isnt(current_setting('test.inv1'), '', 'a Director invites by email');
SELECT isnt((SELECT token FROM public.create_center_staff_invite('marketing', 'Link only')), NULL, 'and makes a link invitation');
SELECT is((SELECT array_agg(coalesce(email, '-') ORDER BY created_at, coalesce(email, '-')) FROM public.list_center_staff_invites()),
          ARRAY['-', 'ana@cedar.test'], 'the Staff page shows where each invitation was emailed');
SELECT is(public.resend_center_staff_invite(current_setting('test.inv1')::uuid), false, 'Send again while the email waits does nothing');
SELECT throws_ok($$ SELECT * FROM public.create_center_staff_invite_email('admissions', '', 'not-an-address') $$,
                 '22023', 'Enter a valid email address.', 'a typo is refused');
SELECT set_config('request.jwt.claim.sub', 'b2080000-0000-0000-0000-0000000000b2', true);
SELECT throws_ok($$ SELECT * FROM public.create_center_staff_invite_email('admissions', '', 'x@cedar.test') $$,
                 '42501', 'Only a Director of the program can manage its staff', 'Marketing cannot invite');
SELECT throws_ok($$ SELECT public.resend_center_staff_invite(current_setting('test.inv1')::uuid) $$,
                 '42501', 'Only a Director of the program can manage its staff', 'nor send again');
RESET ROLE;
SELECT is((SELECT array_agg(row(user_id, data ->> 'to', data ->> 'global_partner_id')::text) FROM public.email_outbox WHERE kind = 'staff_invite'),
          ARRAY[row('b2060000-0000-0000-0000-0000000000b2'::uuid, 'ana@cedar.test', 'b2e10000-0000-0000-0000-0000000000b2')::text],
          'one email, queued with the invitation, for the address only; none for the link invitation');

SELECT set_config('test.mail1', (SELECT id::text FROM public.email_outbox WHERE kind = 'staff_invite'), true);
SELECT set_config('test.prep', (SELECT row_to_json(p)::text FROM public.email_outbox_prepare(current_setting('test.mail1')::uuid) p), true);
SELECT is((current_setting('test.prep')::jsonb ->> 'email'), 'ana@cedar.test', 'it goes to the invited address');
SELECT is((SELECT jsonb_build_object('inviter', d ->> 'inviter_name', 'listing', d ->> 'listing_name', 'role', d ->> 'role', 'days', d -> 'days')
             FROM (SELECT current_setting('test.prep')::jsonb -> 'data' AS d) x),
          '{"inviter": "Dana Ruiz", "listing": "Cedar House", "role": "admissions", "days": 7}'::jsonb,
          'with who invited, the program, the role and the days left');
SELECT is((public.center_staff_invite_for_token(current_setting('test.prep')::jsonb -> 'data' ->> 'link_token')).id,
          current_setting('test.inv1')::uuid, 'the link in the email opens the invitation');
SELECT ok((current_setting('test.prep')::jsonb -> 'data' ->> 'stop_token') ~ '^[0-9a-f]{64}$', 'with a way to stop emails');
UPDATE public.email_outbox SET sent_at = now() WHERE id = current_setting('test.mail1')::uuid;
SELECT ok(NOT ((SELECT data FROM public.email_outbox WHERE id = current_setting('test.mail1')::uuid) ?| ARRAY['to', 'link_token', 'stop_token']),
          'once sent, the address and the link leave the outbox');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2060000-0000-0000-0000-0000000000b2', true);
SELECT is(public.resend_center_staff_invite(current_setting('test.inv1')::uuid), true, 'Send again queues a new email');
RESET ROLE;
UPDATE public.email_outbox SET sent_at = now() WHERE kind = 'staff_invite';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2060000-0000-0000-0000-0000000000b2', true);
SELECT is(public.resend_center_staff_invite(current_setting('test.inv1')::uuid), true, 'and again');
RESET ROLE;
UPDATE public.email_outbox SET sent_at = now() WHERE kind = 'staff_invite';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2060000-0000-0000-0000-0000000000b2', true);
SELECT throws_ok($$ SELECT public.resend_center_staff_invite(current_setting('test.inv1')::uuid) $$,
                 '22023', 'This address got 3 invitations today. Try again tomorrow, or make a link instead.',
                 'the fourth email to one address in a day is refused');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.email_outbox WHERE kind = 'staff_invite'), 3, 'and nothing more was queued');

INSERT INTO public.program_email_suppressions (email_hash, reason) VALUES (public.program_email_hash('stop@cedar.test'), 'unsubscribed');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2060000-0000-0000-0000-0000000000b2', true);
SELECT throws_ok($$ SELECT * FROM public.create_center_staff_invite_email('marketing', '', 'stop@cedar.test') $$,
                 '22023', 'ReferralFit cannot email this address. Make a link instead and send it yourself.',
                 'an address that opted out is never emailed');
SELECT is((SELECT count(*)::int FROM public.list_center_staff_invites()), 2, 'and no invitation was made');
RESET ROLE;
INSERT INTO public.email_outbox (user_id, kind, data)
SELECT 'b2090000-0000-0000-0000-0000000000b2', 'staff_invite',
       jsonb_build_object('global_partner_id', 'b2e20000-0000-0000-0000-0000000000b2', 'email_hash', 'x' || n)
  FROM generate_series(1, 10) AS n;
SELECT is(public.staff_invite_block_message(public.staff_invite_email_block('b2e20000-0000-0000-0000-0000000000b2', 'new@willow.test')),
          'Your program has emailed 10 invitations today. Try again tomorrow, or make a link instead.', 'ten a day per program');
DELETE FROM public.email_outbox WHERE user_id = 'b2090000-0000-0000-0000-0000000000b2';

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2060000-0000-0000-0000-0000000000b2', true);
SELECT public.revoke_center_staff_invite(current_setting('test.inv1')::uuid);
SELECT throws_ok($$ SELECT public.resend_center_staff_invite(current_setting('test.inv1')::uuid) $$,
                 'P0002', 'This invitation is no longer open. Make a new one.', 'a cancelled invitation is not sent again');
RESET ROLE;
INSERT INTO public.email_outbox (user_id, kind, data)
VALUES ('b2060000-0000-0000-0000-0000000000b2', 'staff_invite',
        jsonb_build_object('invite_id', current_setting('test.inv1'), 'to', 'ana@cedar.test'));
SELECT is((SELECT public.email_prepare_problem(o) FROM public.email_outbox o WHERE o.kind = 'staff_invite' AND o.sent_at IS NULL),
          'not_open', 'an email still waiting for a cancelled invitation never goes');

-- ===========================================================================
-- 11. "Remove this manager" tells each removed account (P3)
-- ===========================================================================

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b2010000-0000-0000-0000-0000000000b2', true);
SELECT throws_ok($$ SELECT public.remove_program_manager('b2e20000-0000-0000-0000-0000000000b2', '') $$, '42501', NULL,
                 'only a platform admin removes managers');
SELECT set_config('request.jwt.claim.sub', 'b20b0000-0000-0000-0000-0000000000b2', true);
SELECT throws_ok($$ SELECT public.remove_program_manager('b2e70000-0000-0000-0000-0000000000b2', '') $$, '22023',
                 'No program account manages this listing', 'a listing with no staff is refused');
SELECT is(public.remove_program_manager('b2e20000-0000-0000-0000-0000000000b2', ''), 2, 'both of Willow Creek''s staff removed');
RESET ROLE;
SELECT is((SELECT array_agg(row(user_id, data ->> 'listing_name')::text ORDER BY user_id) FROM public.email_outbox WHERE kind = 'staff_removed'),
          ARRAY[row('b2090000-0000-0000-0000-0000000000b2'::uuid, 'Willow Creek')::text, row('b20a0000-0000-0000-0000-0000000000b2'::uuid, 'Willow Creek')::text],
          'one notice to each removed account, the Director too; nothing for the refused removals');
SELECT is((SELECT p.email FROM public.email_outbox o, public.email_outbox_prepare(o.id) p
            WHERE o.kind = 'staff_removed' AND o.user_id = 'b2090000-0000-0000-0000-0000000000b2'),
          'r2-wd1@example.test', 'it goes to the account''s own address');
INSERT INTO public.center_members (user_id, global_partner_id, role, joined_via)
VALUES ('b20a0000-0000-0000-0000-0000000000b2', 'b2e20000-0000-0000-0000-0000000000b2', 'director', 'claim');
SELECT is((SELECT public.email_prepare_problem(o) FROM public.email_outbox o
            WHERE o.kind = 'staff_removed' AND o.user_id = 'b20a0000-0000-0000-0000-0000000000b2'),
          'rejoined', 'not to someone back on the program before it went');

-- ===========================================================================
-- 12. The sample match ranks two programs (R7)
-- ===========================================================================

SELECT is((SELECT location_preference FROM public.match_profiles m JOIN public.org_members om ON om.org_id = m.org_id
            WHERE om.user_id = 'b2110000-0000-0000-0000-0000000000b2' AND m.is_sample),
          'Away from home', 'the sample match searches away from home');

-- ===========================================================================
-- 13. Requests to a listing archived move to by hand (G-6)
-- ===========================================================================

INSERT INTO public.placement_requests (id, org_id, created_by, payload)
VALUES ('b2a00000-0000-0000-0000-0000000000b2', current_setting('test.org_a')::uuid, 'b2010000-0000-0000-0000-0000000000b2', '{}');
INSERT INTO public.placement_request_recipients (request_id, org_id, partner_id, global_partner_id, channel, rank, program_name)
VALUES ('b2a00000-0000-0000-0000-0000000000b2', current_setting('test.org_a')::uuid, 'b2f10000-0000-0000-0000-0000000000b2',
        'b2e10000-0000-0000-0000-0000000000b2', 'portal', 1, 'Cedar House');
SELECT set_config('referralfit.seed_publish', 'on', true);
UPDATE public.global_partners SET status = 'archived' WHERE id = 'b2e10000-0000-0000-0000-0000000000b2';
SELECT set_config('referralfit.seed_publish', '', true);
SELECT is((SELECT channel FROM public.placement_request_recipients WHERE request_id = 'b2a00000-0000-0000-0000-0000000000b2'),
          'manual', 'G-6: an open portal request to an archived listing is asked by hand');

SELECT * FROM finish();
ROLLBACK;
