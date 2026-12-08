-- ReferralFit 1.7: fixes from the first audit of the 1.7 build (2026-12-08).
-- Functions last defined in a released migration are redefined here, each a
-- copy of its newest definition with only the fix changed. Functions that
-- exist only in the unreleased 1.7 migrations were fixed in those files.
--
--   A1  revoke_org_invite (new): the owner or an admin cancels an open
--       invite. remove_org_member: removing an admin expires every open
--       invite of the workspace (set_org_member_role does the same when an
--       admin is made Staff, in 20261208100000).
--   A2  prepare_account_deletion makes the same refusals as
--       delete_own_account (the only Director of a program with staff), so
--       the app never removes files for a deletion the server then refuses.
--   S1  Both lock the caller's own membership row before the owner check
--       (account_deletion_check), as transfer_org_ownership does.
--   A5  The words for an owner with members: transfer ownership in Team
--       settings, or remove them (deletion, joining another practice).
--   P1  list_program_claim_activity: still_managed is true while anyone
--       manages the listing, not only the account that claimed it.
--   D1  program_referral_rows: entered_treatment for a scoped release that
--       allows the destination; program_referral_stats adds the count each
--       rate is out of (reached_of, consult_of, treatment_of), after the
--       existing columns. Only the program portal calls it.
--   D7  A listing whose last staff member leaves can no longer answer in the
--       portal: its open, unanswered placement requests become requests
--       asked by hand (channel manual), so the practice can send an answer
--       link or log the answer. Existing stranded requests are moved now.
--   D10 update_vob_status: an answer changed to another answer keeps its
--       first answered_at; an answer set back to waiting reopens the chase
--       follow-up it closed.
--
-- Nothing an older build (1.5.0, 1.6.0) reads or writes changes shape.
-- Transit-safe: ASCII only, no backslashes.

BEGIN;

-- ===========================================================================
-- A1. Invites
-- ===========================================================================

-- Cancel one open invite of the caller's workspace (owner or admin). The
-- invite is kept, expired now, so it reads as no longer open everywhere.
CREATE OR REPLACE FUNCTION public.revoke_org_invite(p_invite_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid;
  v_invite public.org_invites%ROWTYPE;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  SELECT org_id INTO v_org FROM public.org_members WHERE user_id = v_user AND role IN ('owner', 'admin');
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Only the owner or an admin can cancel invites' USING ERRCODE = '42501';
  END IF;
  -- Locked: accept_org_invite locks the same row, so a cancel and a join
  -- never cross.
  SELECT * INTO v_invite FROM public.org_invites WHERE id = p_invite_id AND org_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invite not found in your workspace' USING ERRCODE = 'P0002';
  END IF;
  IF v_invite.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'This invite was already used' USING ERRCODE = '22023';
  END IF;
  UPDATE public.org_invites SET expires_at = least(expires_at, now()) WHERE id = p_invite_id;
END
$$;
REVOKE ALL ON FUNCTION public.revoke_org_invite(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_org_invite(uuid) TO authenticated;

-- Same as 20261208100000, plus: removing an admin expires the open invites.
CREATE OR REPLACE FUNCTION public.remove_org_member(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid;
  v_target_role text;
  v_new_org uuid;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  SELECT org_id INTO v_org FROM public.org_members WHERE user_id = v_user AND role IN ('owner', 'admin');
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Only the owner or an admin can remove members' USING ERRCODE = '42501';
  END IF;
  IF p_user_id = v_user THEN
    RAISE EXCEPTION 'You cannot remove yourself' USING ERRCODE = '22023';
  END IF;

  SELECT role INTO v_target_role FROM public.org_members
   WHERE user_id = p_user_id AND org_id = v_org
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Member not found in your workspace' USING ERRCODE = 'P0002';
  END IF;
  IF v_target_role = 'owner' THEN
    RAISE EXCEPTION 'The owner cannot be removed' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.orgs (name, created_by) VALUES ('My Practice', p_user_id)
  RETURNING id INTO v_new_org;
  UPDATE public.org_members SET org_id = v_new_org, role = 'owner'
   WHERE user_id = p_user_id;
  -- A removed admin saw every open invite code: they stop working, so the
  -- code cannot bring them back.
  IF v_target_role = 'admin' THEN
    PERFORM public.org_expire_open_invites(v_org);
  END IF;
END
$$;
REVOKE ALL ON FUNCTION public.remove_org_member(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_org_member(uuid) TO authenticated;

-- ===========================================================================
-- A2, S1, A5. Deleting an account, joining another practice
-- ===========================================================================

-- The refusals both account-deletion RPCs make, in one place. The caller's
-- own membership row is locked first: a transfer of ownership to this
-- account (transfer_org_ownership locks the same row) and its deletion run
-- one after the other, so a workspace is never left without an owner.
--   * The only Director of a program with other staff cannot leave them.
--   * An owner with other members makes one of them the owner first, or
--     removes them.
-- Returns the caller's workspace and role (NULLs with no workspace).
CREATE OR REPLACE FUNCTION public.account_deletion_check(p_user uuid, OUT o_org uuid, OUT o_role text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_others integer := 0;
  v_staff integer := 0;
BEGIN
  SELECT m.org_id, m.role INTO o_org, o_role
    FROM public.org_members m
   WHERE m.user_id = p_user
   FOR UPDATE;

  SELECT count(*) INTO v_staff
    FROM public.center_members me
    JOIN public.center_members m ON m.global_partner_id = me.global_partner_id AND m.user_id <> p_user
   WHERE me.user_id = p_user AND me.role = 'director'
     AND NOT EXISTS (SELECT 1 FROM public.center_members d
                      WHERE d.global_partner_id = me.global_partner_id AND d.user_id <> p_user AND d.role = 'director');
  IF v_staff > 0 THEN
    RAISE EXCEPTION
      'You are the only Director of your program, which has % other staff member(s) in ReferralFit. Make one of them a Director, or remove them, on the Staff page of the program portal, then delete your account.',
      v_staff
      USING ERRCODE = '22023';
  END IF;

  IF o_org IS NOT NULL AND o_role = 'owner' THEN
    SELECT count(*) INTO v_others
      FROM public.org_members m
     WHERE m.org_id = o_org AND m.user_id <> p_user;
    IF v_others > 0 THEN
      RAISE EXCEPTION
      'Your workspace still has % other member(s). Make one of them the owner (Transfer ownership, in Team settings) or remove them (each keeps their own workspace), then delete your account.',
        v_others
        USING ERRCODE = '22023';
    END IF;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION public.account_deletion_check(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Same as 20261024120000, with the refusals of delete_own_account
-- (account_deletion_check).
CREATE OR REPLACE FUNCTION public.prepare_account_deletion()
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid;
  v_role text;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = v_user) THEN
    RAISE EXCEPTION 'This account no longer exists' USING ERRCODE = 'P0002';
  END IF;

  -- The same refusals delete_own_account makes, before the app removes
  -- any file: the only Director of a program with staff, an owner with
  -- other members.
  SELECT c.o_org, c.o_role INTO v_org, v_role FROM public.account_deletion_check(v_user) c;
  IF v_org IS NULL OR v_role <> 'owner' THEN
    RETURN;
  END IF;

  PERFORM 1 FROM public.orgs WHERE id = v_org FOR NO KEY UPDATE;
  DELETE FROM public.org_invites WHERE org_id = v_org AND accepted_at IS NULL;
END
$$;
REVOKE ALL ON FUNCTION public.prepare_account_deletion() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.prepare_account_deletion() TO authenticated;

-- Same as 20261208110000, with its refusals in account_deletion_check.
CREATE OR REPLACE FUNCTION public.delete_own_account()
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid;
  v_role text;
  v_prev_pub text := coalesce(current_setting('referralfit.seed_publish', true), '');
  v_prev_beds text := coalesce(current_setting('referralfit.beds_rpc', true), '');
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = v_user) THEN
    RAISE EXCEPTION 'This account no longer exists' USING ERRCODE = 'P0002';
  END IF;

  -- Refusals (the only Director of a program with staff, an owner with
  -- other members), with the caller's membership row locked.
  SELECT c.o_org, c.o_role INTO v_org, v_role FROM public.account_deletion_check(v_user) c;

  IF v_org IS NOT NULL AND v_role = 'owner' THEN
    -- Sole owner: the workspace goes with the account. Delete the data tables
    -- whose org_id foreign key has no ON DELETE action, children first. The
    -- remaining tables cascade from orgs.
    DELETE FROM public.follow_ups         WHERE org_id = v_org;
    DELETE FROM public.case_events        WHERE org_id = v_org;
    DELETE FROM public.case_integrations  WHERE org_id = v_org;
    DELETE FROM public.case_documents     WHERE org_id = v_org;
    DELETE FROM public.case_stage_history WHERE org_id = v_org;
    DELETE FROM public.case_contacts      WHERE org_id = v_org;
    DELETE FROM public.referrals          WHERE org_id = v_org;
    DELETE FROM public.match_profiles     WHERE org_id = v_org;
    DELETE FROM public.cases              WHERE org_id = v_org;
    DELETE FROM public.touches            WHERE org_id = v_org;
    DELETE FROM public.partners           WHERE org_id = v_org;

    -- Directory listings this practice claimed stay public but become
    -- unclaimed. The FK is ON DELETE SET NULL as well; this is explicit so the
    -- rule is visible here.
    UPDATE public.global_partners
       SET owner_org_id = NULL
     WHERE owner_org_id = v_org;

    -- Cascades: org_members, org_invites, org_entitlements,
    -- org_revenuecat_grants, user_favorites, center_claim_requests.
    DELETE FROM public.orgs WHERE id = v_org;
  END IF;

  -- Member of a shared workspace: membership is removed by the auth.users
  -- cascade below; their contributions stay with the practice.
  DELETE FROM public.center_members WHERE user_id = v_user;

  -- Listings keep their status, verification and bed counts.
  PERFORM set_config('referralfit.beds_rpc', 'on', true);
  PERFORM set_config('referralfit.seed_publish', 'on', true);
  UPDATE public.global_partners
     SET created_by = nullif(created_by, v_user),
         reviewed_by = nullif(reviewed_by, v_user),
         beds_updated_by = nullif(beds_updated_by, v_user)
   WHERE v_user IN (created_by, reviewed_by, beds_updated_by);
  PERFORM set_config('referralfit.seed_publish', v_prev_pub, true);
  PERFORM set_config('referralfit.beds_rpc', v_prev_beds, true);

  -- auth schema rows (identities, sessions, refresh tokens, mfa factors)
  -- cascade from auth.users in Supabase.
  DELETE FROM auth.users WHERE id = v_user;
END
$$;
REVOKE ALL ON FUNCTION public.delete_own_account() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_own_account() TO authenticated;

-- Same as 20261024120000, with words that say how (transfer ownership or
-- remove the members), and an invite that expires now is expired.
CREATE OR REPLACE FUNCTION public.accept_org_invite(p_code text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_invite public.org_invites%ROWTYPE;
  v_old_org uuid;
  v_old_role text;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;

  SELECT * INTO v_invite FROM public.org_invites
   WHERE code = lower(btrim(coalesce(p_code, '')))
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invite code not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_invite.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invite code was already used' USING ERRCODE = '22023';
  END IF;
  -- An invite cancelled or expired by revoke_org_invite expires at that
  -- moment: from then on it is expired.
  IF v_invite.expires_at <= now() THEN
    RAISE EXCEPTION 'Invite code has expired' USING ERRCODE = '22023';
  END IF;

  -- Locked: two accepts for one user run one after the other.
  SELECT org_id, role INTO v_old_org, v_old_role FROM public.org_members WHERE user_id = v_user FOR UPDATE;
  IF v_old_org IS NULL THEN
    RAISE EXCEPTION 'Workspace membership required' USING ERRCODE = '42501';
  END IF;
  IF v_old_org = v_invite.org_id THEN
    RAISE EXCEPTION 'You already belong to this workspace' USING ERRCODE = '22023';
  END IF;
  IF v_old_role = 'owner' AND EXISTS (
    SELECT 1 FROM public.org_members WHERE org_id = v_old_org AND user_id <> v_user
  ) THEN
    RAISE EXCEPTION 'Your workspace has other members. Make one of them the owner (Transfer ownership, in Team settings) or remove them, then join another practice.' USING ERRCODE = '22023';
  END IF;

  SET CONSTRAINTS ALL DEFERRED;

  IF v_old_role = 'owner' THEN
    PERFORM public.org_merge_linked_partner_copies(v_old_org, v_invite.org_id);
    PERFORM public.org_move_workspace_rows(v_old_org, v_invite.org_id);
    PERFORM public.org_move_directory_state(v_old_org, v_invite.org_id, v_user);
  END IF;

  UPDATE public.org_members SET org_id = v_invite.org_id, role = 'member' WHERE user_id = v_user;
  UPDATE public.push_tokens SET org_id = v_invite.org_id, updated_at = now() WHERE user_id = v_user;

  UPDATE public.org_invites
     SET accepted_by = v_user, accepted_at = now()
   WHERE id = v_invite.id;

  DELETE FROM public.orgs o
   WHERE o.id = v_old_org
     AND v_old_role = 'owner'
     AND NOT EXISTS (SELECT 1 FROM public.org_members m WHERE m.org_id = o.id);
END
$$;
REVOKE ALL ON FUNCTION public.accept_org_invite(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_org_invite(text) TO authenticated;

-- ===========================================================================
-- P1. Claims approved without staff: is the listing still managed?
-- ===========================================================================

-- Same as 20261128130000, except still_managed: anyone on the listing's
-- staff (the account that claimed it may have left, leaving people it
-- brought in), so "Remove this manager" stays available.
CREATE OR REPLACE FUNCTION public.list_program_claim_activity()
RETURNS TABLE (
  kind text, global_partner_id uuid, listing_name text, city text, state text, website text, listing_phone text,
  happened_at timestamptz, verified_by text, proved_domain text, account_email text, still_managed boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'Only platform admins can review claims' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT 'auto_approved'::text, g.id, public.listing_display_name(g.id), g.city, g.state, g.website, g.phone,
         r.decided_at, r.verified_by, split_part(r.verified_email, '@', 2), u.email::text,
         EXISTS (SELECT 1 FROM public.center_members m WHERE m.global_partner_id = g.id)
    FROM public.program_claim_requests r
    JOIN public.global_partners g ON g.id = r.global_partner_id
    JOIN auth.users u ON u.id = r.user_id
   WHERE r.status = 'approved' AND r.decided_by IS NULL AND r.verified_by <> '' AND r.decided_at > now() - interval '90 days'
  UNION ALL
  SELECT 'auto_off'::text, g.id, public.listing_display_name(g.id), g.city, g.state, g.website, g.phone,
         c.auto_claims_off_at, ''::text, ''::text, ''::text, public.global_listing_is_claimed(g.id)
    FROM public.program_listing_controls c
    JOIN public.global_partners g ON g.id = c.global_partner_id
   WHERE c.auto_claims_off_at IS NOT NULL
   ORDER BY 8 DESC;
END
$$;
REVOKE ALL ON FUNCTION public.list_program_claim_activity() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.list_program_claim_activity() TO authenticated;

-- ===========================================================================
-- D1. A program's referral counts
-- ===========================================================================

-- Same as 20261203100000, except entered_treatment for a scoped release:
-- known (whether a destination was logged, as the milestone reads) when the
-- release allows the destination, instead of always null.
CREATE OR REPLACE FUNCTION public.program_referral_rows(p_from uuid)
RETURNS TABLE (
  id uuid, to_global_partner_id uuid, to_org_id uuid, to_display text, family_label text, created_at timestamptz,
  shared boolean, milestone text, reached_at timestamptz, minutes_to_reach integer,
  consult boolean, intervention boolean, entered_treatment boolean, placed_with text
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT pr.id, pr.to_global_partner_id, pr.to_org_id, pr.to_display, pr.family_label, pr.created_at,
         s.shared,
         CASE WHEN NOT pr.share_progress OR (pr.scoped_consent AND NOT s.shared) THEN 'not_shared'
              WHEN pr.scoped_consent THEN CASE
                WHEN pr.destination_ok AND m.placed_with IS NOT NULL THEN 'entered_treatment'
                WHEN pr.contact_ok AND c.first_reached_at IS NOT NULL THEN 'family_reached'
                WHEN pr.contact_ok OR pr.destination_ok THEN 'received' ELSE 'not_shared' END
              WHEN m.closed IS NULL THEN 'closed'
              WHEN m.entered_treatment THEN 'entered_treatment'
              WHEN m.lost THEN 'not_proceeding'
              WHEN m.intervention THEN 'intervention'
              WHEN m.consult THEN 'consult'
              WHEN m.closed THEN 'closed'
              WHEN m.reached_at IS NOT NULL THEN 'family_reached'
              ELSE 'received' END,
         CASE WHEN s.shared AND pr.contact_ok THEN timing.reached END,
         CASE WHEN s.shared AND pr.contact_ok AND timing.reached IS NOT NULL
              THEN greatest(0, round(extract(epoch FROM (timing.reached - pr.created_at)) / 60))::integer END,
         CASE WHEN s.shared AND NOT pr.scoped_consent THEN m.consult END,
         CASE WHEN s.shared AND NOT pr.scoped_consent THEN m.intervention END,
         CASE WHEN s.shared AND NOT pr.scoped_consent THEN m.entered_treatment
              WHEN s.shared AND pr.destination_ok THEN m.placed_with IS NOT NULL END,
         CASE WHEN s.shared AND pr.destination_ok AND m.entered_treatment THEN m.placed_with END
    FROM public.program_referrals pr
    LEFT JOIN LATERAL public.program_referral_milestones(pr.case_id) m ON true
    LEFT JOIN public.cases c ON c.id=pr.case_id
    CROSS JOIN LATERAL (SELECT CASE WHEN pr.scoped_consent THEN c.first_reached_at ELSE m.reached_at END AS reached) timing
    CROSS JOIN LATERAL (SELECT (pr.contact_ok OR pr.destination_ok) AND pr.share_progress AND (NOT pr.scoped_consent OR pr.release_until >= (now() AT TIME ZONE 'Pacific/Honolulu')::date) AND m.closed IS NOT NULL AS shared) s
   WHERE pr.from_global_partner_id = p_from
$$;


-- Same as 20261208110000, plus what each rate is out of: reached_of (shared
-- referrals whose release allows contact), consult_of and treatment_of
-- (shared referrals where that step is known). A scoped release shares only
-- what it names, so its referrals do not count against the steps it hides.
-- The new columns come after the old ones (the return type changes, so the
-- function is dropped and made again in this transaction).
DROP FUNCTION public.program_referral_stats();
CREATE OR REPLACE FUNCTION public.program_referral_stats()
RETURNS TABLE(to_global_partner_id uuid, to_display text, sent integer, shared integer, reached_within_24h integer, median_minutes_to_reach integer, consult_or_intervention integer, entered_treatment integer, last_referred_at timestamp with time zone,
              reached_of integer, consult_of integer, treatment_of integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_from uuid := (SELECT m.global_partner_id
                    FROM public.center_members m
                    JOIN public.global_partners g ON g.id = m.global_partner_id
                   WHERE m.user_id = auth.uid() AND g.status = 'active'
                     AND public.center_role_can(m.role, 'counts'));
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  IF v_from IS NULL THEN
    RAISE EXCEPTION 'Only a program account with a live listing can see its referrals' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT (array_agg(r.to_global_partner_id ORDER BY r.created_at DESC))[1],
         (array_agg(r.to_display ORDER BY r.created_at DESC))[1],
         count(*)::integer,
         (count(*) FILTER (WHERE r.shared))::integer,
         (count(*) FILTER (WHERE r.shared AND r.minutes_to_reach IS NOT NULL AND r.minutes_to_reach <= 1440))::integer,
         (percentile_cont(0.5) WITHIN GROUP (ORDER BY r.minutes_to_reach)
            FILTER (WHERE r.shared AND r.minutes_to_reach IS NOT NULL))::integer,
         (count(*) FILTER (WHERE r.shared AND (r.consult OR r.intervention)))::integer,
         (count(*) FILTER (WHERE r.shared AND r.entered_treatment))::integer,
         max(r.created_at),
         (count(*) FILTER (WHERE r.shared AND pr.contact_ok))::integer,
         (count(*) FILTER (WHERE r.shared AND r.consult IS NOT NULL))::integer,
         (count(*) FILTER (WHERE r.shared AND r.entered_treatment IS NOT NULL))::integer
    FROM public.program_referral_rows(v_from) r
    JOIN public.program_referrals pr ON pr.id = r.id
   GROUP BY r.to_org_id
   ORDER BY max(r.created_at) DESC;
END
$$;
REVOKE ALL ON FUNCTION public.program_referral_stats() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.program_referral_stats() TO authenticated;

-- ===========================================================================
-- D7. Placement requests to a listing nobody answers for in the portal
-- ===========================================================================

-- Open, unanswered requests to a listing that cannot answer in the portal
-- (no staff left, archived or merged) become requests asked by hand: the
-- app then offers to send the summary with an answer link, or to log the
-- answer. Internal.
CREATE OR REPLACE FUNCTION public.placement_requests_to_manual(p_global_id uuid)
RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.placement_request_recipients x
     SET channel = 'manual'
    FROM public.placement_requests q
   WHERE q.id = x.request_id
     AND q.status = 'open'
     AND x.channel = 'portal'
     AND x.responded_at IS NULL
     AND x.global_partner_id = p_global_id
     AND NOT public.placement_listing_answers_in_portal(p_global_id)
$$;
REVOKE ALL ON FUNCTION public.placement_requests_to_manual(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The last staff member leaving (removed, left, account deleted, the claim
-- undone) strands the listing's waiting requests: move them.
CREATE OR REPLACE FUNCTION public.center_members_placement_channel()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.placement_requests_to_manual(OLD.global_partner_id);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION public.center_members_placement_channel() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS center_members_placement_channel ON public.center_members;
CREATE TRIGGER center_members_placement_channel AFTER DELETE ON public.center_members
  FOR EACH ROW EXECUTE FUNCTION public.center_members_placement_channel();

-- Requests already stranded.
DO $$
DECLARE
  v_listing uuid;
BEGIN
  FOR v_listing IN
    SELECT DISTINCT x.global_partner_id
      FROM public.placement_request_recipients x
      JOIN public.placement_requests q ON q.id = x.request_id
     WHERE q.status = 'open' AND x.channel = 'portal' AND x.responded_at IS NULL AND x.global_partner_id IS NOT NULL
  LOOP
    PERFORM public.placement_requests_to_manual(v_listing);
  END LOOP;
END $$;

-- ===========================================================================
-- D10. Insurance verification answers
-- ===========================================================================

-- Same as 20261104120000, except: answered_at is stamped when the request
-- is first answered (from waiting), not again when one answer changes to
-- another, so the turnaround stays true; and an answer set back to waiting
-- reopens the chase follow-up the answer closed.
CREATE OR REPLACE FUNCTION public.update_vob_status(p_id uuid, p_patch jsonb, p_event_id uuid)
RETURNS TABLE (status text, answered_at timestamptz, answered_by text, note text, quoted_out_of_pocket integer, event_body text, occurred_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid := auth.uid();
  v_org uuid := public.current_org_id();
  v_old public.vob_requests;
  v_new public.vob_requests;
  v_status text;
  v_body text := '';
  v_now timestamptz := now();
BEGIN
  IF v_user IS NULL OR v_org IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  SELECT * INTO v_old FROM public.vob_requests r WHERE r.id = p_id AND r.org_id = v_org;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VOB request not found in this workspace' USING ERRCODE = 'P0002';
  END IF;
  v_status := coalesce(nullif(p_patch ->> 'status', ''), v_old.status);
  IF v_status NOT IN ('requested', 'pending', 'in_network', 'out_of_network', 'not_accepted') THEN
    RAISE EXCEPTION 'Unknown VOB status' USING ERRCODE = '22023';
  END IF;
  PERFORM public.vob_requests_apply_costs(p_id, v_org, p_patch);

  UPDATE public.vob_requests r
     SET status = v_status,
         answered_at = CASE WHEN v_status IN ('requested', 'pending') THEN NULL
                            WHEN r.answered_at IS NULL THEN v_now
                            ELSE r.answered_at END,
         answered_by = CASE WHEN p_patch ? 'answered_by' THEN left(btrim(coalesce(p_patch ->> 'answered_by', '')), 120) ELSE r.answered_by END,
         note = CASE WHEN p_patch ? 'note' THEN left(coalesce(p_patch ->> 'note', ''), 2000) ELSE r.note END,
         quoted_out_of_pocket = CASE WHEN p_patch ? 'quoted_out_of_pocket' THEN nullif(p_patch ->> 'quoted_out_of_pocket', '')::integer ELSE r.quoted_out_of_pocket END
   WHERE r.id = p_id AND r.org_id = v_org
  RETURNING * INTO v_new;

  IF v_new.status <> v_old.status THEN
    v_body := 'VOB ' || public.vob_status_label(v_new.status) || ': ' || v_new.program_name
      || CASE WHEN v_new.quoted_out_of_pocket IS NOT NULL AND v_new.status IN ('in_network', 'out_of_network')
              THEN ', about $' || v_new.quoted_out_of_pocket::text || ' out of pocket' ELSE '' END
      || CASE WHEN v_new.precert_required AND v_new.status IN ('in_network', 'out_of_network')
              THEN ', pre-authorization required' ELSE '' END
      || CASE WHEN v_new.answered_by <> '' AND v_new.answered_at IS NOT NULL THEN ' (per ' || v_new.answered_by || ')' ELSE '' END;
    INSERT INTO public.case_events (id, owner_id, org_id, case_id, kind, body, occurred_at)
    VALUES (coalesce(p_event_id, gen_random_uuid()), v_user, v_org, v_new.case_id, 'system', v_body, v_now)
    ON CONFLICT (id) DO NOTHING;
    IF v_new.answered_at IS NOT NULL THEN
      UPDATE public.follow_ups f SET status = 'done', completed_at = v_now
       WHERE f.org_id = v_org AND f.status = 'open'
         AND (f.id = v_new.follow_up_id
              OR (f.case_id = v_new.case_id AND f.kind = 'waiting_on'
                  AND lower(btrim(f.waiting_on)) = lower(btrim(v_new.program_name))));
    ELSIF v_old.answered_at IS NOT NULL AND v_new.follow_up_id IS NOT NULL THEN
      -- Back to waiting: the chase follow-up the answer closed is open again.
      UPDATE public.follow_ups f SET status = 'open', completed_at = NULL
       WHERE f.id = v_new.follow_up_id AND f.org_id = v_org AND f.status = 'done';
    END IF;
  END IF;

  RETURN QUERY SELECT v_new.status, v_new.answered_at, v_new.answered_by, v_new.note, v_new.quoted_out_of_pocket, v_body, v_now;
END
$$;
REVOKE ALL ON FUNCTION public.update_vob_status(uuid, jsonb, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_vob_status(uuid, jsonb, uuid) TO authenticated;

COMMIT;
