-- Focused coverage for 20261208130000_case_teams.sql (a shared case team).
-- Run after a local migration reset with: supabase test db
--
-- The heart of it is isolation: a team practice reads the shared title, the
-- team and the posts its client release covers, while that release is in
-- force, and nothing else of the home practice's case or any other case.
--
-- This file is never pasted into production.

BEGIN;
SELECT plan(88);

-- Actors
--   h1 owner of the home practice H     h2 staff of H
--   t1 owner of practice A              t2 staff of A        t3 admin of A
--   b1 owner of practice B              x1 owner of practice X
-- Listings: LA is A's Directory profile, LB is B's, LX is X's.
-- H has partner PB (linked to LB) and cases K1 (shared) and K2 (not shared).
-- Releases on K1: RA client -> A (attendance, progress); RB client -> B via
-- PB (assessment); RX a family member -> X (never opens the gate).
INSERT INTO auth.users (id, email)
VALUES
  ('a8100000-0000-0000-0000-0000000000e8', 'team-h1@example.test'),
  ('a8200000-0000-0000-0000-0000000000e8', 'team-h2@example.test'),
  ('a8300000-0000-0000-0000-0000000000e8', 'team-t1@example.test'),
  ('a8400000-0000-0000-0000-0000000000e8', 'team-t2@example.test'),
  ('a8500000-0000-0000-0000-0000000000e8', 'team-t3@example.test'),
  ('a8600000-0000-0000-0000-0000000000e8', 'team-b1@example.test'),
  ('a8700000-0000-0000-0000-0000000000e8', 'team-x1@example.test');

SELECT set_config('test.org_h', org_id::text, true) FROM public.org_members WHERE user_id = 'a8100000-0000-0000-0000-0000000000e8';
SELECT set_config('test.org_a', org_id::text, true) FROM public.org_members WHERE user_id = 'a8300000-0000-0000-0000-0000000000e8';
SELECT set_config('test.org_b', org_id::text, true) FROM public.org_members WHERE user_id = 'a8600000-0000-0000-0000-0000000000e8';
SELECT set_config('test.org_x', org_id::text, true) FROM public.org_members WHERE user_id = 'a8700000-0000-0000-0000-0000000000e8';
UPDATE public.org_members SET org_id = current_setting('test.org_h')::uuid, role = 'member', display_name = 'Hana'
 WHERE user_id = 'a8200000-0000-0000-0000-0000000000e8';
UPDATE public.org_members SET org_id = current_setting('test.org_a')::uuid, role = 'member', display_name = 'Tess'
 WHERE user_id = 'a8400000-0000-0000-0000-0000000000e8';
UPDATE public.org_members SET org_id = current_setting('test.org_a')::uuid, role = 'admin', display_name = 'Theo'
 WHERE user_id = 'a8500000-0000-0000-0000-0000000000e8';
UPDATE public.org_members SET display_name = 'Holly' WHERE user_id = 'a8100000-0000-0000-0000-0000000000e8';
UPDATE public.org_members SET display_name = 'Ava' WHERE user_id = 'a8300000-0000-0000-0000-0000000000e8';
UPDATE public.org_members SET display_name = 'Ben' WHERE user_id = 'a8600000-0000-0000-0000-0000000000e8';

INSERT INTO public.global_partners (id, name, organization, types, city, state, status, verified_at, owner_org_id)
VALUES
  ('e8100000-0000-0000-0000-0000000000e8', 'Ava Stone', 'Stone Family Coaching', ARRAY['Interventionist'], 'Portland', 'OR', 'active', now(),
   current_setting('test.org_a')::uuid),
  ('e8200000-0000-0000-0000-0000000000e8', 'Ben Birch', 'Birch Therapy', ARRAY['Therapist'], 'Salem', 'OR', 'active', now(),
   current_setting('test.org_b')::uuid),
  ('e8300000-0000-0000-0000-0000000000e8', 'Xia Lake', 'Lake Counseling', ARRAY['Therapist'], 'Eugene', 'OR', 'active', now(),
   current_setting('test.org_x')::uuid);

-- Push: h1, h2, t1, t2 and b1 have push on with a device.
INSERT INTO public.notification_preferences (user_id, push_enabled)
SELECT u, true FROM unnest(ARRAY['a8100000-0000-0000-0000-0000000000e8', 'a8200000-0000-0000-0000-0000000000e8',
  'a8300000-0000-0000-0000-0000000000e8', 'a8400000-0000-0000-0000-0000000000e8', 'a8600000-0000-0000-0000-0000000000e8']::uuid[]) AS u;
INSERT INTO public.push_tokens (expo_push_token, user_id, platform)
SELECT 'ExponentPushToken[team' || left(md5(u::text), 12) || ']', u, 'ios'
  FROM unnest(ARRAY['a8100000-0000-0000-0000-0000000000e8', 'a8200000-0000-0000-0000-0000000000e8',
  'a8300000-0000-0000-0000-0000000000e8', 'a8400000-0000-0000-0000-0000000000e8', 'a8600000-0000-0000-0000-0000000000e8']::uuid[]) AS u;

SELECT set_config('request.jwt.claim.sub', 'a8100000-0000-0000-0000-0000000000e8', true);
INSERT INTO public.partners (id, owner_id, name, organization, types, global_partner_id)
VALUES ('e8400000-0000-0000-0000-0000000000e8', 'a8100000-0000-0000-0000-0000000000e8', 'Ben Birch', 'Birch Therapy',
        ARRAY['Therapist'], 'e8200000-0000-0000-0000-0000000000e8');

SET LOCAL ROLE authenticated;
INSERT INTO public.cases (id, title, quoted_amount) VALUES
  ('e8500000-0000-0000-0000-0000000000e8', 'Rivera family - son Jordan, 24', 9000),
  ('e8600000-0000-0000-0000-0000000000e8', 'Other family', NULL);
INSERT INTO public.case_contacts (id, case_id, name, relationship, phone, is_primary) VALUES
  ('e8510000-0000-0000-0000-0000000000e8', 'e8500000-0000-0000-0000-0000000000e8', 'Jordan Rivera', 'self', '5035550101', false),
  ('e8520000-0000-0000-0000-0000000000e8', 'e8500000-0000-0000-0000-0000000000e8', 'Maria Rivera', 'mother', '5035550102', true);
INSERT INTO public.case_documents (id, case_id, label, storage_path, mime_type) VALUES
  ('e8530000-0000-0000-0000-0000000000e8', 'e8500000-0000-0000-0000-0000000000e8', 'Insurance card',
   'a8100000-0000-0000-0000-0000000000e8/e8500000-0000-0000-0000-0000000000e8/card.jpg', 'image/jpeg');
INSERT INTO public.case_events (case_id, kind, body) VALUES
  ('e8500000-0000-0000-0000-0000000000e8', 'note', 'Internal note about Maria');

CREATE FUNCTION pg_temp.rel(p_extra jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'case_id', 'e8500000-0000-0000-0000-0000000000e8',
    'signer_contact_id', 'e8510000-0000-0000-0000-0000000000e8',
    'client_signed', true,
    'purpose', 'Coordinate care',
    'signed_on', (current_date - 1)::text,
    'expires_on', (current_date + 90)::text,
    'signed_how', 'paper'
  ) || p_extra
$$;
GRANT EXECUTE ON FUNCTION pg_temp.rel(jsonb) TO authenticated;

SELECT public.save_case_release(pg_temp.rel(jsonb_build_object('id', 'e8a10000-0000-0000-0000-0000000000e8',
  'recipient_kind', 'listing', 'recipient_listing_id', 'e8100000-0000-0000-0000-0000000000e8',
  'share_attendance', true, 'share_progress', true)));
SELECT public.save_case_release(pg_temp.rel(jsonb_build_object('id', 'e8a20000-0000-0000-0000-0000000000e8',
  'recipient_kind', 'partner', 'recipient_partner_id', 'e8400000-0000-0000-0000-0000000000e8',
  'share_assessment', true, 'expires_on', NULL, 'expires_event', 'Discharge')));
SELECT public.save_case_release(pg_temp.rel(jsonb_build_object('id', 'e8a30000-0000-0000-0000-0000000000e8',
  'signer_contact_id', 'e8520000-0000-0000-0000-0000000000e8', 'client_signed', false,
  'recipient_kind', 'listing', 'recipient_listing_id', 'e8300000-0000-0000-0000-0000000000e8', 'share_progress', true)));

-- ─── 1. Tables, RLS and grants ──────────────────────────────────────────────
SELECT has_table('public', 'case_teams', 'case_teams exists');
SELECT has_table('public', 'case_team_practices', 'case_team_practices exists');
SELECT has_table('public', 'case_team_posts', 'case_team_posts exists');
SELECT ok((SELECT bool_and(relrowsecurity) FROM pg_class
            WHERE oid IN ('public.case_teams'::regclass, 'public.case_team_practices'::regclass, 'public.case_team_posts'::regclass)),
          'RLS is on for all three');
SELECT ok(NOT has_table_privilege('authenticated', 'public.case_team_posts', 'SELECT')
          AND NOT has_table_privilege('authenticated', 'public.case_team_practices', 'SELECT')
          AND NOT has_table_privilege('authenticated', 'public.case_teams', 'SELECT'), 'clients cannot read the tables directly');
SELECT ok(NOT has_table_privilege('authenticated', 'public.case_team_posts', 'INSERT')
          AND NOT has_table_privilege('authenticated', 'public.case_team_posts', 'UPDATE')
          AND NOT has_table_privilege('authenticated', 'public.case_team_posts', 'DELETE'), 'clients cannot write posts directly');
SELECT ok(NOT has_function_privilege('anon', 'public.post_case_team_message(uuid, uuid, text, text)', 'EXECUTE')
          AND NOT has_function_privilege('anon', 'public.get_case_team(uuid)', 'EXECUTE')
          AND NOT has_function_privilege('anon', 'public.list_shared_cases()', 'EXECUTE')
          AND NOT has_function_privilege('anon', 'public.list_case_team_posts(uuid)', 'EXECUTE'), 'anon runs none of the RPCs');
SELECT ok(NOT has_function_privilege('authenticated', 'public.case_release_covers(uuid, uuid, uuid, text)', 'EXECUTE')
          AND NOT has_function_privilege('authenticated', 'public.case_team_notify(uuid, uuid, uuid, boolean, text)', 'EXECUTE'),
          'internal helpers are not callable by clients');
SELECT throws_ok($$ SELECT count(*) FROM public.case_team_posts $$, '42501', NULL, 'a direct read of posts is refused');

-- ─── 2. The gate still answers as before ────────────────────────────────────
SELECT ok(public.case_release_active('e8500000-0000-0000-0000-0000000000e8', current_setting('test.org_a')::uuid, NULL, 'progress')
          AND NOT public.case_release_active('e8500000-0000-0000-0000-0000000000e8', current_setting('test.org_a')::uuid, NULL, 'assessment')
          AND public.case_release_active('e8500000-0000-0000-0000-0000000000e8', current_setting('test.org_b')::uuid, NULL, 'assessment')
          AND NOT public.case_release_active('e8500000-0000-0000-0000-0000000000e8', current_setting('test.org_x')::uuid),
          'the gate: A for attendance and progress, B for assessment, never X (family-signed)');

-- ─── 3. Candidates and invitations ──────────────────────────────────────────
SELECT is((SELECT array_agg(name ORDER BY name) FROM public.case_team_candidates('e8500000-0000-0000-0000-0000000000e8')),
          ARRAY['Birch Therapy', 'Stone Family Coaching'], 'candidates: the practices a client release in force names');
SELECT is((SELECT scopes FROM public.case_team_candidates('e8500000-0000-0000-0000-0000000000e8') WHERE org_id = current_setting('test.org_a')::uuid),
          ARRAY['attendance', 'progress'], 'with what the release covers');
SELECT is((SELECT release_until FROM public.case_team_candidates('e8500000-0000-0000-0000-0000000000e8') WHERE org_id = current_setting('test.org_b')::uuid),
          'until Discharge', 'and until when');

SELECT throws_ok(format($$ SELECT public.invite_case_team_practice('e8500000-0000-0000-0000-0000000000e8', %L, 'Jordan R.') $$, current_setting('test.org_x')),
                 '42501', NULL, 'no client release names X: no invitation');
SELECT throws_ok(format($$ SELECT public.invite_case_team_practice('e8500000-0000-0000-0000-0000000000e8', %L) $$, current_setting('test.org_a')),
                 '22023', 'Enter the name the team will see for this case', 'the first invitation needs the shared title');
SELECT throws_ok(format($$ SELECT public.invite_case_team_practice('e8500000-0000-0000-0000-0000000000e8', %L, 'J.') $$, current_setting('test.org_h')),
                 '22023', NULL, 'a practice cannot invite itself');
SELECT throws_ok(format($$ SELECT public.post_case_team_message('e8f00000-0000-0000-0000-0000000000e8', 'e8500000-0000-0000-0000-0000000000e8', 'progress', 'x') $$),
                 '22023', NULL, 'no posts before there is a team');

-- Staff of the home practice invite.
SELECT set_config('request.jwt.claim.sub', 'a8200000-0000-0000-0000-0000000000e8', true);
SELECT is(public.invite_case_team_practice('e8500000-0000-0000-0000-0000000000e8', current_setting('test.org_a')::uuid, 'Jordan R.'),
          'invited', 'staff of the home practice invite A');
SELECT is(public.invite_case_team_practice('e8500000-0000-0000-0000-0000000000e8', current_setting('test.org_b')::uuid),
          'invited', 'and B, with the title already set');
SELECT is((SELECT count(*)::int FROM public.case_events WHERE case_id = 'e8500000-0000-0000-0000-0000000000e8'
            AND kind = 'system' AND body = 'Invited Stone Family Coaching to the case team'), 1, 'the invitation is on the home timeline');
SELECT is(public.invite_case_team_practice('e8500000-0000-0000-0000-0000000000e8', current_setting('test.org_a')::uuid, 'Jordan R.'),
          'invited', 'inviting again changes nothing');

-- An outsider cannot invite onto someone else's case.
SELECT set_config('request.jwt.claim.sub', 'a8700000-0000-0000-0000-0000000000e8', true);
SELECT throws_ok(format($$ SELECT public.invite_case_team_practice('e8500000-0000-0000-0000-0000000000e8', %L, 'J.') $$, current_setting('test.org_x')),
                 'P0002', NULL, 'another practice cannot invite onto the case');
SELECT is((SELECT count(*)::int FROM public.case_team_candidates('e8500000-0000-0000-0000-0000000000e8')), 0, 'nor list its candidates');

-- ─── 4. The invited practice ────────────────────────────────────────────────
SELECT set_config('request.jwt.claim.sub', 'a8400000-0000-0000-0000-0000000000e8', true);
SELECT is((SELECT row(status, home_name, access, share_title)::text FROM public.list_shared_cases()),
          row('invited', 'My Practice', true, 'Jordan R.')::text, 'Shared with me shows the invitation and the shared title');
SELECT is((SELECT count(*)::int FROM public.list_case_team_posts('e8500000-0000-0000-0000-0000000000e8')), 0, 'no posts before accepting');
SELECT throws_ok($$ SELECT public.post_case_team_message('e8f10000-0000-0000-0000-0000000000e8', 'e8500000-0000-0000-0000-0000000000e8', 'progress', 'Hi') $$,
                 'P0002', NULL, 'no posting before accepting');
SELECT throws_ok($$ SELECT public.respond_case_team_invite('e8500000-0000-0000-0000-0000000000e8', true) $$,
                 '42501', 'Only the owner or an admin can answer a case team invitation', 'staff cannot accept');
SELECT set_config('request.jwt.claim.sub', 'a8500000-0000-0000-0000-0000000000e8', true);
SELECT is(public.respond_case_team_invite('e8500000-0000-0000-0000-0000000000e8', true), 'active', 'an admin of A accepts');
SELECT set_config('request.jwt.claim.sub', 'a8600000-0000-0000-0000-0000000000e8', true);
SELECT is(public.respond_case_team_invite('e8500000-0000-0000-0000-0000000000e8', true), 'active', 'the owner of B accepts');

-- ─── 5. What a team practice sees, and never sees ───────────────────────────
SELECT set_config('request.jwt.claim.sub', 'a8400000-0000-0000-0000-0000000000e8', true);
SELECT is((SELECT row(get_case_team ->> 'role', get_case_team ->> 'paused', get_case_team ->> 'share_title', get_case_team ->> 'release_until')::text
             FROM public.get_case_team('e8500000-0000-0000-0000-0000000000e8')),
          row('team', 'false', 'Jordan R.', 'through ' || to_char(current_date + 90, 'Mon FMDD, YYYY'))::text,
          'A staff see the shared title and until when the release covers it');
SELECT is((SELECT get_case_team -> 'scopes' FROM public.get_case_team('e8500000-0000-0000-0000-0000000000e8')),
          '["attendance", "progress"]'::jsonb, 'and the scopes they may read and post');
SELECT is((SELECT jsonb_array_length(get_case_team -> 'team') FROM public.get_case_team('e8500000-0000-0000-0000-0000000000e8')),
          3, 'the team: the home practice, A and B');
SELECT ok((SELECT get_case_team::text NOT LIKE '%Rivera%' AND get_case_team::text NOT LIKE '%9000%' AND get_case_team::text NOT LIKE '%5035550%'
                  AND get_case_team::text NOT LIKE '%release_in_force%'
             FROM public.get_case_team('e8500000-0000-0000-0000-0000000000e8')),
          'no internal title, quote, phone or other practices'' release details');
SELECT is((SELECT count(*)::int FROM public.cases WHERE id = 'e8500000-0000-0000-0000-0000000000e8'), 0, 'the case row stays hidden');
SELECT is((SELECT count(*)::int FROM public.case_contacts WHERE case_id = 'e8500000-0000-0000-0000-0000000000e8'), 0, 'no family contacts');
SELECT is((SELECT count(*)::int FROM public.case_documents WHERE case_id = 'e8500000-0000-0000-0000-0000000000e8'), 0, 'no documents');
SELECT is((SELECT count(*)::int FROM public.case_events WHERE case_id = 'e8500000-0000-0000-0000-0000000000e8'), 0, 'no internal timeline');
SELECT is((SELECT count(*)::int FROM public.case_payments WHERE case_id = 'e8500000-0000-0000-0000-0000000000e8'), 0, 'no money');
SELECT is((SELECT count(*)::int FROM public.list_case_releases('e8500000-0000-0000-0000-0000000000e8')), 0, 'no releases list');
SELECT is((SELECT count(*)::int FROM public.case_releases WHERE case_id = 'e8500000-0000-0000-0000-0000000000e8'), 0, 'no release rows');
SELECT throws_ok($$ SELECT public.get_case_team('e8600000-0000-0000-0000-0000000000e8') $$, 'P0002', NULL, 'another case of the home practice: not found');
SELECT is((SELECT count(*)::int FROM public.list_case_team_posts('e8600000-0000-0000-0000-0000000000e8')), 0, 'and no posts from it');
SELECT throws_ok($$ SELECT public.set_case_share_title('e8500000-0000-0000-0000-0000000000e8', 'Jordan Rivera') $$,
                 'P0002', NULL, 'a team practice cannot change the shared title');
SELECT throws_ok(format($$ SELECT public.remove_case_team_practice('e8500000-0000-0000-0000-0000000000e8', %L) $$, current_setting('test.org_b')),
                 'P0002', NULL, 'nor remove another practice');
SELECT throws_ok(format($$ SELECT public.invite_case_team_practice('e8500000-0000-0000-0000-0000000000e8', %L, 'x') $$, current_setting('test.org_x')),
                 'P0002', NULL, 'nor invite');

-- ─── 6. The thread and scope gating ─────────────────────────────────────────
SELECT set_config('request.jwt.claim.sub', 'a8100000-0000-0000-0000-0000000000e8', true);
SELECT ok(public.post_case_team_message('e8b10000-0000-0000-0000-0000000000e8', 'e8500000-0000-0000-0000-0000000000e8', 'progress',
          'Family meeting went well.') IS NOT NULL, 'the home practice posts progress');
SELECT ok(public.post_case_team_message('e8b20000-0000-0000-0000-0000000000e8', 'e8500000-0000-0000-0000-0000000000e8', 'assessment',
          'Assessment results are in.') IS NOT NULL, 'and assessment');
RESET ROLE;
SELECT is((SELECT array_agg(user_id::text ORDER BY user_id) FROM public.notification_outbox
            WHERE kind = 'case_team_post' AND data ->> 'case_id' = 'e8500000-0000-0000-0000-0000000000e8'),
          ARRAY['a8300000-0000-0000-0000-0000000000e8', 'a8400000-0000-0000-0000-0000000000e8', 'a8600000-0000-0000-0000-0000000000e8'],
          'A (progress) and B (assessment) members are notified; never the home practice that posted');
SELECT ok((SELECT bool_and(title = 'Case team update' AND body NOT LIKE '%Jordan%'
                           AND (data - 'case_id' - 'kind' - 'user_id') = '{}'::jsonb)
             FROM public.notification_outbox WHERE kind = 'case_team_post'),
          'the push is generic and carries ids only');
SET LOCAL ROLE authenticated;

SELECT set_config('request.jwt.claim.sub', 'a8400000-0000-0000-0000-0000000000e8', true);
SELECT is((SELECT array_agg(scope ORDER BY scope) FROM public.list_case_team_posts('e8500000-0000-0000-0000-0000000000e8')),
          ARRAY['progress'], 'A reads only the scope its release covers');
SELECT ok(public.post_case_team_message('e8b30000-0000-0000-0000-0000000000e8', 'e8500000-0000-0000-0000-0000000000e8', 'attendance',
          'Attended both sessions this week.') IS NOT NULL, 'staff of A post attendance');
SELECT is(public.post_case_team_message('e8b30000-0000-0000-0000-0000000000e8', 'e8500000-0000-0000-0000-0000000000e8', 'attendance',
          'Attended both sessions this week.'),
          (SELECT created_at FROM public.list_case_team_posts('e8500000-0000-0000-0000-0000000000e8') WHERE id = 'e8b30000-0000-0000-0000-0000000000e8'),
          'a retry with the same id posts nothing new');
SELECT throws_ok($$ SELECT public.post_case_team_message('e8b40000-0000-0000-0000-0000000000e8', 'e8500000-0000-0000-0000-0000000000e8', 'assessment', 'x') $$,
                 '42501', NULL, 'A cannot post in a scope its release does not cover');
SELECT throws_ok($$ SELECT public.post_case_team_message('e8b40000-0000-0000-0000-0000000000e8', 'e8500000-0000-0000-0000-0000000000e8', 'everything', 'x') $$,
                 '22023', NULL, 'nor in a scope that does not exist');
SELECT is((SELECT row(author_name, author_org_name, from_home, own_practice, mine, can_edit)::text
             FROM public.list_case_team_posts('e8500000-0000-0000-0000-0000000000e8') WHERE id = 'e8b30000-0000-0000-0000-0000000000e8'),
          row('Tess', 'Stone Family Coaching', false, true, true, true)::text, 'the post shows who wrote it and that it can be edited');

-- B reads only assessment; the home practice reads everything.
SELECT set_config('request.jwt.claim.sub', 'a8600000-0000-0000-0000-0000000000e8', true);
SELECT is((SELECT array_agg(scope ORDER BY scope) FROM public.list_case_team_posts('e8500000-0000-0000-0000-0000000000e8')),
          ARRAY['assessment'], 'B reads only assessment');
SELECT set_config('request.jwt.claim.sub', 'a8200000-0000-0000-0000-0000000000e8', true);
SELECT is((SELECT count(*)::int FROM public.list_case_team_posts('e8500000-0000-0000-0000-0000000000e8')), 3, 'home staff read every post');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.notification_outbox WHERE kind = 'case_team_post' AND user_id IN
             ('a8100000-0000-0000-0000-0000000000e8', 'a8200000-0000-0000-0000-0000000000e8')), 2,
          'A''s post notified both home members');
SELECT is((SELECT count(*)::int FROM public.notification_outbox WHERE kind = 'case_team_post' AND user_id = 'a8600000-0000-0000-0000-0000000000e8'), 1,
          'and not B (its release does not cover attendance)');
SET LOCAL ROLE authenticated;
SELECT is((SELECT jsonb_agg(t ->> 'status' ORDER BY t ->> 'name') FROM public.get_case_team('e8500000-0000-0000-0000-0000000000e8') AS g(j),
             jsonb_array_elements(g.j -> 'team') t), '["active", "active"]'::jsonb, 'the home Case team card lists both practices');

-- ─── 7. Edits: the author, for 15 minutes; never deleted ────────────────────
SELECT set_config('request.jwt.claim.sub', 'a8300000-0000-0000-0000-0000000000e8', true);
SELECT throws_ok($$ SELECT public.edit_case_team_post('e8b30000-0000-0000-0000-0000000000e8', 'Changed') $$,
                 '42501', NULL, 'a colleague cannot edit someone else''s post');
SELECT set_config('request.jwt.claim.sub', 'a8400000-0000-0000-0000-0000000000e8', true);
SELECT ok(public.edit_case_team_post('e8b30000-0000-0000-0000-0000000000e8', 'Attended all three sessions this week.') IS NOT NULL,
          'the author edits within 15 minutes');
RESET ROLE;
INSERT INTO public.case_team_posts (id, case_id, org_id, from_home, author_org_id, author_org_name, author_id, author_name, scope, body, created_at)
VALUES ('e8b50000-0000-0000-0000-0000000000e8', 'e8500000-0000-0000-0000-0000000000e8', current_setting('test.org_h')::uuid, false,
        current_setting('test.org_a')::uuid, 'Stone Family Coaching', 'a8400000-0000-0000-0000-0000000000e8', 'Tess', 'progress',
        'Older update.', now() - interval '20 minutes');
SELECT throws_ok($$ UPDATE public.case_team_posts SET body = 'Rewritten' WHERE id = 'e8b50000-0000-0000-0000-0000000000e8' $$,
                 '42501', NULL, 'after 15 minutes not even the database owner can change the text');
SELECT throws_ok($$ UPDATE public.case_team_posts SET scope = 'assessment' WHERE id = 'e8b30000-0000-0000-0000-0000000000e8' $$,
                 '42501', NULL, 'the scope never changes');
SELECT throws_ok($$ DELETE FROM public.case_team_posts WHERE id = 'e8b30000-0000-0000-0000-0000000000e8' $$,
                 '42501', NULL, 'a post is never deleted, by anyone');
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT public.edit_case_team_post('e8b50000-0000-0000-0000-0000000000e8', 'Rewritten') $$,
                 '42501', 'A post can be edited for 15 minutes. Post a correction instead.', 'the author cannot edit after 15 minutes');
SELECT is((SELECT can_edit FROM public.list_case_team_posts('e8500000-0000-0000-0000-0000000000e8') WHERE id = 'e8b50000-0000-0000-0000-0000000000e8'),
          false, 'and the list says so');

-- ─── 8. Revocation and expiry cut access at read time ───────────────────────
SELECT set_config('request.jwt.claim.sub', 'a8100000-0000-0000-0000-0000000000e8', true);
SELECT ok(public.revoke_case_release('e8a10000-0000-0000-0000-0000000000e8', 'Client asked to stop') IS NOT NULL, 'the release to A is revoked');
SELECT is((SELECT row(t ->> 'status', t ->> 'release_in_force')::text FROM public.get_case_team('e8500000-0000-0000-0000-0000000000e8') AS g(j),
             jsonb_array_elements(g.j -> 'team') t WHERE t ->> 'org_id' = current_setting('test.org_a')),
          row('active', 'false')::text, 'the home card shows A without a release in force');
SELECT set_config('request.jwt.claim.sub', 'a8400000-0000-0000-0000-0000000000e8', true);
SELECT is((SELECT get_case_team FROM public.get_case_team('e8500000-0000-0000-0000-0000000000e8')),
          jsonb_build_object('role', 'team', 'status', 'active', 'home_name', 'My Practice', 'paused', true),
          'A sees only that access is paused');
SELECT is((SELECT count(*)::int FROM public.list_case_team_posts('e8500000-0000-0000-0000-0000000000e8')), 0, 'and no posts, its own included');
SELECT is((SELECT row(access, share_title, release_until, last_post_at)::text FROM public.list_shared_cases()),
          row(false, NULL::text, NULL::text, NULL::timestamptz)::text, 'Shared with me hides the title too');
SELECT throws_ok($$ SELECT public.post_case_team_message('e8b60000-0000-0000-0000-0000000000e8', 'e8500000-0000-0000-0000-0000000000e8', 'progress', 'x') $$,
                 '42501', 'Access paused: no release in force', 'and A cannot post');
SELECT throws_ok($$ SELECT public.edit_case_team_post('e8b30000-0000-0000-0000-0000000000e8', 'x') $$,
                 '42501', NULL, 'nor edit its own recent post');

-- A new release from the client restores access with no other step.
SELECT set_config('request.jwt.claim.sub', 'a8100000-0000-0000-0000-0000000000e8', true);
SELECT public.save_case_release(pg_temp.rel(jsonb_build_object('id', 'e8a40000-0000-0000-0000-0000000000e8',
  'recipient_kind', 'listing', 'recipient_listing_id', 'e8100000-0000-0000-0000-0000000000e8', 'share_progress', true)));
SELECT set_config('request.jwt.claim.sub', 'a8400000-0000-0000-0000-0000000000e8', true);
SELECT is((SELECT array_agg(id::text ORDER BY id) FROM public.list_case_team_posts('e8500000-0000-0000-0000-0000000000e8')),
          ARRAY['e8b10000-0000-0000-0000-0000000000e8', 'e8b50000-0000-0000-0000-0000000000e8'],
          'a new release for progress only: progress posts come back, attendance stays hidden');

-- Expiry: the release to B lapses (its end date passes).
RESET ROLE;
UPDATE public.case_releases SET signed_on = current_date - 30, expires_on = current_date - 1 WHERE id = 'e8a20000-0000-0000-0000-0000000000e8';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'a8600000-0000-0000-0000-0000000000e8', true);
SELECT is((SELECT get_case_team ->> 'paused' FROM public.get_case_team('e8500000-0000-0000-0000-0000000000e8')), 'true',
          'an expired release pauses B');
SELECT is((SELECT count(*)::int FROM public.list_case_team_posts('e8500000-0000-0000-0000-0000000000e8')), 0, 'B reads nothing');

-- ─── 9. Leaving the workspace, removal, leaving the team ────────────────────
RESET ROLE;
UPDATE public.org_members SET org_id = current_setting('test.org_x')::uuid, role = 'member'
 WHERE user_id = 'a8400000-0000-0000-0000-0000000000e8';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'a8400000-0000-0000-0000-0000000000e8', true);
SELECT throws_ok($$ SELECT public.get_case_team('e8500000-0000-0000-0000-0000000000e8') $$, 'P0002', NULL,
                 'a member who left A loses access at once');
SELECT is((SELECT count(*)::int FROM public.list_case_team_posts('e8500000-0000-0000-0000-0000000000e8')), 0, 'and reads no posts');

SELECT set_config('request.jwt.claim.sub', 'a8600000-0000-0000-0000-0000000000e8', true);
SELECT lives_ok($$ SELECT public.leave_case_team('e8500000-0000-0000-0000-0000000000e8') $$, 'the owner of B leaves the team');
SELECT is((SELECT count(*)::int FROM public.list_shared_cases()), 0, 'B no longer lists the case');

SELECT set_config('request.jwt.claim.sub', 'a8100000-0000-0000-0000-0000000000e8', true);
SELECT lives_ok(format($$ SELECT public.remove_case_team_practice('e8500000-0000-0000-0000-0000000000e8', %L) $$, current_setting('test.org_a')),
                'the home practice removes A');
SELECT set_config('request.jwt.claim.sub', 'a8300000-0000-0000-0000-0000000000e8', true);
SELECT throws_ok($$ SELECT public.get_case_team('e8500000-0000-0000-0000-0000000000e8') $$, 'P0002', NULL, 'A sees nothing after removal');
SELECT set_config('request.jwt.claim.sub', 'a8100000-0000-0000-0000-0000000000e8', true);
SELECT is((SELECT count(*)::int FROM public.list_case_team_posts('e8500000-0000-0000-0000-0000000000e8')), 4,
          'the home practice keeps every post on the record');
SELECT is(public.invite_case_team_practice('e8500000-0000-0000-0000-0000000000e8', current_setting('test.org_a')::uuid),
          'invited', 'a removed practice can be invited again');

-- ─── 10. Older builds and the case going away ───────────────────────────────
SELECT set_config('request.jwt.claim.sub', 'a8700000-0000-0000-0000-0000000000e8', true);
SELECT lives_ok($$ INSERT INTO public.notification_preferences (user_id, push_enabled, new_lead) VALUES ('a8700000-0000-0000-0000-0000000000e8', true, true)
                   ON CONFLICT (user_id) DO NOTHING $$, 'an older build''s preference save still works');
RESET ROLE;
SELECT is((SELECT case_team_post FROM public.notification_preferences WHERE user_id = 'a8700000-0000-0000-0000-0000000000e8'),
          true, 'case team pushes are on by default');
DELETE FROM public.cases WHERE id = 'e8500000-0000-0000-0000-0000000000e8';
SELECT is((SELECT count(*)::int FROM public.case_team_posts WHERE case_id = 'e8500000-0000-0000-0000-0000000000e8')
          + (SELECT count(*)::int FROM public.case_team_practices WHERE case_id = 'e8500000-0000-0000-0000-0000000000e8')
          + (SELECT count(*)::int FROM public.case_teams WHERE case_id = 'e8500000-0000-0000-0000-0000000000e8'),
          0, 'deleting the case takes its team and posts with it');

SELECT * FROM finish();
ROLLBACK;
