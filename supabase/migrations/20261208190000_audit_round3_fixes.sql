-- ReferralFit 1.7: database fixes from the third and fourth audits of the
-- 1.7 build. Every function redefined here is a copy of its newest
-- definition (20261208180000, or 20261024120000 for
-- schedule_placement_check_ins) with only the fix changed.
--
--   B-4 (server) A discharge handoff where the client left care (completed,
--       against advice, administrative) ends the placement's 7, 30 and 90
--       day check-ins: discharge_deliver marks the open ones skipped (every
--       build loads open steps only, so they are simply gone). After a
--       step-down or transfer the client is still in care, so the check-ins
--       stay open and the practice can record the eventual completion
--       (Matt, 2026-12-08). Once a handoff
--       exists, a check-in answer that sends completed = null (the "Still
--       enrolled" answer, from a check-in the device still had) keeps the
--       completed answer, its date and still_enrolled as they were, silently:
--       the rest of the answer (the note, the stars, the check-in time) is
--       saved and the write succeeds on every build.
--   A-1 "Remove this manager" sends no "access ended" notice to an account
--       (or its address) that got a claim decision email in the same removal.
--       The notice's text is unchanged.
--   A-3 A handoff moves a placed case to aftercare even when another
--       placement on the case to the same Directory listing (a twin) has no
--       handoff.
--   A-4 A referral a program sent discharge details for stays admitted:
--       referrals_placement_lock also runs on a change of admitted and
--       refuses admitted -> false or null. discharge_placements keeps a
--       referral with discharge details even if its admit answer or outcome
--       no longer qualifies (the program's 365-day windows still apply).
--   A-5 A referral a program sent discharge details for cannot be deleted
--       (directly, or by deleting its partner, which cascades), except when
--       its whole workspace goes (delete_own_account by the sole owner sets
--       referralfit.workspace_delete for its transaction).
--   A-note remove_case_referral's placement-record refusal carries
--       HINT placement_record, as the trigger's does.
--   D4-1 After a handoff where the client left care, the admit answer
--       "admitted" (record_placement_outcome, on every build) creates no 7,
--       30 or 90 day check-ins: schedule_placement_check_ins returns 0, as
--       for a referral that is not admitted. After a step-down or transfer
--       they are created as before. referral_left_care is the owner-rights
--       check (the scheduler runs as the caller, who cannot read handoffs).
--   D4-2 The twin rule of A-3 covers only a placement to the same listing
--       admitted on or before the discharged one. One admitted strictly
--       later there (a readmission) keeps the case in placed, as a placement
--       at another program admitted on or after it already does.
--   D4-3 After a handoff where the client left care, a write that keeps the
--       completed answer as it is (a stale "Completed" check-in answer, or a
--       direct write of completed_on alone) keeps completed_on as well. The
--       trigger now also runs on a change of completed_on.
--
-- Paths that delete referrals, checked for A-5: remove_case_referral
-- (already refuses these referrals, same words), delete_own_account (sets the
-- flag), sample_delete_rows (sample referrals never have discharge details:
-- the program side ignores sample rows and a row never turns from real to
-- sample), org_merge_linked_partner_copies (moves referrals to the kept
-- partner before it deletes the copy). Deleting a case sets referrals.case_id
-- to null (no referral is deleted); deleting an account sets owner_id to null.
-- No build deletes a referral or a partner directly.
--
-- Old builds (1.5.0, 1.6.0): no table, column, RPC signature or return shape
-- changes. A check-in answer still succeeds. The admit answer "not admitted"
-- on a referral a program already sent discharge details for is refused, as
-- an outcome change already is.
--
-- Transit-safe: ASCII only, no backslashes.

BEGIN;

-- ===========================================================================
-- B-4. A handoff ends the placement's check-ins
-- ===========================================================================

-- Same as 20261208180000, except (B-4) the open 7, 30 and 90 day check-ins
-- on the referral are skipped (as a closed case skips its steps) when the
-- client left care (not after a step-down or transfer), and (A-3, D4-2)
-- another placement on the case to the same Directory listing admitted on
-- or before this one (a twin) does not keep the case in placed. One there
-- admitted strictly later (a readmission) does, as does one at another
-- program admitted on or after this one.
CREATE OR REPLACE FUNCTION public.discharge_deliver(p_case_id uuid, p_referral_id uuid, p_program text, p_type text, p_discharged_on date)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub text := coalesce(current_setting('request.jwt.claim.sub', true), '');
  v_claims text := coalesce(current_setting('request.jwt.claims', true), '');
  c record;
  v_day date;
  v_follow_up uuid;
  v_admit date;
  v_listing uuid;
BEGIN
  SELECT x.owner_id, x.org_id, x.status, x.assigned_to INTO c FROM public.cases x WHERE x.id = p_case_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT public.email_local_now(p.tz_name, p.tz_offset_minutes)::date INTO v_day
    FROM public.email_preferences p WHERE p.user_id = coalesce(c.assigned_to, c.owner_id);
  v_day := coalesce(v_day, current_date) + 1;
  SELECT coalesce(r.admitted_on, r.referred_on), p.global_partner_id INTO v_admit, v_listing
    FROM public.referrals r
    LEFT JOIN public.partners p ON p.id = r.partner_id AND p.org_id = r.org_id
   WHERE r.id = p_referral_id;

  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
  INSERT INTO public.follow_ups (owner_id, org_id, case_id, title, due_on, kind, status, note)
  VALUES (c.owner_id, c.org_id, p_case_id, 'Call the family about the aftercare plan', v_day, 'follow_up', 'open',
          left(p_program, 120) || ' sent the discharge and aftercare plan. It is on the case file.')
  RETURNING id INTO v_follow_up;
  INSERT INTO public.case_events (owner_id, org_id, case_id, kind, body, referral_id, occurred_at)
  VALUES (c.owner_id, c.org_id, p_case_id, 'system',
          'Discharge handoff from ' || left(p_program, 120) || ': ' || public.discharge_type_label(p_type)
            || ', ' || public.case_release_day(p_discharged_on) || '. The aftercare plan is on the case file.',
          p_referral_id, now());
  UPDATE public.follow_ups f
     SET status = 'skipped', completed_at = now(), snoozed_until = NULL
   WHERE f.referral_id = p_referral_id AND f.kind = 'check_in' AND f.status = 'open'
     AND p_type NOT IN ('stepped_down', 'transferred');
  IF c.status = 'placed'
     AND p_type NOT IN ('stepped_down', 'transferred')
     AND NOT EXISTS (
       SELECT 1 FROM public.referrals o
        WHERE o.case_id = p_case_id AND o.org_id = c.org_id AND o.id <> p_referral_id
          AND o.direction = 'outbound' AND NOT o.is_sample
          AND (o.admitted IS TRUE OR (o.admitted IS NULL AND o.outcome = 'Placed'))
          AND NOT EXISTS (SELECT 1 FROM public.discharge_handoffs h WHERE h.referral_id = o.id)
          AND coalesce(o.admitted_on, o.referred_on) >= v_admit
          AND (coalesce(o.admitted_on, o.referred_on) > v_admit
               OR NOT EXISTS (SELECT 1 FROM public.partners op
                               WHERE op.id = o.partner_id AND op.org_id = o.org_id AND op.global_partner_id = v_listing))) THEN
    UPDATE public.cases SET status = 'aftercare' WHERE id = p_case_id;
    INSERT INTO public.case_events (owner_id, org_id, case_id, kind, body, referral_id, occurred_at)
    VALUES (c.owner_id, c.org_id, p_case_id, 'status_change',
            'placed ' || chr(8594) || ' aftercare (discharged from ' || left(p_program, 120) || ')',
            p_referral_id, now() + interval '1 millisecond');
  END IF;
  PERFORM set_config('request.jwt.claim.sub', v_sub, true);
  PERFORM set_config('request.jwt.claims', v_claims, true);
  RETURN v_follow_up;
END
$$;
REVOKE ALL ON FUNCTION public.discharge_deliver(uuid, uuid, text, text, date) FROM PUBLIC, anon, authenticated, service_role;

-- Once a program sent a handoff, a write that clears the completed answer
-- (a "Still enrolled" check-in answer sends completed = null) keeps it, with
-- its date and still_enrolled, as they were. Nothing is refused: the rest of
-- the write is saved. A completed yes or no can still change to the other.
-- (D4-3) After a handoff where the client left care, a write that leaves the
-- completed answer as it is (a stale "Completed" answer, which sends its own
-- date) keeps completed_on too: the discharge date stands. After a
-- step-down or transfer the practice records the completion itself, so the
-- date it entered can still be corrected.
CREATE OR REPLACE FUNCTION public.referrals_keep_discharge_outcome()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.completed IS NOT NULL AND NEW.completed IS NULL
     AND EXISTS (SELECT 1 FROM public.discharge_handoffs h WHERE h.referral_id = OLD.id) THEN
    NEW.completed := OLD.completed;
    NEW.completed_on := OLD.completed_on;
    NEW.still_enrolled := OLD.still_enrolled;
  ELSIF OLD.completed IS NOT NULL AND NEW.completed = OLD.completed
     AND NEW.completed_on IS DISTINCT FROM OLD.completed_on
     AND EXISTS (SELECT 1 FROM public.discharge_handoffs h
                  WHERE h.referral_id = OLD.id AND h.discharge_type NOT IN ('stepped_down', 'transferred')) THEN
    NEW.completed_on := OLD.completed_on;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.referrals_keep_discharge_outcome() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS referrals_keep_discharge_outcome ON public.referrals;
CREATE TRIGGER referrals_keep_discharge_outcome BEFORE UPDATE OF completed, completed_on ON public.referrals
  FOR EACH ROW EXECUTE FUNCTION public.referrals_keep_discharge_outcome();

-- ===========================================================================
-- D4-1. No new check-ins after the client left care
-- ===========================================================================

-- Did a program send a handoff saying the client left care (completed,
-- against advice, administrative: not a step-down or transfer) for this
-- referral of the caller's workspace? schedule_placement_check_ins runs as
-- the caller, who cannot read handoffs.
CREATE OR REPLACE FUNCTION public.referral_left_care(p_referral_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.referrals r
                   JOIN public.discharge_handoffs h ON h.referral_id = r.id
                  WHERE r.id = p_referral_id AND r.org_id = public.current_org_id() AND auth.uid() IS NOT NULL
                    AND h.discharge_type NOT IN ('stepped_down', 'transferred'))
$$;
REVOKE ALL ON FUNCTION public.referral_left_care(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.referral_left_care(uuid) TO authenticated;

-- Same as 20261024120000, except (D4-1) a referral whose client left care
-- (referral_left_care) gets no check-ins: it returns 0, as for a referral
-- that is not admitted. record_placement_outcome (unchanged) returns that
-- number, so every build's admit answer still succeeds.
CREATE OR REPLACE FUNCTION public.schedule_placement_check_ins(p_referral_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid := public.current_org_id();
  v_ref record;
  v_assignee uuid;
  v_label text;
  v_days integer;
  v_due date;
  v_created integer := 0;
  v_inserted integer;
BEGIN
  IF v_user IS NULL OR v_org IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;

  SELECT r.id, r.partner_id, r.case_id, r.owner_id, r.client_label, r.admitted, r.admitted_on,
         c.assigned_to AS case_assignee
    INTO v_ref
    FROM public.referrals r
    LEFT JOIN public.cases c ON c.id = r.case_id
   WHERE r.id = p_referral_id AND r.org_id = v_org;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Referral not found in this workspace' USING ERRCODE = 'P0002';
  END IF;
  IF v_ref.admitted IS NOT TRUE OR v_ref.admitted_on IS NULL THEN
    RETURN 0;
  END IF;
  IF public.referral_left_care(p_referral_id) THEN
    RETURN 0;
  END IF;

  v_assignee := v_ref.case_assignee;
  IF v_assignee IS NULL AND EXISTS (
    SELECT 1 FROM public.org_members m WHERE m.user_id = v_ref.owner_id AND m.org_id = v_org
  ) THEN
    v_assignee := v_ref.owner_id;
  END IF;
  v_label := coalesce(nullif(v_ref.client_label, ''), 'the family');

  FOREACH v_days IN ARRAY ARRAY[7, 30, 90] LOOP
    v_due := v_ref.admitted_on + v_days;
    IF v_due < CURRENT_DATE - 1 THEN
      CONTINUE;
    END IF;
    INSERT INTO public.follow_ups (owner_id, org_id, partner_id, referral_id, case_id, title, due_on, kind, check_in_days, assigned_to)
    VALUES (v_user, v_org, v_ref.partner_id, v_ref.id, v_ref.case_id,
            v_days::text || '-day check-in: ' || v_label, v_due, 'check_in', v_days, v_assignee)
    ON CONFLICT (referral_id, check_in_days) WHERE kind = 'check_in' DO NOTHING;
    GET DIAGNOSTICS v_inserted = ROW_COUNT;
    v_created := v_created + v_inserted;
  END LOOP;

  RETURN v_created;
END
$$;
REVOKE ALL ON FUNCTION public.schedule_placement_check_ins(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.schedule_placement_check_ins(uuid) TO authenticated;

-- ===========================================================================
-- A-4. A referral with discharge details stays admitted
-- ===========================================================================

-- Same as 20261208180000, plus: a referral a program sent discharge details
-- for stays on the program's list, whatever its admit answer or outcome now
-- says (its callers' 365-day windows still apply).
CREATE OR REPLACE FUNCTION public.discharge_placements(p_listing uuid, p_org uuid)
RETURNS TABLE (referral_id uuid, org_id uuid, case_id uuid, partner_id uuid, global_partner_id uuid,
               client_label text, referred_on date, admitted_on date)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT r.id, r.org_id, r.case_id, p.id, p.global_partner_id, public.referral_label_initials(r.client_label), r.referred_on, r.admitted_on
    FROM public.referrals r
    JOIN public.partners p ON p.id = r.partner_id AND p.org_id = r.org_id
    JOIN public.cases c ON c.id = r.case_id AND c.org_id = r.org_id
   WHERE r.direction = 'outbound'
     AND NOT r.is_sample AND NOT p.is_sample AND NOT c.is_sample
     AND p.global_partner_id IS NOT NULL
     AND (r.admitted IS TRUE OR (r.admitted IS NULL AND r.outcome = 'Placed')
          OR EXISTS (SELECT 1 FROM public.discharge_handoffs h WHERE h.referral_id = r.id)
          OR EXISTS (SELECT 1 FROM public.discharge_plans pl WHERE pl.referral_id = r.id))
     AND (p_listing IS NULL OR p.global_partner_id = p_listing)
     AND (p_org IS NULL OR r.org_id = p_org)
$$;
REVOKE ALL ON FUNCTION public.discharge_placements(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Same as 20261208180000, plus (A-4): on a referral with discharge details
-- from a program, admitted cannot change to no (false) or unknown (null).
-- The trigger now also runs on a change of admitted.
CREATE OR REPLACE FUNCTION public.referrals_placement_lock()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.admitted IS DISTINCT FROM OLD.admitted AND NEW.admitted IS NOT TRUE
     AND (EXISTS (SELECT 1 FROM public.discharge_handoffs h WHERE h.referral_id = OLD.id)
          OR EXISTS (SELECT 1 FROM public.discharge_plans pl WHERE pl.referral_id = OLD.id)) THEN
    RAISE EXCEPTION 'A program sent discharge details for this referral, so it stays recorded as admitted.'
      USING ERRCODE = '22023', HINT = 'discharge';
  END IF;
  IF NEW.direction IS NOT DISTINCT FROM OLD.direction
     AND (NEW.outcome IS NOT DISTINCT FROM OLD.outcome OR NEW.outcome = 'Placed') THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM public.discharge_handoffs h WHERE h.referral_id = OLD.id)
     OR EXISTS (SELECT 1 FROM public.discharge_plans pl WHERE pl.referral_id = OLD.id) THEN
    RAISE EXCEPTION 'A program sent discharge details for this referral, so its direction and outcome stay as they are.'
      USING ERRCODE = '22023', HINT = 'discharge';
  END IF;
  IF OLD.direction = 'inbound' AND NEW.direction = 'outbound' THEN
    RAISE EXCEPTION 'Referred by cannot be changed to Referred to. Remove the link and add the partner again as Referred to.'
      USING ERRCODE = '22023', HINT = 'direction';
  END IF;
  IF OLD.match_profile_id IS NOT NULL OR OLD.packet_sent_at IS NOT NULL OR OLD.admitted IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.follow_ups f WHERE f.referral_id = OLD.id)
     OR EXISTS (SELECT 1 FROM public.match_profiles m WHERE m.referral_id = OLD.id) THEN
    RAISE EXCEPTION 'This referral is part of the placement record (a packet, an assignment or an admit check), so its direction and outcome stay as they are.'
      USING ERRCODE = '22023', HINT = 'placement_record';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.referrals_placement_lock() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS referrals_placement_lock ON public.referrals;
CREATE TRIGGER referrals_placement_lock BEFORE UPDATE OF direction, outcome, admitted ON public.referrals
  FOR EACH ROW EXECUTE FUNCTION public.referrals_placement_lock();

-- ===========================================================================
-- A-5. A referral with discharge details is not deleted
-- ===========================================================================

-- Refuses deleting a referral a program sent discharge details for (a
-- handoff or a planned date), however it is deleted: directly, or by
-- deleting its partner (the foreign key cascades). Not while the whole
-- workspace goes: delete_own_account sets referralfit.workspace_delete for
-- its transaction.
CREATE OR REPLACE FUNCTION public.referrals_keep_discharge_on_delete()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF coalesce(current_setting('referralfit.workspace_delete', true), '') = 'on' THEN
    RETURN OLD;
  END IF;
  IF EXISTS (SELECT 1 FROM public.discharge_handoffs h WHERE h.referral_id = OLD.id)
     OR EXISTS (SELECT 1 FROM public.discharge_plans pl WHERE pl.referral_id = OLD.id) THEN
    RAISE EXCEPTION 'A program sent discharge details for this referral, so it stays on the case.'
      USING ERRCODE = '22023', HINT = 'discharge';
  END IF;
  RETURN OLD;
END
$$;
REVOKE ALL ON FUNCTION public.referrals_keep_discharge_on_delete() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS referrals_keep_discharge_on_delete ON public.referrals;
CREATE TRIGGER referrals_keep_discharge_on_delete BEFORE DELETE ON public.referrals
  FOR EACH ROW EXECUTE FUNCTION public.referrals_keep_discharge_on_delete();

-- Same as 20261208180000, plus: the sole owner's workspace deletion sets
-- referralfit.workspace_delete, so its referrals with discharge details go
-- with it.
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
    PERFORM set_config('referralfit.workspace_delete', 'on', true);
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
  ELSIF v_org IS NOT NULL AND v_role = 'admin' THEN
    -- An admin read every open invite code: they stop working.
    PERFORM public.org_expire_open_invites(v_org);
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

-- ===========================================================================
-- A-note. remove_case_referral: the placement-record refusal's HINT
-- ===========================================================================

-- Same as 20261208180000, except the placement-record refusal carries
-- HINT placement_record (the words do not change).
CREATE OR REPLACE FUNCTION public.remove_case_referral(p_referral_id uuid, p_case_id uuid, p_event_id uuid)
RETURNS text
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid := public.current_org_id();
  v_ref record;
  v_restore boolean := false;
  v_rows integer;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Sign in first' USING ERRCODE = '42501';
  END IF;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Workspace membership required' USING ERRCODE = '42501';
  END IF;
  IF p_referral_id IS NULL OR p_case_id IS NULL OR p_event_id IS NULL THEN
    RAISE EXCEPTION 'The referral, the case and an id are required.' USING ERRCODE = '22023';
  END IF;

  SELECT r.id, r.direction, r.match_profile_id, r.packet_sent_at, r.admitted, r.outcome,
         p.global_partner_id,
         left(coalesce(nullif(btrim(p.organization), ''), btrim(p.name), ''), 200) AS partner_name
    INTO v_ref
    FROM public.referrals r
    LEFT JOIN public.partners p ON p.id = r.partner_id AND p.org_id = r.org_id
   WHERE r.id = p_referral_id AND r.org_id = v_org AND r.case_id = p_case_id
   FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;

  IF public.referral_has_discharge(p_referral_id) THEN
    RAISE EXCEPTION 'A program sent discharge details for this referral, so it stays on the case.'
      USING ERRCODE = '22023', HINT = 'discharge';
  END IF;
  IF v_ref.match_profile_id IS NOT NULL OR v_ref.packet_sent_at IS NOT NULL OR v_ref.admitted IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.follow_ups f WHERE f.referral_id = p_referral_id)
     OR EXISTS (SELECT 1 FROM public.match_profiles m WHERE m.referral_id = p_referral_id) THEN
    RAISE EXCEPTION 'This referral is part of the placement record (a packet, an assignment or an admit check), so it stays on the case.'
      USING ERRCODE = '22023', HINT = 'placement_record';
  END IF;
  IF v_ref.direction = 'outbound' AND v_ref.outcome = 'Placed' AND v_ref.global_partner_id IS NOT NULL THEN
    RAISE EXCEPTION 'The program sees this placement in ReferralFit, so it stays on the case. Change its outcome first if it was not a placement.'
      USING ERRCODE = '22023', HINT = 'placed';
  END IF;

  IF v_ref.direction = 'inbound'
     AND EXISTS (SELECT 1 FROM public.case_events e
                  WHERE e.referral_id = p_referral_id AND e.case_id = p_case_id AND e.kind = 'referral'
                    AND e.body LIKE '%(lead source set to Professional referral)')
     AND NOT EXISTS (SELECT 1 FROM public.referrals o
                      WHERE o.case_id = p_case_id AND o.org_id = v_org AND o.direction = 'inbound' AND o.id <> p_referral_id) THEN
    UPDATE public.cases c
       SET lead_source = 'Unspecified',
           lead_source_detail = CASE WHEN c.lead_source_detail = v_ref.partner_name THEN '' ELSE c.lead_source_detail END
     WHERE c.id = p_case_id AND c.org_id = v_org AND c.lead_source = 'Professional referral';
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_restore := v_rows > 0;
  END IF;

  INSERT INTO public.case_events (id, owner_id, case_id, kind, body, occurred_at)
  VALUES (
    p_event_id, v_user, p_case_id, 'referral',
    'Removed: ' || CASE WHEN v_ref.direction = 'inbound' THEN 'Referred by ' ELSE 'Referred to ' END || v_ref.partner_name
      || CASE WHEN v_restore THEN ' (lead source set back to Unspecified)' ELSE '' END,
    now()
  )
  ON CONFLICT (id) DO NOTHING;
  DELETE FROM public.referrals WHERE id = p_referral_id AND org_id = v_org;
  RETURN 'removed';
END
$$;
REVOKE ALL ON FUNCTION public.remove_case_referral(uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_case_referral(uuid, uuid, uuid) TO authenticated;

-- ===========================================================================
-- A-1. One email per removed account: the claim decision wins
-- ===========================================================================

-- Same as 20261208180000, except an account that got a claim decision email
-- in this removal (its approved claim declined) gets no staff_removed
-- notice, nor does any other removed account at the same address. Everyone
-- else gets the notice as before (Matt's approved text, unchanged).
CREATE OR REPLACE FUNCTION public.remove_program_manager(p_global_id uuid, p_words text)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin uuid := auth.uid();
  v_words text := coalesce(nullif(left(btrim(coalesce(p_words, '')), 500), ''),
    'ReferralFit removed this account from the listing while it checks who manages it. Reply to this email if that is wrong.');
  v_user uuid;
  v_request uuid;
  v_count integer := 0;
  v_removed uuid[] := ARRAY[]::uuid[];
  v_decided uuid[] := ARRAY[]::uuid[];
  v_listing text;
BEGIN
  IF v_admin IS NULL OR NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'Only platform admins can remove a listing''s manager' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.global_partners g WHERE g.id = p_global_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Directory listing not found' USING ERRCODE = 'P0002';
  END IF;
  FOR v_user IN DELETE FROM public.center_members m WHERE m.global_partner_id = p_global_id RETURNING m.user_id LOOP
    v_count := v_count + 1;
    v_removed := v_removed || v_user;
    FOR v_request IN UPDATE public.program_claim_requests r
                        SET status = 'declined', decided_by = v_admin, decided_at = now(), decision_note = v_words
                      WHERE r.user_id = v_user AND r.global_partner_id = p_global_id AND r.status = 'approved'
                     RETURNING r.id LOOP
      PERFORM public.email_enqueue(v_user, 'claim_decision', jsonb_build_object('claim_request_id', v_request));
      v_decided := v_decided || v_user;
    END LOOP;
  END LOOP;
  IF v_count = 0 THEN
    RAISE EXCEPTION 'No program account manages this listing' USING ERRCODE = '22023';
  END IF;
  -- One notice to each removed account, one per address (Matt, 2026-12-08).
  -- Queued here, so a refused removal sends nothing. Not to an account or
  -- address that just got the claim decision email (A-1).
  v_listing := public.listing_display_name(p_global_id);
  FOR v_user IN SELECT DISTINCT ON (lower(btrim(u.email))) u.id
                  FROM auth.users u
                 WHERE u.id = ANY (v_removed) AND coalesce(btrim(u.email), '') <> ''
                   AND NOT (u.id = ANY (v_decided))
                   AND NOT EXISTS (SELECT 1 FROM auth.users d
                                    WHERE d.id = ANY (v_decided) AND lower(btrim(d.email)) = lower(btrim(u.email)))
                 ORDER BY lower(btrim(u.email)), u.id LOOP
    PERFORM public.email_enqueue(v_user, 'staff_removed',
      jsonb_build_object('global_partner_id', p_global_id, 'listing_name', v_listing));
  END LOOP;
  INSERT INTO public.program_listing_controls (global_partner_id, auto_claims_off_at, auto_claims_off_by)
  VALUES (p_global_id, now(), v_admin)
  ON CONFLICT (global_partner_id) DO UPDATE
    SET auto_claims_off_at = excluded.auto_claims_off_at, auto_claims_off_by = excluded.auto_claims_off_by;
  RETURN v_count;
END
$$;
REVOKE ALL ON FUNCTION public.remove_program_manager(uuid, text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.remove_program_manager(uuid, text) TO authenticated;

COMMIT;
