-- Focused coverage for 20261208110000_program_staff_roles.sql (program
-- staff with roles: Director, Admissions, Marketing). Run after a local
-- migration reset with: supabase test db
--
-- This file is never pasted into production.

BEGIN;
SELECT plan(101);

-- Actors
--   d1  claimed L1 (Juniper Ridge Recovery): its first Director
--   a1  joins L1 as Admissions, m1 as Marketing (staff invitations)
--   u2  a signed-in account with no program
--   u3  has a waiting request to claim L2, then joins L1
--   x1  Director of another program, L2
--   p1  owner of practice P (sends a placement request; owns profile L3)
--   s1  platform admin (ReferralFit)
INSERT INTO auth.users (id, email)
VALUES
  ('d1000000-0000-0000-0000-0000000001f7', 'staff-d1@example.test'),
  ('a1000000-0000-0000-0000-0000000001f7', 'staff-a1@example.test'),
  ('a2000000-0000-0000-0000-0000000001f7', 'staff-m1@example.test'),
  ('a3000000-0000-0000-0000-0000000001f7', 'staff-u2@example.test'),
  ('a4000000-0000-0000-0000-0000000001f7', 'staff-u3@example.test'),
  ('a5000000-0000-0000-0000-0000000001f7', 'staff-x1@example.test'),
  ('b1000000-0000-0000-0000-0000000001f7', 'staff-p1@example.test'),
  ('a9000000-0000-0000-0000-0000000001f7', 'staff-admin@example.test');
INSERT INTO public.platform_admins (user_id) VALUES ('a9000000-0000-0000-0000-0000000001f7');
SELECT set_config('test.org_p', org_id::text, true) FROM public.org_members WHERE user_id = 'b1000000-0000-0000-0000-0000000001f7';

INSERT INTO public.global_partners (id, name, organization, types, city, state, status, verified_at, owner_org_id)
VALUES
  ('e1000000-0000-0000-0000-0000000001f7', 'Admissions', 'Juniper Ridge Recovery', ARRAY['Inpatient'], 'Bend', 'OR', 'active', now(), NULL),
  ('e2000000-0000-0000-0000-0000000001f7', 'Intake', 'Cedar House', ARRAY['Detox'], 'Salem', 'OR', 'active', now(), NULL),
  ('e3000000-0000-0000-0000-0000000001f7', 'Dana Cole', 'Cascade Interventions', ARRAY['Interventionist'], 'Portland', 'OR', 'active', now(),
   current_setting('test.org_p')::uuid);
INSERT INTO public.center_members (user_id, global_partner_id)
VALUES ('d1000000-0000-0000-0000-0000000001f7', 'e1000000-0000-0000-0000-0000000001f7'),
       ('a5000000-0000-0000-0000-0000000001f7', 'e2000000-0000-0000-0000-0000000001f7');
INSERT INTO public.program_claim_requests (user_id, global_partner_id, contact_name)
VALUES ('a4000000-0000-0000-0000-0000000001f7', 'e2000000-0000-0000-0000-0000000001f7', 'Uma');

-- ===========================================================================
-- A. Schema, grants, the role table
-- ===========================================================================

SELECT is(
  (SELECT role || ':' || joined_via FROM public.center_members WHERE user_id = 'd1000000-0000-0000-0000-0000000001f7'),
  'director:claim',
  'whoever claims a listing is its Director'
);
SELECT throws_ok(
  $$ UPDATE public.center_members SET role = 'owner' WHERE user_id = 'd1000000-0000-0000-0000-0000000001f7' $$,
  '23514', NULL, 'only director, admissions or marketing'
);
SELECT throws_ok(
  $$ INSERT INTO public.center_members (user_id, global_partner_id)
     VALUES ('a3000000-0000-0000-0000-0000000001f7', 'e1000000-0000-0000-0000-0000000001f7') $$,
  '23505', NULL, 'a listing is still claimed once: a second claim of it cannot land'
);
SELECT ok(
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.center_staff_invites'::regclass)
  AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p(priv)
                   WHERE has_table_privilege('authenticated', 'public.center_staff_invites', p.priv)
                      OR has_table_privilege('anon', 'public.center_staff_invites', p.priv))
  AND NOT has_table_privilege('authenticated', 'public.center_members', 'UPDATE')
  AND NOT has_table_privilege('authenticated', 'public.center_members', 'INSERT')
  AND NOT has_table_privilege('authenticated', 'public.center_members', 'DELETE'),
  'invitations are reached only through functions, and staff rows are still read-only to clients'
);
SELECT ok(
  (SELECT bool_and(has_function_privilege('authenticated', f, 'EXECUTE') AND NOT has_function_privilege('anon', f, 'EXECUTE'))
     FROM unnest(ARRAY['public.create_center_staff_invite(text, text)', 'public.list_center_staff_invites()',
                       'public.revoke_center_staff_invite(uuid)', 'public.join_center_staff(text)',
                       'public.list_center_staff()', 'public.set_center_staff_role(uuid, text)',
                       'public.remove_center_staff(uuid)', 'public.my_center_access()', 'public.current_center_role()',
                       'public.center_can(text)', 'public.center_listing_for(text)',
                       'public.listing_caller_can(uuid, text)']) AS f)
  AND has_function_privilege('anon', 'public.public_center_staff_invite_open(text)', 'EXECUTE'),
  'signed-in accounts call the staff functions; anon only opens an invitation'
);
SELECT ok(
  (SELECT bool_and(NOT has_function_privilege('authenticated', f, 'EXECUTE') AND NOT has_function_privilege('anon', f, 'EXECUTE'))
     FROM unnest(ARRAY['public.center_staff_recipients(uuid, text)', 'public.center_staff_invite_for_token(text)',
                       'public.center_director_listing()', 'public.center_staff_target_listing(uuid)',
                       'public.center_members_keep_director()', 'public.program_referral_caller_listing()',
                       'public.bed_reminder_eligible(uuid, uuid)']) AS f),
  'the helpers are not callable by clients'
);
SELECT ok(
  (SELECT bool_and(p.prosecdef AND p.proconfig @> ARRAY['search_path=public'])
     FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN ('create_center_staff_invite', 'list_center_staff_invites', 'revoke_center_staff_invite',
                        'join_center_staff', 'list_center_staff', 'set_center_staff_role', 'remove_center_staff',
                        'public_center_staff_invite_open', 'my_center_access', 'current_center_role', 'center_can',
                        'center_listing_for', 'listing_caller_can', 'center_staff_recipients')),
  'every function that reads staff is SECURITY DEFINER with a pinned search_path'
);
SELECT is(
  ARRAY[array_to_string(public.center_capabilities('director'), ','), array_to_string(public.center_capabilities('admissions'), ','),
        array_to_string(public.center_capabilities('marketing'), ','), array_to_string(public.center_capabilities('owner'), ',')],
  ARRAY['view,counts,listing,beds,clients,staff', 'view,counts,beds,clients', 'view,counts,listing,beds', ''],
  'Director does everything, Admissions the people side, Marketing the listing and beds (Matt 2026-12-08); an unknown role nothing'
);

-- ===========================================================================
-- B. Staff invitations
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', 'd1000000-0000-0000-0000-0000000001f7', true);
SET LOCAL ROLE authenticated;
SELECT set_config('test.tok_a', token, true) FROM public.create_center_staff_invite('admissions', ' Ana, admissions ');
SELECT set_config('test.tok_m', token, true) FROM public.create_center_staff_invite('Marketing');
SELECT ok(current_setting('test.tok_a') ~ '^[0-9a-f]{64}$' AND current_setting('test.tok_a') <> current_setting('test.tok_m'),
  'an invitation is a 256-bit link token');
SELECT is(
  (SELECT string_agg(role || ':' || label || ':' || ((expires_at - created_at) = interval '7 days')::text || ':' || created_by_email, ','
                     ORDER BY role)
     FROM public.list_center_staff_invites()),
  'admissions:Ana, admissions:true:staff-d1@example.test,marketing::true:staff-d1@example.test',
  'the Director sees open invitations: role, name, 7 days'
);
SELECT throws_ok($$ SELECT * FROM public.create_center_staff_invite('owner') $$, '22023', NULL, 'an unknown role is refused');
SELECT throws_ok($$ SELECT * FROM public.create_center_staff_invite('marketing', repeat('x', 81)) $$, '22023', NULL,
  'a name over 80 characters is refused');
SELECT throws_ok($$ SELECT 1 FROM public.center_staff_invites $$, '42501', NULL, 'the Director cannot read the invitations table');
RESET ROLE;
SELECT ok(
  (SELECT bool_and(token_hash = extensions.digest(current_setting('test.tok_a'), 'sha256'))
     FROM public.center_staff_invites WHERE role = 'admissions')
  AND NOT EXISTS (SELECT 1 FROM public.center_staff_invites WHERE encode(token_hash, 'hex') = current_setting('test.tok_a')),
  'only the hash of the token is kept'
);

SELECT set_config('request.jwt.claim.sub', '', true);
SET LOCAL ROLE anon;
SELECT is(
  (SELECT listing_name || ':' || role || ':' || status FROM public.public_center_staff_invite_open(current_setting('test.tok_a'))),
  'Juniper Ridge Recovery:admissions:open',
  'signed out, the link names the program and the role'
);
SELECT is((SELECT count(*)::integer FROM public.public_center_staff_invite_open(repeat('0', 64))), 0, 'an unknown token says nothing');
RESET ROLE;

-- a1 joins as Admissions.
SELECT set_config('request.jwt.claim.sub', 'a1000000-0000-0000-0000-0000000001f7', true);
SET LOCAL ROLE authenticated;
SELECT is(public.join_center_staff(upper(current_setting('test.tok_a'))), 'e1000000-0000-0000-0000-0000000001f7'::uuid,
  'joining returns the program''s listing');
SELECT is(
  (SELECT global_partner_id::text || ':' || role || ':' || array_to_string(capabilities, ',') FROM public.my_center_access()),
  'e1000000-0000-0000-0000-0000000001f7:admissions:view,counts,beds,clients',
  'the portal learns the role and what it may do'
);
SELECT is(public.join_center_staff(current_setting('test.tok_a')), 'e1000000-0000-0000-0000-0000000001f7'::uuid,
  'opening the link again after joining is harmless');
RESET ROLE;
SELECT is(
  (SELECT role || ':' || joined_via || ':' || invited_by::text FROM public.center_members WHERE user_id = 'a1000000-0000-0000-0000-0000000001f7'),
  'admissions:invite:d1000000-0000-0000-0000-0000000001f7',
  'the staff row keeps the role and who invited them'
);
SELECT is(
  (SELECT status FROM public.public_center_staff_invite_open(current_setting('test.tok_a'))), 'used',
  'a used invitation reads used'
);

SELECT set_config('request.jwt.claim.sub', 'a3000000-0000-0000-0000-0000000001f7', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT public.join_center_staff(current_setting('test.tok_a')) $$, '22023', NULL,
  'an invitation works for one account only');
SELECT throws_ok($$ SELECT public.join_center_staff(repeat('ab', 32)) $$, 'P0002', NULL, 'an unknown token is not found');
SELECT throws_ok($$ SELECT public.join_center_staff('not a token') $$, 'P0002', NULL, 'a malformed token is not found');
SELECT throws_ok($$ SELECT * FROM public.list_center_staff() $$, '42501', NULL, 'an account with no program sees no staff');
RESET ROLE;

-- x1 already runs another program.
SELECT set_config('request.jwt.claim.sub', 'a5000000-0000-0000-0000-0000000001f7', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT public.join_center_staff(current_setting('test.tok_m')) $$, '22023',
  'This account already works with a program in ReferralFit. Sign in with another account to join.',
  'one program per account');
RESET ROLE;

-- m1 joins as Marketing; u3 joins as Admissions and its claim request ends.
SELECT set_config('request.jwt.claim.sub', 'a2000000-0000-0000-0000-0000000001f7', true);
SET LOCAL ROLE authenticated;
SELECT lives_ok($$ SELECT public.join_center_staff(current_setting('test.tok_m')) $$, 'm1 joins as Marketing');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', 'd1000000-0000-0000-0000-0000000001f7', true);
SET LOCAL ROLE authenticated;
SELECT set_config('test.tok_u3', token, true) FROM public.create_center_staff_invite('admissions');
SELECT set_config('test.tok_rev', token, true) FROM public.create_center_staff_invite('director');
SELECT set_config('test.inv_rev', invite_id::text, true) FROM public.list_center_staff_invites() WHERE role = 'director';
SELECT ok(public.revoke_center_staff_invite(current_setting('test.inv_rev')::uuid), 'the Director cancels an invitation');
SELECT is((SELECT count(*)::integer FROM public.list_center_staff_invites() WHERE role = 'director'), 0, 'a cancelled invitation is not listed');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', 'a4000000-0000-0000-0000-0000000001f7', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT public.join_center_staff(current_setting('test.tok_rev')) $$, '22023', NULL,
  'a cancelled invitation cannot be used');
SELECT lives_ok($$ SELECT public.join_center_staff(current_setting('test.tok_u3')) $$, 'u3 joins as Admissions');
RESET ROLE;
SELECT is((SELECT status FROM public.program_claim_requests WHERE user_id = 'a4000000-0000-0000-0000-0000000001f7'), 'cancelled',
  'joining a program ends the account''s waiting claim request');

-- An expired invitation.
INSERT INTO public.center_staff_invites (global_partner_id, role, token_hash, created_by, created_at, expires_at)
VALUES ('e1000000-0000-0000-0000-0000000001f7', 'marketing', extensions.digest(repeat('c', 64), 'sha256'),
        'd1000000-0000-0000-0000-0000000001f7', now() - interval '8 days', now() - interval '1 day');
SELECT is((SELECT status FROM public.public_center_staff_invite_open(repeat('c', 64))), 'inactive', 'an expired invitation reads inactive');
SELECT set_config('request.jwt.claim.sub', 'a3000000-0000-0000-0000-0000000001f7', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT public.join_center_staff(repeat('c', 64)) $$, '22023', NULL, 'an expired invitation cannot be used');
RESET ROLE;

-- Limits, on L2: 10 open invitations, 20 made in a day.
INSERT INTO public.center_staff_invites (global_partner_id, role, token_hash, created_by, created_at, expires_at)
SELECT 'e2000000-0000-0000-0000-0000000001f7', 'marketing', extensions.digest('open-' || n, 'sha256'),
       'a5000000-0000-0000-0000-0000000001f7', now() - interval '2 days', now() + interval '5 days'
  FROM generate_series(1, 10) AS n;
SELECT set_config('request.jwt.claim.sub', 'a5000000-0000-0000-0000-0000000001f7', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT * FROM public.create_center_staff_invite('marketing') $$, '22023',
  'Your program has 10 open invitations. Cancel one, or wait until one is used.', 'at most 10 open invitations');
RESET ROLE;
UPDATE public.center_staff_invites SET revoked_at = now() WHERE global_partner_id = 'e2000000-0000-0000-0000-0000000001f7';
INSERT INTO public.center_staff_invites (global_partner_id, role, token_hash, created_by, expires_at, revoked_at)
SELECT 'e2000000-0000-0000-0000-0000000001f7', 'marketing', extensions.digest('day-' || n, 'sha256'),
       'a5000000-0000-0000-0000-0000000001f7', now() + interval '7 days', now()
  FROM generate_series(1, 20) AS n;
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT * FROM public.create_center_staff_invite('marketing') $$, '22023',
  'Your program made 20 invitations today. Try again tomorrow.', 'at most 20 invitations a day');
RESET ROLE;

-- ===========================================================================
-- C. What each role reaches
-- ===========================================================================

-- A placement request from practice P to L1, and a credential on L1.
INSERT INTO public.placement_requests (id, org_id, payload)
VALUES ('91000000-0000-0000-0000-0000000001f7', current_setting('test.org_p')::uuid,
        '{"level_of_care":"Inpatient","population":"Women","note":"Prefers a quiet setting"}');
INSERT INTO public.placement_request_recipients (id, request_id, org_id, global_partner_id, channel, rank, program_name)
VALUES ('92000000-0000-0000-0000-0000000001f7', '91000000-0000-0000-0000-0000000001f7', current_setting('test.org_p')::uuid,
        'e1000000-0000-0000-0000-0000000001f7', 'portal', 1, 'Juniper Ridge Recovery');

SELECT is(
  ARRAY[public.center_role_can('marketing', 'clients'), public.center_role_can('marketing', 'beds'),
        public.center_role_can('admissions', 'listing'), public.center_role_can('admissions', 'staff'),
        public.center_role_can(NULL, 'view')],
  ARRAY[false, true, false, false, false],
  'Marketing never reaches clients but confirms beds (Matt 2026-12-08); Admissions never the listing or the staff'
);
SELECT is(
  (SELECT string_agg(u::text, ',' ORDER BY u::text) FROM public.center_staff_recipients('e1000000-0000-0000-0000-0000000001f7', 'clients') AS u),
  'a1000000-0000-0000-0000-0000000001f7,a4000000-0000-0000-0000-0000000001f7,d1000000-0000-0000-0000-0000000001f7',
  'client-detail email goes to the Director and Admissions, never Marketing'
);
SELECT is(
  (SELECT string_agg(u::text, ',' ORDER BY u::text) FROM public.center_staff_recipients('e1000000-0000-0000-0000-0000000001f7', 'listing') AS u),
  'a2000000-0000-0000-0000-0000000001f7,d1000000-0000-0000-0000-0000000001f7',
  'listing email goes to the Director and Marketing'
);

-- Marketing (m1).
SELECT set_config('request.jwt.claim.sub', 'a2000000-0000-0000-0000-0000000001f7', true);
SET LOCAL ROLE authenticated;
SELECT is(public.current_center_role(), 'marketing', 'm1 is Marketing');
SELECT is(
  ARRAY[public.center_can('clients'), public.center_can('beds'), public.center_can('staff'), public.center_can('listing'), public.center_can('counts')],
  ARRAY[false, true, false, true, true],
  'Marketing may edit the listing, confirm beds and see counts, nothing else'
);
SELECT is((SELECT count(*)::integer FROM public.list_center_placement_requests()), 0, 'Marketing sees no placement request');
SELECT is((SELECT count(*)::integer FROM public.list_center_placement_requests('92000000-0000-0000-0000-0000000001f7')), 0,
  'not even by its id');
SELECT throws_ok($$ SELECT public.mark_placement_request_viewed('92000000-0000-0000-0000-0000000001f7') $$, 'P0002', NULL,
  'Marketing cannot open a placement request');
SELECT throws_ok(
  $$ SELECT public.respond_to_placement_request('92000000-0000-0000-0000-0000000001f7', 'yes', 'yes', NULL, NULL, '', '') $$,
  'P0002', NULL, 'nor answer one');
SELECT throws_ok($$ SELECT * FROM public.list_program_referrals() $$, '42501', NULL, 'Marketing sees no family it referred');
SELECT throws_ok($$ SELECT * FROM public.program_referral_targets('cascade', NULL) $$, '42501', NULL, 'nor looks for someone to refer to');
SELECT throws_ok(
  $$ SELECT public.program_refer_family_scoped('e3000000-0000-0000-0000-0000000001f7', 'Maria', '5415550100', '', 'mother', '',
                                              'this_week', '', true, false, false, 'Maria') $$,
  '42501', NULL, 'nor refers a family');
SELECT throws_ok(
  $$ SELECT public.program_refer_family('e3000000-0000-0000-0000-0000000001f7', 'Maria', '5415550100', '', 'mother', '',
                                        'this_week', '', true) $$,
  '42501', NULL, 'nor through the older call');
SELECT lives_ok($$ SELECT * FROM public.program_referral_stats() $$, 'Marketing sees the aggregate referral counts');
SELECT is(public.center_listing_import_count(), 0, 'and how many practices added the listing');
SELECT is((SELECT count(*)::integer FROM public.global_partners WHERE id = 'e1000000-0000-0000-0000-0000000001f7'), 1,
  'Marketing reads its listing');
SELECT lives_ok(
  $$ UPDATE public.global_partners SET description = 'Edited by marketing' WHERE id = 'e1000000-0000-0000-0000-0000000001f7' $$,
  'Marketing saves the listing');
SELECT lives_ok(
  $$ SELECT * FROM public.set_listing_beds('e1000000-0000-0000-0000-0000000001f7', 3, 2, '', '') $$,
  'Marketing confirms bed counts (Matt 2026-12-08)');
SELECT lives_ok(
  $$ SELECT public.save_program_credential('f1000000-0000-0000-0000-0000000001f7', 'e1000000-0000-0000-0000-0000000001f7', NULL,
       'state_license', NULL, '', 'LIC-100', 'OR', NULL, NULL, '') $$,
  'Marketing keeps the listing''s credentials');
SELECT throws_ok($$ SELECT * FROM public.list_center_staff() $$, '42501', NULL, 'Marketing does not manage staff');
SELECT throws_ok($$ SELECT * FROM public.create_center_staff_invite('director') $$, '42501', NULL, 'nor invites anyone');
SELECT ok(
  NOT public.listing_caller_can('e1000000-0000-0000-0000-0000000001f7', 'clients')
  AND public.listing_caller_can('e1000000-0000-0000-0000-0000000001f7', 'listing'),
  'listing_caller_can answers by role'
);
RESET ROLE;

-- Admissions (a1).
SELECT set_config('request.jwt.claim.sub', 'a1000000-0000-0000-0000-0000000001f7', true);
SET LOCAL ROLE authenticated;
SELECT is(
  (SELECT request_id::text || ':' || (payload ->> 'note') FROM public.list_center_placement_requests()),
  '91000000-0000-0000-0000-0000000001f7:Prefers a quiet setting',
  'Admissions sees the placement request and its details'
);
SELECT ok(public.mark_placement_request_viewed('92000000-0000-0000-0000-0000000001f7'), 'Admissions opens it');
SELECT is(
  (public.respond_to_placement_request('92000000-0000-0000-0000-0000000001f7', 'yes', 'yes', NULL, NULL, '', '') ->> 'status'),
  'responded',
  'and answers it'
);
SELECT lives_ok($$ SELECT * FROM public.list_program_referrals() $$, 'Admissions sees the families it referred');
SELECT lives_ok($$ SELECT * FROM public.program_referral_targets('cascade', NULL) $$, 'and looks for someone to refer to');
SELECT is(
  (SELECT beds_male || ':' || beds_female FROM public.set_listing_beds('e1000000-0000-0000-0000-0000000001f7', 3, 2, '', '')),
  '3:2', 'Admissions confirms the beds');
SELECT lives_ok(
  $$ UPDATE public.global_partners SET description = 'Edited by admissions' WHERE id = 'e1000000-0000-0000-0000-0000000001f7' $$,
  'an Admissions save reaches no row (checked below)');
SELECT throws_ok(
  $$ SELECT public.save_program_credential('f2000000-0000-0000-0000-0000000001f7', 'e1000000-0000-0000-0000-0000000001f7', NULL,
       'state_license', NULL, '', 'LIC-200', 'OR', NULL, NULL, '') $$,
  '42501', NULL, 'nor its credentials');
SELECT throws_ok($$ SELECT * FROM public.list_center_staff() $$, '42501', NULL, 'Admissions does not manage staff');
SELECT throws_ok($$ SELECT public.set_center_staff_role('a2000000-0000-0000-0000-0000000001f7', 'admissions') $$, '42501', NULL,
  'nor changes a role');
RESET ROLE;
SELECT is((SELECT description FROM public.global_partners WHERE id = 'e1000000-0000-0000-0000-0000000001f7'), 'Edited by marketing',
  'Marketing''s edit landed and Admissions'' did not');

-- The Director (d1) reaches everything.
SELECT set_config('request.jwt.claim.sub', 'd1000000-0000-0000-0000-0000000001f7', true);
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*)::integer FROM public.list_center_placement_requests()), 1, 'the Director sees placement requests');
SELECT lives_ok($$ SELECT * FROM public.list_program_referrals() $$, 'and referrals');
SELECT lives_ok($$ SELECT * FROM public.set_listing_beds('e1000000-0000-0000-0000-0000000001f7', 1, 1, '', '') $$, 'and beds');
SELECT lives_ok(
  $$ UPDATE public.global_partners SET description = 'Edited by the director' WHERE id = 'e1000000-0000-0000-0000-0000000001f7' $$,
  'and saves the listing');
RESET ROLE;
SELECT is((SELECT description FROM public.global_partners WHERE id = 'e1000000-0000-0000-0000-0000000001f7'), 'Edited by the director',
  'the Director''s edit landed');

-- A workspace that owns its listing keeps full access (no roles there).
SELECT set_config('request.jwt.claim.sub', 'b1000000-0000-0000-0000-0000000001f7', true);
SET LOCAL ROLE authenticated;
SELECT ok(public.listing_caller_can('e3000000-0000-0000-0000-0000000001f7', 'clients'), 'a workspace owner is unchanged');
RESET ROLE;

-- The weekly bed email and its link.
SELECT is(
  ARRAY[public.bed_reminder_eligible('d1000000-0000-0000-0000-0000000001f7', 'e1000000-0000-0000-0000-0000000001f7'),
        public.bed_reminder_eligible('a1000000-0000-0000-0000-0000000001f7', 'e1000000-0000-0000-0000-0000000001f7'),
        public.bed_reminder_eligible('a2000000-0000-0000-0000-0000000001f7', 'e1000000-0000-0000-0000-0000000001f7')],
  ARRAY[true, true, true],
  'the bed check-in is for the Director, Admissions and Marketing (Matt 2026-12-08)'
);
SELECT set_config('referralfit.beds_rpc', 'on', true);
UPDATE public.global_partners SET beds_updated_at = now() - interval '9 days' WHERE id = 'e1000000-0000-0000-0000-0000000001f7';
SELECT set_config('referralfit.beds_rpc', '', true);
SELECT lives_ok($$ SELECT public.notify_bed_reminders() $$, 'the weekly bed reminders run');
SELECT is(
  (SELECT string_agg(user_id::text, ',' ORDER BY user_id::text) FROM public.email_outbox
    WHERE kind = 'bed_reminder' AND data ->> 'global_partner_id' = 'e1000000-0000-0000-0000-0000000001f7'),
  'a1000000-0000-0000-0000-0000000001f7,a2000000-0000-0000-0000-0000000001f7,a4000000-0000-0000-0000-0000000001f7,d1000000-0000-0000-0000-0000000001f7',
  'Marketing gets the bed reminder too (Matt 2026-12-08)'
);
SELECT ok(
  (SELECT public.email_prepare_problem(o) FROM public.email_outbox o WHERE o.kind = 'bed_reminder'
     AND o.user_id = 'a1000000-0000-0000-0000-0000000001f7') IS NULL,
  'Admissions''s reminder is still wanted when it goes out'
);

-- ===========================================================================
-- D. Managing staff, and always one Director
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', 'd1000000-0000-0000-0000-0000000001f7', true);
SET LOCAL ROLE authenticated;
SELECT is(
  (SELECT string_agg(email || ':' || role || ':' || is_me::text, ',') FROM public.list_center_staff()),
  'staff-d1@example.test:director:true,staff-a1@example.test:admissions:false,staff-m1@example.test:marketing:false,staff-u3@example.test:admissions:false',
  'the Director sees the staff, Directors first'
);
SELECT throws_ok($$ SELECT public.set_center_staff_role('d1000000-0000-0000-0000-0000000001f7', 'admissions') $$, '22023',
  'A program must keep at least one Director. Make someone else a Director first.', 'the only Director cannot step down');
SELECT throws_ok($$ SELECT public.remove_center_staff('d1000000-0000-0000-0000-0000000001f7') $$, '22023', NULL,
  'nor leave');
SELECT throws_ok($$ SELECT public.delete_own_account() $$, '22023', NULL,
  'nor delete the account while other staff remain');
SELECT throws_ok($$ SELECT public.set_center_staff_role('a5000000-0000-0000-0000-0000000001f7', 'marketing') $$, 'P0002', NULL,
  'a Director cannot touch another program''s staff');
SELECT throws_ok($$ SELECT public.set_center_staff_role('a1000000-0000-0000-0000-0000000001f7', 'boss') $$, '22023', NULL,
  'an unknown role is refused');
SELECT set_config('test.tok_old', token, true) FROM public.create_center_staff_invite('marketing');
SELECT is(public.set_center_staff_role('a2000000-0000-0000-0000-0000000001f7', 'director'), 'director', 'the Director promotes m1');
SELECT is(public.set_center_staff_role('d1000000-0000-0000-0000-0000000001f7', 'admissions'), 'admissions',
  'with another Director, d1 can step down');
SELECT is(public.current_center_role(), 'admissions', 'd1 is Admissions now');
SELECT throws_ok($$ SELECT * FROM public.list_center_staff() $$, '42501', NULL, 'and no longer manages staff');
RESET ROLE;
SELECT is((SELECT status FROM public.public_center_staff_invite_open(current_setting('test.tok_old'))), 'inactive',
  'an invitation from someone who is no longer a Director stops working');

SELECT set_config('request.jwt.claim.sub', 'a2000000-0000-0000-0000-0000000001f7', true);
SET LOCAL ROLE authenticated;
SELECT ok(public.remove_center_staff('a4000000-0000-0000-0000-0000000001f7'), 'the new Director removes u3');
SELECT is(public.set_center_staff_role('d1000000-0000-0000-0000-0000000001f7', 'director'), 'director', 'and makes d1 a Director again');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', 'a4000000-0000-0000-0000-0000000001f7', true);
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*)::integer FROM public.my_center_access()), 0, 'u3 is off the staff');
SELECT is((SELECT count(*)::integer FROM public.list_center_placement_requests()), 0, 'and sees nothing');
RESET ROLE;

-- ReferralFit can fix a role.
SELECT set_config('request.jwt.claim.sub', 'a9000000-0000-0000-0000-0000000001f7', true);
SET LOCAL ROLE authenticated;
SELECT is(public.set_center_staff_role('a2000000-0000-0000-0000-0000000001f7', 'marketing'), 'marketing', 'a platform admin sets a role');
RESET ROLE;

-- The rule holds whoever writes.
SELECT throws_ok(
  $$ DELETE FROM public.center_members WHERE user_id = 'd1000000-0000-0000-0000-0000000001f7' $$,
  '22023', NULL, 'deleting the only Director directly fails too'
);
SELECT throws_ok(
  $$ INSERT INTO public.center_members (user_id, global_partner_id, role, joined_via)
     VALUES ('a3000000-0000-0000-0000-0000000001f7', 'e3000000-0000-0000-0000-0000000001f7', 'marketing', 'invite') $$,
  '22023', NULL, 'a listing cannot start with no Director'
);

-- A staff member who is not the last Director can delete their account.
SELECT set_config('request.jwt.claim.sub', 'a2000000-0000-0000-0000-0000000001f7', true);
SET LOCAL ROLE authenticated;
SELECT lives_ok($$ SELECT public.delete_own_account() $$, 'Marketing deletes its account');
RESET ROLE;
SELECT is((SELECT count(*)::integer FROM public.center_members WHERE global_partner_id = 'e1000000-0000-0000-0000-0000000001f7'), 2,
  'the rest of the staff stays');

-- ReferralFit's Remove this manager removes the whole staff at once.
SELECT set_config('request.jwt.claim.sub', 'a9000000-0000-0000-0000-0000000001f7', true);
SET LOCAL ROLE authenticated;
SELECT is(public.remove_program_manager('e1000000-0000-0000-0000-0000000001f7', ''), 2, 'Remove this manager removes every staff member');
RESET ROLE;
SELECT ok(
  NOT public.global_listing_is_claimed('e1000000-0000-0000-0000-0000000001f7')
  AND public.program_listing_auto_claims_off('e1000000-0000-0000-0000-0000000001f7'),
  'the listing is unclaimed and automatic claims are off, as before'
);

SELECT * FROM finish();
ROLLBACK;
