-- Focused coverage for 20261208170000_placement_outcome_reports.sql
-- (placement outcome reports per program partner for a practice).
-- Run after a local migration reset with: supabase test db
--
-- This file is never pasted into production.

BEGIN;
SELECT plan(22);

-- Actors
--   oa1  owner of practice A      oa2  Staff of practice A
--   ob1  owner of practice B      cd1  Director of Cedar House (L1)
-- Practice A:
--   P1 Cedar House (linked to listing L1)   P2 Hill Clinic (not linked)
--   P3 a sample program (left out)
--   R1  admitted today, nothing since            -> still in care (waiting on the program)
--   R2  handoff completed                        -> completed
--   R3  handoff stepped_down                     -> stepped down
--   R4  handoff transferred                      -> stepped down
--   R5  handoff ama                              -> left early
--   R6  handoff administrative                   -> left early
--   R7  admitted 2026-12-07, nothing since       -> not known (before handoffs existed)
--   R8  not admitted                             -> sent only
--   R9  outcome Placed, admitted not answered, referred 400 days ago -> not known
--   R10 check-in: completed                      -> completed
--   R11 handoff completed, check-in said left    -> completed (the handoff wins)
--   R12 inbound from P1                          -> not counted
--   S1  P2 admitted today, nothing since         -> not known (no listing, no handoff coming)
--   S2  P2 check-in still enrolled, today        -> still in care
--   S3  P2 check-in left before completing       -> left early
--   S4  P2 pending                               -> sent only
--   S5  P2 still enrolled, check-in 200 days ago -> not known
--   X1  P3 (sample) admitted                     -> not counted
-- Practice B: PB1 Cedar House (L1); RB admitted, handoff completed.
INSERT INTO auth.users (id, email)
VALUES
  ('0c710000-0000-0000-0000-00000000000c', 'outcomes-oa1@example.test'),
  ('0c720000-0000-0000-0000-00000000000c', 'outcomes-oa2@example.test'),
  ('0c730000-0000-0000-0000-00000000000c', 'outcomes-ob1@example.test'),
  ('0c740000-0000-0000-0000-00000000000c', 'outcomes-cd1@example.test');

SELECT set_config('test.org_a', org_id::text, true) FROM public.org_members WHERE user_id = '0c710000-0000-0000-0000-00000000000c';
SELECT set_config('test.org_b', org_id::text, true) FROM public.org_members WHERE user_id = '0c730000-0000-0000-0000-00000000000c';
UPDATE public.org_members SET org_id = current_setting('test.org_a')::uuid, role = 'member', display_name = 'Staff'
 WHERE user_id = '0c720000-0000-0000-0000-00000000000c';
UPDATE public.orgs SET name = 'Rivera Interventions' WHERE id = current_setting('test.org_a')::uuid;
UPDATE public.orgs SET name = 'Bay Coaching' WHERE id = current_setting('test.org_b')::uuid;

INSERT INTO public.global_partners (id, name, organization, types, city, state, status, verified_at)
VALUES ('0c7e0000-0000-0000-0000-00000000000c', 'Admissions', 'Cedar House', ARRAY['Inpatient'], 'Bend', 'OR', 'active', now());
-- Cedar House has a Director in ReferralFit, so it can send discharges
-- (rule 3 needs one, 20261208180000).
INSERT INTO public.center_members (user_id, global_partner_id, role, joined_via)
VALUES ('0c740000-0000-0000-0000-00000000000c', '0c7e0000-0000-0000-0000-00000000000c', 'director', 'claim');

SELECT set_config('referralfit.sample_seed', 'on', true);
INSERT INTO public.partners (id, owner_id, name, organization, types, global_partner_id, is_sample)
VALUES
  ('0c7f1000-0000-0000-0000-00000000000c', '0c710000-0000-0000-0000-00000000000c', 'Admissions', 'Cedar House', ARRAY['Inpatient'], '0c7e0000-0000-0000-0000-00000000000c', false),
  ('0c7f2000-0000-0000-0000-00000000000c', '0c710000-0000-0000-0000-00000000000c', 'Intake', 'Hill Clinic', ARRAY['Outpatient'], NULL, false),
  ('0c7f3000-0000-0000-0000-00000000000c', '0c710000-0000-0000-0000-00000000000c', 'Intake', 'Sample Ranch', ARRAY['Inpatient'], NULL, true),
  ('0c7fb000-0000-0000-0000-00000000000c', '0c730000-0000-0000-0000-00000000000c', 'Admissions', 'Cedar House', ARRAY['Inpatient'], '0c7e0000-0000-0000-0000-00000000000c', false);
SELECT set_config('referralfit.sample_seed', '', true);
INSERT INTO public.cases (id, owner_id, title, status)
VALUES ('0c7c1000-0000-0000-0000-00000000000c', '0c710000-0000-0000-0000-00000000000c', 'Rivera family', 'placed'),
       ('0c7cb000-0000-0000-0000-00000000000c', '0c730000-0000-0000-0000-00000000000c', 'Bay family', 'placed');

CREATE FUNCTION pg_temp.ref(p_n text, p_owner text, p_partner text, p_direction text, p_on date, p_outcome text,
                             p_admitted boolean, p_admitted_on date, p_completed boolean, p_enrolled boolean,
                             p_check_in timestamptz, p_case text)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.referrals (id, owner_id, partner_id, direction, referred_on, client_label, outcome, admitted,
                                admitted_on, completed, still_enrolled, last_check_in_at, case_id)
  VALUES (('0c7a' || p_n || '-0000-0000-0000-00000000000c')::uuid, ('0c7' || p_owner || '0000-0000-0000-0000-00000000000c')::uuid,
          ('0c7f' || p_partner || '000-0000-0000-0000-00000000000c')::uuid, p_direction, p_on, 'Client ' || p_n, p_outcome,
          p_admitted, p_admitted_on, p_completed, p_enrolled, p_check_in,
          CASE WHEN p_case IS NULL THEN NULL ELSE ('0c7c' || p_case || '000-0000-0000-0000-00000000000c')::uuid END)
$$;

SELECT pg_temp.ref('0001', '1', '1', 'outbound', current_date, 'Placed', true, current_date, NULL, NULL, NULL, '1');
SELECT pg_temp.ref('0002', '1', '1', 'outbound', current_date - 50, 'Placed', true, current_date - 48, NULL, NULL, NULL, '1');
SELECT pg_temp.ref('0003', '1', '1', 'outbound', current_date - 40, 'Placed', true, current_date - 39, NULL, NULL, NULL, '1');
SELECT pg_temp.ref('0004', '1', '1', 'outbound', current_date - 30, 'Placed', true, current_date - 29, NULL, NULL, NULL, '1');
SELECT pg_temp.ref('0005', '1', '1', 'outbound', current_date - 20, 'Placed', true, current_date - 19, NULL, NULL, NULL, '1');
SELECT pg_temp.ref('0006', '1', '1', 'outbound', current_date - 10, 'Placed', true, current_date - 9, NULL, NULL, NULL, '1');
-- Admitted the day before handoffs existed (an absolute date, so the
-- check holds whenever the suite runs; the referral date stays relative).
SELECT pg_temp.ref('0007', '1', '1', 'outbound', current_date - 45, 'Placed', true, DATE '2026-12-07', NULL, NULL, NULL, '1');
SELECT pg_temp.ref('0008', '1', '1', 'outbound', current_date - 5, 'Introduced', false, NULL, NULL, NULL, NULL, '1');
SELECT pg_temp.ref('0009', '1', '1', 'outbound', current_date - 400, 'Placed', NULL, NULL, NULL, NULL, NULL, NULL);
SELECT pg_temp.ref('0010', '1', '1', 'outbound', current_date - 60, 'Placed', true, current_date - 58, true, false, now(), '1');
SELECT pg_temp.ref('0011', '1', '1', 'outbound', current_date - 70, 'Placed', true, current_date - 68, false, false, now(), '1');
SELECT pg_temp.ref('0012', '1', '1', 'inbound', current_date - 3, 'Placed', true, current_date - 3, NULL, NULL, NULL, NULL);
SELECT pg_temp.ref('0101', '1', '2', 'outbound', current_date, 'Placed', true, current_date, NULL, NULL, NULL, '1');
SELECT pg_temp.ref('0102', '1', '2', 'outbound', current_date - 15, 'Placed', true, current_date - 14, NULL, true, now(), '1');
SELECT pg_temp.ref('0103', '1', '2', 'outbound', current_date - 25, 'Placed', true, current_date - 24, false, false, now(), '1');
SELECT pg_temp.ref('0104', '1', '2', 'outbound', current_date - 2, 'Pending', NULL, NULL, NULL, NULL, NULL, NULL);
SELECT pg_temp.ref('0105', '1', '2', 'outbound', current_date - 300, 'Placed', true, current_date - 298, NULL, true, now() - interval '200 days', NULL);
SELECT pg_temp.ref('0201', '1', '3', 'outbound', current_date - 8, 'Placed', true, current_date - 7, NULL, NULL, NULL, NULL);
SELECT pg_temp.ref('0301', '3', 'b', 'outbound', current_date - 12, 'Placed', true, current_date - 11, NULL, NULL, NULL, 'b');

-- Handoffs as the program would have sent them (inserted directly; the send
-- path is covered by discharge_handoffs_test).
INSERT INTO public.discharge_handoffs (referral_id, global_partner_id, discharged_on, discharge_type, aftercare_plan,
                                       contact_name, contact_phone, release_attested_at)
SELECT ('0c7a' || n || '-0000-0000-0000-00000000000c')::uuid, '0c7e0000-0000-0000-0000-00000000000c', current_date - 1, t,
       'IOP three evenings a week.', 'Dana, Admissions', '(541) 555-0100', now()
  FROM (VALUES ('0002', 'completed'), ('0003', 'stepped_down'), ('0004', 'transferred'), ('0005', 'ama'),
               ('0006', 'administrative'), ('0011', 'completed'), ('0301', 'completed')) v(n, t);

-- ===========================================================================
-- 1. Grants
-- ===========================================================================

SELECT ok(NOT has_function_privilege('anon', 'public.placement_outcome_report(date, uuid)', 'EXECUTE')
          AND NOT has_function_privilege('public', 'public.placement_outcome_report(date, uuid)', 'EXECUTE')
          AND has_function_privilege('authenticated', 'public.placement_outcome_report(date, uuid)', 'EXECUTE'),
          'signed-in members call the report; anon does not');
SELECT is((SELECT prosecdef FROM pg_proc WHERE oid = 'public.placement_outcome_report(date, uuid)'::regprocedure), true,
          'the report is a definer function (the handoffs table has no client grants)');

-- ===========================================================================
-- 2. Each bucket, all time
-- ===========================================================================

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '0c710000-0000-0000-0000-00000000000c', true);

SELECT is((SELECT array_agg(partner_id ORDER BY sent DESC) FROM public.placement_outcome_report()),
          ARRAY['0c7f1000-0000-0000-0000-00000000000c', '0c7f2000-0000-0000-0000-00000000000c']::uuid[],
          'one row per program with outbound referrals, most sent first; the sample program is left out');
SELECT is((SELECT row(sent, admitted, still_in_care, completed, stepped_down, left_early, unknown_outcome, program_reported)::text
             FROM public.placement_outcome_report() WHERE partner_id = '0c7f1000-0000-0000-0000-00000000000c'),
          row(11, 10, 1, 3, 2, 2, 2, 6)::text,
          'Cedar House: 11 sent (inbound left out), 10 admitted: 1 in care, 3 completed, 2 stepped down, 2 left early, 2 not known; 6 from handoffs');
SELECT is((SELECT still_in_care + completed + stepped_down + left_early + unknown_outcome
             FROM public.placement_outcome_report() WHERE partner_id = '0c7f1000-0000-0000-0000-00000000000c'), 10,
          'every admitted client is in exactly one bucket');
SELECT is((SELECT row(partner_name, global_partner_id, practice_name, last_referred_on)::text
             FROM public.placement_outcome_report() WHERE partner_id = '0c7f1000-0000-0000-0000-00000000000c'),
          row('Cedar House', '0c7e0000-0000-0000-0000-00000000000c'::uuid, 'Rivera Interventions', current_date)::text,
          'with the program''s name, its listing, the practice''s name and the last referral date');
SELECT is((SELECT row(sent, admitted, still_in_care, completed, stepped_down, left_early, unknown_outcome, program_reported)::text
             FROM public.placement_outcome_report() WHERE partner_id = '0c7f2000-0000-0000-0000-00000000000c'),
          row(5, 4, 1, 0, 0, 1, 2, 0)::text,
          'Hill Clinic (no listing): check-ins only; nothing recorded or a stale check-in is not known');
SELECT is((SELECT global_partner_id FROM public.placement_outcome_report() WHERE partner_id = '0c7f2000-0000-0000-0000-00000000000c'),
          NULL::uuid, 'a partner not linked to a listing has no listing id');

-- Discharge types one at a time (since the day of each referral).
SELECT is((SELECT row(completed, stepped_down, left_early)::text FROM public.placement_outcome_report(current_date - 10)
            WHERE partner_id = '0c7f1000-0000-0000-0000-00000000000c'),
          row(0, 0, 1)::text, 'administrative discharge counts as left early');
SELECT is((SELECT row(completed, stepped_down, left_early)::text FROM public.placement_outcome_report(current_date - 20)
            WHERE partner_id = '0c7f1000-0000-0000-0000-00000000000c'),
          row(0, 0, 2)::text, 'left against advice counts as left early');
SELECT is((SELECT row(completed, stepped_down, left_early)::text FROM public.placement_outcome_report(current_date - 30)
            WHERE partner_id = '0c7f1000-0000-0000-0000-00000000000c'),
          row(0, 1, 2)::text, 'transferred counts as stepped down or transferred');
SELECT is((SELECT row(completed, stepped_down, left_early)::text FROM public.placement_outcome_report(current_date - 40)
            WHERE partner_id = '0c7f1000-0000-0000-0000-00000000000c'),
          row(0, 2, 2)::text, 'stepped down counts as stepped down or transferred');
SELECT is((SELECT row(completed, stepped_down, left_early)::text FROM public.placement_outcome_report(current_date - 50)
            WHERE partner_id = '0c7f1000-0000-0000-0000-00000000000c'),
          row(1, 2, 2)::text, 'completed counts as completed');
SELECT is((SELECT row(completed, left_early, program_reported)::text FROM public.placement_outcome_report(current_date - 70)
            WHERE partner_id = '0c7f1000-0000-0000-0000-00000000000c'),
          row(3, 2, 6)::text, 'a check-in completion counts; a handoff wins over a check-in that said they left');

-- ===========================================================================
-- 3. Period filter (by referral date)
-- ===========================================================================

SELECT is((SELECT row(sent, admitted, unknown_outcome)::text FROM public.placement_outcome_report(current_date - 364)
            WHERE partner_id = '0c7f1000-0000-0000-0000-00000000000c'),
          row(10, 9, 1)::text, 'the last 365 days leave out the referral from 400 days ago');
SELECT is((SELECT row(sent, admitted, unknown_outcome)::text FROM public.placement_outcome_report(current_date - 299)
            WHERE partner_id = '0c7f2000-0000-0000-0000-00000000000c'),
          row(4, 3, 1)::text, 'a period that starts after Hill Clinic''s referral from 300 days ago leaves it out');
SELECT is((SELECT count(*)::int FROM public.placement_outcome_report(current_date + 1)), 0,
          'a period with no referrals returns no rows');
SELECT is((SELECT array_agg(partner_id) FROM public.placement_outcome_report(NULL, '0c7f2000-0000-0000-0000-00000000000c')),
          ARRAY['0c7f2000-0000-0000-0000-00000000000c']::uuid[], 'one program by partner id (the partner sheet)');

-- ===========================================================================
-- 4. Workspace isolation
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', '0c720000-0000-0000-0000-00000000000c', true);
SELECT is((SELECT string_agg(row(partner_id, sent, admitted, completed)::text, ',' ORDER BY partner_id) FROM public.placement_outcome_report()),
          '(0c7f1000-0000-0000-0000-00000000000c,11,10,3),(0c7f2000-0000-0000-0000-00000000000c,5,4,0)',
          'Staff see the same report as the owner (it is not money)');

SELECT set_config('request.jwt.claim.sub', '0c730000-0000-0000-0000-00000000000c', true);
SELECT is((SELECT string_agg(row(partner_id, sent, admitted, completed, practice_name)::text, ',') FROM public.placement_outcome_report()),
          '(0c7fb000-0000-0000-0000-00000000000c,1,1,1,"Bay Coaching")',
          'another practice sees only its own referrals to the same program');
SELECT is((SELECT count(*)::int FROM public.placement_outcome_report(NULL, '0c7f1000-0000-0000-0000-00000000000c')), 0,
          'and nothing when it asks for practice A''s partner by id');

SELECT set_config('request.jwt.claim.sub', '', true);
SELECT is((SELECT count(*)::int FROM public.placement_outcome_report()), 0, 'no signed-in user, no rows');

SELECT * FROM finish();
ROLLBACK;
