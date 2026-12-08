-- Coverage for the first audit of the 1.7 build (2026-12-08): the fixes in
-- 20261208160000_audit_round1_fixes.sql and in the 1.7 migrations
-- (20261208100000 practice roles, 20261208110000 program staff roles,
-- 20261208120000 / 20261208130000 releases and case teams).
-- Run after a local migration reset with: supabase test db
--
-- This file is never pasted into production.

BEGIN;
SELECT plan(50);

-- Actors
--   o1 owner of practice A    a1, a2 admins of A    s1 staff of A
--   x1 owner of solo practice X (takes invite codes)
--   b1 owner of practice B    t1 owner of practice T    h1 owner of practice H
--   d1 Director of program L1, m1 its Admissions (d1 also has a solo practice)
--   pa platform admin         c1 claimed L2 and left; c2 Director of L2
--   f1 Director of program LF (refers families)   pm1 only staff of program PL
INSERT INTO auth.users (id, email) VALUES
  ('a1000000-0000-0000-0000-0000000000d8', 'fix-o1@example.test'),
  ('a2000000-0000-0000-0000-0000000000d8', 'fix-a1@example.test'),
  ('a3000000-0000-0000-0000-0000000000d8', 'fix-a2@example.test'),
  ('a4000000-0000-0000-0000-0000000000d8', 'fix-s1@example.test'),
  ('a5000000-0000-0000-0000-0000000000d8', 'fix-x1@example.test'),
  ('a6000000-0000-0000-0000-0000000000d8', 'fix-d1@example.test'),
  ('a7000000-0000-0000-0000-0000000000d8', 'fix-m1@example.test'),
  ('a8000000-0000-0000-0000-0000000000d8', 'fix-pa@example.test'),
  ('a9000000-0000-0000-0000-0000000000d8', 'fix-c1@example.test'),
  ('aa000000-0000-0000-0000-0000000000d8', 'fix-c2@example.test'),
  ('ab000000-0000-0000-0000-0000000000d8', 'fix-t1@example.test'),
  ('ac000000-0000-0000-0000-0000000000d8', 'fix-h1@example.test'),
  ('ad000000-0000-0000-0000-0000000000d8', 'fix-b1@example.test'),
  ('ae000000-0000-0000-0000-0000000000d8', 'fix-pm1@example.test'),
  ('af000000-0000-0000-0000-0000000000d8', 'fix-f1@example.test');
INSERT INTO public.platform_admins (user_id) VALUES ('a8000000-0000-0000-0000-0000000000d8');

SELECT set_config('test.org_a', org_id::text, true) FROM public.org_members WHERE user_id = 'a1000000-0000-0000-0000-0000000000d8';
SELECT set_config('test.org_b', org_id::text, true) FROM public.org_members WHERE user_id = 'ad000000-0000-0000-0000-0000000000d8';
SELECT set_config('test.org_t', org_id::text, true) FROM public.org_members WHERE user_id = 'ab000000-0000-0000-0000-0000000000d8';
SELECT set_config('test.org_h', org_id::text, true) FROM public.org_members WHERE user_id = 'ac000000-0000-0000-0000-0000000000d8';
UPDATE public.org_members SET org_id = current_setting('test.org_a')::uuid, role = 'admin', display_name = 'Ana'
 WHERE user_id IN ('a2000000-0000-0000-0000-0000000000d8', 'a3000000-0000-0000-0000-0000000000d8');
UPDATE public.org_members SET org_id = current_setting('test.org_a')::uuid, role = 'member', display_name = 'Sam'
 WHERE user_id = 'a4000000-0000-0000-0000-0000000000d8';

INSERT INTO public.global_partners (id, name, organization, types, city, state, status, owner_org_id) VALUES
  ('d1000000-0000-0000-0000-0000000000d8', 'Intake', 'Cedar Program', ARRAY['Inpatient'], 'Bend', 'OR', 'active', NULL),
  ('d2000000-0000-0000-0000-0000000000d8', 'Intake', 'Aspen Program', ARRAY['Inpatient'], 'Bend', 'OR', 'active', NULL),
  ('d3000000-0000-0000-0000-0000000000d8', 'Intake', 'Fir Program', ARRAY['Inpatient'], 'Bend', 'OR', 'active', NULL),
  ('d5000000-0000-0000-0000-0000000000d8', 'Tia Tern', 'Tern Coaching', ARRAY['Interventionist'], 'Salem', 'OR', 'active',
   current_setting('test.org_t')::uuid),
  ('d6000000-0000-0000-0000-0000000000d8', 'Admissions', 'Pine Program', ARRAY['Inpatient'], 'Bend', 'OR', 'active', NULL);
INSERT INTO public.center_members (user_id, global_partner_id, role) VALUES
  ('a6000000-0000-0000-0000-0000000000d8', 'd1000000-0000-0000-0000-0000000000d8', 'director'),
  ('aa000000-0000-0000-0000-0000000000d8', 'd2000000-0000-0000-0000-0000000000d8', 'director'),
  ('af000000-0000-0000-0000-0000000000d8', 'd3000000-0000-0000-0000-0000000000d8', 'director'),
  ('ae000000-0000-0000-0000-0000000000d8', 'd6000000-0000-0000-0000-0000000000d8', 'director');
INSERT INTO public.center_members (user_id, global_partner_id, role, joined_via) VALUES
  ('a7000000-0000-0000-0000-0000000000d8', 'd1000000-0000-0000-0000-0000000000d8', 'admissions', 'invite');

-- ===========================================================================
-- S2. A manager's payment on a new case, sent without org_id
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', 'a1000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
INSERT INTO public.cases (id, title, quoted_amount, paid_amount, payment_status)
VALUES ('c1000000-0000-0000-0000-0000000000d8', 'Insert family', 5000, 2000, 'partial');
RESET ROLE;
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status FROM public.case_payments WHERE case_id = 'c1000000-0000-0000-0000-0000000000d8'),
  '2000:partial', 'S2: the owner''s payment on a new case is kept though the row came without org_id'
);
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status FROM public.cases WHERE id = 'c1000000-0000-0000-0000-0000000000d8'),
  '0:quoted', 'S2: with Staff in the workspace, the cases mirror stays blank'
);
SELECT set_config('request.jwt.claim.sub', 'a4000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
INSERT INTO public.cases (id, title, quoted_amount, paid_amount, payment_status)
VALUES ('c2000000-0000-0000-0000-0000000000d8', 'Staff family', 4000, 1000, 'partial');
RESET ROLE;
SELECT ok(
  NOT EXISTS (SELECT 1 FROM public.case_payments WHERE case_id = 'c2000000-0000-0000-0000-0000000000d8'),
  'S2: Staff still cannot set a payment on a new case'
);

-- ===========================================================================
-- C5. Quote-only saves that change the payment record
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', 'a1000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
INSERT INTO public.cases (id, title, quoted_amount) VALUES
  ('c3000000-0000-0000-0000-0000000000d8', 'Quote family', 5000),
  ('c4000000-0000-0000-0000-0000000000d8', 'Plain quote family', NULL);
SELECT public.record_case_payment('c3000000-0000-0000-0000-0000000000d8', 'e3100000-0000-0000-0000-0000000000d8', 2000, 'Deposit');
SELECT is(
  (SELECT payment_status FROM public.save_case_payment('c3000000-0000-0000-0000-0000000000d8', 'e3200000-0000-0000-0000-0000000000d8',
     '{"quoted_amount": 2000}'::jsonb)),
  'paid', 'C5: a lower quote pays the balance off'
);
SELECT is(
  (SELECT kind FROM public.case_events WHERE id = 'e3200000-0000-0000-0000-0000000000d8'),
  'payment', 'C5: that save changed the payment record, so it is a payment entry (owner and admins only)'
);
SELECT lives_ok(
  $$ SELECT * FROM public.save_case_payment('c3000000-0000-0000-0000-0000000000d8', 'e3200000-0000-0000-0000-0000000000d8',
       '{"quoted_amount": 2000}'::jsonb) $$,
  'C5: a retry of the same save is the same request'
);
SELECT public.save_case_payment('c3000000-0000-0000-0000-0000000000d8', 'e3300000-0000-0000-0000-0000000000d8', '{"payment_status": "refunded"}'::jsonb);
SELECT public.save_case_payment('c3000000-0000-0000-0000-0000000000d8', 'e3400000-0000-0000-0000-0000000000d8', '{"payment_status": "none"}'::jsonb);
SELECT is(
  (SELECT kind FROM public.case_events WHERE id = 'e3400000-0000-0000-0000-0000000000d8'),
  'payment', 'C5: a refund set back to none is a payment entry, not "Fee quote cleared"'
);
SELECT public.save_case_payment('c4000000-0000-0000-0000-0000000000d8', 'e3500000-0000-0000-0000-0000000000d8', '{"quoted_amount": 3000}'::jsonb);
SELECT is(
  (SELECT kind || ':' || body FROM public.case_events WHERE id = 'e3500000-0000-0000-0000-0000000000d8'),
  'system:Fee quote: $3,000', 'C5: a quote change with no payment behind it stays a shared quote entry'
);
RESET ROLE;

-- ===========================================================================
-- C4. Overdue per person, on the member's own day
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', '', true);
UPDATE public.orgs SET per_person_view = true WHERE id = current_setting('test.org_a')::uuid;
INSERT INTO public.follow_ups (id, owner_id, org_id, title, due_on, assigned_to)
VALUES ('f1000000-0000-0000-0000-0000000000d8', 'a4000000-0000-0000-0000-0000000000d8', current_setting('test.org_a')::uuid,
        'Call back', current_date, 'a4000000-0000-0000-0000-0000000000d8');
SELECT ok(
  to_regprocedure('public.team_work_by_person(integer)') IS NULL
  AND has_function_privilege('authenticated', 'public.team_work_by_person(integer, date)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.team_work_by_person(integer, date)', 'EXECUTE'),
  'C4: team_work_by_person takes the day (one function, signed-in callers only)'
);
SELECT set_config('request.jwt.claim.sub', 'a1000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
SELECT is(
  (SELECT follow_ups_overdue FROM public.team_work_by_person(30, current_date + 1) WHERE user_id = 'a4000000-0000-0000-0000-0000000000d8'),
  1, 'C4: due today on the server is overdue when the device is already on tomorrow'
);
SELECT is(
  (SELECT follow_ups_overdue FROM public.team_work_by_person(30) WHERE user_id = 'a4000000-0000-0000-0000-0000000000d8'),
  0, 'C4: with no day sent, the server date'
);
SELECT is(
  (SELECT follow_ups_overdue FROM public.team_work_by_person(30, current_date + 9) WHERE user_id = 'a4000000-0000-0000-0000-0000000000d8'),
  0, 'C4: a day far from the server date is ignored'
);
RESET ROLE;

-- ===========================================================================
-- A1. Invites: cancel one; removing or demoting an admin expires them all
-- ===========================================================================

SELECT ok(
  has_function_privilege('authenticated', 'public.revoke_org_invite(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.revoke_org_invite(uuid)', 'EXECUTE')
  AND (SELECT prosecdef FROM pg_proc WHERE oid = 'public.revoke_org_invite(uuid)'::regprocedure),
  'A1: revoke_org_invite exists, runs as definer, for signed-in members only'
);
SELECT set_config('request.jwt.claim.sub', 'a2000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
SELECT set_config('test.code1', code, true) FROM public.create_org_invite();
SELECT set_config('request.jwt.claim.sub', 'a1000000-0000-0000-0000-0000000000d8', true);
SELECT set_config('test.code2', code, true) FROM public.create_org_invite();
RESET ROLE;
SELECT set_config('test.invite1', id::text, true) FROM public.org_invites WHERE code = current_setting('test.code1');
SELECT set_config('test.invite2', id::text, true) FROM public.org_invites WHERE code = current_setting('test.code2');

SELECT set_config('request.jwt.claim.sub', 'a4000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT public.revoke_org_invite(current_setting('test.invite1')::uuid) $$,
  '42501', 'Only the owner or an admin can cancel invites', 'A1: Staff cannot cancel an invite');
SELECT set_config('request.jwt.claim.sub', 'a2000000-0000-0000-0000-0000000000d8', true);
SELECT lives_ok($$ SELECT public.revoke_org_invite(current_setting('test.invite1')::uuid) $$, 'A1: an admin cancels an invite');
RESET ROLE;
SELECT ok((SELECT expires_at <= now() AND accepted_at IS NULL FROM public.org_invites WHERE id = current_setting('test.invite1')::uuid),
  'A1: the cancelled invite is expired, not used');
SELECT set_config('request.jwt.claim.sub', 'a5000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT public.accept_org_invite(current_setting('test.code1')) $$,
  '22023', 'Invite code has expired', 'A1: a cancelled code cannot be used');
SELECT lives_ok($$ SELECT public.accept_org_invite(current_setting('test.code2')) $$, 'A1: another open code still works');
SELECT set_config('request.jwt.claim.sub', 'a1000000-0000-0000-0000-0000000000d8', true);
SELECT throws_ok($$ SELECT public.revoke_org_invite(current_setting('test.invite2')::uuid) $$,
  '22023', 'This invite was already used', 'A1: a used invite cannot be cancelled');
SELECT throws_ok($$ SELECT public.revoke_org_invite('00000000-0000-0000-0000-0000000000d8') $$,
  'P0002', 'Invite not found in your workspace', 'A1: nor one outside the workspace');

-- Removing an admin: every open code stops working, so it cannot bring them back.
SELECT set_config('test.code3', code, true) FROM public.create_org_invite();
SELECT public.remove_org_member('a2000000-0000-0000-0000-0000000000d8');
RESET ROLE;
SELECT ok((SELECT expires_at <= now() FROM public.org_invites WHERE code = current_setting('test.code3')),
  'A1: removing an admin expires the workspace''s open invites');
SELECT set_config('request.jwt.claim.sub', 'a2000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT public.accept_org_invite(current_setting('test.code3')) $$,
  '22023', 'Invite code has expired', 'A1: the removed admin cannot rejoin with a code they saw');

-- Making an admin Staff does the same.
SELECT set_config('request.jwt.claim.sub', 'a1000000-0000-0000-0000-0000000000d8', true);
SELECT set_config('test.code4', code, true) FROM public.create_org_invite();
SELECT public.set_org_member_role('a3000000-0000-0000-0000-0000000000d8', 'member');
RESET ROLE;
SELECT ok((SELECT expires_at <= now() FROM public.org_invites WHERE code = current_setting('test.code4')),
  'A1: making an admin Staff expires the open invites');

-- Removing Staff (who never saw a code) leaves them open.
SELECT set_config('request.jwt.claim.sub', 'a1000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
SELECT set_config('test.code5', code, true) FROM public.create_org_invite();
SELECT public.remove_org_member('a4000000-0000-0000-0000-0000000000d8');
RESET ROLE;
SELECT ok((SELECT expires_at > now() FROM public.org_invites WHERE code = current_setting('test.code5')),
  'A1: removing Staff leaves the open invites alone');

-- ===========================================================================
-- A5. The words for an owner with members
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', 'ad000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
SELECT set_config('test.code_b', code, true) FROM public.create_org_invite();
SELECT set_config('request.jwt.claim.sub', 'a1000000-0000-0000-0000-0000000000d8', true);
SELECT throws_ok($$ SELECT public.accept_org_invite(current_setting('test.code_b')) $$,
  '22023', 'Your workspace has other members. Make one of them the owner (Transfer ownership, in Team settings) or remove them, then join another practice.',
  'A5: an owner with members is told to transfer ownership or remove them before joining');
SELECT throws_ok($$ SELECT public.prepare_account_deletion() $$,
  '22023', 'Your workspace still has 2 other member(s). Make one of them the owner (Transfer ownership, in Team settings) or remove them (each keeps their own workspace), then delete your account.',
  'A5: the same before deleting the account');
SELECT throws_ok($$ SELECT public.delete_own_account() $$,
  '22023', 'Your workspace still has 2 other member(s). Make one of them the owner (Transfer ownership, in Team settings) or remove them (each keeps their own workspace), then delete your account.',
  'A5: delete_own_account gives the same words');
RESET ROLE;

-- ===========================================================================
-- A2, S1. Account deletion: one set of refusals, own row locked
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', 'a6000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT public.prepare_account_deletion() $$,
  '22023', 'You are the only Director of your program, which has 1 other staff member(s) in ReferralFit. Make one of them a Director, or remove them, on the Staff page of the program portal, then delete your account.',
  'A2: the preflight refuses the only Director of a program with staff, before the app removes any file');
SELECT throws_ok($$ SELECT public.delete_own_account() $$,
  '22023', 'You are the only Director of your program, which has 1 other staff member(s) in ReferralFit. Make one of them a Director, or remove them, on the Staff page of the program portal, then delete your account.',
  'A2: as delete_own_account does');
RESET ROLE;
SELECT ok(
  (SELECT prosrc LIKE '%account_deletion_check%' FROM pg_proc WHERE oid = 'public.prepare_account_deletion()'::regprocedure)
  AND (SELECT prosrc LIKE '%account_deletion_check%' FROM pg_proc WHERE oid = 'public.delete_own_account()'::regprocedure)
  AND (SELECT prosrc ~ 'FROM public\.org_members m\s+WHERE m\.user_id = p_user\s+FOR UPDATE'
         FROM pg_proc WHERE oid = 'public.account_deletion_check(uuid)'::regprocedure),
  'S1: both deletion RPCs use the one check, which locks the caller''s membership row first'
);
SELECT ok(
  NOT has_function_privilege('authenticated', 'public.account_deletion_check(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.account_deletion_check(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('service_role', 'public.account_deletion_check(uuid)', 'EXECUTE'),
  'S1: the check itself is not callable by any client'
);

-- ===========================================================================
-- P2. ReferralFit changes program staff from the SQL editor
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', '', true);
SELECT is(public.set_center_staff_role('a7000000-0000-0000-0000-0000000000d8', 'director'), 'director',
  'P2: with no signed-in user (SQL editor), a role can be changed');
SELECT is(public.remove_center_staff('a7000000-0000-0000-0000-0000000000d8'), true,
  'P2: and someone removed');
SELECT set_config('request.jwt.claim.sub', 'ab000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT public.remove_center_staff('a6000000-0000-0000-0000-0000000000d8') $$,
  '42501', 'Only a Director of the program can manage its staff', 'P2: a signed-in stranger still cannot');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true);

-- ===========================================================================
-- P1. Still managed after the account that claimed it left
-- ===========================================================================

INSERT INTO public.program_claim_requests (user_id, global_partner_id, contact_name, status, verified_by, verified_email, decided_at)
VALUES ('a9000000-0000-0000-0000-0000000000d8', 'd2000000-0000-0000-0000-0000000000d8', 'Cleo', 'approved', 'code', 'cleo@aspen.example', now());
SELECT set_config('request.jwt.claim.sub', 'a8000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
SELECT is(
  (SELECT still_managed FROM public.list_program_claim_activity()
    WHERE kind = 'auto_approved' AND global_partner_id = 'd2000000-0000-0000-0000-0000000000d8'),
  true, 'P1: a listing the claimer left but others manage still offers "Remove this manager"'
);
RESET ROLE;
DELETE FROM public.center_members WHERE global_partner_id = 'd2000000-0000-0000-0000-0000000000d8';
SELECT set_config('request.jwt.claim.sub', 'a8000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
SELECT is(
  (SELECT still_managed FROM public.list_program_claim_activity()
    WHERE kind = 'auto_approved' AND global_partner_id = 'd2000000-0000-0000-0000-0000000000d8'),
  false, 'P1: nobody on it: not managed'
);
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true);

-- ===========================================================================
-- D1. Referral rates out of what each release shares
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', 'ab000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
INSERT INTO public.cases (id, title, status) VALUES
  ('c5000000-0000-0000-0000-0000000000d8', 'Full release family', 'consult'),
  ('c6000000-0000-0000-0000-0000000000d8', 'Destination only family', 'placed');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true);
INSERT INTO public.program_referrals (id, from_global_partner_id, from_display, to_org_id, to_display, case_id, consent_attested_at)
VALUES ('b5000000-0000-0000-0000-0000000000d8', 'd3000000-0000-0000-0000-0000000000d8', 'Fir Program',
        current_setting('test.org_t')::uuid, 'Tern Coaching', 'c5000000-0000-0000-0000-0000000000d8', now());
INSERT INTO public.program_referrals (id, from_global_partner_id, from_display, to_org_id, to_display, case_id, consent_attested_at,
                                      scoped_consent, contact_ok, destination_ok, share_progress, release_until)
VALUES ('b6000000-0000-0000-0000-0000000000d8', 'd3000000-0000-0000-0000-0000000000d8', 'Fir Program',
        current_setting('test.org_t')::uuid, 'Tern Coaching', 'c6000000-0000-0000-0000-0000000000d8', now(),
        true, false, true, true, current_date + 30);
SELECT is(
  (SELECT entered_treatment FROM public.program_referral_rows('d3000000-0000-0000-0000-0000000000d8')
    WHERE id = 'b6000000-0000-0000-0000-0000000000d8'),
  false, 'D1: a release that allows the destination makes "entered treatment" known (no destination logged yet)'
);
SELECT set_config('request.jwt.claim.sub', 'af000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
SELECT is(
  (SELECT sent || ':' || shared || ':' || consult_or_intervention || '/' || consult_of || ':' || entered_treatment || '/' || treatment_of
          || ':' || reached_within_24h || '/' || reached_of
     FROM public.program_referral_stats()),
  '2:2:1/1:0/2:0/1',
  'D1: each rate is out of the referrals that share that step (consult 1 of 1, not 1 of 2)'
);
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true);

-- ===========================================================================
-- S3. A release names whoever owns the listing now
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', 'ac000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
INSERT INTO public.cases (id, title) VALUES ('c7000000-0000-0000-0000-0000000000d8', 'Released family');
SELECT public.save_case_release(jsonb_build_object(
  'id', 'b7000000-0000-0000-0000-0000000000d8', 'case_id', 'c7000000-0000-0000-0000-0000000000d8',
  'signer_name', 'Jordan', 'client_signed', true, 'purpose', 'Coordinate care',
  'signed_on', (current_date - 1)::text, 'expires_on', (current_date + 90)::text, 'signed_how', 'paper',
  'recipient_kind', 'listing', 'recipient_listing_id', 'd5000000-0000-0000-0000-0000000000d8', 'share_progress', true));
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT ok(public.case_release_active('c7000000-0000-0000-0000-0000000000d8', current_setting('test.org_t')::uuid),
  'S3: the release opens the gate for the practice that owns the listing');
UPDATE public.global_partners SET owner_org_id = current_setting('test.org_b')::uuid WHERE id = 'd5000000-0000-0000-0000-0000000000d8';
SELECT ok(NOT public.case_release_active('c7000000-0000-0000-0000-0000000000d8', current_setting('test.org_t')::uuid),
  'S3: once the listing changes hands, the practice stored on the release no longer passes');
SELECT ok(public.case_release_active('c7000000-0000-0000-0000-0000000000d8', current_setting('test.org_b')::uuid),
  'S3: the listing''s new owner does');
SELECT set_config('request.jwt.claim.sub', 'ac000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
SELECT is((SELECT array_agg(org_id::text) FROM public.case_team_candidates('c7000000-0000-0000-0000-0000000000d8')),
  ARRAY[current_setting('test.org_b')], 'S3: case teams use the same rule (the new owner is the one to invite)');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true);

-- ===========================================================================
-- D7. A listing whose last staff member leaves
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', 'ac000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
SELECT public.import_global_partner('d6000000-0000-0000-0000-0000000000d8', 'e6000000-0000-0000-0000-0000000000d8');
INSERT INTO public.match_profiles (id, client_label, level_of_care, state, insurance)
VALUES ('e7000000-0000-0000-0000-0000000000d8', 'Stranded family', 'Inpatient', 'OR', 'Aetna');
SELECT public.create_placement_request('e8000000-0000-0000-0000-0000000000d8', 'e7000000-0000-0000-0000-0000000000d8', NULL,
  ARRAY['e6000000-0000-0000-0000-0000000000d8']::uuid[], 24, 'this_week', NULL);
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('test.pine', id::text, true) FROM public.placement_request_recipients
 WHERE request_id = 'e8000000-0000-0000-0000-0000000000d8';
SELECT is((SELECT channel FROM public.placement_request_recipients WHERE id = current_setting('test.pine')::uuid), 'portal',
  'D7: a program with staff answers in the portal');
DELETE FROM public.center_members WHERE user_id = 'ae000000-0000-0000-0000-0000000000d8';
SELECT is((SELECT channel FROM public.placement_request_recipients WHERE id = current_setting('test.pine')::uuid), 'manual',
  'D7: once its last staff member leaves, the waiting request is one asked by hand');
SELECT set_config('request.jwt.claim.sub', 'ac000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
SELECT ok(public.placement_answer_link(current_setting('test.pine')::uuid) ~ '^[0-9a-f]{64}$',
  'D7: so the practice can send the program an answer link');
RESET ROLE;
SELECT ok(
  NOT has_function_privilege('authenticated', 'public.placement_requests_to_manual(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.placement_requests_to_manual(uuid)', 'EXECUTE'),
  'D7: the helper is not callable by clients'
);
SELECT set_config('request.jwt.claim.sub', '', true);

-- ===========================================================================
-- D10. Insurance verification: first answer time, reopened chase
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', 'ac000000-0000-0000-0000-0000000000d8', true);
SET LOCAL ROLE authenticated;
INSERT INTO public.cases (id, title) VALUES ('c8000000-0000-0000-0000-0000000000d8', 'VOB family');
SELECT public.request_vob(jsonb_build_object('id', 'b8000000-0000-0000-0000-0000000000d8',
  'case_id', 'c8000000-0000-0000-0000-0000000000d8', 'program_name', 'Cedar House',
  'follow_up_id', 'f8000000-0000-0000-0000-0000000000d8'));
SELECT public.update_vob_status('b8000000-0000-0000-0000-0000000000d8', jsonb_build_object('status', 'in_network'), NULL);
RESET ROLE;
SELECT is((SELECT status FROM public.follow_ups WHERE id = 'f8000000-0000-0000-0000-0000000000d8'), 'done',
  'D10: the answer closes the chase follow-up');
UPDATE public.vob_requests SET answered_at = now() - interval '2 days' WHERE id = 'b8000000-0000-0000-0000-0000000000d8';
SET LOCAL ROLE authenticated;
SELECT public.update_vob_status('b8000000-0000-0000-0000-0000000000d8', jsonb_build_object('status', 'out_of_network'), NULL);
RESET ROLE;
SELECT ok((SELECT answered_at < now() - interval '1 day' FROM public.vob_requests WHERE id = 'b8000000-0000-0000-0000-0000000000d8'),
  'D10: changing one answer to another keeps when it was first answered');
SET LOCAL ROLE authenticated;
SELECT public.update_vob_status('b8000000-0000-0000-0000-0000000000d8', jsonb_build_object('status', 'pending'), NULL);
RESET ROLE;
SELECT is((SELECT status || ':' || (completed_at IS NULL)::text FROM public.follow_ups WHERE id = 'f8000000-0000-0000-0000-0000000000d8'),
  'open:true', 'D10: back to waiting reopens the chase follow-up');
SELECT ok((SELECT answered_at IS NULL FROM public.vob_requests WHERE id = 'b8000000-0000-0000-0000-0000000000d8'),
  'D10: and clears the answer time');

SELECT * FROM finish();
ROLLBACK;
