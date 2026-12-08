-- Referral partners on a case (docs/CASE_REFERRALS.md).
--
-- A member attaches a referral partner to a lead or case from the case file:
-- "Referred by this partner" (an inbound referral) or "Referred to this
-- partner" (an outbound one). It is an ordinary row in public.referrals with
-- case_id set, so the Referrals screen, the partner's counts and the
-- Business dashboard read it like any other referral. No table changes.
--
-- 1. attach_case_referral(owner, referral, event): one transaction that
--    adds the referral (the id the app made, so a replay adds nothing), the
--    timeline entry ("Referred by Cedar House"), and, for "Referred by" on a
--    case whose lead source is still Unspecified, the lead source
--    'Professional referral' with the partner's name as the source detail
--    (the detail only when it is empty). A source someone chose is never
--    changed. The offline queue sends it as op 'referral.attach_case'.
-- 2. remove_case_referral(referral, case, event): deletes a referral that
--    was attached to this case, and says so on the timeline. A referral
--    that is part of the placement record (sent with a packet, assigned
--    from a match, an admit answer, a check-in or other follow-up on it) is
--    refused: it stays on the case. Online only.
--
-- Both run as the caller (SECURITY INVOKER): the workspace and sample rules
-- on referrals, cases and case_events (RLS, the sample marker triggers)
-- apply exactly as they do for the app's other writes. Every role may call
-- them (no money involved), Staff included.
--
-- Old app builds never call these. They read the rows on their Referrals
-- screen and in the case's Placement card as usual.
--
-- Transit-safe: ASCII only, no backslashes.

BEGIN;

-- ===========================================================================
-- 1. Attach a referral partner to a case
-- ===========================================================================

CREATE OR REPLACE FUNCTION public.attach_case_referral(p_expected_owner_id uuid, p_referral jsonb, p_event jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid := public.current_org_id();
  v_id uuid;
  v_case uuid;
  v_partner uuid;
  v_direction text;
  v_event uuid;
  v_name text;
  v_rows integer;
  v_source_set boolean := false;
BEGIN
  IF v_user IS NULL OR v_user IS DISTINCT FROM p_expected_owner_id THEN
    RAISE EXCEPTION 'Authenticated account changed' USING ERRCODE = '42501';
  END IF;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Workspace membership required' USING ERRCODE = '42501';
  END IF;
  IF p_referral IS NULL OR jsonb_typeof(p_referral) <> 'object' OR p_event IS NULL OR jsonb_typeof(p_event) <> 'object' THEN
    RAISE EXCEPTION 'A referral and its timeline entry are required.' USING ERRCODE = '22023';
  END IF;
  v_id := nullif(p_referral ->> 'id', '')::uuid;
  v_case := nullif(p_referral ->> 'case_id', '')::uuid;
  v_partner := nullif(p_referral ->> 'partner_id', '')::uuid;
  v_direction := p_referral ->> 'direction';
  v_event := nullif(p_event ->> 'id', '')::uuid;
  IF v_id IS NULL OR v_case IS NULL OR v_partner IS NULL OR v_event IS NULL THEN
    RAISE EXCEPTION 'A referral on a case needs the case, the partner and ids.' USING ERRCODE = '22023';
  END IF;
  IF v_direction IS NULL OR v_direction NOT IN ('inbound', 'outbound') THEN
    RAISE EXCEPTION 'Choose referred by or referred to.' USING ERRCODE = '22023';
  END IF;

  SELECT left(coalesce(nullif(btrim(p.organization), ''), btrim(p.name), ''), 200) INTO v_name
    FROM public.partners p
   WHERE p.id = v_partner AND p.org_id = v_org;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That partner is not in this practice''s network.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cases c WHERE c.id = v_case AND c.org_id = v_org) THEN
    RAISE EXCEPTION 'That case is not in this practice.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.referrals (id, owner_id, partner_id, direction, referred_on, client_label, outcome, note, case_id)
  VALUES (
    v_id, v_user, v_partner, v_direction,
    coalesce(nullif(p_referral ->> 'referred_on', '')::date, current_date),
    left(coalesce(p_referral ->> 'client_label', ''), 120),
    coalesce(nullif(p_referral ->> 'outcome', ''), 'Pending'),
    left(coalesce(p_referral ->> 'note', ''), 2000),
    v_case
  )
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  -- A replay (the first call landed, its answer did not): the referral, the
  -- source and the timeline entry were all written then, in one transaction.
  IF v_rows = 0 THEN
    RETURN;
  END IF;

  IF v_direction = 'inbound' THEN
    UPDATE public.cases c
       SET lead_source = 'Professional referral',
           lead_source_detail = CASE WHEN btrim(coalesce(c.lead_source_detail, '')) = '' AND v_name <> ''
                                     THEN v_name ELSE c.lead_source_detail END
     WHERE c.id = v_case AND c.org_id = v_org
       AND coalesce(nullif(btrim(c.lead_source), ''), 'Unspecified') = 'Unspecified';
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_source_set := v_rows > 0;
  END IF;

  INSERT INTO public.case_events (id, owner_id, case_id, kind, body, referral_id, occurred_at)
  VALUES (
    v_event, v_user, v_case, 'referral',
    CASE WHEN v_direction = 'inbound' THEN 'Referred by ' ELSE 'Referred to ' END || v_name
      || CASE WHEN v_source_set THEN ' (lead source set to Professional referral)' ELSE '' END,
    v_id,
    coalesce(nullif(p_event ->> 'occurred_at', '')::timestamptz, now())
  )
  ON CONFLICT (id) DO NOTHING;
END
$$;
REVOKE ALL ON FUNCTION public.attach_case_referral(uuid, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.attach_case_referral(uuid, jsonb, jsonb) TO authenticated;

-- ===========================================================================
-- 2. Remove a referral partner from a case
-- ===========================================================================

-- Returns 'removed', or 'missing' when no such referral is on this case on
-- the server (already removed, or added offline and not synced yet).
CREATE OR REPLACE FUNCTION public.remove_case_referral(p_referral_id uuid, p_case_id uuid, p_event_id uuid)
RETURNS text
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid := public.current_org_id();
  v_ref record;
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

  SELECT r.id, r.direction, r.match_profile_id, r.packet_sent_at, r.admitted,
         left(coalesce(nullif(btrim(p.organization), ''), btrim(p.name), ''), 200) AS partner_name
    INTO v_ref
    FROM public.referrals r
    LEFT JOIN public.partners p ON p.id = r.partner_id AND p.org_id = r.org_id
   WHERE r.id = p_referral_id AND r.org_id = v_org AND r.case_id = p_case_id
   FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;

  IF v_ref.match_profile_id IS NOT NULL OR v_ref.packet_sent_at IS NOT NULL OR v_ref.admitted IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.follow_ups f WHERE f.referral_id = p_referral_id)
     OR EXISTS (SELECT 1 FROM public.match_profiles m WHERE m.referral_id = p_referral_id) THEN
    RAISE EXCEPTION 'This referral is part of the placement record (a packet, an assignment or an admit check), so it stays on the case.'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.case_events (id, owner_id, case_id, kind, body, occurred_at)
  VALUES (
    p_event_id, v_user, p_case_id, 'referral',
    'Removed: ' || CASE WHEN v_ref.direction = 'inbound' THEN 'Referred by ' ELSE 'Referred to ' END || v_ref.partner_name,
    now()
  )
  ON CONFLICT (id) DO NOTHING;
  DELETE FROM public.referrals WHERE id = p_referral_id AND org_id = v_org;
  RETURN 'removed';
END
$$;
REVOKE ALL ON FUNCTION public.remove_case_referral(uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_case_referral(uuid, uuid, uuid) TO authenticated;

COMMIT;
