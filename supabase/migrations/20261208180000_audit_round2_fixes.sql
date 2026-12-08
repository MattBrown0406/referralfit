-- ReferralFit 1.7: fixes from the second audit of the 1.7 build, and Matt's
-- decisions of 2026-12-08. Every function redefined here is a copy of its
-- newest definition with only the fix changed (the newest file is named
-- above each one).
--
--   R1, D-2, R5  A referral that is part of the placement record stays as it
--       is. remove_case_referral also refuses a referral a program sent
--       discharge details for (a handoff or a planned date), and an outbound
--       Placed referral to a partner linked to a Directory listing (the
--       program can see it). A new trigger on referrals refuses a change of
--       direction or outcome (other than to Placed, the admit answer) on a
--       referral with discharge details or in the placement record (the same
--       rules remove_case_referral uses), and any change from inbound to
--       outbound. list_case_discharges and acknowledge_discharge_handoff read
--       by the referral's workspace and case, not through the placement
--       anchor, so a handoff stays readable whatever happens to the referral.
--   R4  Removing a Referred by link sets the lead source back to Unspecified
--       when that link set it (its timeline entry says so), the case still
--       says Professional referral, and no other Referred by link is left.
--   D-1 The program never sees the practice's label for a client: the
--       placement read returns initials made on the server (the app's
--       matchLabelFromCaseTitle: up to three words before the first dash,
--       comma or bracket, "M.F."). The two writers of a program's inbound
--       referral store initials instead of the case title.
--   D-3 A handoff moves a placed case to aftercare only when the client left
--       care (completed, against advice, administrative), and not while
--       another placement on the case, admitted on or after this one, has no
--       handoff yet.
--   D-4 discharge_caller_placement uses the program list's 365-day window.
--       placement_discharge_outcomes is for the service role only.
--   D-5 placement_outcome_report: "still in care, waiting on the program"
--       needs a referral on a case and a listing with a Director or
--       Admissions account (someone who can send the discharge). New column
--       program_sends_discharges, at the end.
--   G-1 prepare_account_deletion clears the open invites before the checks.
--   G-5 An admin who joins another practice or deletes their account
--       expires the old workspace's open invites.
--   G-6 Open portal placement requests to a listing that is archived or
--       merged become requests asked by hand, like a listing whose staff left.
--   T-1 org_merge_linked_partner_copies moves releases to the kept partner;
--       save_case_release accepts an edit that keeps a Directory recipient
--       whose listing is no longer live.
--   T-2 (privacy default, for Matt) A team practice reads the home
--       practice's posts and its own, never another team practice's; pushes
--       follow.
--   T-4 The expiry of an expired release cannot be changed.
--   R7  The sample match searches away from home, so it ranks two programs.
--   Matt 2026-12-08:
--     * admins edit the directory profile, practice name, intake link and
--       lead response target (owner or admin);
--     * Marketing confirms bed counts (capability beds) and gets the bed
--       reminder email;
--     * discharge types in his words (discharge_type_label);
--     * a discharge handoff fills in the practice's own outcome on the
--       referral (completed, still_enrolled), never over a final answer.
--
-- Old builds (1.5.0, 1.6.0): no table, column or return shape they read
-- changes. They never change a referral's direction, and change its outcome
-- only to Placed (the admit answer), which stays allowed.
--
-- Transit-safe: ASCII only, no backslashes.

BEGIN;

-- ===========================================================================
-- D-1. Initials for the program
-- ===========================================================================

-- The app's matchLabelFromCaseTitle: what comes before the first dash,
-- comma, colon, semicolon, bracket or slash (else the whole text), its
-- words of letters, small words left out, the first letter of up to three,
-- each followed by a period. "Marlow family - Quinn, 27" is "M.F.". Empty
-- when there is no letter.
CREATE OR REPLACE FUNCTION public.referral_label_initials(p_label text)
RETURNS text
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog
AS $$
DECLARE
  v_text text := coalesce(p_label, '');
  v_lead text;
  v_part text;
  v_word text;
  v_out text;
  v_count integer;
BEGIN
  v_lead := (regexp_split_to_array(v_text,
    '[[:space:]][' || chr(8212) || chr(8211) || '-][[:space:]]|[' || chr(8212) || chr(8211) || ',:;(/]'))[1];
  FOREACH v_part IN ARRAY ARRAY[coalesce(v_lead, ''), v_text] LOOP
    v_out := '';
    v_count := 0;
    FOR v_word IN
      SELECT t.w FROM regexp_split_to_table(v_part, '[^A-Za-z' || chr(192) || '-' || chr(591) || ']+') WITH ORDINALITY AS t(w, n)
       ORDER BY t.n
    LOOP
      CONTINUE WHEN v_word = '' OR lower(v_word) = ANY (ARRAY['the', 'a', 'an', 'and', 'of', 'for', 're', 'mr', 'mrs', 'ms', 'dr']);
      v_out := v_out || upper(left(v_word, 1)) || '.';
      v_count := v_count + 1;
      EXIT WHEN v_count = 3;
    END LOOP;
    IF v_out <> '' THEN RETURN v_out; END IF;
  END LOOP;
  RETURN '';
END
$$;
REVOKE ALL ON FUNCTION public.referral_label_initials(text) FROM PUBLIC, anon, authenticated, service_role;

-- Same as 20261208140000, except the client label is initials made here.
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
     AND (r.admitted IS TRUE OR (r.admitted IS NULL AND r.outcome = 'Placed'))
     AND (p_listing IS NULL OR p.global_partner_id = p_listing)
     AND (p_org IS NULL OR r.org_id = p_org)
$$;
REVOKE ALL ON FUNCTION public.discharge_placements(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Same as 20261108180000, except the client label is the case title's
-- initials, never the title.
CREATE OR REPLACE FUNCTION public.program_referrals_log_inbound()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub text := coalesce(current_setting('request.jwt.claim.sub', true), '');
  v_claims text := coalesce(current_setting('request.jwt.claims', true), '');
  v_partner uuid;
  v_case record;
  v_day date;
BEGIN
  IF NEW.case_id IS NULL THEN RETURN NULL; END IF;
  v_partner := public.program_referral_network_partner(NEW.to_org_id, NEW.from_global_partner_id);
  IF v_partner IS NULL THEN RETURN NULL; END IF;
  SELECT c.owner_id, c.title INTO v_case FROM public.cases c WHERE c.id = NEW.case_id AND c.org_id = NEW.to_org_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT public.email_local_now(p.tz_name, p.tz_offset_minutes)::date INTO v_day
    FROM public.email_preferences p WHERE p.user_id = v_case.owner_id;
  -- The referral itself never fails because of its history entry: anything
  -- going wrong here is a warning, and the practice can log it from the case.
  BEGIN
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '', true);
    INSERT INTO public.referrals (owner_id, org_id, partner_id, direction, referred_on, client_label, outcome, note, case_id)
    VALUES (v_case.owner_id, NEW.to_org_id, v_partner, 'inbound',
            coalesce(v_day, public.email_local_now(NULL, NULL)::date), left(public.referral_label_initials(v_case.title), 120),
            'Pending', 'Referred through ReferralFit.', NEW.case_id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'program referral % not logged in the referral history (%)', NEW.id, SQLSTATE;
  END;
  PERFORM set_config('request.jwt.claim.sub', v_sub, true);
  PERFORM set_config('request.jwt.claims', v_claims, true);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION public.program_referrals_log_inbound() FROM PUBLIC, anon, authenticated;

-- Same as 20261108180000, except the client label is the case title's
-- initials, never the title.
CREATE OR REPLACE FUNCTION public.log_program_referral(p_referral_id uuid, p_referred_on date)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid := public.current_org_id();
  v_row record;
  v_partner uuid;
  v_referral uuid;
  v_added boolean := false;
  v_day date;
  v_tz text;
  v_minutes integer;
BEGIN
  IF v_user IS NULL OR v_org IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  SELECT pr.id, pr.from_global_partner_id, pr.created_at, c.id AS case_id, c.title INTO v_row
    FROM public.program_referrals pr
    JOIN public.cases c ON c.id = pr.case_id
   WHERE pr.id = p_referral_id AND c.org_id = v_org
   FOR UPDATE OF pr;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Referral not found' USING ERRCODE = 'P0002';
  END IF;
  v_partner := public.program_referral_network_partner(v_org, v_row.from_global_partner_id);
  IF v_partner IS NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.global_partners g WHERE g.id = v_row.from_global_partner_id AND g.status = 'active') THEN
      RAISE EXCEPTION 'This program is no longer listed in the Directory. Add it to your network by hand.' USING ERRCODE = 'P0002';
    END IF;
    v_partner := public.import_global_partner(v_row.from_global_partner_id, gen_random_uuid());
    v_added := true;
  END IF;
  SELECT r.id INTO v_referral FROM public.referrals r
   WHERE r.org_id = v_org AND r.case_id = v_row.case_id AND r.partner_id = v_partner AND r.direction = 'inbound'
   ORDER BY r.created_at LIMIT 1;
  IF v_referral IS NULL THEN
    -- The referral's date where the member is (their email time zone, as
    -- email_local_now reads it), unless the device's date for it is within a
    -- day of that.
    SELECT p.tz_name, p.tz_offset_minutes INTO v_tz, v_minutes FROM public.email_preferences p WHERE p.user_id = v_user;
    IF v_tz ~ '^[A-Za-z]+(/[A-Za-z0-9_+-]+){0,2}$' THEN
      BEGIN
        v_day := (v_row.created_at AT TIME ZONE v_tz)::date;
      EXCEPTION WHEN OTHERS THEN
        v_day := NULL;
      END;
    END IF;
    v_day := coalesce(v_day, ((v_row.created_at AT TIME ZONE 'UTC') + make_interval(mins => coalesce(v_minutes, -420)))::date);
    IF p_referred_on BETWEEN v_day - 1 AND v_day + 1 THEN v_day := p_referred_on; END IF;
    INSERT INTO public.referrals (owner_id, org_id, partner_id, direction, referred_on, client_label, outcome, note, case_id)
    VALUES (v_user, v_org, v_partner, 'inbound', v_day, left(public.referral_label_initials(v_row.title), 120), 'Pending',
            'Referred through ReferralFit.', v_row.case_id)
    RETURNING id INTO v_referral;
  END IF;
  RETURN jsonb_build_object('partner_id', v_partner, 'referral_id', v_referral, 'added_partner', v_added);
END
$$;
REVOKE ALL ON FUNCTION public.log_program_referral(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_program_referral(uuid, date) TO authenticated;

-- ===========================================================================
-- R1, D-2, R5. A referral in the placement record stays as it is
-- ===========================================================================

-- Did a program send discharge details (a handoff or a planned discharge
-- date) for this referral of the caller's workspace? remove_case_referral
-- runs as the caller, who cannot read those tables.
CREATE OR REPLACE FUNCTION public.referral_has_discharge(p_referral_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.referrals r
                  WHERE r.id = p_referral_id AND r.org_id = public.current_org_id() AND auth.uid() IS NOT NULL
                    AND (EXISTS (SELECT 1 FROM public.discharge_handoffs h WHERE h.referral_id = r.id)
                         OR EXISTS (SELECT 1 FROM public.discharge_plans pl WHERE pl.referral_id = r.id)))
$$;
REVOKE ALL ON FUNCTION public.referral_has_discharge(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.referral_has_discharge(uuid) TO authenticated;

-- Every update path (the app writes referrals directly, the offline queue
-- replays them, record_placement_outcome) goes through this. Refused:
--   * any change of direction or outcome on a referral with discharge
--     details from a program;
--   * inbound to outbound (no build offers it any more; a program's own
--     referral to the practice must never turn into a placement it sees);
--   * a change of direction or outcome on a referral in the placement record
--     (a packet, an assignment, an admit answer, a follow-up or check-in on
--     it), the rule remove_case_referral uses.
-- An outcome set to Placed is always let through: that is the admit answer
-- (record_placement_outcome), on every build.
CREATE OR REPLACE FUNCTION public.referrals_placement_lock()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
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
CREATE TRIGGER referrals_placement_lock BEFORE UPDATE OF direction, outcome ON public.referrals
  FOR EACH ROW EXECUTE FUNCTION public.referrals_placement_lock();

-- Same as 20261208150000, plus: refused also for a referral a program sent
-- discharge details for, and for an outbound Placed referral to a partner
-- linked to a Directory listing (the program sees it as its client).
-- Removing a Referred by link that set the case's lead source sets it back
-- to Unspecified (R4), when the case still says Professional referral and
-- no other Referred by link is left on the case; the detail is cleared when
-- it is still the partner's name. The timeline entry says so.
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
      USING ERRCODE = '22023';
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

-- Same as 20261208140000, except it reads the referrals of the caller's
-- workspace on this case directly (not through the placement anchor), so a
-- handoff or planned date stays readable whatever later happens to the
-- referral or its partner.
CREATE OR REPLACE FUNCTION public.list_case_discharges(p_case_id uuid)
RETURNS TABLE (referral_id uuid, global_partner_id uuid, program_name text, planned_discharge_on date,
               planned_set_at timestamptz, handoff jsonb, received_by uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT r.id, coalesce(p.global_partner_id, h.global_partner_id, pl.global_partner_id),
         public.discharge_program_name(coalesce(h.global_partner_id, pl.global_partner_id, p.global_partner_id)),
         pl.planned_on, pl.set_at, CASE WHEN h.id IS NULL THEN NULL ELSE public.discharge_handoff_json(h.id) END,
         h.received_by
    FROM public.referrals r
    LEFT JOIN public.partners p ON p.id = r.partner_id AND p.org_id = r.org_id
    LEFT JOIN public.discharge_plans pl ON pl.referral_id = r.id
    LEFT JOIN public.discharge_handoffs h ON h.referral_id = r.id
   WHERE auth.uid() IS NOT NULL
     AND r.org_id = public.current_org_id()
     AND r.case_id = p_case_id
     AND (pl.referral_id IS NOT NULL OR h.id IS NOT NULL)
   ORDER BY h.sent_at DESC NULLS FIRST, pl.planned_on, r.id
$$;
REVOKE ALL ON FUNCTION public.list_case_discharges(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_case_discharges(uuid) TO authenticated;

-- Same as 20261208140000, except the handoff is found through its referral's
-- workspace, not the placement anchor.
CREATE OR REPLACE FUNCTION public.acknowledge_discharge_handoff(p_handoff_id uuid)
RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  h record;
  v_at timestamptz := now();
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000'; END IF;
  SELECT x.id, x.received_at INTO h
    FROM public.discharge_handoffs x
    JOIN public.referrals r ON r.id = x.referral_id
   WHERE x.id = p_handoff_id
     AND r.org_id = public.current_org_id()
   FOR UPDATE OF x;
  IF NOT FOUND THEN RAISE EXCEPTION 'Discharge handoff not found' USING ERRCODE = 'P0002'; END IF;
  IF h.received_at IS NOT NULL THEN RETURN h.received_at; END IF;
  UPDATE public.discharge_handoffs SET received_at = v_at, received_by = auth.uid() WHERE id = h.id;
  RETURN v_at;
END
$$;
REVOKE ALL ON FUNCTION public.acknowledge_discharge_handoff(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acknowledge_discharge_handoff(uuid) TO authenticated;

-- ===========================================================================
-- D-3, D-4, Matt: discharge types, the case's status, the outcome
-- ===========================================================================

-- Same as 20261208140000, in Matt's words. The stored values do not change.
CREATE OR REPLACE FUNCTION public.discharge_type_label(p_type text)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE p_type
    WHEN 'completed' THEN 'successful completion'
    WHEN 'stepped_down' THEN 'stepped down to another level of care'
    WHEN 'transferred' THEN 'transferred'
    WHEN 'ama' THEN 'left against medical advice (AMA)'
    WHEN 'administrative' THEN 'administrative discharge'
    ELSE coalesce(p_type, '') END
$$;
REVOKE ALL ON FUNCTION public.discharge_type_label(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.discharge_type_label(text) TO authenticated, service_role;

-- Same as 20261208140000, except a placed case moves to aftercare only when
-- the client left care (completed, against advice, administrative: not a
-- step-down or transfer, where care goes on), and not while another
-- placement on the case admitted on or after this one has no handoff yet.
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
BEGIN
  SELECT x.owner_id, x.org_id, x.status, x.assigned_to INTO c FROM public.cases x WHERE x.id = p_case_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT public.email_local_now(p.tz_name, p.tz_offset_minutes)::date INTO v_day
    FROM public.email_preferences p WHERE p.user_id = coalesce(c.assigned_to, c.owner_id);
  v_day := coalesce(v_day, current_date) + 1;
  SELECT coalesce(r.admitted_on, r.referred_on) INTO v_admit FROM public.referrals r WHERE r.id = p_referral_id;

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
  IF c.status = 'placed'
     AND p_type NOT IN ('stepped_down', 'transferred')
     AND NOT EXISTS (
       SELECT 1 FROM public.referrals o
        WHERE o.case_id = p_case_id AND o.org_id = c.org_id AND o.id <> p_referral_id
          AND o.direction = 'outbound' AND NOT o.is_sample
          AND (o.admitted IS TRUE OR (o.admitted IS NULL AND o.outcome = 'Placed'))
          AND NOT EXISTS (SELECT 1 FROM public.discharge_handoffs h WHERE h.referral_id = o.id)
          AND coalesce(o.admitted_on, o.referred_on) >= v_admit) THEN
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

-- The practice's own outcome on the referral, from the discharge (Matt,
-- 2026-12-08), in the columns a placement check-in writes (20261001160000):
--   completed                 completed = true, completed_on = the discharge
--                             date, still_enrolled = false
--   ama, administrative       completed = false (left before completing),
--                             still_enrolled = false
--   stepped_down, transferred still_enrolled = true (care goes on)
-- Only while the practice has no final answer (completed is null): a
-- completed yes or no it entered is never changed. outcome and direction
-- are never touched. The handoff's timeline entry already names the type.
CREATE OR REPLACE FUNCTION public.discharge_fill_outcome(p_referral_id uuid, p_type text, p_discharged_on date)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.referrals r
     SET completed = CASE WHEN p_type = 'completed' THEN true
                          WHEN p_type IN ('ama', 'administrative') THEN false
                          ELSE r.completed END,
         completed_on = CASE WHEN p_type = 'completed' THEN p_discharged_on ELSE r.completed_on END,
         still_enrolled = CASE WHEN p_type IN ('stepped_down', 'transferred') THEN true ELSE false END
   WHERE r.id = p_referral_id
     AND r.completed IS NULL;
END
$$;
REVOKE ALL ON FUNCTION public.discharge_fill_outcome(uuid, text, date) FROM PUBLIC, anon, authenticated, service_role;

-- Same as 20261208140000, plus the 365-day window of the program's list
-- (list_program_placements): a client still in care admitted in the last
-- year, or a handoff sent in the last year.
CREATE OR REPLACE FUNCTION public.discharge_caller_placement(p_referral_id uuid)
RETURNS TABLE (referral_id uuid, org_id uuid, case_id uuid, global_partner_id uuid, referred_on date, admitted_on date)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_listing uuid := public.discharge_caller_listing();
BEGIN
  PERFORM 1 FROM public.referrals r WHERE r.id = p_referral_id FOR UPDATE;
  RETURN QUERY
  SELECT d.referral_id, d.org_id, d.case_id, d.global_partner_id, d.referred_on, d.admitted_on
    FROM public.discharge_placements(v_listing, NULL) d
    LEFT JOIN public.discharge_handoffs h ON h.referral_id = d.referral_id
   WHERE d.referral_id = p_referral_id
     AND ((h.id IS NULL AND coalesce(d.admitted_on, d.referred_on) >= current_date - 365)
          OR (h.id IS NOT NULL AND h.sent_at >= now() - interval '365 days'));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This client is not on your list. The practice may have changed its record.' USING ERRCODE = 'P0002';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION public.discharge_caller_placement(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Same as 20261208140000, plus the practice's outcome filled in from the
-- discharge (discharge_fill_outcome), in the same transaction.
CREATE OR REPLACE FUNCTION public.send_discharge_handoff(p_referral_id uuid, p_handoff jsonb)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  d record;
  v_id uuid;
  v_existing record;
  v_type text;
  v_on date;
  v_plan text;
  v_level text;
  v_provider text;
  v_next uuid;
  v_appointments jsonb;
  v_family text;
  v_contact text;
  v_phone text;
  v_program text;
  v_follow_up uuid;
BEGIN
  SELECT * INTO d FROM public.discharge_caller_placement(p_referral_id);
  IF p_handoff IS NULL OR jsonb_typeof(p_handoff) <> 'object' THEN
    RAISE EXCEPTION 'Discharge details are required' USING ERRCODE = '22023';
  END IF;
  BEGIN
    v_id := coalesce(nullif(p_handoff ->> 'id', '')::uuid, gen_random_uuid());
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Discharge details are not valid' USING ERRCODE = '22023';
  END;

  SELECT h.id, h.referral_id INTO v_existing FROM public.discharge_handoffs h
   WHERE h.referral_id = d.referral_id OR h.id = v_id LIMIT 1;
  IF FOUND THEN
    IF v_existing.id = v_id AND v_existing.referral_id = d.referral_id THEN RETURN v_id; END IF;
    RAISE EXCEPTION 'A discharge handoff was already sent for this client. Add a note to correct or add to it.'
      USING ERRCODE = '22023';
  END IF;

  IF coalesce((p_handoff ->> 'release_attested')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Confirm the client signed a release that lets you share this with the referring practice.'
      USING ERRCODE = '22023';
  END IF;
  BEGIN
    v_on := nullif(p_handoff ->> 'discharged_on', '')::date;
  EXCEPTION WHEN OTHERS THEN
    v_on := NULL;
  END;
  IF v_on IS NULL THEN RAISE EXCEPTION 'Enter the discharge date' USING ERRCODE = '22023'; END IF;
  -- One day of slack: the program's local day can be ahead of the server's.
  IF v_on > current_date + 1 THEN
    RAISE EXCEPTION 'The discharge date cannot be in the future. Set a planned discharge date instead.' USING ERRCODE = '22023';
  END IF;
  IF v_on < current_date - 366 THEN
    RAISE EXCEPTION 'The discharge date is more than a year ago' USING ERRCODE = '22023';
  END IF;
  v_type := p_handoff ->> 'discharge_type';
  IF v_type IS NULL OR v_type NOT IN ('completed', 'stepped_down', 'transferred', 'ama', 'administrative') THEN
    RAISE EXCEPTION 'Choose the type of discharge' USING ERRCODE = '22023';
  END IF;
  v_plan := btrim(coalesce(p_handoff ->> 'aftercare_plan', ''));
  IF v_plan = '' THEN RAISE EXCEPTION 'Enter the aftercare plan' USING ERRCODE = '22023'; END IF;
  IF length(v_plan) > 4000 THEN RAISE EXCEPTION 'Keep the aftercare plan under 4,000 characters' USING ERRCODE = '22023'; END IF;
  v_level := btrim(coalesce(p_handoff ->> 'next_level_of_care', ''));
  v_provider := btrim(coalesce(p_handoff ->> 'next_provider', ''));
  IF length(v_level) > 120 OR length(v_provider) > 200 THEN
    RAISE EXCEPTION 'Keep the next level of care and where it is short' USING ERRCODE = '22023';
  END IF;
  BEGIN
    v_next := nullif(p_handoff ->> 'next_listing_id', '')::uuid;
  EXCEPTION WHEN OTHERS THEN
    v_next := NULL;
  END;
  IF v_next IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.global_partners g WHERE g.id = v_next AND g.status = 'active') THEN
    RAISE EXCEPTION 'That Directory listing is not available' USING ERRCODE = '22023';
  END IF;
  v_appointments := public.discharge_appointments(p_handoff -> 'appointments');
  v_family := btrim(coalesce(p_handoff ->> 'family_recommendations', ''));
  IF length(v_family) > 4000 THEN
    RAISE EXCEPTION 'Keep the recommendations for the family under 4,000 characters' USING ERRCODE = '22023';
  END IF;
  v_contact := btrim(coalesce(p_handoff ->> 'contact_name', ''));
  v_phone := btrim(coalesce(p_handoff ->> 'contact_phone', ''));
  IF v_contact = '' OR length(v_contact) > 120 THEN
    RAISE EXCEPTION 'Enter who the practice can call with questions' USING ERRCODE = '22023';
  END IF;
  IF length(regexp_replace(v_phone, '[^0-9]', '', 'g')) < 7 OR length(v_phone) > 40 THEN
    RAISE EXCEPTION 'Enter a phone number for questions' USING ERRCODE = '22023';
  END IF;

  v_program := public.discharge_program_name(d.global_partner_id);
  v_follow_up := public.discharge_deliver(d.case_id, d.referral_id, v_program, v_type, v_on);

  INSERT INTO public.discharge_handoffs (
    id, referral_id, global_partner_id, discharged_on, discharge_type, next_level_of_care, next_provider,
    next_listing_id, aftercare_plan, appointments, family_recommendations, contact_name, contact_phone,
    release_attested_at, release_attested_by, sent_at, follow_up_id
  ) VALUES (
    v_id, d.referral_id, d.global_partner_id, v_on, v_type, v_level, v_provider,
    v_next, v_plan, v_appointments, v_family, v_contact, v_phone,
    now(), v_user, now(), v_follow_up
  );
  PERFORM public.discharge_fill_outcome(d.referral_id, v_type, v_on);

  PERFORM public.discharge_notify_practice(d.case_id, v_id);
  RETURN v_id;
END
$$;
REVOKE ALL ON FUNCTION public.send_discharge_handoff(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_discharge_handoff(uuid, jsonb) TO authenticated;

-- Nothing in the app or the portal calls it; it read every placement ever
-- made with a listing. The server only.
REVOKE ALL ON FUNCTION public.placement_discharge_outcomes() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.placement_discharge_outcomes() TO service_role;

-- ===========================================================================
-- D-5. Outcome reports: "still in care" only when the program can send
-- ===========================================================================

-- Same as 20261208170000, except rule 3 ("still in care, waiting on the
-- program") also needs the referral on a case (a handoff is only possible
-- for one) and a Director or Admissions account on the listing (someone
-- who can send it). New last column program_sends_discharges: the partner's
-- listing has such an account now. The return type changes, so the
-- function is dropped and made again in this transaction.
DROP FUNCTION IF EXISTS public.placement_outcome_report(date, uuid);
CREATE FUNCTION public.placement_outcome_report(p_since date DEFAULT NULL, p_partner_id uuid DEFAULT NULL)
RETURNS TABLE (partner_id uuid, partner_name text, global_partner_id uuid, practice_name text,
               sent integer, admitted integer, still_in_care integer, completed integer,
               stepped_down integer, left_early integer, unknown_outcome integer,
               program_reported integer, last_referred_on date, program_sends_discharges boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  WITH me AS (
    SELECT public.current_org_id() AS org_id
     WHERE auth.uid() IS NOT NULL
  ),
  refs AS (
    SELECT r.id AS referral_id, r.org_id, p.id AS partner_id,
           coalesce(nullif(btrim(p.organization), ''), nullif(btrim(p.name), ''), 'Program') AS partner_name,
           p.global_partner_id, r.referred_on, r.case_id,
           (r.admitted IS TRUE OR (r.admitted IS NULL AND r.outcome = 'Placed')) AS is_admitted,
           coalesce(r.admitted_on, r.referred_on) AS admit_day,
           r.completed AS done, r.still_enrolled AS enrolled, r.last_check_in_at AS checked_at,
           (p.global_partner_id IS NOT NULL
            AND EXISTS (SELECT 1 FROM public.center_members cm
                         WHERE cm.global_partner_id = p.global_partner_id
                           AND public.center_role_can(cm.role, 'clients'))) AS sends
      FROM me
      JOIN public.referrals r ON r.org_id = me.org_id
      JOIN public.partners p ON p.id = r.partner_id AND p.org_id = r.org_id
      LEFT JOIN public.cases c ON c.id = r.case_id AND c.org_id = r.org_id
     WHERE r.direction = 'outbound'
       AND NOT r.is_sample AND NOT p.is_sample AND NOT coalesce(c.is_sample, false)
       AND (p_since IS NULL OR r.referred_on >= p_since)
       AND (p_partner_id IS NULL OR r.partner_id = p_partner_id)
  ),
  classed AS (
    SELECT f.*, h.discharge_type IS NOT NULL AND f.is_admitted AS reported,
           CASE
             WHEN NOT f.is_admitted THEN 'not_admitted'
             WHEN h.discharge_type = 'completed' THEN 'completed'
             WHEN h.discharge_type IN ('stepped_down', 'transferred') THEN 'stepped_down'
             WHEN h.discharge_type IN ('ama', 'administrative') THEN 'left_early'
             WHEN f.done IS TRUE THEN 'completed'
             WHEN f.done IS FALSE THEN 'left_early'
             WHEN f.enrolled IS TRUE AND f.checked_at >= now() - interval '120 days' THEN 'still_in_care'
             WHEN f.sends AND f.case_id IS NOT NULL AND f.admit_day >= DATE '2026-12-08'
                  AND f.admit_day >= current_date - 120 THEN 'still_in_care'
             ELSE 'unknown'
           END AS bucket
      FROM refs f
      LEFT JOIN public.discharge_handoffs h ON h.referral_id = f.referral_id
  )
  SELECT x.partner_id, x.partner_name, x.global_partner_id, public.placement_practice_name(x.org_id),
         count(*)::int,
         count(*) FILTER (WHERE x.is_admitted)::int,
         count(*) FILTER (WHERE x.bucket = 'still_in_care')::int,
         count(*) FILTER (WHERE x.bucket = 'completed')::int,
         count(*) FILTER (WHERE x.bucket = 'stepped_down')::int,
         count(*) FILTER (WHERE x.bucket = 'left_early')::int,
         count(*) FILTER (WHERE x.bucket = 'unknown')::int,
         count(*) FILTER (WHERE x.reported)::int,
         max(x.referred_on),
         bool_or(x.sends)
    FROM classed x
   GROUP BY x.partner_id, x.partner_name, x.global_partner_id, x.org_id
   ORDER BY count(*) DESC, x.partner_name, x.partner_id
$$;
REVOKE ALL ON FUNCTION public.placement_outcome_report(date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.placement_outcome_report(date, uuid) TO authenticated;

-- ===========================================================================
-- G-1, G-5. Account deletion and joining another practice
-- ===========================================================================

-- Same as 20261208160000, except the open invites are cleared (with the
-- workspace locked) before the refusals are checked, so a join that slips
-- in first is seen by the check, and one that comes later finds no invite.
-- A refusal rolls the clearing back.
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

  -- The caller's membership row is locked first (account_deletion_check
  -- locks it too), then the workspace, then its open invites go.
  SELECT m.org_id, m.role INTO v_org, v_role FROM public.org_members m WHERE m.user_id = v_user FOR UPDATE;
  IF v_org IS NOT NULL AND v_role = 'owner' THEN
    PERFORM 1 FROM public.orgs WHERE id = v_org FOR NO KEY UPDATE;
    DELETE FROM public.org_invites WHERE org_id = v_org AND accepted_at IS NULL;
  END IF;

  -- The same refusals delete_own_account makes, before the app removes
  -- any file: the only Director of a program with staff, an owner with
  -- other members.
  PERFORM public.account_deletion_check(v_user);
END
$$;
REVOKE ALL ON FUNCTION public.prepare_account_deletion() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.prepare_account_deletion() TO authenticated;

-- Same as 20261208160000, plus: an admin's account going expires the
-- workspace's open invites (the admin saw every code).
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

-- Same as 20261208160000, plus: an admin leaving for another practice
-- expires the old workspace's open invites (the admin saw every code).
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

  -- An admin read every open invite code of the practice they leave.
  IF v_old_role = 'admin' THEN
    PERFORM public.org_expire_open_invites(v_old_org);
  END IF;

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
-- G-6. Placement requests to a listing archived or merged
-- ===========================================================================

-- A listing archived or merged into another can no longer answer in the
-- portal: its open, unanswered portal requests become requests asked by
-- hand (placement_requests_to_manual, 20261208160000), as when its last
-- staff member leaves.
CREATE OR REPLACE FUNCTION public.global_partners_placement_channel()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.placement_requests_to_manual(NEW.id);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION public.global_partners_placement_channel() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS global_partners_placement_channel ON public.global_partners;
CREATE TRIGGER global_partners_placement_channel AFTER UPDATE OF status, merged_into ON public.global_partners
  FOR EACH ROW
  WHEN ((NEW.status = 'archived' AND OLD.status IS DISTINCT FROM 'archived')
        OR (NEW.merged_into IS NOT NULL AND OLD.merged_into IS NULL))
  EXECUTE FUNCTION public.global_partners_placement_channel();

-- ===========================================================================
-- T-1, T-4. Releases
-- ===========================================================================

-- Same as 20261208120000, plus: a merge of a joining practice's partner
-- copy into the kept partner (org_merge_linked_partner_copies, with
-- referralfit.partner_merge on) may repoint recipient_partner_id on a
-- revoked release, so the record keeps naming the same program.
CREATE OR REPLACE FUNCTION public.case_releases_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_links constant text[] := ARRAY['signer_contact_id', 'recipient_partner_id', 'recipient_listing_id',
    'recipient_org_id', 'document_id', 'reminder_follow_up_id', 'revoked_by', 'created_by', 'updated_by'];
  v_old jsonb := to_jsonb(OLD);
  v_new jsonb := to_jsonb(NEW);
  v_key text;
BEGIN
  IF NEW.case_id IS DISTINCT FROM OLD.case_id THEN
    RAISE EXCEPTION 'A release stays on its case' USING ERRCODE = '42501';
  END IF;
  IF OLD.revoked_at IS NULL THEN
    RETURN NEW;
  END IF;
  FOR v_key IN SELECT jsonb_object_keys(v_new) LOOP
    CONTINUE WHEN v_key = 'org_id';
    CONTINUE WHEN v_old -> v_key IS NOT DISTINCT FROM v_new -> v_key;
    CONTINUE WHEN v_key = ANY (v_links) AND v_new -> v_key = 'null'::jsonb;
    CONTINUE WHEN v_key = 'recipient_partner_id' AND coalesce(current_setting('referralfit.partner_merge', true), '') = 'on';
    RAISE EXCEPTION 'A revoked release cannot be changed. Add a new release instead.'
      USING ERRCODE = '42501', HINT = 'revoked';
  END LOOP;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.case_releases_guard() FROM PUBLIC, anon, authenticated;

-- Same as 20261106130000, plus: releases naming the joining practice's copy
-- of a partner name the kept partner instead (before the copy is deleted,
-- which would clear the link).
CREATE OR REPLACE FUNCTION public.org_merge_linked_partner_copies(p_from uuid, p_to uuid)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pair record;
  v_name text;
  v_count integer := 0;
  v_prev_merge text := coalesce(current_setting('referralfit.partner_merge', true), '');
BEGIN
  SELECT nullif(btrim(m.display_name), '') INTO v_name FROM public.org_members m
   WHERE m.org_id = p_from ORDER BY (m.role = 'owner') DESC LIMIT 1;
  v_name := coalesce(v_name, 'a teammate');
  FOR v_pair IN
    SELECT d.id AS dup_id, k.id AS keep_id
      FROM public.partners d
      JOIN public.partners k ON k.global_partner_id = d.global_partner_id AND k.org_id = p_to
     WHERE d.org_id = p_from AND d.global_partner_id IS NOT NULL
  LOOP
    UPDATE public.referrals SET partner_id = v_pair.keep_id WHERE org_id = p_from AND partner_id = v_pair.dup_id;
    UPDATE public.touches SET partner_id = v_pair.keep_id WHERE org_id = p_from AND partner_id = v_pair.dup_id;
    UPDATE public.follow_ups SET partner_id = v_pair.keep_id WHERE org_id = p_from AND partner_id = v_pair.dup_id;
    UPDATE public.match_profiles SET assigned_partner_id = v_pair.keep_id
     WHERE org_id = p_from AND assigned_partner_id = v_pair.dup_id;
    UPDATE public.placement_decisions SET chosen_partner_id = v_pair.keep_id
     WHERE org_id = p_from AND chosen_partner_id = v_pair.dup_id;
    UPDATE public.vob_requests SET partner_id = v_pair.keep_id WHERE org_id = p_from AND partner_id = v_pair.dup_id;
    UPDATE public.outreach_drafts SET partner_id = v_pair.keep_id WHERE org_id = p_from AND partner_id = v_pair.dup_id;
    UPDATE public.program_credentials SET partner_id = v_pair.keep_id, org_id = p_to WHERE org_id = p_from AND partner_id = v_pair.dup_id;
    UPDATE public.placement_request_recipients SET partner_id = v_pair.keep_id WHERE org_id = p_from AND partner_id = v_pair.dup_id;
    UPDATE public.referral_handoffs SET partner_id = v_pair.keep_id WHERE org_id = p_from AND partner_id = v_pair.dup_id;
    PERFORM set_config('referralfit.partner_merge', 'on', true);
    UPDATE public.case_releases SET recipient_partner_id = v_pair.keep_id
     WHERE org_id = p_from AND recipient_partner_id = v_pair.dup_id;
    PERFORM set_config('referralfit.partner_merge', v_prev_merge, true);
    DELETE FROM public.user_favorites f
     WHERE f.org_id = p_from AND f.target_type = 'partner' AND f.target_id = v_pair.dup_id
       AND EXISTS (SELECT 1 FROM public.user_favorites x
                    WHERE x.user_id = f.user_id AND x.target_type = 'partner' AND x.target_id = v_pair.keep_id);
    UPDATE public.user_favorites SET target_id = v_pair.keep_id, org_id = p_to
     WHERE org_id = p_from AND target_type = 'partner' AND target_id = v_pair.dup_id;
    PERFORM public.org_merge_partner_fields(v_pair.keep_id, v_pair.dup_id, v_name);
    DELETE FROM public.partners WHERE id = v_pair.dup_id AND org_id = p_from;
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END
$$;
REVOKE ALL ON FUNCTION public.org_merge_linked_partner_copies(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Same as 20261208120000, plus:
--   T-1 an edit that keeps a Directory recipient (kind listing or practice,
--       the same listing) whose listing is no longer live keeps the
--       recipient as saved, instead of refusing the listing;
--   T-4 the expiry of an expired release (past its date by more than the
--       one day of slack for the member's own day) cannot change: a new
--       signature is a new release.
CREATE OR REPLACE FUNCTION public.save_case_release(p_release jsonb)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid := public.current_org_id();
  v_id uuid := coalesce(nullif(p_release ->> 'id', '')::uuid, gen_random_uuid());
  v_old public.case_releases%ROWTYPE;
  v_new public.case_releases%ROWTYPE;
  v_exists boolean;
  v_case record;
  v_contact_name text := '';
  v_contact_rel text := '';
  v_to record;
  v_doc uuid := nullif(p_release ->> 'document_id', '')::uuid;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000'; END IF;
  IF v_org IS NULL THEN RAISE EXCEPTION 'Workspace membership required' USING ERRCODE = '42501'; END IF;
  IF p_release IS NULL OR jsonb_typeof(p_release) <> 'object' THEN
    RAISE EXCEPTION 'Release details are required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_old FROM public.case_releases WHERE id = v_id FOR UPDATE;
  v_exists := FOUND;
  IF v_exists AND v_old.org_id IS DISTINCT FROM v_org THEN
    RAISE EXCEPTION 'Release not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_exists AND v_old.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'A revoked release cannot be changed. Add a new release instead.' USING ERRCODE = '42501', HINT = 'revoked';
  END IF;
  IF v_exists AND nullif(p_release ->> 'case_id', '') IS NOT NULL AND (p_release ->> 'case_id')::uuid <> v_old.case_id THEN
    RAISE EXCEPTION 'A release stays on its case' USING ERRCODE = '22023';
  END IF;

  SELECT c.id, c.org_id, c.is_sample INTO v_case FROM public.cases c
   WHERE c.id = CASE WHEN v_exists THEN v_old.case_id ELSE nullif(p_release ->> 'case_id', '')::uuid END
     AND c.org_id = v_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'Case not found' USING ERRCODE = 'P0002'; END IF;
  IF v_case.is_sample THEN
    RAISE EXCEPTION 'Releases are not kept for sample cases.' USING ERRCODE = '22023';
  END IF;

  v_new.signer_contact_id := nullif(p_release ->> 'signer_contact_id', '')::uuid;
  IF v_new.signer_contact_id IS NOT NULL THEN
    SELECT cc.name, cc.relationship INTO v_contact_name, v_contact_rel FROM public.case_contacts cc
     WHERE cc.id = v_new.signer_contact_id AND cc.case_id = v_case.id AND cc.org_id = v_org;
    IF NOT FOUND THEN RAISE EXCEPTION 'The person who signed is not a contact on this case' USING ERRCODE = '22023'; END IF;
  END IF;
  v_new.signer_name := left(coalesce(nullif(btrim(p_release ->> 'signer_name'), ''), btrim(v_contact_name), ''), 120);
  v_new.signer_relationship := left(coalesce(nullif(btrim(p_release ->> 'signer_relationship'), ''), btrim(v_contact_rel), ''), 60);
  IF v_new.signer_name = '' THEN RAISE EXCEPTION 'Enter who signed the release' USING ERRCODE = '22023'; END IF;
  v_new.client_signed := (p_release ->> 'client_signed')::boolean;
  IF v_new.client_signed IS NULL THEN
    RAISE EXCEPTION 'Say whether the client signed' USING ERRCODE = '22023';
  END IF;

  IF v_exists AND v_old.recipient_listing_id IS NOT NULL
     AND p_release ->> 'recipient_kind' IN ('listing', 'practice')
     AND nullif(p_release ->> 'recipient_listing_id', '')::uuid = v_old.recipient_listing_id
     AND NOT EXISTS (SELECT 1 FROM public.global_partners g WHERE g.id = v_old.recipient_listing_id AND g.status = 'active') THEN
    -- The same Directory recipient, whose listing is no longer live: kept as
    -- saved.
    v_new.recipient_kind := v_old.recipient_kind;
    v_new.recipient_partner_id := v_old.recipient_partner_id;
    v_new.recipient_listing_id := v_old.recipient_listing_id;
    v_new.recipient_org_id := v_old.recipient_org_id;
    v_new.recipient_name := v_old.recipient_name;
  ELSE
    SELECT * INTO v_to FROM public.case_release_recipient(v_org, p_release ->> 'recipient_kind',
      nullif(p_release ->> 'recipient_partner_id', '')::uuid, nullif(p_release ->> 'recipient_listing_id', '')::uuid,
      p_release ->> 'recipient_name');
    v_new.recipient_kind := v_to.kind;
    v_new.recipient_partner_id := v_to.partner_id;
    v_new.recipient_listing_id := v_to.listing_id;
    v_new.recipient_org_id := v_to.org_id;
    v_new.recipient_name := v_to.name;
  END IF;

  v_new.share_attendance := coalesce((p_release ->> 'share_attendance')::boolean, false);
  v_new.share_progress := coalesce((p_release ->> 'share_progress')::boolean, false);
  v_new.share_assessment := coalesce((p_release ->> 'share_assessment')::boolean, false);
  v_new.share_treatment_plan := coalesce((p_release ->> 'share_treatment_plan')::boolean, false);
  v_new.share_discharge := coalesce((p_release ->> 'share_discharge')::boolean, false);
  v_new.share_other := btrim(coalesce(p_release ->> 'share_other', ''));
  IF NOT (v_new.share_attendance OR v_new.share_progress OR v_new.share_assessment OR v_new.share_treatment_plan
          OR v_new.share_discharge OR v_new.share_other <> '') THEN
    RAISE EXCEPTION 'Check what may be shared' USING ERRCODE = '22023';
  END IF;
  v_new.purpose := btrim(coalesce(p_release ->> 'purpose', ''));
  IF v_new.purpose = '' THEN RAISE EXCEPTION 'Enter the purpose of the release' USING ERRCODE = '22023'; END IF;

  v_new.signed_on := nullif(p_release ->> 'signed_on', '')::date;
  v_new.expires_on := nullif(p_release ->> 'expires_on', '')::date;
  v_new.expires_event := btrim(coalesce(p_release ->> 'expires_event', ''));
  IF v_new.signed_on IS NULL THEN RAISE EXCEPTION 'Enter the date it was signed' USING ERRCODE = '22023'; END IF;
  -- One day of slack: the member's local day can be ahead of the server's.
  IF v_new.signed_on > current_date + 1 THEN
    RAISE EXCEPTION 'The signed date cannot be in the future' USING ERRCODE = '22023';
  END IF;
  IF v_new.expires_on IS NULL AND v_new.expires_event = '' THEN
    RAISE EXCEPTION 'Enter when the release expires: a date, an event, or both' USING ERRCODE = '22023';
  END IF;
  IF v_new.expires_on < v_new.signed_on THEN
    RAISE EXCEPTION 'The release cannot expire before it was signed' USING ERRCODE = '22023';
  END IF;
  -- An expired release stays expired (one day of slack for the member's own
  -- day): renewing it takes a new signature, so a new release.
  IF v_exists AND v_old.expires_on IS NOT NULL AND v_old.expires_on < current_date - 1
     AND (v_old.expires_on, v_old.expires_event) IS DISTINCT FROM (v_new.expires_on, v_new.expires_event) THEN
    RAISE EXCEPTION 'This release has expired. Record a new release instead.' USING ERRCODE = '42501', HINT = 'expired';
  END IF;
  v_new.signed_how := p_release ->> 'signed_how';
  IF v_new.signed_how IS NULL OR v_new.signed_how NOT IN ('paper', 'e_signature') THEN
    RAISE EXCEPTION 'Choose how it was signed' USING ERRCODE = '22023';
  END IF;
  IF v_doc IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.case_documents d WHERE d.id = v_doc AND d.case_id = v_case.id AND d.org_id = v_org
  ) THEN
    RAISE EXCEPTION 'The signed copy must be a document on this case' USING ERRCODE = '22023';
  END IF;
  v_new.document_id := v_doc;
  v_new.note := btrim(coalesce(p_release ->> 'note', ''));

  IF NOT v_exists THEN
    INSERT INTO public.case_releases (
      id, org_id, case_id, signer_contact_id, signer_name, signer_relationship, client_signed,
      recipient_kind, recipient_partner_id, recipient_listing_id, recipient_org_id, recipient_name,
      share_attendance, share_progress, share_assessment, share_treatment_plan, share_discharge, share_other,
      purpose, signed_on, expires_on, expires_event, signed_how, document_id, note, created_by, updated_by
    ) VALUES (
      v_id, v_org, v_case.id, v_new.signer_contact_id, v_new.signer_name, v_new.signer_relationship, v_new.client_signed,
      v_new.recipient_kind, v_new.recipient_partner_id, v_new.recipient_listing_id, v_new.recipient_org_id, v_new.recipient_name,
      v_new.share_attendance, v_new.share_progress, v_new.share_assessment, v_new.share_treatment_plan, v_new.share_discharge,
      v_new.share_other, v_new.purpose, v_new.signed_on, v_new.expires_on, v_new.expires_event, v_new.signed_how,
      v_new.document_id, v_new.note, v_user, v_user
    );
    INSERT INTO public.case_events (owner_id, org_id, case_id, kind, body, occurred_at)
    VALUES (v_user, v_org, v_case.id, 'system',
            'Release on file: ' || v_new.signer_name
              || CASE WHEN v_new.client_signed THEN ' (client)'
                      WHEN v_new.signer_relationship <> '' THEN ' (' || v_new.signer_relationship || ')' ELSE '' END
              || ' authorized sharing with ' || v_new.recipient_name || ', '
              || public.case_release_until(v_new.expires_on, v_new.expires_event),
            now());
  ELSE
    IF (v_old.signer_contact_id, v_old.signer_name, v_old.signer_relationship, v_old.client_signed,
        v_old.recipient_kind, v_old.recipient_partner_id, v_old.recipient_listing_id, v_old.recipient_org_id, v_old.recipient_name,
        v_old.share_attendance, v_old.share_progress, v_old.share_assessment, v_old.share_treatment_plan, v_old.share_discharge,
        v_old.share_other, v_old.purpose, v_old.signed_on, v_old.expires_on, v_old.expires_event, v_old.signed_how,
        v_old.document_id, v_old.note)
       IS NOT DISTINCT FROM
       (v_new.signer_contact_id, v_new.signer_name, v_new.signer_relationship, v_new.client_signed,
        v_new.recipient_kind, v_new.recipient_partner_id, v_new.recipient_listing_id, v_new.recipient_org_id, v_new.recipient_name,
        v_new.share_attendance, v_new.share_progress, v_new.share_assessment, v_new.share_treatment_plan, v_new.share_discharge,
        v_new.share_other, v_new.purpose, v_new.signed_on, v_new.expires_on, v_new.expires_event, v_new.signed_how,
        v_new.document_id, v_new.note) THEN
      RETURN v_id;
    END IF;
    UPDATE public.case_releases SET
      signer_contact_id = v_new.signer_contact_id, signer_name = v_new.signer_name,
      signer_relationship = v_new.signer_relationship, client_signed = v_new.client_signed,
      recipient_kind = v_new.recipient_kind, recipient_partner_id = v_new.recipient_partner_id,
      recipient_listing_id = v_new.recipient_listing_id, recipient_org_id = v_new.recipient_org_id,
      recipient_name = v_new.recipient_name, share_attendance = v_new.share_attendance,
      share_progress = v_new.share_progress, share_assessment = v_new.share_assessment,
      share_treatment_plan = v_new.share_treatment_plan, share_discharge = v_new.share_discharge,
      share_other = v_new.share_other, purpose = v_new.purpose, signed_on = v_new.signed_on,
      expires_on = v_new.expires_on, expires_event = v_new.expires_event, signed_how = v_new.signed_how,
      document_id = v_new.document_id, note = v_new.note, updated_at = now(), updated_by = v_user
    WHERE id = v_id;
    INSERT INTO public.case_events (owner_id, org_id, case_id, kind, body, occurred_at)
    VALUES (v_user, v_org, v_case.id, 'system',
            'Release for ' || v_new.recipient_name || ' updated'
              || CASE WHEN (v_old.expires_on, v_old.expires_event) IS DISTINCT FROM (v_new.expires_on, v_new.expires_event)
                      THEN ', now ' || public.case_release_until(v_new.expires_on, v_new.expires_event) ELSE '' END,
            now());
  END IF;

  PERFORM public.case_release_sync_reminder(v_id);
  RETURN v_id;
END
$$;
REVOKE ALL ON FUNCTION public.save_case_release(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_case_release(jsonb) TO authenticated;

-- ===========================================================================
-- T-2. Each team practice reads the home practice's posts and its own
-- ===========================================================================

-- Same as 20261208130000, except the last post a team practice sees is the
-- home practice's or its own.
CREATE OR REPLACE FUNCTION public.list_shared_cases()
RETURNS TABLE (case_id uuid, status text, home_name text, access boolean, share_title text, release_until text,
               invited_at timestamptz, last_post_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  WITH mine AS (
    SELECT t.case_id, t.org_id, t.status, t.invited_at,
           public.case_release_covers(t.case_id, t.team_org_id, NULL, NULL) AS access
      FROM public.case_team_practices t
     WHERE auth.uid() IS NOT NULL
       AND t.team_org_id = public.current_org_id()
       AND t.team_org_id <> t.org_id
       AND t.status IN ('invited', 'active')
  )
  SELECT m.case_id, m.status, public.case_team_org_label(m.org_id), m.access,
         CASE WHEN m.access THEN ct.share_title END,
         CASE WHEN m.access THEN public.case_team_release_until(m.case_id, public.current_org_id()) END,
         m.invited_at,
         CASE WHEN m.access AND m.status = 'active' THEN (
           SELECT max(p.created_at) FROM public.case_team_posts p
            WHERE p.case_id = m.case_id
              AND (p.from_home OR p.author_org_id = public.current_org_id())
              AND public.case_release_covers(m.case_id, public.current_org_id(), NULL, p.scope))
         END
    FROM mine m
    JOIN public.case_teams ct ON ct.case_id = m.case_id
   ORDER BY (m.status = 'invited') DESC, m.invited_at DESC
$$;
REVOKE ALL ON FUNCTION public.list_shared_cases() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_shared_cases() TO authenticated;

-- Same as 20261208130000, except a team practice reads only the home
-- practice's posts and its own (never another team practice's: that
-- practice's disclosure needs its own release). The home practice still
-- reads every post on its case.
CREATE OR REPLACE FUNCTION public.list_case_team_posts(p_case_id uuid)
RETURNS TABLE (id uuid, scope text, body text, created_at timestamptz, edited_at timestamptz, author_name text,
               author_org_name text, from_home boolean, own_practice boolean, mine boolean, can_edit boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid := public.current_org_id();
  v_standing text := public.case_team_standing(p_case_id);
BEGIN
  IF v_standing IS NULL OR v_standing = 'invited' THEN RETURN; END IF;
  RETURN QUERY
  SELECT p.id, p.scope, p.body, p.created_at, p.edited_at, p.author_name,
         CASE WHEN p.from_home THEN public.case_team_org_label(p.org_id)
              WHEN p.author_org_id IS NOT NULL THEN public.case_team_org_label(p.author_org_id)
              ELSE p.author_org_name END,
         p.from_home,
         CASE WHEN v_standing = 'home' THEN p.from_home ELSE (NOT p.from_home AND p.author_org_id = v_org) END,
         p.author_id = v_user,
         p.author_id = v_user AND now() <= p.created_at + interval '15 minutes'
           AND CASE WHEN v_standing = 'home' THEN p.from_home ELSE (NOT p.from_home AND p.author_org_id = v_org) END
    FROM public.case_team_posts p
   WHERE p.case_id = p_case_id
     AND (v_standing = 'home'
          OR ((p.from_home OR p.author_org_id = v_org)
              AND public.case_release_covers(p_case_id, v_org, NULL, p.scope)))
   ORDER BY p.created_at DESC
   LIMIT 500;
END
$$;
REVOKE ALL ON FUNCTION public.list_case_team_posts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_case_team_posts(uuid) TO authenticated;

-- Same as 20261208130000, except a team practice's post notifies only the
-- home practice; a home post notifies every covered team practice.
CREATE OR REPLACE FUNCTION public.case_team_notify(p_case_id uuid, p_author uuid, p_author_org uuid, p_from_home boolean, p_scope text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_home uuid;
  v_member uuid;
BEGIN
  SELECT c.org_id INTO v_home FROM public.cases c WHERE c.id = p_case_id;
  FOR v_member IN
    SELECT m.user_id FROM public.org_members m
     WHERE m.org_id = v_home AND NOT p_from_home AND m.user_id <> p_author
    UNION
    SELECT m.user_id
      FROM public.case_team_practices t
      JOIN public.org_members m ON m.org_id = t.team_org_id
     WHERE t.case_id = p_case_id AND t.status = 'active' AND t.team_org_id <> t.org_id
       AND p_from_home
       AND m.user_id <> p_author
       AND public.case_release_covers(p_case_id, t.team_org_id, NULL, p_scope)
  LOOP
    PERFORM public.notify_enqueue(v_member, 'case_team_post', jsonb_build_object('case_id', p_case_id));
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION public.case_team_notify(uuid, uuid, uuid, boolean, text) FROM PUBLIC, anon, authenticated, service_role;

-- ===========================================================================
-- R7. The sample match ranks two programs
-- ===========================================================================

-- Same as 20261128140000, except the Tran match searches away from home:
-- since 1.7 a one-state search shows only programs in that state, so with
-- No preference it ranked one sample program. Away from home searches every
-- state: Pine Hollow (in network) and Gulfview (out of network).
CREATE OR REPLACE FUNCTION public.sample_seed_referrals(p_org uuid, p_user uuid, p_today date)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.referrals (id, owner_id, org_id, is_sample, partner_id, case_id, direction, referred_on, client_label,
    outcome, note, admitted, admitted_on, family_experience)
  VALUES
  (public.sample_id(p_org, 'r-okafor'), p_user, p_org, true, public.sample_id(p_org, 'p-tide'), public.sample_id(p_org, 'c-okafor'),
   'outbound', p_today - 28, 'Male, 41, opioids', 'Placed', 'Admitted the next day. The family reports good contact from staff.', true, p_today - 27, 5),
  (public.sample_id(p_org, 'r-rivera'), p_user, p_org, true, public.sample_id(p_org, 'p-pine'), public.sample_id(p_org, 'c-rivera'),
   'outbound', p_today - 2, 'Male, 23, alcohol and benzos', 'Pending', 'Bed held for Saturday.', NULL, NULL, NULL),
  (public.sample_id(p_org, 'r-rivera-in'), p_user, p_org, true, public.sample_id(p_org, 'p-stone'), public.sample_id(p_org, 'c-rivera'),
   'inbound', p_today - 12, 'Family of male, 23', 'Consulted', 'Stonebridge sent the Rivera family to us.', NULL, NULL, NULL),
  (public.sample_id(p_org, 'r-tran-in'), p_user, p_org, true, public.sample_id(p_org, 'p-north'), public.sample_id(p_org, 'c-tran'),
   'inbound', p_today - 4, 'Family of female, 19', 'Consulted', 'Outside Northfield''s area, so they sent the family to us.', NULL, NULL, NULL)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.match_profiles (id, owner_id, org_id, is_sample, client_label, level_of_care, state, insurance,
    network_preferences, max_budget, therapies, population, status, case_id, location_preference)
  VALUES (public.sample_id(p_org, 'm-tran'), p_user, p_org, true, 'Female, 19, stimulants', 'Inpatient', 'OR', 'Blue Cross',
    ARRAY['In-network','Out-of-network'], 40000, ARRAY['Dual diagnosis','Trauma'], 'Women', 'Matching', public.sample_id(p_org, 'c-tran'),
    'Away from home')
  ON CONFLICT (id) DO NOTHING;

  UPDATE public.cases SET match_profile_id = public.sample_id(p_org, 'm-tran')
   WHERE id = public.sample_id(p_org, 'c-tran') AND org_id = p_org AND match_profile_id IS NULL;
END
$$;
REVOKE ALL ON FUNCTION public.sample_seed_referrals(uuid, uuid, date) FROM PUBLIC, anon, authenticated, service_role;

-- Sample workspaces seeded before: their Tran match, still as seeded.
UPDATE public.match_profiles m
   SET location_preference = 'Away from home'
 WHERE m.is_sample
   AND m.id = public.sample_id(m.org_id, 'm-tran')
   AND m.location_preference = 'No preference'
   AND m.state = 'OR';

-- ===========================================================================
-- Matt 2026-12-08: admins edit the practice's profile
-- ===========================================================================

-- The practice name and the lead response target (the only orgs columns a
-- member may update): the owner or an admin. Was the owner only.
DROP POLICY IF EXISTS "orgs: owner rename" ON public.orgs;
DROP POLICY IF EXISTS "orgs: owner or admin edits" ON public.orgs;
CREATE POLICY "orgs: owner or admin edits" ON public.orgs
  FOR UPDATE USING (id = public.current_org_id() AND (SELECT public.current_org_is_manager()))
  WITH CHECK (id = public.current_org_id());

-- Same as 20261001120000, for the owner or an admin.
CREATE OR REPLACE FUNCTION public.rotate_intake_token()
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid := public.current_org_id();
  v_token text;
BEGIN
  IF auth.uid() IS NULL OR v_org_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  IF NOT public.current_org_is_manager() THEN
    RAISE EXCEPTION 'Only the workspace owner or an admin can make a new intake link' USING ERRCODE = '42501';
  END IF;
  UPDATE public.orgs
     SET intake_token = public.generate_intake_token(),
         intake_token_rotated_at = now()
   WHERE id = v_org_id
  RETURNING intake_token INTO v_token;
  RETURN v_token;
END
$$;
REVOKE ALL ON FUNCTION public.rotate_intake_token() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rotate_intake_token() TO authenticated;

-- Same as 20261206100000, for the owner or an admin.
CREATE OR REPLACE FUNCTION public.upsert_org_directory_profile(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid := public.current_org_id();
  v_row public.global_partners;
  v_own uuid;
  v_own_status text;
  v_match public.global_partners%ROWTYPE;
  v_domain text;
  v_digits text;
  v_keep_cost integer;
  v_keep_days smallint;
BEGIN
  IF v_user IS NULL OR v_org IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  IF NOT public.current_org_is_manager() THEN
    RAISE EXCEPTION 'Only the workspace owner or an admin can manage the directory profile' USING ERRCODE = '42501';
  END IF;
  v_row := public.org_directory_profile_row(p_payload);
  -- An older build sends no stay. Leaving the monthly cost as it was keeps
  -- the listing's stay (as on the table); a new monthly cost is a 30-day price.
  IF NOT (p_payload ? 'stay_cost' OR p_payload ? 'stay_days')
     AND NOT (v_row.types <@ ARRAY['Interventionist', 'Therapist']::text[]) THEN
    SELECT g.stay_cost, g.stay_days INTO v_keep_cost, v_keep_days
      FROM public.global_partners g
     WHERE g.owner_org_id = v_org AND g.monthly_cost = v_row.monthly_cost;
    v_row.stay_cost := v_keep_cost;
    v_row.stay_days := v_keep_days;
  END IF;

  SELECT id, status INTO v_own, v_own_status FROM public.global_partners WHERE owner_org_id = v_org;
  IF v_own IS NOT NULL THEN
    IF v_own_status = 'archived' AND EXISTS (SELECT 1 FROM public.global_partners WHERE id = v_own AND merged_into IS NOT NULL) THEN
      RETURN public.org_directory_profile_resubmit(v_own, v_org, v_user);
    END IF;
    PERFORM public.org_directory_profile_save(v_own, v_row, v_org, v_user, true);
    IF v_own_status = 'archived' THEN
      RETURN public.org_directory_profile_resubmit(v_own, v_org, v_user);
    END IF;
    RETURN public.org_directory_profile_update_result(v_own);
  END IF;

  v_digits := public.directory_phone_digits(v_row.phone);
  v_domain := public.directory_website_domain(v_row.website);
  SELECT * INTO v_match FROM public.global_partners g
   WHERE g.status <> 'archived'
     AND ((v_domain <> '' AND g.website_domain = v_domain) OR (v_digits <> '' AND g.phone_digits = v_digits))
   ORDER BY (g.owner_org_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.center_members c WHERE c.global_partner_id = g.id)) DESC,
            (g.status = 'active') DESC, g.created_at
   LIMIT 1;

  IF v_match.id IS NULL THEN
    -- Same name as an existing listing (but no shared phone or website):
    -- review before it can appear as a second verified program.
    v_match := public.directory_listing_named(v_row.organization);
    IF v_match.id IS NOT NULL THEN
      RETURN public.org_directory_profile_conflict(v_match, v_row, v_org, v_user, 'name');
    END IF;
    v_own := public.org_directory_profile_save(NULL, v_row, v_org, v_user, true);
    RETURN jsonb_build_object('status', 'created', 'listing_id', v_own);
  END IF;
  IF v_match.owner_org_id IS NOT NULL THEN
    RETURN public.org_directory_profile_conflict(v_match, v_row, v_org, v_user, 'contact');
  END IF;

  -- listing_id only when the caller may see that listing anyway.
  RETURN jsonb_build_object('status', 'claim_requested',
    'listing_id', CASE WHEN v_match.status = 'active' OR v_match.suggested_by_org_id = v_org OR v_match.created_by = v_user
                       THEN v_match.id END,
    'request_id', public.org_directory_claim_request(v_match, v_org, v_user, p_payload, v_row.organization),
    'message', 'A directory listing with this phone number or website already exists. ReferralFit will review your request to manage it; nothing changes until then.');
END
$$;
REVOKE ALL ON FUNCTION public.upsert_org_directory_profile(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_org_directory_profile(jsonb) TO authenticated;

-- Same as 20261108160000, for the owner or an admin of the workspace that
-- owns the listing (hourly coaching is part of the directory profile).
CREATE OR REPLACE FUNCTION public.set_listing_coaching(p_global_id uuid, p_offered boolean, p_hourly_rate integer, p_note text)
RETURNS TABLE (coaching_offered boolean, coaching_hourly_rate integer, coaching_note text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_row public.global_partners%ROWTYPE;
  v_note text := left(btrim(coalesce(p_note, '')), 200);
  v_prev_pub text := coalesce(current_setting('referralfit.seed_publish', true), '');
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  SELECT * INTO v_row FROM public.global_partners g WHERE g.id = p_global_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Directory listing not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.is_platform_admin()
     AND NOT (v_row.owner_org_id IS NOT NULL AND v_row.owner_org_id = public.current_org_id()
              AND public.current_org_is_manager()) THEN
    RAISE EXCEPTION 'Only the workspace owner or an admin can change this profile' USING ERRCODE = '42501';
  END IF;
  IF public.listing_is_program(v_row.types) THEN
    RAISE EXCEPTION 'Hourly coaching is for interventionists and therapists' USING ERRCODE = '22023';
  END IF;
  IF coalesce(p_offered, false) AND (p_hourly_rate IS NULL OR p_hourly_rate NOT BETWEEN 1 AND 5000) THEN
    RAISE EXCEPTION 'Add an hourly rate between $1 and $5,000' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('referralfit.seed_publish', 'on', true);
  UPDATE public.global_partners g
     SET coaching_offered = coalesce(p_offered, false),
         coaching_hourly_rate = CASE WHEN coalesce(p_offered, false) THEN p_hourly_rate ELSE g.coaching_hourly_rate END,
         coaching_note = v_note
   WHERE g.id = p_global_id;
  PERFORM set_config('referralfit.seed_publish', v_prev_pub, true);
  RETURN QUERY SELECT g.coaching_offered, g.coaching_hourly_rate, g.coaching_note FROM public.global_partners g WHERE g.id = p_global_id;
END
$$;
REVOKE ALL ON FUNCTION public.set_listing_coaching(uuid, boolean, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_listing_coaching(uuid, boolean, integer, text) TO authenticated;

-- ===========================================================================
-- Matt 2026-12-08: Marketing confirms bed counts
-- ===========================================================================

-- Same as 20261208110000, except beds is for every role (Marketing too): bed
-- counts are not a client's or family's details. set_listing_beds, the bed
-- reminder email and its link all read this.
CREATE OR REPLACE FUNCTION public.center_role_can(p_role text, p_capability text)
RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT coalesce(CASE p_capability
           WHEN 'view'    THEN p_role IN ('director', 'admissions', 'marketing')
           WHEN 'counts'  THEN p_role IN ('director', 'admissions', 'marketing')
           WHEN 'listing' THEN p_role IN ('director', 'marketing')
           WHEN 'beds'    THEN p_role IN ('director', 'admissions', 'marketing')
           WHEN 'clients' THEN p_role IN ('director', 'admissions')
           WHEN 'staff'   THEN p_role = 'director'
           ELSE false END, false)
$$;
REVOKE ALL ON FUNCTION public.center_role_can(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.center_role_can(text, text) TO authenticated;

-- ===========================================================================
-- Matt 2026-12-08: program staff emails
-- ===========================================================================
--
-- staff_invite   A Director types the address with the role: ReferralFit
--                emails the one-time link (the "make a link" invitation stays
--                for anyone who would rather send it). The link is made when
--                the email is made ready (as for a practice's invitation to a
--                program, 20261128130000), so no link waits in the outbox;
--                "Send again" makes a new link and the earlier one stops.
-- staff_removed  "Remove this manager" (remove_program_manager) tells every
--                removed account its access has ended.
-- Both on the email_outbox (20261108120000), sent by email-dispatch. Neither
-- says anything about a client or family. The email-dispatch function that
-- knows both kinds must be deployed before this migration: a row of a kind it
-- does not know is never sent (recorded as render_failed).

ALTER TABLE public.email_outbox DROP CONSTRAINT IF EXISTS email_outbox_kind_check;
ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check
  CHECK (kind IN ('placement_response', 'daily_summary', 'bed_reminder', 'claim_request', 'claim_decision',
                  'family_assessment_invite', 'family_assessment_submitted', 'family_assessment_urgent',
                  'program_invite', 'program_claim_code', 'claim_auto_approved',
                  'staff_invite', 'staff_removed'));

-- The address an invitation was emailed to (Directors see it on the Staff
-- page; nobody else reads this table), and why the last email did not
-- arrive, if it did not.
ALTER TABLE public.center_staff_invites
  ADD COLUMN IF NOT EXISTS email text CHECK (email IS NULL OR length(email) <= 254),
  ADD COLUMN IF NOT EXISTS emailed_at timestamptz,
  ADD COLUMN IF NOT EXISTS email_failure text;

-- Why ReferralFit will not email this invitation now, or NULL. The limits of
-- the practice invitation emails (20261128130000), per program: 10 emails a
-- day from one program, 3 a day to one address, 200 a day in all, never to
-- an address that bounced, complained or opted out. The caller holds the
-- program's staff lock.
CREATE OR REPLACE FUNCTION public.staff_invite_email_block(p_listing uuid, p_email text)
RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_hash text := pg_catalog.encode(public.program_email_hash(p_email), 'hex');
  v_day timestamptz := now() - interval '24 hours';
BEGIN
  IF public.program_email_domain(p_email) = '' THEN RETURN 'no_email'; END IF;
  IF public.program_email_suppressed(public.program_email_hash(p_email)) THEN RETURN 'cannot_email'; END IF;
  IF (SELECT count(*) FROM public.email_outbox o
       WHERE o.kind = 'staff_invite' AND o.created_at > v_day
         AND o.data ->> 'global_partner_id' = p_listing::text) >= 10 THEN
    RETURN 'daily_cap';
  END IF;
  IF (SELECT count(*) FROM public.email_outbox o
       WHERE o.kind = 'staff_invite' AND o.created_at > v_day AND o.data ->> 'email_hash' = v_hash) >= 3 THEN
    RETURN 'address_cap';
  END IF;
  IF (SELECT count(*) FROM public.email_outbox o WHERE o.kind = 'staff_invite' AND o.created_at > v_day) >= 200 THEN
    RETURN 'paused';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION public.staff_invite_email_block(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.staff_invite_block_message(p_block text)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE coalesce(p_block, '')
    WHEN 'no_email' THEN 'Enter a valid email address.'
    WHEN 'cannot_email' THEN 'ReferralFit cannot email this address. Make a link instead and send it yourself.'
    WHEN 'daily_cap' THEN 'Your program has emailed 10 invitations today. Try again tomorrow, or make a link instead.'
    WHEN 'address_cap' THEN 'This address got 3 invitations today. Try again tomorrow, or make a link instead.'
    WHEN 'paused' THEN 'Invitation emails are paused for today. Make a link instead.'
    ELSE '' END
$$;
REVOKE ALL ON FUNCTION public.staff_invite_block_message(text) FROM PUBLIC, anon, authenticated, service_role;

-- Queue the email for an open invitation (the caller checked the limits).
CREATE OR REPLACE FUNCTION public.staff_invite_queue_email(p_invite_id uuid, p_listing uuid, p_email text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.email_enqueue(auth.uid(), 'staff_invite', jsonb_build_object(
    'invite_id', p_invite_id, 'global_partner_id', p_listing,
    'email_hash', pg_catalog.encode(public.program_email_hash(p_email), 'hex'),
    'to', lower(btrim(p_email))));
  UPDATE public.center_staff_invites i SET email = lower(btrim(p_email)), emailed_at = now(), email_failure = NULL
   WHERE i.id = p_invite_id;
END
$$;
REVOKE ALL ON FUNCTION public.staff_invite_queue_email(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- A Director's invitation by email. Made exactly as a link invitation
-- (create_center_staff_invite: its role check and limits), in the same
-- transaction as its email; a refusal makes nothing and sends nothing. The
-- link is in the email only.
CREATE OR REPLACE FUNCTION public.create_center_staff_invite_email(p_role text, p_label text, p_email text)
RETURNS TABLE (invite_id uuid, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_listing uuid := public.center_director_listing();
  v_block text;
  v_id uuid;
  v_expires timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('center_staff:' || v_listing::text));
  v_block := public.staff_invite_email_block(v_listing, p_email);
  IF v_block IS NOT NULL THEN
    RAISE EXCEPTION '%', public.staff_invite_block_message(v_block) USING ERRCODE = '22023', HINT = v_block;
  END IF;
  SELECT c.invite_id, c.expires_at INTO v_id, v_expires FROM public.create_center_staff_invite(p_role, p_label) c;
  PERFORM public.staff_invite_queue_email(v_id, v_listing, p_email);
  RETURN QUERY SELECT v_id, v_expires;
END
$$;
REVOKE ALL ON FUNCTION public.create_center_staff_invite_email(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_center_staff_invite_email(text, text, text) TO authenticated;

-- "Send again": the same open invitation, to the same address, within the
-- same limits, with a new link. False when its email is still waiting to go.
CREATE OR REPLACE FUNCTION public.resend_center_staff_invite(p_invite_id uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_listing uuid := public.center_director_listing();
  i public.center_staff_invites%ROWTYPE;
  v_block text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('center_staff:' || v_listing::text));
  SELECT * INTO i FROM public.center_staff_invites x
   WHERE x.id = p_invite_id AND x.global_partner_id = v_listing FOR UPDATE;
  IF NOT FOUND OR public.center_staff_invite_problem(i) IS NOT NULL THEN
    RAISE EXCEPTION 'This invitation is no longer open. Make a new one.' USING ERRCODE = 'P0002';
  END IF;
  IF i.email IS NULL THEN
    RAISE EXCEPTION 'This invitation was a link, not an email. Make a new invitation to send it by email.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.email_outbox o
              WHERE o.kind = 'staff_invite' AND o.data ->> 'invite_id' = i.id::text
                AND o.sent_at IS NULL AND o.error IS NULL) THEN
    RETURN false;
  END IF;
  v_block := public.staff_invite_email_block(v_listing, i.email);
  IF v_block IS NOT NULL THEN
    RAISE EXCEPTION '%', public.staff_invite_block_message(v_block) USING ERRCODE = '22023', HINT = v_block;
  END IF;
  PERFORM public.staff_invite_queue_email(i.id, v_listing, i.email);
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION public.resend_center_staff_invite(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resend_center_staff_invite(uuid) TO authenticated;

-- Same as 20261208110000 plus where each invitation was emailed (email,
-- emailed_at) and why its last email did not arrive (email_failure). A
-- Director's page only. The return type grows, so it is made again.
DROP FUNCTION IF EXISTS public.list_center_staff_invites();
CREATE FUNCTION public.list_center_staff_invites()
RETURNS TABLE (invite_id uuid, role text, label text, created_at timestamptz, expires_at timestamptz, created_by_email text,
               email text, emailed_at timestamptz, email_failure text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_listing uuid := public.center_director_listing();
BEGIN
  RETURN QUERY
  SELECT i.id, i.role, i.label, i.created_at, i.expires_at, coalesce(u.email, '')::text,
         i.email, i.emailed_at, i.email_failure
    FROM public.center_staff_invites i
    LEFT JOIN auth.users u ON u.id = i.created_by
   WHERE i.global_partner_id = v_listing AND public.center_staff_invite_problem(i) IS NULL
   ORDER BY i.created_at DESC;
END
$$;
REVOKE ALL ON FUNCTION public.list_center_staff_invites() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_center_staff_invites() TO authenticated;

-- Why a staff invitation email should no longer go out, or NULL: the
-- invitation is still open (not used, cancelled or expired, its Director
-- still one), still for this address, and the address can be emailed.
CREATE OR REPLACE FUNCTION public.staff_invite_mail_problem(p_user_id uuid, p_data jsonb)
RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_to text := lower(btrim(coalesce(p_data ->> 'to', '')));
  v_id text := coalesce(p_data ->> 'invite_id', '');
  i public.center_staff_invites%ROWTYPE;
BEGIN
  IF v_to = '' OR v_id !~ '^[0-9a-f-]{36}$' THEN RETURN 'not_open'; END IF;
  IF public.program_email_suppressed(public.program_email_hash(v_to)) THEN RETURN 'suppressed'; END IF;
  SELECT * INTO i FROM public.center_staff_invites x WHERE x.id = v_id::uuid;
  IF NOT FOUND OR public.center_staff_invite_problem(i) IS NOT NULL OR i.email IS DISTINCT FROM v_to THEN
    RETURN 'not_open';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION public.staff_invite_mail_problem(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- What a staff invitation email says, made once: a new link (the earlier one
-- stops), the opt-out token, the program, the role, who invited (their name
-- in their ReferralFit account, else the program's name) and the days left
-- before it expires (7 when it was just made).
CREATE OR REPLACE FUNCTION public.staff_invite_mail_data(p_data jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_token text := pg_catalog.encode(extensions.gen_random_bytes(32), 'hex');
  i public.center_staff_invites%ROWTYPE;
  v_listing text;
  v_inviter text;
BEGIN
  UPDATE public.center_staff_invites x SET token_hash = extensions.digest(v_token, 'sha256')
   WHERE x.id = (p_data ->> 'invite_id')::uuid RETURNING * INTO i;
  v_listing := public.listing_display_name(i.global_partner_id);
  SELECT nullif(btrim(m.display_name), '') INTO v_inviter FROM public.org_members m WHERE m.user_id = i.created_by;
  RETURN jsonb_build_object('link_token', v_token,
                            'stop_token', public.program_email_new_stop_token(public.program_email_hash(p_data ->> 'to'), NULL),
                            'listing_name', v_listing, 'inviter_name', coalesce(v_inviter, v_listing), 'role', i.role,
                            'expires_at', i.expires_at,
                            'days', greatest(1, ceil(extract(epoch FROM (i.expires_at - now())) / 86400))::integer);
END
$$;
REVOKE ALL ON FUNCTION public.staff_invite_mail_data(jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Same as 20261128130000 plus the two program staff emails: each is sent
-- because someone acted (a Director invited, ReferralFit removed an account).
CREATE OR REPLACE FUNCTION public.email_wanted(p_user_id uuid, p_kind text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE p_kind
           WHEN 'placement_response' THEN coalesce((SELECT placement_response FROM public.email_preferences WHERE user_id = p_user_id), true)
           WHEN 'daily_summary' THEN coalesce((SELECT daily_summary FROM public.email_preferences WHERE user_id = p_user_id), false)
           WHEN 'bed_reminder' THEN coalesce((SELECT bed_reminder FROM public.email_preferences WHERE user_id = p_user_id), true)
           WHEN 'claim_request' THEN true
           WHEN 'claim_decision' THEN true
           WHEN 'claim_auto_approved' THEN true
           WHEN 'family_assessment_invite' THEN true
           WHEN 'family_assessment_submitted' THEN true
           WHEN 'family_assessment_urgent' THEN true
           WHEN 'program_invite' THEN true
           WHEN 'program_claim_code' THEN true
           WHEN 'staff_invite' THEN true
           WHEN 'staff_removed' THEN true
           ELSE false END
$$;
REVOKE ALL ON FUNCTION public.email_wanted(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- Same as 20261128130000 plus the staff invitation (staff_invite_mail_problem)
-- and the removal notice (not when the account is back on the program).
CREATE OR REPLACE FUNCTION public.email_prepare_problem(o public.email_outbox)
RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req record;
BEGIN
  IF NOT public.email_wanted(o.user_id, o.kind) THEN RETURN 'unsubscribed'; END IF;
  IF o.kind = 'placement_response' THEN
    SELECT r.status, r.org_id INTO v_req FROM public.placement_requests r WHERE r.id = (o.data ->> 'placement_request_id')::uuid;
    IF NOT FOUND OR v_req.status <> 'open' THEN RETURN 'request_closed'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.org_members m WHERE m.org_id = v_req.org_id AND m.user_id = o.user_id) THEN
      RETURN 'not_member';
    END IF;
  ELSIF o.kind = 'daily_summary' THEN
    IF o.created_at < now() - interval '3 hours' THEN RETURN 'expired'; END IF;
  ELSIF o.kind = 'bed_reminder' THEN
    IF NOT public.bed_reminder_eligible(o.user_id, (o.data ->> 'global_partner_id')::uuid) THEN RETURN 'not_eligible'; END IF;
  ELSIF o.kind IN ('claim_request', 'claim_decision', 'claim_auto_approved') THEN
    IF public.email_claim_details(o.kind, o.data) IS NULL THEN RETURN 'not_pending'; END IF;
    IF o.kind <> 'claim_decision' AND NOT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = o.user_id) THEN
      RETURN 'not_admin';
    END IF;
  ELSIF o.kind IN ('family_assessment_invite', 'family_assessment_submitted', 'family_assessment_urgent') THEN
    IF public.email_family_assessment_details(o.kind, o.data, '') IS NULL THEN RETURN 'not_open'; END IF;
    -- An invite prepared before, and retried: its link must still work.
    IF o.kind = 'family_assessment_invite' AND coalesce((o.data ->> 'prepared')::boolean, false)
       AND public.family_assessment_for_token(o.data ->> 'link_token') IS DISTINCT FROM (o.data ->> 'assessment_id')::uuid THEN
      RETURN 'link_retired';
    END IF;
  ELSIF o.kind IN ('program_invite', 'program_claim_code') THEN
    RETURN public.program_mail_problem(o.kind, o.user_id, o.data);
  ELSIF o.kind = 'staff_invite' THEN
    RETURN public.staff_invite_mail_problem(o.user_id, o.data);
  ELSIF o.kind = 'staff_removed' THEN
    -- Added back to the program before the notice went.
    IF EXISTS (SELECT 1 FROM public.center_members m
                WHERE m.user_id = o.user_id AND m.global_partner_id::text = o.data ->> 'global_partner_id') THEN
      RETURN 'rejoined';
    END IF;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION public.email_prepare_problem(public.email_outbox) FROM PUBLIC, anon, authenticated, service_role;

-- Same as 20261128130000 plus the staff invitation (staff_invite_mail_data).
CREATE OR REPLACE FUNCTION public.email_prepare_data(o public.email_outbox)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_data jsonb := o.data;
  v_details jsonb;
BEGIN
  IF o.kind = 'placement_response' THEN
    SELECT v_data || jsonb_build_object('asked', count(*),
             'answered', count(*) FILTER (WHERE x.status IN ('responded', 'declined')))
      INTO v_data
      FROM public.placement_request_recipients x WHERE x.request_id = (o.data ->> 'placement_request_id')::uuid;
  ELSIF o.kind = 'bed_reminder' THEN
    SELECT v_data || jsonb_build_object(
             'listing_name', public.listing_display_name(g.id), 'beds_male', g.beds_male, 'beds_female', g.beds_female,
             'beds_updated_at', g.beds_updated_at, 'link_token', public.mint_bed_link(o.user_id, g.id))
      INTO v_data
      FROM public.global_partners g WHERE g.id = (o.data ->> 'global_partner_id')::uuid;
  ELSIF o.kind IN ('claim_request', 'claim_decision', 'claim_auto_approved') THEN
    v_data := v_data || coalesce(public.email_claim_details(o.kind, o.data), '{}'::jsonb);
  ELSIF o.kind IN ('program_invite', 'program_claim_code') THEN
    v_data := v_data || public.program_mail_data(o.kind, o.data);
  ELSIF o.kind = 'staff_invite' THEN
    v_data := v_data || public.staff_invite_mail_data(o.data);
  ELSIF o.kind IN ('family_assessment_invite', 'family_assessment_submitted', 'family_assessment_urgent') THEN
    -- Held while the invite's link is made, so a corrected address sent at
    -- the same moment cannot slip between the check and the new link.
    IF o.kind = 'family_assessment_invite' AND coalesce(o.data ->> 'assessment_id', '') ~ '^[0-9a-f-]{36}$' THEN
      PERFORM 1 FROM public.family_assessments x WHERE x.id = (o.data ->> 'assessment_id')::uuid FOR UPDATE;
    END IF;
    v_details := public.email_family_assessment_details(o.kind, o.data,
                   (SELECT coalesce(u.email, '') FROM auth.users u WHERE u.id = o.user_id));
    v_data := v_data || coalesce(v_details -> 'data', '{}'::jsonb)
                     || jsonb_build_object('to', coalesce(v_details ->> 'to', ''));
    IF o.kind = 'family_assessment_invite' AND v_details IS NOT NULL THEN
      v_data := v_data || jsonb_build_object('link_token',
                  public.family_assessment_new_link((o.data ->> 'assessment_id')::uuid, o.user_id));
    END IF;
  END IF;
  RETURN v_data || jsonb_build_object('prepared', true, 'prepared_at', now());
END
$$;
REVOKE ALL ON FUNCTION public.email_prepare_data(public.email_outbox) FROM PUBLIC, anon, authenticated, service_role;

-- Same as 20261128130000, except the staff invitation also goes to the
-- address in the row ('to'), not to the Director who sent it.
CREATE OR REPLACE FUNCTION public.email_outbox_prepare(p_id uuid)
RETURNS TABLE (id uuid, kind text, email text, data jsonb, unsubscribe_token text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  o public.email_outbox%ROWTYPE;
  v_email text;
  v_fail text;
  v_data jsonb;
  v_pref public.email_preferences%ROWTYPE;
BEGIN
  SELECT * INTO o FROM public.email_outbox x WHERE x.id = p_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = o.user_id;
  v_fail := CASE WHEN coalesce(btrim(v_email), '') = '' THEN 'no_email' ELSE public.email_prepare_problem(o) END;
  IF v_fail IS NOT NULL THEN
    UPDATE public.email_outbox x SET error = v_fail, data = x.data - 'link_token' WHERE x.id = p_id;
    RETURN;
  END IF;
  IF coalesce((o.data ->> 'prepared')::boolean, false) THEN
    v_data := o.data;
  ELSE
    v_data := public.email_prepare_data(o);
    UPDATE public.email_outbox x SET data = v_data WHERE x.id = p_id;
  END IF;
  IF o.kind IN ('family_assessment_invite', 'program_invite', 'program_claim_code', 'staff_invite') THEN
    v_email := v_data ->> 'to';
    IF coalesce(btrim(v_email), '') = '' THEN
      UPDATE public.email_outbox x SET error = 'no_email', data = x.data - 'link_token' WHERE x.id = p_id;
      RETURN;
    END IF;
  END IF;
  v_pref := public.email_preferences_row(o.user_id);
  RETURN QUERY SELECT o.id, o.kind, v_email, v_data, v_pref.unsubscribe_token;
END
$$;
REVOKE ALL ON FUNCTION public.email_outbox_prepare(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Same as 20261128130000, plus the staff invitation: its link, opt-out
-- token and address leave the row, and the invitation records whether the
-- email went.
CREATE OR REPLACE FUNCTION public.email_outbox_program_mail()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.kind IN ('program_invite', 'program_claim_code', 'staff_invite') AND (NEW.sent_at IS NOT NULL OR NEW.error IS NOT NULL) THEN
    IF NEW.kind = 'program_invite' AND OLD.sent_at IS NULL AND OLD.error IS NULL
       AND coalesce(NEW.data ->> 'invite_id', '') ~ '^[0-9a-f-]{36}$' THEN
      UPDATE public.program_invites i
         SET sent_at = CASE WHEN NEW.sent_at IS NOT NULL THEN now() ELSE i.sent_at END,
             failed_at = CASE WHEN NEW.sent_at IS NULL THEN now() ELSE i.failed_at END,
             failure = CASE WHEN NEW.sent_at IS NULL THEN left(coalesce(NEW.error, ''), 60) ELSE i.failure END
       WHERE i.id = (NEW.data ->> 'invite_id')::uuid;
    END IF;
    IF NEW.kind = 'staff_invite' AND OLD.sent_at IS NULL AND OLD.error IS NULL
       AND coalesce(NEW.data ->> 'invite_id', '') ~ '^[0-9a-f-]{36}$' THEN
      UPDATE public.center_staff_invites i
         SET email_failure = CASE WHEN NEW.sent_at IS NULL THEN left(coalesce(NEW.error, ''), 60) ELSE NULL END
       WHERE i.id = (NEW.data ->> 'invite_id')::uuid;
    END IF;
    NEW.data := NEW.data - 'link_token' - 'stop_token' - 'code' - 'to';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.email_outbox_program_mail() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS email_outbox_program_mail ON public.email_outbox;
CREATE TRIGGER email_outbox_program_mail BEFORE UPDATE ON public.email_outbox
  FOR EACH ROW EXECUTE FUNCTION public.email_outbox_program_mail();

-- Same as 20261128130000, plus the staff invitation: a bounce or complaint
-- marks the invitation and that address is never emailed again.
CREATE OR REPLACE FUNCTION public.program_email_bounced(p_provider_id text, p_email text, p_reason text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  o public.email_outbox%ROWTYPE;
  v_hash bytea := public.program_email_hash(p_email);
  v_why text := CASE WHEN p_reason = 'complained' THEN 'complained' ELSE 'bounced' END;
  v_listing uuid;
  v_known boolean;
BEGIN
  IF coalesce(p_provider_id, '') = '' OR public.program_email_domain(p_email) = '' THEN RETURN false; END IF;
  SELECT * INTO o FROM public.email_outbox x
   WHERE x.provider_id = p_provider_id AND x.kind IN ('program_invite', 'program_claim_code', 'staff_invite') LIMIT 1;
  IF NOT FOUND THEN RETURN false; END IF;
  IF o.kind = 'program_invite' THEN
    UPDATE public.program_invites i SET failed_at = now(), failure = v_why
     WHERE i.id::text = o.data ->> 'invite_id' AND i.email_hash = v_hash
    RETURNING i.global_partner_id INTO v_listing;
    v_known := FOUND;
  ELSIF o.kind = 'staff_invite' THEN
    UPDATE public.center_staff_invites i SET email_failure = v_why
     WHERE i.id::text = o.data ->> 'invite_id' AND public.program_email_hash(i.email) = v_hash;
    v_known := FOUND;
  ELSE
    -- The account that asked for it gets no more codes (program_claim_code_problem).
    UPDATE public.program_claim_codes c SET bounced_at = coalesce(c.bounced_at, now())
     WHERE c.id::text = o.data ->> 'code_id' AND c.email_hash = v_hash;
    v_known := FOUND;
  END IF;
  IF NOT v_known THEN RETURN false; END IF;
  INSERT INTO public.program_email_suppressions (email_hash, reason) VALUES (v_hash, v_why)
  ON CONFLICT (email_hash) DO NOTHING;
  IF v_why = 'complained' THEN PERFORM public.program_listing_stop_invites(v_listing); END IF;
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION public.program_email_bounced(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.program_email_bounced(text, text, text) TO service_role;

-- Same as 20261128130000, plus a short notice to every removed account
-- (the Director too): its access to the program has ended. Nothing about
-- any client.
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
    END LOOP;
  END LOOP;
  IF v_count = 0 THEN
    RAISE EXCEPTION 'No program account manages this listing' USING ERRCODE = '22023';
  END IF;
  -- One notice to each removed account, one per address (Matt, 2026-12-08).
  -- Queued here, so a refused removal sends nothing.
  v_listing := public.listing_display_name(p_global_id);
  FOR v_user IN SELECT DISTINCT ON (lower(btrim(u.email))) u.id
                  FROM auth.users u
                 WHERE u.id = ANY (v_removed) AND coalesce(btrim(u.email), '') <> ''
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
