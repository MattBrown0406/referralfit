-- Focused coverage for 20261208150000_case_referral_links.sql (referral
-- partners attached to a lead or case from the case file). Run after a local
-- migration reset with: supabase test db
--
-- This file is never pasted into production.

BEGIN;
SELECT plan(40);

-- Actors
--   a1  owner of practice A          a2  member (staff) of practice A
--   b1  owner of practice B
-- Practice A: partners PA (Cedar House) and PC (a contact with no organization), cases K1..K4.
-- Practice B: partner PB, case KB.
INSERT INTO auth.users (id, email)
VALUES
  ('a8100000-0000-0000-0000-0000000000f8', 'caseref-a1@example.test'),
  ('a8200000-0000-0000-0000-0000000000f8', 'caseref-a2@example.test'),
  ('a8300000-0000-0000-0000-0000000000f8', 'caseref-b1@example.test');

SELECT set_config('test.org_a', org_id::text, true) FROM public.org_members WHERE user_id = 'a8100000-0000-0000-0000-0000000000f8';
UPDATE public.org_members SET org_id = current_setting('test.org_a')::uuid, role = 'member', display_name = 'Staff'
 WHERE user_id = 'a8200000-0000-0000-0000-0000000000f8';

-- A helper: the referral payload with fields to override.
CREATE FUNCTION pg_temp.ref(p_extra jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'id', 'f8a10000-0000-0000-0000-0000000000f8',
    'partner_id', 'f8100000-0000-0000-0000-0000000000f8',
    'case_id', 'f8500000-0000-0000-0000-0000000000f8',
    'direction', 'inbound',
    'referred_on', (current_date - 2)::text,
    'client_label', 'R.F.',
    'outcome', 'Introduced',
    'note', 'Called on a Tuesday'
  ) || p_extra
$$;
GRANT EXECUTE ON FUNCTION pg_temp.ref(jsonb) TO authenticated;
CREATE FUNCTION pg_temp.ev(p_id text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('id', p_id, 'occurred_at', now()::text)
$$;
GRANT EXECUTE ON FUNCTION pg_temp.ev(text) TO authenticated;

-- Practice B's rows, made as b1.
SELECT set_config('request.jwt.claim.sub', 'a8300000-0000-0000-0000-0000000000f8', true);
SET LOCAL ROLE authenticated;
INSERT INTO public.partners (id, name, organization, types) VALUES
  ('f8300000-0000-0000-0000-0000000000f8', 'Admissions', 'Other Practice Program', ARRAY['Inpatient']);
INSERT INTO public.cases (id, title) VALUES ('f8900000-0000-0000-0000-0000000000f8', 'B family');
RESET ROLE;

-- Practice A's rows, made as a1.
SELECT set_config('request.jwt.claim.sub', 'a8100000-0000-0000-0000-0000000000f8', true);
SET LOCAL ROLE authenticated;
INSERT INTO public.partners (id, name, organization, types) VALUES
  ('f8100000-0000-0000-0000-0000000000f8', 'Admissions', 'Cedar House', ARRAY['Inpatient']),
  ('f8200000-0000-0000-0000-0000000000f8', 'Dr. Lee', '', ARRAY['Therapist']);
INSERT INTO public.cases (id, title) VALUES
  ('f8500000-0000-0000-0000-0000000000f8', 'Rivera family'),
  ('f8600000-0000-0000-0000-0000000000f8', 'Website family'),
  ('f8700000-0000-0000-0000-0000000000f8', 'Detail family'),
  ('f8800000-0000-0000-0000-0000000000f8', 'Placement family');
UPDATE public.cases SET lead_source = 'Website' WHERE id = 'f8600000-0000-0000-0000-0000000000f8';
UPDATE public.cases SET lead_source_detail = 'Met at the conference' WHERE id = 'f8700000-0000-0000-0000-0000000000f8';

-- ─── 1. Grants ─────────────────────────────────────────────────────────────
SELECT ok(NOT has_function_privilege('anon', 'public.attach_case_referral(uuid, jsonb, jsonb)', 'EXECUTE'), 'anon cannot attach');
SELECT ok(NOT has_function_privilege('anon', 'public.remove_case_referral(uuid, uuid, uuid)', 'EXECUTE'), 'anon cannot remove');
SELECT ok(has_function_privilege('authenticated', 'public.attach_case_referral(uuid, jsonb, jsonb)', 'EXECUTE'), 'members can attach');
SELECT ok(has_function_privilege('authenticated', 'public.remove_case_referral(uuid, uuid, uuid)', 'EXECUTE'), 'members can remove');

-- ─── 2. "Referred by" on a case with no lead source ────────────────────────
SELECT lives_ok($$ SELECT public.attach_case_referral('a8100000-0000-0000-0000-0000000000f8', pg_temp.ref('{}'),
                     pg_temp.ev('f8e10000-0000-0000-0000-0000000000f8')) $$, 'the owner attaches Cedar House as referred by');
SELECT is((SELECT row(partner_id, direction, referred_on, client_label, outcome, note, case_id)::text
             FROM public.referrals WHERE id = 'f8a10000-0000-0000-0000-0000000000f8'),
          row('f8100000-0000-0000-0000-0000000000f8'::uuid, 'inbound', current_date - 2, 'R.F.', 'Introduced',
              'Called on a Tuesday', 'f8500000-0000-0000-0000-0000000000f8'::uuid)::text,
          'an inbound referral row on the case, as sent');
SELECT is((SELECT org_id FROM public.referrals WHERE id = 'f8a10000-0000-0000-0000-0000000000f8'),
          current_setting('test.org_a')::uuid, 'in the practice workspace');
SELECT is((SELECT row(lead_source, lead_source_detail)::text FROM public.cases WHERE id = 'f8500000-0000-0000-0000-0000000000f8'),
          row('Professional referral', 'Cedar House')::text, 'an Unspecified source becomes Professional referral, detail the partner');
SELECT is((SELECT row(kind, body, referral_id)::text FROM public.case_events WHERE id = 'f8e10000-0000-0000-0000-0000000000f8'),
          row('referral', 'Referred by Cedar House (lead source set to Professional referral)',
              'f8a10000-0000-0000-0000-0000000000f8'::uuid)::text, 'the timeline says who referred and that the source was set');
SELECT is((SELECT inbound::int FROM public.partner_balances WHERE partner_id = 'f8100000-0000-0000-0000-0000000000f8'),
          1, 'it counts in the partner''s received referrals');

-- A replay (the answer was lost) adds nothing.
SELECT lives_ok($$ SELECT public.attach_case_referral('a8100000-0000-0000-0000-0000000000f8', pg_temp.ref('{}'),
                     pg_temp.ev('f8e10000-0000-0000-0000-0000000000f8')) $$, 'a replay is accepted');
SELECT is((SELECT count(*)::int FROM public.referrals WHERE case_id = 'f8500000-0000-0000-0000-0000000000f8'), 1, 'still one referral');
SELECT is((SELECT count(*)::int FROM public.case_events WHERE case_id = 'f8500000-0000-0000-0000-0000000000f8' AND kind = 'referral'),
          1, 'still one timeline entry');

-- ─── 3. Staff attaches "Referred to" ───────────────────────────────────────
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', 'a8200000-0000-0000-0000-0000000000f8', true);
SET LOCAL ROLE authenticated;
SELECT lives_ok($$ SELECT public.attach_case_referral('a8200000-0000-0000-0000-0000000000f8',
                     pg_temp.ref('{"id":"f8a20000-0000-0000-0000-0000000000f8","direction":"outbound","outcome":"Pending","note":""}'),
                     pg_temp.ev('f8e20000-0000-0000-0000-0000000000f8')) $$, 'staff attaches Cedar House as referred to');
SELECT is((SELECT row(direction, outcome, owner_id)::text FROM public.referrals WHERE id = 'f8a20000-0000-0000-0000-0000000000f8'),
          row('outbound', 'Pending', 'a8200000-0000-0000-0000-0000000000f8'::uuid)::text, 'an outbound referral by staff');
SELECT is((SELECT body FROM public.case_events WHERE id = 'f8e20000-0000-0000-0000-0000000000f8'),
          'Referred to Cedar House', 'the timeline says where the family was referred');
SELECT is((SELECT row(lead_source, lead_source_detail)::text FROM public.cases WHERE id = 'f8500000-0000-0000-0000-0000000000f8'),
          row('Professional referral', 'Cedar House')::text, 'referred to never touches the lead source');

-- ─── 4. A source someone chose is kept ─────────────────────────────────────
SELECT lives_ok($$ SELECT public.attach_case_referral('a8200000-0000-0000-0000-0000000000f8',
                     pg_temp.ref('{"id":"f8a30000-0000-0000-0000-0000000000f8","case_id":"f8600000-0000-0000-0000-0000000000f8"}'),
                     pg_temp.ev('f8e30000-0000-0000-0000-0000000000f8')) $$, 'referred by on a Website lead');
SELECT is((SELECT row(lead_source, lead_source_detail)::text FROM public.cases WHERE id = 'f8600000-0000-0000-0000-0000000000f8'),
          row('Website', '')::text, 'a chosen lead source is never overwritten');
SELECT is((SELECT body FROM public.case_events WHERE id = 'f8e30000-0000-0000-0000-0000000000f8'),
          'Referred by Cedar House', 'and the timeline does not claim it was set');
SELECT lives_ok($$ SELECT public.attach_case_referral('a8200000-0000-0000-0000-0000000000f8',
                     pg_temp.ref('{"id":"f8a40000-0000-0000-0000-0000000000f8","case_id":"f8700000-0000-0000-0000-0000000000f8","partner_id":"f8200000-0000-0000-0000-0000000000f8"}'),
                     pg_temp.ev('f8e40000-0000-0000-0000-0000000000f8')) $$, 'referred by a contact with no organization');
SELECT is((SELECT row(lead_source, lead_source_detail)::text FROM public.cases WHERE id = 'f8700000-0000-0000-0000-0000000000f8'),
          row('Professional referral', 'Met at the conference')::text, 'the source is set; a detail already typed is kept');
SELECT is((SELECT body FROM public.case_events WHERE id = 'f8e40000-0000-0000-0000-0000000000f8'),
          'Referred by Dr. Lee (lead source set to Professional referral)', 'a partner with no organization goes by its name');

-- ─── 5. Refusals ───────────────────────────────────────────────────────────
SELECT throws_ok($$ SELECT public.attach_case_referral('a8100000-0000-0000-0000-0000000000f8',
                      pg_temp.ref('{"id":"f8a50000-0000-0000-0000-0000000000f8"}'), pg_temp.ev('f8e50000-0000-0000-0000-0000000000f8')) $$,
                 '42501', NULL, 'another account''s id is refused');
SELECT throws_ok($$ SELECT public.attach_case_referral('a8200000-0000-0000-0000-0000000000f8',
                      pg_temp.ref('{"id":"f8a50000-0000-0000-0000-0000000000f8","direction":"sideways"}'), pg_temp.ev('f8e50000-0000-0000-0000-0000000000f8')) $$,
                 '22023', NULL, 'a direction other than by / to is refused');
SELECT throws_ok($$ SELECT public.attach_case_referral('a8200000-0000-0000-0000-0000000000f8',
                      pg_temp.ref('{"id":"f8a50000-0000-0000-0000-0000000000f8","partner_id":"f8300000-0000-0000-0000-0000000000f8"}'), pg_temp.ev('f8e50000-0000-0000-0000-0000000000f8')) $$,
                 '22023', NULL, 'another practice''s partner is refused');
SELECT throws_ok($$ SELECT public.attach_case_referral('a8200000-0000-0000-0000-0000000000f8',
                      pg_temp.ref('{"id":"f8a50000-0000-0000-0000-0000000000f8","case_id":"f8900000-0000-0000-0000-0000000000f8"}'), pg_temp.ev('f8e50000-0000-0000-0000-0000000000f8')) $$,
                 '22023', NULL, 'another practice''s case is refused');
SELECT is((SELECT count(*)::int FROM public.referrals WHERE id = 'f8a50000-0000-0000-0000-0000000000f8'), 0, 'nothing was written by a refusal');

-- ─── 6. Remove ─────────────────────────────────────────────────────────────
SELECT is(public.remove_case_referral('f8a20000-0000-0000-0000-0000000000f8', 'f8500000-0000-0000-0000-0000000000f8', 'f8e60000-0000-0000-0000-0000000000f8'),
          'removed', 'staff removes the referred-to link');
SELECT is((SELECT count(*)::int FROM public.referrals WHERE id = 'f8a20000-0000-0000-0000-0000000000f8'), 0, 'the referral row is gone');
SELECT is((SELECT body FROM public.case_events WHERE id = 'f8e60000-0000-0000-0000-0000000000f8'),
          'Removed: Referred to Cedar House', 'the timeline says it was removed');
SELECT is((SELECT referral_id FROM public.case_events WHERE id = 'f8e20000-0000-0000-0000-0000000000f8'),
          NULL::uuid, 'the earlier entry stays on the timeline, unlinked');
SELECT is(public.remove_case_referral('f8a20000-0000-0000-0000-0000000000f8', 'f8500000-0000-0000-0000-0000000000f8', 'f8e60000-0000-0000-0000-0000000000f8'),
          'missing', 'removing again says it is not there');
SELECT is(public.remove_case_referral('f8a10000-0000-0000-0000-0000000000f8', 'f8600000-0000-0000-0000-0000000000f8', 'f8e70000-0000-0000-0000-0000000000f8'),
          'missing', 'a referral is only removed from its own case');

-- The placement record stays: a packet referral, and one with an admit check.
INSERT INTO public.referrals (id, partner_id, direction, client_label, outcome, case_id, packet_sent_at) VALUES
  ('f8b10000-0000-0000-0000-0000000000f8', 'f8100000-0000-0000-0000-0000000000f8', 'outbound', 'P.F.', 'Introduced',
   'f8800000-0000-0000-0000-0000000000f8', now());
INSERT INTO public.referrals (id, partner_id, direction, client_label, outcome, case_id) VALUES
  ('f8b20000-0000-0000-0000-0000000000f8', 'f8100000-0000-0000-0000-0000000000f8', 'outbound', 'P.F.', 'Introduced',
   'f8800000-0000-0000-0000-0000000000f8');
INSERT INTO public.follow_ups (id, partner_id, referral_id, case_id, title, due_on) VALUES
  ('f8c10000-0000-0000-0000-0000000000f8', 'f8100000-0000-0000-0000-0000000000f8', 'f8b20000-0000-0000-0000-0000000000f8',
   'f8800000-0000-0000-0000-0000000000f8', 'Check in - did they admit?', current_date + 3);
SELECT throws_ok($$ SELECT public.remove_case_referral('f8b10000-0000-0000-0000-0000000000f8', 'f8800000-0000-0000-0000-0000000000f8', 'f8e80000-0000-0000-0000-0000000000f8') $$,
                 '22023', NULL, 'a referral sent with a packet stays');
SELECT throws_ok($$ SELECT public.remove_case_referral('f8b20000-0000-0000-0000-0000000000f8', 'f8800000-0000-0000-0000-0000000000f8', 'f8e80000-0000-0000-0000-0000000000f8') $$,
                 '22023', NULL, 'a referral with an admit check stays');
SELECT is((SELECT count(*)::int FROM public.referrals WHERE case_id = 'f8800000-0000-0000-0000-0000000000f8'), 2, 'both are still there');

-- ─── 7. Another practice sees and removes nothing ──────────────────────────
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', 'a8300000-0000-0000-0000-0000000000f8', true);
SET LOCAL ROLE authenticated;
SELECT is(public.remove_case_referral('f8a10000-0000-0000-0000-0000000000f8', 'f8500000-0000-0000-0000-0000000000f8', 'f8e90000-0000-0000-0000-0000000000f8'),
          'missing', 'another practice cannot remove it');
SELECT is((SELECT count(*)::int FROM public.referrals WHERE id = 'f8a10000-0000-0000-0000-0000000000f8'), 0, 'nor read it');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.referrals WHERE id = 'f8a10000-0000-0000-0000-0000000000f8'), 1, 'it is still there');

SELECT * FROM finish();
ROLLBACK;
