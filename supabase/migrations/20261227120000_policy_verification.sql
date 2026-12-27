-- No previous request stored the policy it verified. Leave these records
-- intact as history rather than guessing which ones describe today's plan.
ALTER TABLE public.case_benefits ADD COLUMN plan_revision uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.vob_requests ADD COLUMN plan_revision uuid;

CREATE FUNCTION public.rotate_plan_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF (lower(btrim(NEW.carrier)), lower(btrim(NEW.plan_name)), lower(btrim(NEW.member_id_last4)), NEW.subscriber_relationship)
     IS DISTINCT FROM
     (lower(btrim(OLD.carrier)), lower(btrim(OLD.plan_name)), lower(btrim(OLD.member_id_last4)), OLD.subscriber_relationship) THEN
    NEW.plan_revision := gen_random_uuid();
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rotate_plan_revision() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER case_benefits_rotate_plan BEFORE UPDATE ON public.case_benefits
  FOR EACH ROW EXECUTE FUNCTION public.rotate_plan_revision();

CREATE UNIQUE INDEX vob_one_open_partner ON public.vob_requests(org_id, case_id, plan_revision, partner_id)
  WHERE plan_revision IS NOT NULL AND partner_id IS NOT NULL AND status IN ('requested','pending');
CREATE UNIQUE INDEX vob_one_open_named ON public.vob_requests(org_id, case_id, plan_revision, lower(btrim(program_name)))
  WHERE plan_revision IS NOT NULL AND partner_id IS NULL AND status IN ('requested','pending');

-- Preserve the existing RPC signature, membership checks and transactional writes.
CREATE OR REPLACE FUNCTION public.request_vob(p_request jsonb)
RETURNS TABLE (id uuid, program_name text, global_partner_id uuid, requested_at timestamptz, follow_up_id uuid, due_on date, event_body text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid := auth.uid();
  v_org uuid := public.current_org_id();
  v_id uuid := coalesce(nullif(p_request ->> 'id', '')::uuid, gen_random_uuid());
  v_case uuid := nullif(p_request ->> 'case_id', '')::uuid;
  v_partner uuid := nullif(p_request ->> 'partner_id', '')::uuid;
  v_program text := left(btrim(coalesce(p_request ->> 'program_name', '')), 200);
  v_listing uuid;
  v_revision uuid;
  v_due date := nullif(p_request ->> 'due_on', '')::date;
  v_follow uuid := coalesce(nullif(p_request ->> 'follow_up_id', '')::uuid, gen_random_uuid());
  v_row public.vob_requests;
  v_inserted integer;
  v_body text;
BEGIN
  IF v_user IS NULL OR v_org IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  IF v_case IS NULL OR NOT EXISTS (SELECT 1 FROM public.cases c WHERE c.id = v_case AND c.org_id = v_org) THEN
    RAISE EXCEPTION 'Case not found' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM public.follow_ups f WHERE f.id = v_follow AND f.org_id <> v_org) THEN
    RAISE EXCEPTION 'Follow-up not found' USING ERRCODE = 'P0002'; END IF;
  IF v_partner IS NOT NULL THEN
    SELECT p.organization, p.global_partner_id INTO v_program, v_listing
      FROM public.partners p WHERE p.id = v_partner AND p.org_id = v_org;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Partner not found' USING ERRCODE = 'P0002';
    END IF;
  END IF;
  IF v_program = '' THEN
    RAISE EXCEPTION 'Name the program being asked' USING ERRCODE = '22023';
  END IF;
  IF v_due IS NULL OR v_due < CURRENT_DATE - 1 THEN
    v_due := public.next_business_day(CURRENT_DATE);
  END IF;
  v_body := 'VOB requested: ' || v_program;

  -- Lock the current plan through insertion. No-plan requests have a separate
  -- identity and can never confirm coverage after a plan is added.
  SELECT b.plan_revision INTO v_revision FROM public.case_benefits b
    WHERE b.org_id = v_org AND b.case_id = v_case FOR SHARE;
  v_revision := coalesce(v_revision, '00000000-0000-0000-0000-000000000000'::uuid);
  IF p_request ? 'plan_revision' AND (p_request->>'plan_revision')::uuid IS DISTINCT FROM v_revision
      AND NOT EXISTS (SELECT 1 FROM public.vob_requests r WHERE r.org_id=v_org AND r.case_id=v_case AND r.id=v_id) THEN
    RAISE EXCEPTION 'The plan changed. Refresh benefits before requesting verification.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.vob_requests (id, owner_id, org_id, case_id, partner_id, global_partner_id, program_name, status, requested_by, note, plan_revision)
  VALUES (v_id, v_user, v_org, v_case, v_partner, v_listing, v_program, 'requested', v_user, left(coalesce(p_request ->> 'note', ''), 2000), v_revision)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  -- A different device may have created the open request while this form was open.
  -- Return its real id, with no additional reminder, note change or timeline event.
  IF v_inserted = 0 AND NOT EXISTS (SELECT 1 FROM public.vob_requests r WHERE r.id=v_id) THEN
    SELECT r.id INTO v_id FROM public.vob_requests r
      WHERE r.org_id=v_org AND r.case_id=v_case AND r.plan_revision=v_revision
        AND r.status IN ('requested', 'pending')
        AND r.partner_id IS NOT DISTINCT FROM v_partner
        AND (v_partner IS NOT NULL OR lower(btrim(r.program_name))=lower(v_program));
  END IF;

  IF v_inserted = 1 THEN
    INSERT INTO public.follow_ups (id, owner_id, org_id, partner_id, case_id, title, due_on, kind, waiting_on, assigned_to, status)
    VALUES (v_follow, v_user, v_org, v_partner, v_case, 'Check on VOB: ' || v_program, v_due, 'waiting_on', v_program, v_user, 'open')
    ON CONFLICT (id) DO NOTHING;
    UPDATE public.vob_requests SET follow_up_id = v_follow WHERE public.vob_requests.id = v_id;
    INSERT INTO public.case_events (id, owner_id, org_id, case_id, kind, body, occurred_at)
    VALUES (coalesce(nullif(p_request ->> 'event_id', '')::uuid, gen_random_uuid()), v_user, v_org, v_case, 'system', v_body, now())
    ON CONFLICT (id) DO NOTHING;
  END IF;

  SELECT * INTO v_row FROM public.vob_requests r WHERE r.id = v_id AND r.org_id = v_org AND r.case_id = v_case;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VOB request not found in this workspace' USING ERRCODE = 'P0002';
  END IF;
  RETURN QUERY
  SELECT v_row.id, v_row.program_name, v_row.global_partner_id, v_row.requested_at, v_row.follow_up_id,
         (SELECT f.due_on FROM public.follow_ups f WHERE f.id = v_row.follow_up_id)::date,
         (CASE WHEN v_inserted = 1 THEN v_body ELSE '' END)::text;
END
$$;
REVOKE ALL ON FUNCTION public.request_vob(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_vob(jsonb) TO authenticated;
