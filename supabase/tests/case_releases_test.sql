-- Focused coverage for 20261208120000_case_releases.sql (releases of
-- information on a case). Run after a local migration reset with:
-- supabase test db
--
-- This file is never pasted into production.

BEGIN;
SELECT plan(69);

-- Actors
--   a1  owner of practice A          a2  member (staff) of practice A
--   b1  owner of practice B          c1  owner of practice C, whose profile is listing LC
-- Listings: LP and LQ are programs (no practice workspace), LC is practice C's profile.
-- Practice A: partner PA (linked to LP), cases K1 and K2.
INSERT INTO auth.users (id, email)
VALUES
  ('a7100000-0000-0000-0000-0000000000e7', 'releases-a1@example.test'),
  ('a7200000-0000-0000-0000-0000000000e7', 'releases-a2@example.test'),
  ('a7300000-0000-0000-0000-0000000000e7', 'releases-b1@example.test'),
  ('a7400000-0000-0000-0000-0000000000e7', 'releases-c1@example.test');

SELECT set_config('test.org_a', org_id::text, true) FROM public.org_members WHERE user_id = 'a7100000-0000-0000-0000-0000000000e7';
SELECT set_config('test.org_b', org_id::text, true) FROM public.org_members WHERE user_id = 'a7300000-0000-0000-0000-0000000000e7';
SELECT set_config('test.org_c', org_id::text, true) FROM public.org_members WHERE user_id = 'a7400000-0000-0000-0000-0000000000e7';
UPDATE public.org_members SET org_id = current_setting('test.org_a')::uuid, role = 'member', display_name = 'Staff'
 WHERE user_id = 'a7200000-0000-0000-0000-0000000000e7';

INSERT INTO public.global_partners (id, name, organization, types, city, state, status, verified_at, owner_org_id)
VALUES
  ('e7100000-0000-0000-0000-0000000000e7', 'Admissions', 'Cedar House', ARRAY['Inpatient'], 'Bend', 'OR', 'active', now(), NULL),
  ('e7200000-0000-0000-0000-0000000000e7', 'Admissions', 'Pine Ridge', ARRAY['Inpatient'], 'Salem', 'OR', 'active', now(), NULL),
  ('e7300000-0000-0000-0000-0000000000e7', 'Ava Stone', 'Stone Family Coaching', ARRAY['Interventionist'], 'Portland', 'OR', 'active', now(),
   current_setting('test.org_c')::uuid);

SELECT set_config('request.jwt.claim.sub', 'a7100000-0000-0000-0000-0000000000e7', true);
INSERT INTO public.partners (id, owner_id, name, organization, types, global_partner_id)
VALUES ('e7400000-0000-0000-0000-0000000000e7', 'a7100000-0000-0000-0000-0000000000e7', 'Admissions', 'Cedar House',
        ARRAY['Inpatient'], 'e7100000-0000-0000-0000-0000000000e7');

SET LOCAL ROLE authenticated;
INSERT INTO public.cases (id, title) VALUES
  ('e7500000-0000-0000-0000-0000000000e7', 'Rivera family'),
  ('e7600000-0000-0000-0000-0000000000e7', 'Other family');
INSERT INTO public.case_contacts (id, case_id, name, relationship, is_primary) VALUES
  ('e7510000-0000-0000-0000-0000000000e7', 'e7500000-0000-0000-0000-0000000000e7', 'Jordan', 'self', false),
  ('e7520000-0000-0000-0000-0000000000e7', 'e7500000-0000-0000-0000-0000000000e7', 'Maria', 'mother', true),
  ('e7610000-0000-0000-0000-0000000000e7', 'e7600000-0000-0000-0000-0000000000e7', 'Sam', 'father', true);
INSERT INTO public.case_documents (id, case_id, label, storage_path, mime_type) VALUES
  ('e7530000-0000-0000-0000-0000000000e7', 'e7500000-0000-0000-0000-0000000000e7', 'Signed release',
   'a7100000-0000-0000-0000-0000000000e7/e7500000-0000-0000-0000-0000000000e7/roi.jpg', 'image/jpeg'),
  ('e7620000-0000-0000-0000-0000000000e7', 'e7600000-0000-0000-0000-0000000000e7', 'Other release',
   'a7100000-0000-0000-0000-0000000000e7/e7600000-0000-0000-0000-0000000000e7/roi.jpg', 'image/jpeg');

-- A helper: the payload for a release on K1, with fields to override.
CREATE FUNCTION pg_temp.rel(p_extra jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'case_id', 'e7500000-0000-0000-0000-0000000000e7',
    'signer_contact_id', 'e7510000-0000-0000-0000-0000000000e7',
    'client_signed', true,
    'recipient_kind', 'partner',
    'recipient_partner_id', 'e7400000-0000-0000-0000-0000000000e7',
    'share_attendance', true,
    'share_progress', true,
    'purpose', 'Coordinate care during treatment',
    'signed_on', (current_date - 1)::text,
    'expires_on', (current_date + 60)::text,
    'signed_how', 'paper',
    'document_id', 'e7530000-0000-0000-0000-0000000000e7'
  ) || p_extra
$$;
GRANT EXECUTE ON FUNCTION pg_temp.rel(jsonb) TO authenticated;

-- ─── 1. Table, RLS and grants ───────────────────────────────────────────────
SELECT has_table('public', 'case_releases', 'case_releases exists');
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.case_releases'::regclass), 'RLS is on');
SELECT ok(NOT has_table_privilege('authenticated', 'public.case_releases', 'INSERT'), 'clients cannot insert directly');
SELECT ok(NOT has_table_privilege('authenticated', 'public.case_releases', 'UPDATE'), 'clients cannot update directly');
SELECT ok(NOT has_table_privilege('authenticated', 'public.case_releases', 'DELETE'), 'clients cannot delete directly');
SELECT ok(NOT has_table_privilege('anon', 'public.case_releases', 'SELECT'), 'anon cannot read');
SELECT ok(NOT has_function_privilege('anon', 'public.save_case_release(jsonb)', 'EXECUTE'), 'anon cannot save');
SELECT ok(NOT has_function_privilege('anon', 'public.case_release_active(uuid, uuid, uuid, text)', 'EXECUTE'), 'anon cannot ask the gate');

-- ─── 2. The owner adds releases ────────────────────────────────────────────
SELECT is(public.save_case_release(pg_temp.rel('{"id":"e7a10000-0000-0000-0000-0000000000e7"}')),
          'e7a10000-0000-0000-0000-0000000000e7'::uuid, 'R1 saved with the id the client made');
SELECT is((SELECT row(recipient_kind, recipient_listing_id, recipient_name, signer_name, signer_relationship)::text
             FROM public.case_releases WHERE id = 'e7a10000-0000-0000-0000-0000000000e7'),
          row('partner', 'e7100000-0000-0000-0000-0000000000e7'::uuid, 'Cedar House', 'Jordan', 'self')::text,
          'a partner recipient brings its Directory listing; the signer comes from the contact');
SELECT is((SELECT count(*)::int FROM public.case_events
            WHERE case_id = 'e7500000-0000-0000-0000-0000000000e7' AND kind = 'system'
              AND body = 'Release on file: Jordan (client) authorized sharing with Cedar House, through '
                         || to_char(current_date + 60, 'Mon FMDD, YYYY')),
          1, 'adding a release writes the timeline');
SELECT is((SELECT row(f.kind, f.status, f.due_on, f.case_id)::text FROM public.follow_ups f
             JOIN public.case_releases r ON r.reminder_follow_up_id = f.id
            WHERE r.id = 'e7a10000-0000-0000-0000-0000000000e7'),
          row('follow_up', 'open', current_date + 46, 'e7500000-0000-0000-0000-0000000000e7'::uuid)::text,
          'a reminder follow-up is due 14 days before the expiry');
SELECT is((SELECT row(status, document_label)::text FROM public.list_case_releases('e7500000-0000-0000-0000-0000000000e7')
            WHERE id = 'e7a10000-0000-0000-0000-0000000000e7'),
          row('active', 'Signed release')::text, 'the list shows status and the signed copy');

-- R2: signed by the mother, to practice C through its Directory listing.
SELECT lives_ok($$ SELECT public.save_case_release(pg_temp.rel(jsonb_build_object(
  'id', 'e7a20000-0000-0000-0000-0000000000e7', 'signer_contact_id', 'e7520000-0000-0000-0000-0000000000e7',
  'client_signed', false, 'recipient_kind', 'listing', 'recipient_partner_id', NULL,
  'recipient_listing_id', 'e7300000-0000-0000-0000-0000000000e7', 'expires_on', (current_date + 10)::text,
  'document_id', NULL))) $$, 'R2 (a family member) saved');
SELECT is((SELECT row(recipient_kind, recipient_org_id, recipient_name, client_signed)::text
             FROM public.case_releases WHERE id = 'e7a20000-0000-0000-0000-0000000000e7'),
          row('practice', current_setting('test.org_c')::uuid, 'Stone Family Coaching', false)::text,
          'a listing claimed by a practice workspace is stored as that practice');
SELECT is((SELECT status FROM public.list_case_releases('e7500000-0000-0000-0000-0000000000e7')
            WHERE id = 'e7a20000-0000-0000-0000-0000000000e7'), 'expiring', 'expiring within 30 days');
SELECT is((SELECT f.due_on FROM public.follow_ups f JOIN public.case_releases r ON r.reminder_follow_up_id = f.id
            WHERE r.id = 'e7a20000-0000-0000-0000-0000000000e7'), current_date, 'a release expiring soon is reminded today');

SELECT is(public.save_case_release(pg_temp.rel('{"id":"e7a10000-0000-0000-0000-0000000000e7"}')),
          'e7a10000-0000-0000-0000-0000000000e7'::uuid, 'a replayed save returns the same release');
SELECT is((SELECT count(*)::int FROM public.case_events
            WHERE case_id = 'e7500000-0000-0000-0000-0000000000e7' AND body LIKE 'Release%Cedar House%'),
          1, 'a save that changes nothing writes nothing');

-- ─── 3. Validation ─────────────────────────────────────────────────────────
SELECT throws_ok($$ SELECT public.save_case_release(pg_temp.rel('{"document_id":"e7620000-0000-0000-0000-0000000000e7"}')) $$,
                 '22023', 'The signed copy must be a document on this case', 'a document from another case is refused');
SELECT throws_ok($$ SELECT public.save_case_release(pg_temp.rel('{"signer_contact_id":"e7610000-0000-0000-0000-0000000000e7"}')) $$,
                 '22023', 'The person who signed is not a contact on this case', 'a contact from another case is refused');
SELECT throws_ok($$ SELECT public.save_case_release(pg_temp.rel('{"expires_on":null,"expires_event":""}')) $$,
                 '22023', 'Enter when the release expires: a date, an event, or both', 'an expiration is required');
SELECT throws_ok($$ SELECT public.save_case_release(pg_temp.rel('{"share_attendance":false,"share_progress":false}')) $$,
                 '22023', 'Check what may be shared', 'at least one thing to share is required');
SELECT throws_ok($$ SELECT public.save_case_release(pg_temp.rel(jsonb_build_object('signed_on', (current_date + 5)::text))) $$,
                 '22023', 'The signed date cannot be in the future', 'a future signed date is refused');

-- ─── 4. Staff (a member, not the owner) read and write ──────────────────────
SELECT set_config('request.jwt.claim.sub', 'a7200000-0000-0000-0000-0000000000e7', true);
SELECT is((SELECT count(*)::int FROM public.list_case_releases('e7500000-0000-0000-0000-0000000000e7')), 2, 'staff see the releases');
SELECT is((SELECT count(*)::int FROM public.case_releases), 2, 'staff read the table under RLS');
SELECT lives_ok($$ SELECT public.save_case_release(pg_temp.rel(jsonb_build_object(
  'id', 'e7a10000-0000-0000-0000-0000000000e7', 'expires_on', (current_date + 90)::text))) $$, 'staff edit a release');
SELECT is((SELECT row(f.due_on, f.status)::text FROM public.follow_ups f JOIN public.case_releases r ON r.reminder_follow_up_id = f.id
            WHERE r.id = 'e7a10000-0000-0000-0000-0000000000e7'),
          row(current_date + 76, 'open')::text, 'the open reminder follows the new expiry');
SELECT is((SELECT count(*)::int FROM public.case_events
            WHERE body = 'Release for Cedar House updated, now through ' || to_char(current_date + 90, 'Mon FMDD, YYYY')),
          1, 'an edit is on the timeline');

-- ─── 5. Another workspace sees and changes nothing ─────────────────────────
SELECT set_config('request.jwt.claim.sub', 'a7300000-0000-0000-0000-0000000000e7', true);
SELECT is((SELECT count(*)::int FROM public.list_case_releases('e7500000-0000-0000-0000-0000000000e7')), 0, 'another workspace lists nothing');
SELECT is((SELECT count(*)::int FROM public.case_releases), 0, 'another workspace reads no rows');
SELECT throws_ok($$ SELECT public.save_case_release(pg_temp.rel('{"id":"e7a10000-0000-0000-0000-0000000000e7"}')) $$,
                 'P0002', 'Release not found', 'another workspace cannot edit');
SELECT throws_ok($$ SELECT public.save_case_release(pg_temp.rel('{}')) $$,
                 'P0002', 'Case not found', 'another workspace cannot add to the case');
SELECT throws_ok($$ SELECT public.revoke_case_release('e7a10000-0000-0000-0000-0000000000e7', 'x') $$,
                 'P0002', 'Release not found', 'another workspace cannot revoke');
SELECT is(public.case_release_active('e7500000-0000-0000-0000-0000000000e7', NULL, 'e7100000-0000-0000-0000-0000000000e7'),
          false, 'another workspace gets false from the gate');

-- ─── 6. The gate ───────────────────────────────────────────────────────────
SELECT set_config('request.jwt.claim.sub', 'a7100000-0000-0000-0000-0000000000e7', true);
SELECT is(public.case_release_active('e7500000-0000-0000-0000-0000000000e7', NULL, 'e7100000-0000-0000-0000-0000000000e7'),
          true, 'client-signed release to the partner counts for its listing');
SELECT is(public.case_release_active('e7500000-0000-0000-0000-0000000000e7', NULL, 'e7100000-0000-0000-0000-0000000000e7', 'progress'),
          true, 'a checked scope counts');
SELECT is(public.case_release_active('e7500000-0000-0000-0000-0000000000e7', NULL, 'e7100000-0000-0000-0000-0000000000e7', 'discharge'),
          false, 'an unchecked scope does not');
SELECT throws_ok($$ SELECT public.case_release_active('e7500000-0000-0000-0000-0000000000e7', NULL, 'e7100000-0000-0000-0000-0000000000e7', 'everything') $$,
                 '22023', NULL, 'an unknown scope is an error');
SELECT is(public.case_release_active('e7500000-0000-0000-0000-0000000000e7'), false, 'no recipient, no release');
SELECT is(public.case_release_active('e7500000-0000-0000-0000-0000000000e7', current_setting('test.org_c')::uuid),
          false, 'a family member''s release does not open the gate');

-- R3: the client to practice C, ending on an event only.
SELECT lives_ok($$ SELECT public.save_case_release(pg_temp.rel(jsonb_build_object(
  'id', 'e7a30000-0000-0000-0000-0000000000e7', 'recipient_kind', 'listing', 'recipient_partner_id', NULL,
  'recipient_listing_id', 'e7300000-0000-0000-0000-0000000000e7', 'expires_on', NULL,
  'expires_event', 'Discharge from treatment', 'share_attendance', false, 'share_progress', false,
  'share_assessment', true, 'program_use','clinical','signed_how', 'e_signature'))) $$, 'R3 (ends on an event) saved');
SELECT is((SELECT item->>'program_use' FROM public.list_case_releases_with_use('e7500000-0000-0000-0000-0000000000e7') item
           WHERE item->>'id'='e7a30000-0000-0000-0000-0000000000e7'),
           'clinical','explicit purpose is retained by the release editor');
SELECT throws_ok($$ SELECT public.save_case_release(pg_temp.rel('{"share_assessment":true,"client_signed":false,"program_use":"both"}')) $$,
                 '22023','Check client signature and authorized assessment use','program access requires a signed client release');
SELECT throws_ok($$ SELECT public.save_case_release(pg_temp.rel('{"share_assessment":false,"program_use":"insurance"}')) $$,
                 '22023','Check client signature and authorized assessment use','program access requires the assessment scope');
SELECT is((SELECT reminder_follow_up_id FROM public.case_releases WHERE id = 'e7a30000-0000-0000-0000-0000000000e7'),
          NULL::uuid, 'no reminder without an expiry date');
SELECT is(public.case_release_active('e7500000-0000-0000-0000-0000000000e7', current_setting('test.org_c')::uuid, NULL, 'assessment'),
          true, 'the client''s release to a practice counts for that workspace');

SELECT set_config('request.jwt.claim.sub', 'a7400000-0000-0000-0000-0000000000e7', true);
SELECT is(public.case_release_active('e7500000-0000-0000-0000-0000000000e7', current_setting('test.org_c')::uuid),
          true, 'the recipient practice may ask about itself');
SELECT is(public.case_release_active('e7500000-0000-0000-0000-0000000000e7', NULL, 'e7100000-0000-0000-0000-0000000000e7'),
          false, 'the recipient practice cannot ask about another recipient');
SELECT is(public.case_release_active('e7500000-0000-0000-0000-0000000000e7', current_setting('test.org_b')::uuid),
          false, 'nor about another workspace');

RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT is(public.case_release_active('e7500000-0000-0000-0000-0000000000e7', NULL, 'e7100000-0000-0000-0000-0000000000e7'),
          true, 'the server (no signed-in user) may ask');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'a7100000-0000-0000-0000-0000000000e7', true);

-- R4: the client to program LQ, already expired.
SELECT lives_ok($$ SELECT public.save_case_release(pg_temp.rel(jsonb_build_object(
  'id', 'e7a40000-0000-0000-0000-0000000000e7', 'recipient_kind', 'listing', 'recipient_partner_id', NULL,
  'recipient_listing_id', 'e7200000-0000-0000-0000-0000000000e7',
  'signed_on', (current_date - 400)::text, 'expires_on', (current_date - 5)::text))) $$, 'R4 (expired) saved');
SELECT is((SELECT row(status, reminder_follow_up_id)::text FROM public.list_case_releases('e7500000-0000-0000-0000-0000000000e7')
            WHERE id = 'e7a40000-0000-0000-0000-0000000000e7'),
          row('expired', NULL::uuid)::text, 'expired, and no reminder for it');
SELECT is(public.case_release_active('e7500000-0000-0000-0000-0000000000e7', NULL, 'e7200000-0000-0000-0000-0000000000e7'),
          false, 'an expired release does not open the gate');

-- ─── 7. Revocation is permanent ────────────────────────────────────────────
SELECT ok(public.revoke_case_release('e7a10000-0000-0000-0000-0000000000e7', 'Client withdrew consent by phone') IS NOT NULL,
          'R1 revoked');
SELECT is((SELECT row(status, revoke_note, revoked_by)::text FROM public.list_case_releases('e7500000-0000-0000-0000-0000000000e7')
            WHERE id = 'e7a10000-0000-0000-0000-0000000000e7'),
          row('revoked', 'Client withdrew consent by phone', 'a7100000-0000-0000-0000-0000000000e7'::uuid)::text,
          'the list shows who revoked it and why');
SELECT is((SELECT f.status FROM public.follow_ups f JOIN public.case_releases r ON r.reminder_follow_up_id = f.id
            WHERE r.id = 'e7a10000-0000-0000-0000-0000000000e7'), 'skipped', 'its reminder is skipped');
SELECT is((SELECT count(*)::int FROM public.case_events WHERE body = 'Release for Cedar House revoked: Client withdrew consent by phone'),
          1, 'the revocation is on the timeline');
SELECT is(public.case_release_active('e7500000-0000-0000-0000-0000000000e7', NULL, 'e7100000-0000-0000-0000-0000000000e7'),
          false, 'a revoked release does not open the gate');
SELECT throws_ok($$ SELECT public.save_case_release(pg_temp.rel('{"id":"e7a10000-0000-0000-0000-0000000000e7"}')) $$,
                 '42501', 'A revoked release cannot be changed. Add a new release instead.', 'a revoked release cannot be edited');
SELECT public.revoke_case_release('e7a10000-0000-0000-0000-0000000000e7', 'again');
SELECT ok((SELECT revoke_note = 'Client withdrew consent by phone' FROM public.case_releases WHERE id = 'e7a10000-0000-0000-0000-0000000000e7')
          AND (SELECT count(*) FROM public.case_events WHERE body LIKE 'Release for Cedar House revoked%') = 1,
          'revoking again keeps the first revocation and writes nothing');

RESET ROLE;
SELECT throws_ok($$ UPDATE public.case_releases SET revoked_at = NULL WHERE id = 'e7a10000-0000-0000-0000-0000000000e7' $$,
                 '42501', NULL, 'not even the database owner can un-revoke');
SELECT throws_ok($$ UPDATE public.case_releases SET purpose = 'Changed' WHERE id = 'e7a10000-0000-0000-0000-0000000000e7' $$,
                 '42501', NULL, 'a revoked release''s content cannot change');
DELETE FROM public.case_documents WHERE id = 'e7530000-0000-0000-0000-0000000000e7';
SELECT is((SELECT row(document_id, revoked_at IS NOT NULL)::text FROM public.case_releases WHERE id = 'e7a10000-0000-0000-0000-0000000000e7'),
          row(NULL::uuid, true)::text, 'deleting the signed copy clears the link and leaves the revocation');

-- ─── 8. Status ─────────────────────────────────────────────────────────────
SELECT is(public.case_release_status(NULL, current_date + 31), 'active', 'more than 30 days out is active');
SELECT is(public.case_release_status(NULL, current_date + 30), 'expiring', '30 days out is expiring');
SELECT is(public.case_release_status(NULL, current_date), 'expiring', 'valid through its last day');
SELECT is(public.case_release_status(NULL, current_date - 1), 'expired', 'past its last day is expired');
SELECT is(public.case_release_status(now(), current_date + 100), 'revoked', 'revoked wins');

SELECT * FROM finish();
ROLLBACK;
