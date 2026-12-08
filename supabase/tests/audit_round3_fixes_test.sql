-- Focused coverage for 20261208190000_audit_round3_fixes.sql (ReferralFit
-- 1.7, third and fourth audits: database fixes).
-- Run after a local migration reset with: supabase test db
--
-- This file is never pasted into production.

BEGIN;
SELECT plan(65);

-- Actors (all ids end in c3)
--   o1 owner of practice A    so1 sole owner of practice S
--   cd1 Director of Cedar House (L1)    wd1 Director of Willow Creek (L2)
--   m1 Director of Pine Lodge (L3) by an approved claim, m2 Admissions there
--   pad platform admin
INSERT INTO auth.users (id, email)
VALUES
  ('c3010000-0000-0000-0000-0000000000c3', 'r3-o1@example.test'),
  ('c3020000-0000-0000-0000-0000000000c3', 'r3-cd1@example.test'),
  ('c3030000-0000-0000-0000-0000000000c3', 'r3-wd1@example.test'),
  ('c3040000-0000-0000-0000-0000000000c3', 'r3-pad@example.test'),
  ('c3050000-0000-0000-0000-0000000000c3', 'r3-m1@example.test'),
  ('c3060000-0000-0000-0000-0000000000c3', 'r3-m2@example.test'),
  ('c3070000-0000-0000-0000-0000000000c3', 'r3-so1@example.test');
INSERT INTO public.platform_admins (user_id) VALUES ('c3040000-0000-0000-0000-0000000000c3');

INSERT INTO public.global_partners (id, name, organization, types, city, state, status, verified_at)
VALUES
  ('c3e10000-0000-0000-0000-0000000000c3', 'Admissions', 'Cedar House', ARRAY['Inpatient'], 'Bend', 'OR', 'active', now()),
  ('c3e20000-0000-0000-0000-0000000000c3', 'Admissions', 'Willow Creek', ARRAY['Inpatient'], 'Salem', 'OR', 'active', now()),
  ('c3e30000-0000-0000-0000-0000000000c3', 'Admissions', 'Pine Lodge', ARRAY['Inpatient'], 'Eugene', 'OR', 'active', now());
INSERT INTO public.center_members (user_id, global_partner_id, role, joined_via)
VALUES ('c3020000-0000-0000-0000-0000000000c3', 'c3e10000-0000-0000-0000-0000000000c3', 'director', 'claim'),
       ('c3030000-0000-0000-0000-0000000000c3', 'c3e20000-0000-0000-0000-0000000000c3', 'director', 'claim'),
       ('c3050000-0000-0000-0000-0000000000c3', 'c3e30000-0000-0000-0000-0000000000c3', 'director', 'claim');
INSERT INTO public.center_members (user_id, global_partner_id, role, joined_via)
VALUES ('c3060000-0000-0000-0000-0000000000c3', 'c3e30000-0000-0000-0000-0000000000c3', 'admissions', 'invite');
INSERT INTO public.program_claim_requests (id, user_id, global_partner_id, contact_name, status, decided_at)
VALUES ('c3d10000-0000-0000-0000-0000000000c3', 'c3050000-0000-0000-0000-0000000000c3', 'c3e30000-0000-0000-0000-0000000000c3',
        'Mo', 'approved', now());

INSERT INTO public.partners (id, owner_id, name, organization, types, global_partner_id)
VALUES
  ('c3f10000-0000-0000-0000-0000000000c3', 'c3010000-0000-0000-0000-0000000000c3', 'Admissions', 'Cedar House', ARRAY['Inpatient'], 'c3e10000-0000-0000-0000-0000000000c3'),
  ('c3f30000-0000-0000-0000-0000000000c3', 'c3010000-0000-0000-0000-0000000000c3', 'Admissions', 'Willow Creek', ARRAY['Inpatient'], 'c3e20000-0000-0000-0000-0000000000c3'),
  ('c3f40000-0000-0000-0000-0000000000c3', 'c3010000-0000-0000-0000-0000000000c3', 'Intake', 'Hill Clinic', ARRAY['Outpatient'], NULL),
  ('c3f50000-0000-0000-0000-0000000000c3', 'c3070000-0000-0000-0000-0000000000c3', 'Admissions', 'Cedar House', ARRAY['Inpatient'], 'c3e10000-0000-0000-0000-0000000000c3');

-- Cases: B4 (check-ins), TW (twins), OP (another program later), PL
-- (planned discharge only), FR (no discharge details), S1 (practice S),
-- SD (step-down), RA (readmission at the same program), LC and LS (admit
-- answer after a handoff: left care, step-down).
INSERT INTO public.cases (id, owner_id, title, status)
VALUES ('c3c10000-0000-0000-0000-0000000000c3', 'c3010000-0000-0000-0000-0000000000c3', 'B4', 'placed'),
       ('c3c20000-0000-0000-0000-0000000000c3', 'c3010000-0000-0000-0000-0000000000c3', 'TW', 'placed'),
       ('c3c30000-0000-0000-0000-0000000000c3', 'c3010000-0000-0000-0000-0000000000c3', 'OP', 'placed'),
       ('c3c40000-0000-0000-0000-0000000000c3', 'c3010000-0000-0000-0000-0000000000c3', 'PL', 'placed'),
       ('c3c50000-0000-0000-0000-0000000000c3', 'c3010000-0000-0000-0000-0000000000c3', 'FR', 'engaged'),
       ('c3c60000-0000-0000-0000-0000000000c3', 'c3070000-0000-0000-0000-0000000000c3', 'S1', 'placed'),
       ('c3c70000-0000-0000-0000-0000000000c3', 'c3010000-0000-0000-0000-0000000000c3', 'SD', 'placed'),
       ('c3c80000-0000-0000-0000-0000000000c3', 'c3010000-0000-0000-0000-0000000000c3', 'RA', 'placed'),
       ('c3c90000-0000-0000-0000-0000000000c3', 'c3010000-0000-0000-0000-0000000000c3', 'LC', 'placed'),
       ('c3ca0000-0000-0000-0000-0000000000c3', 'c3010000-0000-0000-0000-0000000000c3', 'LS', 'placed');

CREATE FUNCTION pg_temp.ref(p_id text, p_owner text, p_partner text, p_case text, p_outcome text, p_admitted boolean,
                            p_admitted_on date, p_completed boolean)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.referrals (id, owner_id, partner_id, direction, referred_on, client_label, outcome, admitted, admitted_on,
                                completed, case_id)
  VALUES (('c3a' || p_id || '-0000-0000-0000-0000000000c3')::uuid, ('c30' || p_owner || '0000-0000-0000-0000-0000000000c3')::uuid,
          ('c3f' || p_partner || '0000-0000-0000-0000-0000000000c3')::uuid, 'outbound',
          coalesce(p_admitted_on, current_date) - 1, 'Client ' || p_id, p_outcome, p_admitted, p_admitted_on, p_completed,
          ('c3c' || p_case || '0000-0000-0000-0000-0000000000c3')::uuid)
$$;
SELECT pg_temp.ref('10000', '1', '1', '1', 'Pending', NULL, NULL, NULL);
SELECT pg_temp.ref('20000', '1', '1', '2', 'Placed', true, current_date - 20, NULL);
SELECT pg_temp.ref('21000', '1', '1', '2', 'Placed', true, current_date - 20, NULL);
SELECT pg_temp.ref('30000', '1', '1', '3', 'Placed', true, current_date - 20, NULL);
SELECT pg_temp.ref('31000', '1', '3', '3', 'Placed', true, current_date - 10, NULL);
SELECT pg_temp.ref('40000', '1', '1', '4', 'Placed', NULL, NULL, NULL);
SELECT pg_temp.ref('50000', '1', '4', '5', 'Placed', true, current_date - 40, true);
SELECT pg_temp.ref('51000', '1', '4', '5', 'Introduced', NULL, NULL, NULL);
SELECT pg_temp.ref('52000', '1', '4', '5', 'Pending', NULL, NULL, NULL);
SELECT pg_temp.ref('60000', '7', '5', '6', 'Placed', true, current_date - 5, NULL);
SELECT pg_temp.ref('70000', '1', '1', '7', 'Pending', NULL, NULL, NULL);
SELECT pg_temp.ref('80000', '1', '1', '8', 'Placed', true, current_date - 30, NULL);
SELECT pg_temp.ref('81000', '1', '1', '8', 'Placed', true, current_date - 5, NULL);
SELECT pg_temp.ref('90000', '1', '1', '9', 'Placed', NULL, NULL, NULL);
SELECT pg_temp.ref('91000', '1', '1', 'a', 'Placed', NULL, NULL, NULL);
UPDATE public.referrals SET packet_sent_at = now() WHERE id = 'c3a52000-0000-0000-0000-0000000000c3';

-- A discharge handoff, of a type.
CREATE FUNCTION pg_temp.ho(p_type text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'discharged_on', current_date::text, 'discharge_type', p_type,
    'aftercare_plan', 'IOP three evenings a week.', 'contact_name', 'Dana, Admissions',
    'contact_phone', '(541) 555-0100', 'release_attested', true)
$$;
GRANT EXECUTE ON FUNCTION pg_temp.ho(text) TO authenticated;

-- The HINT of the error a statement raises, or 'no error'.
CREATE FUNCTION pg_temp.hint(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v text;
BEGIN
  EXECUTE p_sql;
  RETURN 'no error';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS v = PG_EXCEPTION_HINT;
  RETURN v;
END
$$;
GRANT EXECUTE ON FUNCTION pg_temp.hint(text) TO authenticated;

CREATE FUNCTION pg_temp.outcome(p_id text) RETURNS text LANGUAGE sql AS $$
  SELECT row(completed, completed_on, still_enrolled)::text FROM public.referrals
   WHERE id = ('c3a' || p_id || '-0000-0000-0000-0000000000c3')::uuid
$$;

-- ===========================================================================
-- 0. Shape
-- ===========================================================================

SELECT ok((SELECT bool_and(prosecdef) FROM pg_proc
            WHERE oid IN ('public.referrals_keep_discharge_outcome()'::regprocedure,
                          'public.referrals_keep_discharge_on_delete()'::regprocedure))
          AND NOT has_function_privilege('authenticated', 'public.referrals_keep_discharge_outcome()', 'EXECUTE')
          AND NOT has_function_privilege('authenticated', 'public.referrals_keep_discharge_on_delete()', 'EXECUTE')
          AND NOT has_function_privilege('authenticated', 'public.discharge_deliver(uuid, uuid, text, text, date)', 'EXECUTE'),
          'the new trigger functions run as their owner and nobody calls them');
SELECT ok(EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'referrals_keep_discharge_outcome' AND tgrelid = 'public.referrals'::regclass)
          AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'referrals_keep_discharge_on_delete' AND tgrelid = 'public.referrals'::regclass)
          AND (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_trigger t
                 JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = ANY (t.tgattr::int2[])
                WHERE t.tgname = 'referrals_placement_lock' AND t.tgrelid = 'public.referrals'::regclass)
              = ARRAY['admitted', 'direction', 'outcome'],
          'the triggers are in place; the placement lock also watches admitted');
SELECT ok((SELECT prosecdef FROM pg_proc WHERE oid = 'public.referral_left_care(uuid)'::regprocedure)
          AND NOT has_function_privilege('anon', 'public.referral_left_care(uuid)', 'EXECUTE')
          AND has_function_privilege('authenticated', 'public.referral_left_care(uuid)', 'EXECUTE')
          AND NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.schedule_placement_check_ins(uuid)'::regprocedure),
          'D4-1: referral_left_care runs as its owner for signed-in callers; the scheduler still runs as the caller');
SELECT is((SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_trigger t
             JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = ANY (t.tgattr::int2[])
            WHERE t.tgname = 'referrals_keep_discharge_outcome' AND t.tgrelid = 'public.referrals'::regclass),
          ARRAY['completed', 'completed_on'], 'D4-3: the keep-outcome trigger also watches completed_on');

-- ===========================================================================
-- 1. A handoff ends the placement's check-ins (B-4)
-- ===========================================================================

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'c3010000-0000-0000-0000-0000000000c3', true);
SELECT is(public.record_placement_outcome('c3a10000-0000-0000-0000-0000000000c3',
            jsonb_build_object('admitted', true, 'admitted_on', (current_date - 3)::text, 'outcome', 'Placed'), NULL),
          3, 'the admit answer makes the 7, 30 and 90 day check-ins');
SELECT set_config('request.jwt.claim.sub', 'c3020000-0000-0000-0000-0000000000c3', true);
SELECT lives_ok($$ SELECT public.send_discharge_handoff('c3a10000-0000-0000-0000-0000000000c3', pg_temp.ho('completed')) $$,
                'Cedar House sends the discharge');
RESET ROLE;
SELECT is((SELECT array_agg(row(check_in_days, status, completed_at IS NOT NULL)::text ORDER BY check_in_days) FROM public.follow_ups
            WHERE referral_id = 'c3a10000-0000-0000-0000-0000000000c3' AND kind = 'check_in'),
          ARRAY[row(7, 'skipped', true)::text, row(30, 'skipped', true)::text, row(90, 'skipped', true)::text],
          'B-4: a completed discharge skips the open check-ins on that referral');
SELECT is((SELECT count(*)::int FROM public.follow_ups
            WHERE case_id = 'c3c10000-0000-0000-0000-0000000000c3' AND status = 'open'),
          1, 'the one open step on the case is the call about the aftercare plan');
SELECT is((SELECT count(*)::int FROM public.follow_ups WHERE referral_id = 'c3a10000-0000-0000-0000-0000000000c3' AND status = 'open'),
          0, 'nothing open is left on the referral (every build loads open steps only)');
SELECT is(pg_temp.outcome('10000'), row(true, current_date, false)::text, 'the discharge filled in completed');

-- After a step-down the client is still in care: the check-ins stay open.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'c3010000-0000-0000-0000-0000000000c3', true);
SELECT is(public.record_placement_outcome('c3a70000-0000-0000-0000-0000000000c3',
            jsonb_build_object('admitted', true, 'admitted_on', (current_date - 3)::text, 'outcome', 'Placed'), NULL),
          3, 'another admission gets its three check-ins');
SELECT set_config('request.jwt.claim.sub', 'c3020000-0000-0000-0000-0000000000c3', true);
SELECT lives_ok($$ SELECT public.send_discharge_handoff('c3a70000-0000-0000-0000-0000000000c3', pg_temp.ho('stepped_down')) $$,
                'Cedar House sends a step-down');
RESET ROLE;
SELECT is((SELECT array_agg(row(check_in_days, status)::text ORDER BY check_in_days) FROM public.follow_ups
            WHERE referral_id = 'c3a70000-0000-0000-0000-0000000000c3' AND kind = 'check_in'),
          ARRAY[row(7, 'open')::text, row(30, 'open')::text, row(90, 'open')::text],
          'B-4: check-ins continue after a step-down (the practice can still record the completion)');
SELECT set_config('test.ci7', id::text, true) FROM public.follow_ups
 WHERE referral_id = 'c3a10000-0000-0000-0000-0000000000c3' AND check_in_days = 7;

-- An old build answers the 7-day check-in it still had: "Still enrolled".
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'c3010000-0000-0000-0000-0000000000c3', true);
SELECT lives_ok(format($$ SELECT public.record_placement_outcome('c3a10000-0000-0000-0000-0000000000c3',
  '{"still_enrolled": true, "completed": null, "completed_on": null, "family_experience": 4, "check_in": true}',
  jsonb_build_object('id', %L, 'status', 'done')) $$, current_setting('test.ci7')),
  'an old build''s "Still enrolled" answer is saved without an error');
RESET ROLE;
SELECT is(pg_temp.outcome('10000'), row(true, current_date, false)::text,
          'the completed answer, its date and still enrolled stay as the discharge set them');
SELECT is((SELECT row(family_experience, last_check_in_at IS NOT NULL)::text FROM public.referrals
            WHERE id = 'c3a10000-0000-0000-0000-0000000000c3'),
          row(4, true)::text, 'the rest of the answer is saved');
SELECT is((SELECT status FROM public.follow_ups WHERE id = current_setting('test.ci7')::uuid), 'done',
          'and the check-in it answered is done');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'c3010000-0000-0000-0000-0000000000c3', true);
SELECT lives_ok($$ UPDATE public.referrals SET completed = NULL, completed_on = NULL, still_enrolled = true
                    WHERE id = 'c3a10000-0000-0000-0000-0000000000c3' $$,
                'a direct write of the same answer (the offline queue) succeeds');
RESET ROLE;
SELECT is(pg_temp.outcome('10000'), row(true, current_date, false)::text, 'and keeps the completed answer too');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'c3010000-0000-0000-0000-0000000000c3', true);
UPDATE public.referrals SET completed = false WHERE id = 'c3a10000-0000-0000-0000-0000000000c3';
UPDATE public.referrals SET completed = NULL WHERE id = 'c3a50000-0000-0000-0000-0000000000c3';
RESET ROLE;
SELECT is((SELECT completed FROM public.referrals WHERE id = 'c3a10000-0000-0000-0000-0000000000c3'), false,
          'the practice can still change completed yes to no');
SELECT is((SELECT completed FROM public.referrals WHERE id = 'c3a50000-0000-0000-0000-0000000000c3'), NULL::boolean,
          'with no handoff, completed can be cleared as before');
UPDATE public.referrals SET completed = true WHERE id = 'c3a10000-0000-0000-0000-0000000000c3';

-- D4-3: a stale "Completed" answer does not move the discharge date.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'c3010000-0000-0000-0000-0000000000c3', true);
SELECT lives_ok(format($$ SELECT public.record_placement_outcome('c3a10000-0000-0000-0000-0000000000c3',
  jsonb_build_object('completed', true, 'completed_on', %L, 'still_enrolled', false, 'check_in', true), NULL) $$,
  (current_date - 9)::text),
  'D4-3: a stale "Completed" check-in answer is saved without an error');
RESET ROLE;
SELECT is(pg_temp.outcome('10000'), row(true, current_date, false)::text,
          'and the completed date stays the discharge date');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'c3010000-0000-0000-0000-0000000000c3', true);
UPDATE public.referrals SET completed_on = current_date - 9 WHERE id = 'c3a10000-0000-0000-0000-0000000000c3';
RESET ROLE;
SELECT is(pg_temp.outcome('10000'), row(true, current_date, false)::text,
          'so does a direct write of the date alone');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'c3010000-0000-0000-0000-0000000000c3', true);
SELECT public.record_placement_outcome('c3a70000-0000-0000-0000-0000000000c3',
  jsonb_build_object('completed', true, 'completed_on', (current_date - 1)::text, 'still_enrolled', false), NULL);
SELECT public.record_placement_outcome('c3a70000-0000-0000-0000-0000000000c3',
  jsonb_build_object('completed', true, 'completed_on', (current_date - 2)::text, 'still_enrolled', false), NULL);
RESET ROLE;
SELECT is(pg_temp.outcome('70000'), row(true, current_date - 2, false)::text,
          'after a step-down the practice records the completion and can correct its date');

-- ===========================================================================
-- 2. Twins to the same listing do not hold the case in placed (A-3)
-- ===========================================================================

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'c3020000-0000-0000-0000-0000000000c3', true);
SELECT lives_ok($$ SELECT public.send_discharge_handoff('c3a20000-0000-0000-0000-0000000000c3', pg_temp.ho('completed')) $$,
                'Cedar House sends the discharge for one of two referrals to it');
SELECT lives_ok($$ SELECT public.send_discharge_handoff('c3a30000-0000-0000-0000-0000000000c3', pg_temp.ho('completed')) $$,
                'and for a client later placed at Willow Creek');
RESET ROLE;
SELECT is((SELECT status FROM public.cases WHERE id = 'c3c20000-0000-0000-0000-0000000000c3'), 'aftercare',
          'A-3: a later twin (another referral to the same listing) does not keep the case in placed');
SELECT is((SELECT status FROM public.cases WHERE id = 'c3c30000-0000-0000-0000-0000000000c3'), 'placed',
          'a later placement at another program still does');
SELECT is((SELECT count(*)::int FROM public.case_events
            WHERE case_id = 'c3c20000-0000-0000-0000-0000000000c3' AND kind = 'status_change'),
          1, 'with its timeline line');

-- D4-2: a readmission at the same program (admitted strictly later) does.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'c3020000-0000-0000-0000-0000000000c3', true);
SELECT lives_ok($$ SELECT public.send_discharge_handoff('c3a80000-0000-0000-0000-0000000000c3', pg_temp.ho('completed')) $$,
                'Cedar House sends the discharge for a first stay; the client was readmitted there since');
RESET ROLE;
SELECT is((SELECT status FROM public.cases WHERE id = 'c3c80000-0000-0000-0000-0000000000c3'), 'placed',
          'D4-2: a later readmission at the same program keeps the case in placed');

-- ===========================================================================
-- 2b. No new check-ins after the client left care (D4-1)
-- ===========================================================================

-- Both referrals are Placed with no admit answer yet, so no check-ins exist
-- when the handoff comes.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'c3020000-0000-0000-0000-0000000000c3', true);
SELECT lives_ok($$ SELECT public.send_discharge_handoff('c3a90000-0000-0000-0000-0000000000c3', pg_temp.ho('ama')) $$,
                'Cedar House sends a discharge against advice before the practice answered the admit question');
SELECT lives_ok($$ SELECT public.send_discharge_handoff('c3a91000-0000-0000-0000-0000000000c3', pg_temp.ho('stepped_down')) $$,
                'and a step-down for another client');
SELECT is(public.referral_left_care('c3a90000-0000-0000-0000-0000000000c3'), false,
          'referral_left_care says nothing to another workspace');
SELECT set_config('request.jwt.claim.sub', 'c3010000-0000-0000-0000-0000000000c3', true);
SELECT is(ARRAY[public.referral_left_care('c3a90000-0000-0000-0000-0000000000c3'),
                public.referral_left_care('c3a91000-0000-0000-0000-0000000000c3')],
          ARRAY[true, false], 'referral_left_care: yes after against advice, no after a step-down');
SELECT is(public.record_placement_outcome('c3a90000-0000-0000-0000-0000000000c3',
            jsonb_build_object('admitted', true, 'admitted_on', (current_date - 3)::text, 'outcome', 'Placed'), NULL),
          0, 'D4-1: the admit answer after the client left care makes no check-ins, without an error');
SELECT is(public.schedule_placement_check_ins('c3a90000-0000-0000-0000-0000000000c3'), 0,
          'nor does the scheduler called on its own');
RESET ROLE;
SELECT is((SELECT row(r.admitted, r.admitted_on, (SELECT count(*) FROM public.follow_ups f
                                                    WHERE f.referral_id = r.id AND f.kind = 'check_in'))::text
             FROM public.referrals r WHERE r.id = 'c3a90000-0000-0000-0000-0000000000c3'),
          row(true, current_date - 3, 0)::text, 'the admit answer is saved and no check-in exists');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'c3010000-0000-0000-0000-0000000000c3', true);
SELECT is(public.record_placement_outcome('c3a91000-0000-0000-0000-0000000000c3',
            jsonb_build_object('admitted', true, 'admitted_on', (current_date - 3)::text, 'outcome', 'Placed'), NULL),
          3, 'after a step-down the admit answer makes the three check-ins as before');
RESET ROLE;

-- ===========================================================================
-- 3. A referral with discharge details stays admitted (A-4)
-- ===========================================================================

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'c3020000-0000-0000-0000-0000000000c3', true);
SELECT lives_ok($$ SELECT public.set_planned_discharge('c3a40000-0000-0000-0000-0000000000c3', current_date + 5) $$,
                'Cedar House plans a discharge for a Placed referral with no admit answer');
SELECT set_config('request.jwt.claim.sub', 'c3010000-0000-0000-0000-0000000000c3', true);
SELECT throws_ok($$ UPDATE public.referrals SET admitted = false WHERE id = 'c3a10000-0000-0000-0000-0000000000c3' $$,
                 '22023', 'A program sent discharge details for this referral, so it stays recorded as admitted.',
                 'A-4: admitted cannot change to no after a handoff');
SELECT throws_ok($$ UPDATE public.referrals SET admitted = NULL WHERE id = 'c3a10000-0000-0000-0000-0000000000c3' $$,
                 '22023', 'A program sent discharge details for this referral, so it stays recorded as admitted.',
                 'nor to unknown');
SELECT is(pg_temp.hint($$ UPDATE public.referrals SET admitted = false WHERE id = 'c3a10000-0000-0000-0000-0000000000c3' $$),
          'discharge', 'with HINT discharge');
SELECT throws_ok($$ SELECT public.record_placement_outcome('c3a40000-0000-0000-0000-0000000000c3', '{"admitted": false, "outcome_note": "No"}', NULL) $$,
                 '22023', 'A program sent discharge details for this referral, so it stays recorded as admitted.',
                 'the admit answer "not admitted" is refused once a planned date was set');
SELECT lives_ok($$ UPDATE public.referrals SET admitted = true, note = 'Doing well' WHERE id = 'c3a10000-0000-0000-0000-0000000000c3' $$,
                'other writes go through');
SELECT is(public.record_placement_outcome('c3a40000-0000-0000-0000-0000000000c3',
            jsonb_build_object('admitted', true, 'admitted_on', (current_date - 2)::text, 'outcome', 'Placed'), NULL),
          3, 'the admit answer "admitted" is allowed');
SELECT lives_ok($$ UPDATE public.referrals SET admitted = false WHERE id = 'c3a51000-0000-0000-0000-0000000000c3' $$,
                'a referral with no discharge details changes as before');
RESET ROLE;

-- A row that lost its admit answer before this migration (the trigger is
-- set aside to make one) stays on the program's list.
ALTER TABLE public.referrals DISABLE TRIGGER referrals_placement_lock;
UPDATE public.referrals SET admitted = false WHERE id = 'c3a10000-0000-0000-0000-0000000000c3';
UPDATE public.referrals SET admitted = NULL, outcome = 'Introduced' WHERE id = 'c3a40000-0000-0000-0000-0000000000c3';
ALTER TABLE public.referrals ENABLE TRIGGER referrals_placement_lock;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'c3020000-0000-0000-0000-0000000000c3', true);
SELECT is((SELECT array_agg(referral_id ORDER BY referral_id) FROM public.list_program_placements()
            WHERE referral_id IN ('c3a10000-0000-0000-0000-0000000000c3', 'c3a40000-0000-0000-0000-0000000000c3')),
          ARRAY['c3a10000-0000-0000-0000-0000000000c3', 'c3a40000-0000-0000-0000-0000000000c3']::uuid[],
          'A-4: referrals with a handoff or a planned date stay on the program''s list');
SELECT is((SELECT count(*)::int FROM public.list_program_placements() WHERE referral_id = 'c3a51000-0000-0000-0000-0000000000c3'),
          0, 'a referral with no discharge details and no admission does not show');
RESET ROLE;
ALTER TABLE public.referrals DISABLE TRIGGER referrals_placement_lock;
UPDATE public.referrals SET admitted = true WHERE id = 'c3a10000-0000-0000-0000-0000000000c3';
ALTER TABLE public.referrals ENABLE TRIGGER referrals_placement_lock;

-- ===========================================================================
-- 4. A referral with discharge details is not deleted (A-5, A-note)
-- ===========================================================================

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'c3010000-0000-0000-0000-0000000000c3', true);
SELECT throws_ok($$ DELETE FROM public.referrals WHERE id = 'c3a10000-0000-0000-0000-0000000000c3' $$,
                 '22023', 'A program sent discharge details for this referral, so it stays on the case.',
                 'A-5: a referral with a handoff cannot be deleted directly');
SELECT is(pg_temp.hint($$ DELETE FROM public.referrals WHERE id = 'c3a10000-0000-0000-0000-0000000000c3' $$),
          'discharge', 'with HINT discharge');
SELECT throws_ok($$ DELETE FROM public.referrals WHERE id = 'c3a40000-0000-0000-0000-0000000000c3' $$,
                 '22023', 'A program sent discharge details for this referral, so it stays on the case.',
                 'nor one with a planned discharge date');
SELECT throws_ok($$ DELETE FROM public.partners WHERE id = 'c3f10000-0000-0000-0000-0000000000c3' $$,
                 '22023', 'A program sent discharge details for this referral, so it stays on the case.',
                 'nor by deleting its partner (the delete cascades)');
SELECT lives_ok($$ DELETE FROM public.referrals WHERE id = 'c3a51000-0000-0000-0000-0000000000c3' $$,
                'a referral with no discharge details is deleted as before');
SELECT is(pg_temp.hint($$ SELECT public.remove_case_referral('c3a52000-0000-0000-0000-0000000000c3', 'c3c50000-0000-0000-0000-0000000000c3', gen_random_uuid()) $$),
          'placement_record', 'A-note: removing a referral in the placement record is refused with HINT placement_record');
SELECT throws_ok($$ SELECT public.remove_case_referral('c3a52000-0000-0000-0000-0000000000c3', 'c3c50000-0000-0000-0000-0000000000c3', gen_random_uuid()) $$,
                 '22023', 'This referral is part of the placement record (a packet, an assignment or an admit check), so it stays on the case.',
                 'with the same words as before');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.referrals WHERE id IN ('c3a10000-0000-0000-0000-0000000000c3',
            'c3a40000-0000-0000-0000-0000000000c3', 'c3a51000-0000-0000-0000-0000000000c3', 'c3a52000-0000-0000-0000-0000000000c3')),
          3, 'only the referral with no discharge details is gone');

-- ===========================================================================
-- 5. "Remove this manager": the claim decision is the only email (A-1)
-- ===========================================================================

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'c3040000-0000-0000-0000-0000000000c3', true);
SELECT is(public.remove_program_manager('c3e30000-0000-0000-0000-0000000000c3', ''), 2, 'both of Pine Lodge''s staff removed');
RESET ROLE;
SELECT is((SELECT array_agg(row(user_id, kind)::text ORDER BY user_id, kind) FROM public.email_outbox
            WHERE user_id IN ('c3050000-0000-0000-0000-0000000000c3', 'c3060000-0000-0000-0000-0000000000c3')
              AND kind IN ('claim_decision', 'staff_removed')),
          ARRAY[row('c3050000-0000-0000-0000-0000000000c3'::uuid, 'claim_decision')::text,
                row('c3060000-0000-0000-0000-0000000000c3'::uuid, 'staff_removed')::text],
          'A-1: the Director whose claim was declined gets the claim decision only; Admissions gets the notice');
SELECT is((SELECT status FROM public.program_claim_requests WHERE id = 'c3d10000-0000-0000-0000-0000000000c3'), 'declined',
          'the claim is declined as before');

-- ===========================================================================
-- 6. The whole workspace goes with its sole owner (A-5)
-- ===========================================================================

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'c3020000-0000-0000-0000-0000000000c3', true);
SELECT lives_ok($$ SELECT public.send_discharge_handoff('c3a60000-0000-0000-0000-0000000000c3', pg_temp.ho('ama')) $$,
                'Cedar House sends a discharge to practice S');
SELECT set_config('request.jwt.claim.sub', 'c3070000-0000-0000-0000-0000000000c3', true);
SELECT throws_ok($$ DELETE FROM public.referrals WHERE id = 'c3a60000-0000-0000-0000-0000000000c3' $$,
                 '22023', 'A program sent discharge details for this referral, so it stays on the case.',
                 'S cannot delete that referral on its own');
SELECT lives_ok($$ SELECT public.delete_own_account() $$, 'but the sole owner can delete the account and the workspace');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.referrals WHERE id = 'c3a60000-0000-0000-0000-0000000000c3')
            + (SELECT count(*)::int FROM public.discharge_handoffs WHERE referral_id = 'c3a60000-0000-0000-0000-0000000000c3'),
          0, 'the referral and its handoff went with the workspace');

SELECT * FROM finish();
ROLLBACK;
