-- Coverage for 20261208100000_practice_roles.sql: Owner / Admin / Staff,
-- case_payments and the cases mirror, money tables per role, team
-- management, the per-person view.
-- Run after a local migration reset with: supabase test db

BEGIN;
SELECT plan(109);

-- Actors
--   o1  owner of practice A
--   a1  admin of practice A
--   s1  staff of practice A
--   b1  owner of solo practice B
--   j1  owner of solo practice J, joins A later with a paid case
INSERT INTO auth.users (id, email) VALUES
  ('f1000000-0000-0000-0000-0000000000a7', 'roles-o1@example.test'),
  ('f2000000-0000-0000-0000-0000000000a7', 'roles-a1@example.test'),
  ('f3000000-0000-0000-0000-0000000000a7', 'roles-s1@example.test'),
  ('f4000000-0000-0000-0000-0000000000a7', 'roles-b1@example.test'),
  ('f5000000-0000-0000-0000-0000000000a7', 'roles-j1@example.test');

SELECT set_config('test.org_a', org_id::text, true) FROM public.org_members WHERE user_id = 'f1000000-0000-0000-0000-0000000000a7';
SELECT set_config('test.org_b', org_id::text, true) FROM public.org_members WHERE user_id = 'f4000000-0000-0000-0000-0000000000a7';
UPDATE public.org_members SET org_id = current_setting('test.org_a')::uuid, role = 'admin', display_name = 'Ana'
 WHERE user_id = 'f2000000-0000-0000-0000-0000000000a7';
UPDATE public.org_members SET display_name = 'Matt' WHERE user_id = 'f1000000-0000-0000-0000-0000000000a7';

-- ===========================================================================
-- A. Schema, roles, grants
-- ===========================================================================

SELECT has_table('public', 'case_payments', 'case_payments exists');
SELECT has_column('public', 'orgs', 'per_person_view', 'orgs.per_person_view exists');
SELECT is((SELECT per_person_view FROM public.orgs WHERE id = current_setting('test.org_a')::uuid), false, 'the per-person view starts off');
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.case_payments'::regclass), 'case_payments has RLS on');
SELECT ok(
  NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE tablename IN ('case_payments', 'cases', 'case_events', 'case_integrations')),
  'no payment table is sent by realtime'
);
SELECT ok(
  NOT has_table_privilege('anon', 'public.case_payments', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.case_payments', 'DELETE'),
  'case_payments: no anon access and no client deletes'
);
SELECT ok(
  has_function_privilege('authenticated', 'public.set_org_member_role(uuid,text)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.transfer_org_ownership(uuid)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.team_work_by_person(integer,date)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.team_work_by_person(integer,date)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.case_payments_refresh(uuid,uuid)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.practice_receipts_in(uuid)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.save_case_payment(uuid,uuid,jsonb)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.save_case_payment(uuid,uuid,jsonb)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.current_org_has_staff()', 'EXECUTE'),
  'role RPCs are for signed-in members; the internal helpers are not callable'
);
SELECT throws_ok(
  $$ UPDATE public.org_members SET role = 'boss' WHERE user_id = 'f2000000-0000-0000-0000-0000000000a7' $$,
  '23514', NULL, 'a role is owner, admin or member'
);
SELECT throws_ok(
  $$ UPDATE public.org_members SET role = 'owner' WHERE user_id = 'f2000000-0000-0000-0000-0000000000a7' $$,
  '23505', NULL, 'a workspace has one owner'
);

-- ===========================================================================
-- B. A payment in a workspace with no Staff: the mirror is real
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', 'f1000000-0000-0000-0000-0000000000a7', true);
SET LOCAL ROLE authenticated;
INSERT INTO public.cases (id, title, quoted_amount) VALUES ('fa000000-0000-0000-0000-0000000000a7', 'Rivera family', 5000);
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status FROM public.record_case_payment('fa000000-0000-0000-0000-0000000000a7', 'fb000000-0000-0000-0000-0000000000a7', 2000, 'Deposit')),
  '2000:partial', 'the owner records a payment'
);
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status FROM public.cases WHERE id = 'fa000000-0000-0000-0000-0000000000a7'),
  '2000:partial', 'with no Staff, the cases mirror carries the real payment'
);
RESET ROLE;

-- s1 joins as Staff.
UPDATE public.org_members SET org_id = current_setting('test.org_a')::uuid, role = 'member', display_name = 'Sam'
 WHERE user_id = 'f3000000-0000-0000-0000-0000000000a7';

SELECT is(
  (SELECT paid_amount::text || ':' || payment_status FROM public.cases WHERE id = 'fa000000-0000-0000-0000-0000000000a7'),
  '0:quoted', 'a Staff member joining blanks the mirror (the quote shows)'
);
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status FROM public.case_payments WHERE case_id = 'fa000000-0000-0000-0000-0000000000a7'),
  '2000:partial', 'case_payments keeps the real payment'
);

-- ===========================================================================
-- C. Owner and admin see and record payments
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', 'f1000000-0000-0000-0000-0000000000a7', true);
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*)::int FROM public.case_payments), 1, 'the owner reads case_payments');
SELECT is((SELECT count(*)::int FROM public.case_events WHERE kind = 'payment'), 1, 'the owner sees payment entries');
SELECT is(public.current_org_is_manager(), true, 'the owner is a manager');
RESET ROLE;

SELECT set_config('request.jwt.claim.sub', 'f2000000-0000-0000-0000-0000000000a7', true);
SET LOCAL ROLE authenticated;
SELECT is(public.current_org_is_manager(), true, 'an admin is a manager');
SELECT is((SELECT count(*)::int FROM public.case_payments), 1, 'an admin reads case_payments');
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status FROM public.record_case_payment('fa000000-0000-0000-0000-0000000000a7', 'fc000000-0000-0000-0000-0000000000a7', 500, '')),
  '2500:partial', 'an admin records a payment and gets the real total'
);
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status FROM public.cases WHERE id = 'fa000000-0000-0000-0000-0000000000a7'),
  '0:quoted', 'the mirror stays blank while there is Staff'
);
-- An older build (it shows the blank mirror) cannot overwrite the real total.
SELECT throws_ok(
  $$ SELECT * FROM public.update_case_payment_with_event('fa000000-0000-0000-0000-0000000000a7', 'fd000000-0000-0000-0000-0000000000a7', '{"paid_amount":0}'::jsonb) $$,
  '42501', 'Update ReferralFit to change payments. This version of the app cannot change payments in a practice with Staff.', 'an older build''s paid total is refused where there is Staff'
);
SELECT throws_ok(
  $$ SELECT * FROM public.update_case_payment_with_event('fa000000-0000-0000-0000-0000000000a7', 'fd000000-0000-0000-0000-0000000000a7', '{"payment_status":"paid"}'::jsonb) $$,
  '42501', 'Update ReferralFit to change payments. This version of the app cannot change payments in a practice with Staff.', 'an older build''s payment status is refused where there is Staff'
);
SELECT throws_ok(
  $$ SELECT * FROM public.update_case_payment_with_event('fa000000-0000-0000-0000-0000000000a7', 'fd000000-0000-0000-0000-0000000000a7', '{"payment_status":"quoted","quoted_amount":5000}'::jsonb) $$,
  '42501', 'Update ReferralFit to change payments. This version of the app cannot change payments in a practice with Staff.', 'an older build cannot set quoted over a real payment'
);
SELECT throws_ok(
  $$ UPDATE public.cases SET paid_amount = 100, payment_status = 'partial' WHERE id = 'fa000000-0000-0000-0000-0000000000a7' $$,
  '42501', 'Update ReferralFit to change payments. This version of the app cannot change payments in a practice with Staff.', 'an older build''s direct money write from an admin is refused where there is Staff'
);
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status || ':' || quoted_amount::text
     FROM public.save_case_payment('fa000000-0000-0000-0000-0000000000a7', 'fd000000-0000-0000-0000-0000000000a7', '{"paid_amount":2600}'::jsonb)),
  '2600:partial:5000', 'an admin corrects the paid total through the current app''s path'
);
SELECT is((SELECT count(*)::int FROM public.case_events WHERE kind = 'payment'), 3, 'the admin sees every payment entry');
RESET ROLE;

-- ===========================================================================
-- D. Staff: no payments, but the quote
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', 'f3000000-0000-0000-0000-0000000000a7', true);
SET LOCAL ROLE authenticated;
SELECT is(public.current_org_is_manager(), false, 'Staff is not a manager');
SELECT is((SELECT count(*)::int FROM public.case_payments), 0, 'Staff reads no case_payments');
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status || ':' || quoted_amount::text FROM public.cases WHERE id = 'fa000000-0000-0000-0000-0000000000a7'),
  '0:quoted:5000', 'Staff sees the quote on the case and no paid amount'
);
SELECT is((SELECT count(*)::int FROM public.case_events WHERE kind = 'payment'), 0, 'Staff sees no payment entries');
SELECT throws_ok(
  $$ SELECT * FROM public.record_case_payment('fa000000-0000-0000-0000-0000000000a7', 'fe000000-0000-0000-0000-0000000000a7', 100, '') $$,
  '42501', 'Only the owner or an admin can record payments', 'Staff cannot record a payment'
);
SELECT throws_ok(
  $$ SELECT * FROM public.update_case_payment_with_event('fa000000-0000-0000-0000-0000000000a7', 'fe000000-0000-0000-0000-0000000000a7', '{"paid_amount":9000}'::jsonb) $$,
  '42501', 'Only the owner or an admin can record payments', 'Staff cannot change the paid total'
);
SELECT throws_ok(
  $$ SELECT * FROM public.update_case_payment_with_event('fa000000-0000-0000-0000-0000000000a7', 'fe000000-0000-0000-0000-0000000000a7', '{"payment_status":"paid"}'::jsonb) $$,
  '42501', 'Only the owner or an admin can record payments', 'Staff cannot set a payment status'
);
SELECT throws_ok(
  $$ INSERT INTO public.case_payments (case_id, payment_status, paid_amount) VALUES ('fa000000-0000-0000-0000-0000000000a7', 'paid', 1) $$,
  '42501', NULL, 'Staff cannot write case_payments'
);
SELECT lives_ok(
  $$ UPDATE public.case_payments SET paid_amount = 1 $$,
  'a Staff update of case_payments matches no row (checked below)'
);
SELECT throws_ok(
  $$ INSERT INTO public.case_events (owner_id, case_id, kind, body) VALUES ('f3000000-0000-0000-0000-0000000000a7', 'fa000000-0000-0000-0000-0000000000a7', 'payment', 'Payment received: $9,999 - x - Total paid: $9,999') $$,
  '42501', NULL, 'Staff cannot add a payment entry (no fake receipts)'
);
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status || ':' || quoted_amount::text || ':' || event_body
     FROM public.update_case_payment_with_event('fa000000-0000-0000-0000-0000000000a7', 'f6100000-0000-0000-0000-0000000000a7', '{"quoted_amount":6000}'::jsonb)),
  '0:quoted:6000:Fee quote: $6,000', 'Staff sets a fee quote and gets the blank payment values back'
);
SELECT is(
  (SELECT kind FROM public.case_events WHERE id = 'f6100000-0000-0000-0000-0000000000a7'),
  'system', 'a quote change is a timeline entry everyone sees'
);
SELECT lives_ok(
  $$ SELECT * FROM public.update_case_payment_with_event('fa000000-0000-0000-0000-0000000000a7', 'f6100000-0000-0000-0000-0000000000a7', '{"quoted_amount":6000}'::jsonb) $$,
  'a Staff quote change replays as a no-op'
);
-- An older build's case save: money columns as Staff last read them, plus a summary.
SELECT lives_ok(
  $$ UPDATE public.cases SET summary = 'Talked to mom', paid_amount = 0, payment_status = 'quoted' WHERE id = 'fa000000-0000-0000-0000-0000000000a7' $$,
  'an older build''s save from Staff with unchanged money columns goes through'
);
SELECT throws_ok(
  $$ UPDATE public.cases SET paid_amount = 99999, payment_status = 'paid' WHERE id = 'fa000000-0000-0000-0000-0000000000a7' $$,
  '42501', 'Only the owner or an admin can record payments', 'an older build''s money change from Staff is refused'
);
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status || ':' || summary FROM public.cases WHERE id = 'fa000000-0000-0000-0000-0000000000a7'),
  '0:quoted:Talked to mom', 'the mirror stays blank and the rest of the save stays'
);
INSERT INTO public.cases (id, title, quoted_amount, paid_amount, payment_status)
VALUES ('f6200000-0000-0000-0000-0000000000a7', 'Staff case', 1500, 700, 'paid');
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status FROM public.cases WHERE id = 'f6200000-0000-0000-0000-0000000000a7'),
  '0:quoted', 'a case Staff creates carries the quote but never a payment'
);
SELECT is((SELECT count(*)::int FROM public.practice_receipts()), 0, 'Staff gets no receipts');
SELECT throws_ok(
  $$ INSERT INTO public.case_balance_decisions (case_id, amount_cents, decision) VALUES ('fa000000-0000-0000-0000-0000000000a7', 100, 'Waive') $$,
  '42501', NULL, 'Staff cannot record a balance decision'
);
SELECT throws_ok(
  $$ INSERT INTO public.case_receipt_assignments (case_id, receipt, manual_choice) VALUES ('fa000000-0000-0000-0000-0000000000a7', 'manual:x', 'separate') $$,
  '42501', NULL, 'Staff cannot assign receipts'
);
SELECT throws_ok(
  $$ INSERT INTO public.case_integrations (owner_id, case_id, provider, record_type, external_id, status) VALUES ('f3000000-0000-0000-0000-0000000000a7', 'fa000000-0000-0000-0000-0000000000a7', 'square', 'invoice', 'staff-inv', 'draft') $$,
  '42501', NULL, 'Staff cannot link a Square record'
);
INSERT INTO public.case_engagements (id, case_id, kind, goal, purchased)
VALUES ('f6300000-0000-0000-0000-0000000000a7', 'fa000000-0000-0000-0000-0000000000a7', 'Coaching', 'Family coaching', 4);
SELECT is((SELECT count(*)::int FROM public.case_engagements), 1, 'Staff keeps services (sessions are not money)');
RESET ROLE;

-- The real record after Staff's quote changes.
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status FROM public.case_payments WHERE case_id = 'fa000000-0000-0000-0000-0000000000a7'),
  '2600:partial', 'Staff writes never touched the real payment'
);
SELECT ok(NOT EXISTS (SELECT 1 FROM public.case_payments WHERE case_id = 'f6200000-0000-0000-0000-0000000000a7'), 'no payment row for the Staff-created case');

-- ===========================================================================
-- E. Owner side of the money tables
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', 'f1000000-0000-0000-0000-0000000000a7', true);
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*)::int FROM public.practice_receipts()), 2, 'the owner gets the dated receipts');
SELECT lives_ok(
  $$ INSERT INTO public.case_balance_decisions (case_id, amount_cents, decision) VALUES ('fa000000-0000-0000-0000-0000000000a7', 100, 'Waive') $$,
  'the owner records a balance decision'
);
SELECT lives_ok(
  $$ INSERT INTO public.case_receipt_assignments (case_id, receipt, engagement_id) VALUES ('fa000000-0000-0000-0000-0000000000a7', 'manual:fb000000-0000-0000-0000-0000000000a7', 'f6300000-0000-0000-0000-0000000000a7') $$,
  'the owner assigns a receipt to a service'
);
SELECT lives_ok(
  $$ INSERT INTO public.case_integrations (owner_id, case_id, provider, record_type, external_id, status) VALUES ('f1000000-0000-0000-0000-0000000000a7', 'fa000000-0000-0000-0000-0000000000a7', 'square', 'invoice', 'owner-inv', 'draft') $$,
  'the owner links a Square record'
);
-- An older build's direct money write from the owner is refused where there is Staff.
SELECT throws_ok(
  $$ UPDATE public.cases SET paid_amount = 6000, payment_status = 'paid' WHERE id = 'fa000000-0000-0000-0000-0000000000a7' $$,
  '42501', 'Update ReferralFit to change payments. This version of the app cannot change payments in a practice with Staff.', 'an older build''s money change from the owner is refused where there is Staff'
);
SELECT lives_ok(
  $$ UPDATE public.cases SET summary = 'Owner note', paid_amount = 0, payment_status = 'quoted' WHERE id = 'fa000000-0000-0000-0000-0000000000a7' $$,
  'an older build''s save from the owner with unchanged money columns goes through'
);
-- An older build's quote change still works where there is Staff.
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status || ':' || quoted_amount::text
     FROM public.update_case_payment_with_event('fa000000-0000-0000-0000-0000000000a7', 'f6900000-0000-0000-0000-0000000000a7', '{"quoted_amount":5500}'::jsonb)),
  '2600:partial:5500', 'an older build''s quote change from the owner goes through'
);
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status || ':' || quoted_amount::text
     FROM public.save_case_payment('fa000000-0000-0000-0000-0000000000a7', 'f6a00000-0000-0000-0000-0000000000a7', '{"paid_amount":6000,"payment_status":"paid"}'::jsonb)),
  '6000:paid:5500', 'the owner sets the total and status through the current app''s path'
);
RESET ROLE;
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status FROM public.case_payments WHERE case_id = 'fa000000-0000-0000-0000-0000000000a7'),
  '6000:paid', 'the owner''s change lands in case_payments'
);
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status FROM public.cases WHERE id = 'fa000000-0000-0000-0000-0000000000a7'),
  '0:quoted', 'and the mirror stays blank while there is Staff'
);

SELECT set_config('request.jwt.claim.sub', 'f3000000-0000-0000-0000-0000000000a7', true);
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*)::int FROM public.case_balance_decisions), 0, 'Staff reads no balance decisions');
SELECT is((SELECT count(*)::int FROM public.case_receipt_assignments), 0, 'Staff reads no receipt assignments');
SELECT is((SELECT count(*)::int FROM public.case_integrations), 0, 'Staff reads no Square or PandaDoc records');
SELECT is((SELECT count(*)::int FROM public.practice_coaching_due()), 1, 'Staff still sees paid coaching that needs an appointment');
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status FROM public.update_case_payment_with_event('fa000000-0000-0000-0000-0000000000a7', 'f6400000-0000-0000-0000-0000000000a7', '{"quoted_amount":7000}'::jsonb)),
  '0:quoted', 'Staff raises the quote'
);
RESET ROLE;
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status FROM public.case_payments WHERE case_id = 'fa000000-0000-0000-0000-0000000000a7'),
  '6000:partial', 'a quote above the paid total turns paid into partial, as before'
);

-- ===========================================================================
-- F. Team management
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', 'f3000000-0000-0000-0000-0000000000a7', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT public.set_org_member_role('f2000000-0000-0000-0000-0000000000a7', 'member') $$,
  '42501', 'Only the owner or an admin can change roles', 'Staff cannot change roles');
SELECT throws_ok($$ SELECT * FROM public.create_org_invite() $$,
  '42501', 'Only the owner or an admin can create invites', 'Staff cannot invite');
SELECT throws_ok($$ SELECT public.remove_org_member('f2000000-0000-0000-0000-0000000000a7') $$,
  '42501', 'Only the owner or an admin can remove members', 'Staff cannot remove people');
SELECT is((SELECT count(*)::int FROM public.org_invites), 0, 'Staff reads no invite codes');
RESET ROLE;

SELECT set_config('request.jwt.claim.sub', 'f2000000-0000-0000-0000-0000000000a7', true);
SET LOCAL ROLE authenticated;
SELECT set_config('test.code', code, true) FROM public.create_org_invite();
SELECT is((SELECT count(*)::int FROM public.org_invites), 1, 'an admin creates and reads invite codes');
SELECT throws_ok($$ SELECT public.set_org_member_role('f1000000-0000-0000-0000-0000000000a7', 'member') $$,
  '42501', 'The owner''s role changes only by transferring ownership', 'an admin cannot demote the owner');
SELECT throws_ok($$ SELECT public.remove_org_member('f1000000-0000-0000-0000-0000000000a7') $$,
  '42501', 'The owner cannot be removed', 'an admin cannot remove the owner');
SELECT throws_ok($$ SELECT public.transfer_org_ownership('f2000000-0000-0000-0000-0000000000a7') $$,
  '42501', 'Only the owner can transfer ownership', 'an admin cannot make anyone owner');
SELECT throws_ok($$ SELECT public.set_org_member_role('f3000000-0000-0000-0000-0000000000a7', 'owner') $$,
  '22023', 'A role is admin or member (Staff)', 'set_org_member_role never makes an owner');
SELECT throws_ok($$ SELECT public.set_per_person_view(true) $$,
  '42501', 'Only the owner can turn the per-person view on or off', 'an admin cannot turn on the per-person view');
-- Promoting the only Staff member leaves no Staff: the mirror fills again.
SELECT lives_ok($$ SELECT public.set_org_member_role('f3000000-0000-0000-0000-0000000000a7', 'admin') $$,
  'an admin promotes Staff to admin');
RESET ROLE;
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status FROM public.cases WHERE id = 'fa000000-0000-0000-0000-0000000000a7'),
  '6000:partial', 'with the last Staff promoted, the mirror is refilled'
);

SELECT set_config('request.jwt.claim.sub', 'f1000000-0000-0000-0000-0000000000a7', true);
SET LOCAL ROLE authenticated;
SELECT lives_ok($$ SELECT public.set_org_member_role('f3000000-0000-0000-0000-0000000000a7', 'member') $$,
  'the owner sets someone back to Staff');
RESET ROLE;
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status FROM public.cases WHERE id = 'fa000000-0000-0000-0000-0000000000a7'),
  '0:quoted', 'with Staff again, the mirror is blank again'
);

-- ===========================================================================
-- G. Per-person view
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', 'f1000000-0000-0000-0000-0000000000a7', true);
SET LOCAL ROLE authenticated;
UPDATE public.cases SET assigned_to = 'f3000000-0000-0000-0000-0000000000a7' WHERE id = 'fa000000-0000-0000-0000-0000000000a7';
SELECT throws_ok($$ SELECT * FROM public.team_work_by_person(30) $$,
  '42501', 'The per-person view is off for this workspace', 'the per-person view is off until the owner turns it on');
SELECT is(public.set_per_person_view(true), true, 'the owner turns the per-person view on');
SELECT is((SELECT count(*)::int FROM public.team_work_by_person(30)), 3, 'one row per member');
SELECT is(
  (SELECT open_cases FROM public.team_work_by_person(30) WHERE user_id = 'f3000000-0000-0000-0000-0000000000a7'),
  1, 'open cases assigned to a member are counted'
);
SELECT throws_ok($$ SELECT * FROM public.team_work_by_person(0) $$,
  '22023', 'Choose a period of 1 to 366 days', 'the period is checked');
RESET ROLE;

SELECT set_config('request.jwt.claim.sub', 'f2000000-0000-0000-0000-0000000000a7', true);
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*)::int FROM public.team_work_by_person(7)), 3, 'an admin sees the per-person view');
RESET ROLE;

SELECT set_config('request.jwt.claim.sub', 'f3000000-0000-0000-0000-0000000000a7', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT * FROM public.team_work_by_person(30) $$,
  '42501', 'Only the owner or an admin can see per-person work', 'Staff never sees per-person numbers');
SELECT throws_ok($$ SELECT public.set_per_person_view(false) $$,
  '42501', 'Only the owner can turn the per-person view on or off', 'Staff cannot turn the view off');
RESET ROLE;

-- ===========================================================================
-- H. Joining a practice, removal, transfer of ownership
-- ===========================================================================

-- Setting an admin back to Staff (above) expired the open codes (they saw
-- them all): the admin makes a fresh one.
SELECT set_config('request.jwt.claim.sub', 'f2000000-0000-0000-0000-0000000000a7', true);
SET LOCAL ROLE authenticated;
SELECT set_config('test.code', code, true) FROM public.create_org_invite();
RESET ROLE;

-- j1, solo, has a paid case; the mirror is real in their own workspace.
SELECT set_config('request.jwt.claim.sub', 'f5000000-0000-0000-0000-0000000000a7', true);
SET LOCAL ROLE authenticated;
INSERT INTO public.cases (id, title, quoted_amount) VALUES ('f6500000-0000-0000-0000-0000000000a7', 'Okafor family', 3000);
SELECT * FROM public.record_case_payment('f6500000-0000-0000-0000-0000000000a7', 'f6600000-0000-0000-0000-0000000000a7', 3000, '');
SELECT is((SELECT paid_amount FROM public.cases WHERE id = 'f6500000-0000-0000-0000-0000000000a7'), 3000, 'a solo practice sees its payment on the case');
SELECT lives_ok($$ SELECT public.accept_org_invite(current_setting('test.code')) $$, 'a solo practitioner with payments joins the practice');
RESET ROLE;
SELECT is(
  (SELECT org_id::text || ':' || paid_amount::text || ':' || payment_status FROM public.case_payments WHERE case_id = 'f6500000-0000-0000-0000-0000000000a7'),
  current_setting('test.org_a') || ':3000:paid', 'the payment record moved with the case'
);
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status FROM public.cases WHERE id = 'f6500000-0000-0000-0000-0000000000a7'),
  '0:quoted', 'and its mirror is blank in a practice with Staff'
);
SELECT is((SELECT role FROM public.org_members WHERE user_id = 'f5000000-0000-0000-0000-0000000000a7'), 'member', 'a new teammate joins as Staff');

SELECT set_config('request.jwt.claim.sub', 'f2000000-0000-0000-0000-0000000000a7', true);
SET LOCAL ROLE authenticated;
SELECT lives_ok($$ SELECT public.remove_org_member('f3000000-0000-0000-0000-0000000000a7') $$, 'an admin removes a Staff member');
SELECT lives_ok($$ SELECT public.remove_org_member('f5000000-0000-0000-0000-0000000000a7') $$, 'and another');
RESET ROLE;
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status FROM public.cases WHERE id = 'fa000000-0000-0000-0000-0000000000a7'),
  '6000:partial', 'when the last Staff member leaves, the mirror is refilled'
);
SELECT is(
  (SELECT role FROM public.org_members WHERE user_id = 'f3000000-0000-0000-0000-0000000000a7'),
  'owner', 'a removed member owns a fresh workspace of their own'
);

SELECT set_config('request.jwt.claim.sub', 'f1000000-0000-0000-0000-0000000000a7', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT public.transfer_org_ownership('f1000000-0000-0000-0000-0000000000a7') $$,
  '22023', 'Choose another member to make owner', 'the owner cannot transfer to themselves');
SELECT throws_ok($$ SELECT public.transfer_org_ownership('f4000000-0000-0000-0000-0000000000a7') $$,
  'P0002', 'Member not found in your workspace', 'ownership goes only to a member of this workspace');
SELECT lives_ok($$ SELECT public.transfer_org_ownership('f2000000-0000-0000-0000-0000000000a7') $$, 'the owner transfers ownership');
RESET ROLE;
SELECT is(
  (SELECT string_agg(user_id::text || '=' || role, ',' ORDER BY user_id) FROM public.org_members WHERE org_id = current_setting('test.org_a')::uuid),
  'f1000000-0000-0000-0000-0000000000a7=admin,f2000000-0000-0000-0000-0000000000a7=owner',
  'the old owner is an admin and there is exactly one owner'
);

-- ===========================================================================
-- I. Solo practice B: unchanged behavior
-- ===========================================================================

SELECT set_config('request.jwt.claim.sub', 'f4000000-0000-0000-0000-0000000000a7', true);
SET LOCAL ROLE authenticated;
INSERT INTO public.cases (id, title, quoted_amount) VALUES ('f6700000-0000-0000-0000-0000000000a7', 'Tran family', 1000);
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status || ':' || quoted_amount::text
     FROM public.update_case_payment_with_event('f6700000-0000-0000-0000-0000000000a7', 'f6800000-0000-0000-0000-0000000000a7', '{"paid_amount":1000}'::jsonb)),
  '1000:paid:1000', 'a solo owner corrects the paid total'
);
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status FROM public.cases WHERE id = 'f6700000-0000-0000-0000-0000000000a7'),
  '1000:paid', 'a solo owner''s older build reads the real values from cases'
);
SELECT is((SELECT count(*)::int FROM public.case_payments), 1, 'a solo owner reads only their own case_payments');
SELECT is(
  (SELECT kind FROM public.case_events WHERE id = 'f6800000-0000-0000-0000-0000000000a7'),
  'payment', 'a paid-total change is a payment entry'
);
SELECT is(public.current_org_has_staff(), false, 'a solo practice has no Staff');
SELECT lives_ok(
  $$ UPDATE public.cases SET paid_amount = 400, payment_status = 'partial' WHERE id = 'f6700000-0000-0000-0000-0000000000a7' $$,
  'a solo owner''s older build still writes the paid total directly'
);
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status FROM public.case_payments WHERE case_id = 'f6700000-0000-0000-0000-0000000000a7'),
  '400:partial', 'and it lands in case_payments as before'
);
SELECT is(
  (SELECT paid_amount::text || ':' || payment_status || ':' || coalesce(quoted_amount::text, '')
     FROM public.update_case_payment_with_event('f6700000-0000-0000-0000-0000000000a7', 'f6b00000-0000-0000-0000-0000000000a7', '{"payment_status":"refunded"}'::jsonb)),
  '0:refunded:', 'a solo owner''s older build still sets any payment status'
);
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
