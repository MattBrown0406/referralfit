-- Fixes from the December 31 audit of the 1.9.1 changes. Each function is its
-- latest earlier definition plus the change described above it.
BEGIN;

-- Joining another practice left intervention desk rows under the old practice,
-- where nobody could read or change them, and merging a duplicate program
-- deleted its verification history.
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
    -- Deleting the copy would delete its verification history with it.
    UPDATE rf_exchange.program_log SET partner = v_pair.keep_id, practice = p_to WHERE practice = p_from AND partner = v_pair.dup_id;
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

CREATE OR REPLACE FUNCTION public.org_move_workspace_rows(p_from uuid, p_to uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- The program authorized the original practice only. Re-link after a new authorization.
  DELETE FROM public.kipu_links WHERE practice_id = p_from;
  DELETE FROM public.visit_access a USING public.practice_visits v WHERE a.visit_id=v.id AND v.org_id=p_from;
  UPDATE public.practice_visits SET state='Cancelled',version=version+1,changed=now()
    WHERE org_id=p_from AND state='Offered';
  PERFORM public.sample_delete_rows(p_from);
  -- Intervention desk history belongs to the case or program it is about.
  UPDATE rf_exchange.preparation      SET practice = p_to WHERE practice = p_from;
  UPDATE rf_exchange.program_log      SET practice = p_to WHERE practice = p_from;
  UPDATE public.partners              SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.touches               SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.referrals             SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.match_profiles        SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.follow_ups            SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.cases                 SET org_id = p_to WHERE org_id = p_from;
  -- Case-linked plans and visits follow cases via the composite foreign keys.
  -- Do not reuse old external calendar access across practices.
  DELETE FROM public.practice_calendars WHERE org_id=p_from;
  -- Preserve both agendas when the practices chose the same event.
  UPDATE public.practice_items src SET details=src.details-'url'||jsonb_build_object('source',src.details->>'url')
    WHERE src.org_id=p_from AND src.kind='conference' AND EXISTS(
      SELECT FROM public.practice_items dst WHERE dst.org_id=p_to AND dst.kind='conference'
      AND dst.day=src.day AND dst.details->>'url'=src.details->>'url');
  UPDATE public.practice_items SET org_id=p_to WHERE org_id=p_from;
  UPDATE public.practice_visits SET org_id=p_to WHERE org_id=p_from;
  UPDATE public.case_payments         SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.case_contacts         SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.case_events           SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.case_documents        SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.case_stage_history    SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.case_integrations     SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.case_benefits         SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.vob_requests          SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.placement_decisions   SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.placement_requests    SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.placement_request_recipients SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.case_assessments      SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.referral_handoffs     SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.referral_handoff_events SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.program_referrals     SET to_org_id = p_to WHERE to_org_id = p_from;
  UPDATE public.user_favorites        SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.outreach_drafts       SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.org_revenuecat_grants SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.program_invites       SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.lead_first_call_nudges SET org_id = p_to WHERE org_id = p_from;
  INSERT INTO public.usage_counts AS u (org_id, day, feature, count)
  SELECT p_to, s.day, s.feature, s.count FROM public.usage_counts s WHERE s.org_id = p_from
  ON CONFLICT (org_id, day, feature) DO UPDATE
    SET count = least(u.count + EXCLUDED.count, 5000), updated_at = now();
  DELETE FROM public.usage_counts WHERE org_id = p_from;
  PERFORM public.case_payments_refresh(p_to);
END
$$;

-- Rows already left behind by a join, if any.
UPDATE rf_exchange.preparation p SET practice = c.org_id FROM public.cases c
  WHERE c.id = p.case_id AND c.org_id IS DISTINCT FROM p.practice;
UPDATE rf_exchange.program_log l SET practice = t.org_id FROM public.partners t
  WHERE t.id = l.partner AND t.org_id IS DISTINCT FROM l.practice;

-- Editing a release from an earlier app version cleared its program
-- permission, and editing only the note ended program access.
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
  IF v_exists AND NOT p_release ? 'program_use' THEN
    -- App versions before 1.9.1 do not know this field. Keep it while the same
    -- signature still covers the assessment for the same recipient.
    v_new.program_use := CASE WHEN v_new.client_signed AND v_new.share_assessment
      AND (v_old.signer_contact_id, v_old.signer_name, v_old.signed_on, v_old.recipient_kind, v_old.recipient_partner_id, v_old.recipient_listing_id, v_old.recipient_name)
          IS NOT DISTINCT FROM
          (v_new.signer_contact_id, v_new.signer_name, nullif(p_release ->> 'signed_on', '')::date, v_new.recipient_kind, v_new.recipient_partner_id, v_new.recipient_listing_id, v_new.recipient_name)
      THEN v_old.program_use END;
  ELSE
    v_new.program_use := nullif(p_release ->> 'program_use','');
  END IF;
  IF v_new.program_use IS NOT NULL AND
    (NOT v_new.client_signed OR NOT v_new.share_assessment OR v_new.program_use NOT IN ('clinical','insurance','both'))
  THEN RAISE EXCEPTION 'Check client signature and authorized assessment use' USING ERRCODE='22023'; END IF;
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
      program_use, purpose, signed_on, expires_on, expires_event, signed_how, document_id, note, created_by, updated_by
    ) VALUES (
      v_id, v_org, v_case.id, v_new.signer_contact_id, v_new.signer_name, v_new.signer_relationship, v_new.client_signed,
      v_new.recipient_kind, v_new.recipient_partner_id, v_new.recipient_listing_id, v_new.recipient_org_id, v_new.recipient_name,
      v_new.share_attendance, v_new.share_progress, v_new.share_assessment, v_new.share_treatment_plan, v_new.share_discharge,
      v_new.share_other, v_new.program_use, v_new.purpose, v_new.signed_on, v_new.expires_on, v_new.expires_event, v_new.signed_how,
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
        v_old.share_other, v_old.program_use, v_old.purpose, v_old.signed_on, v_old.expires_on, v_old.expires_event, v_old.signed_how,
        v_old.document_id, v_old.note)
       IS NOT DISTINCT FROM
       (v_new.signer_contact_id, v_new.signer_name, v_new.signer_relationship, v_new.client_signed,
        v_new.recipient_kind, v_new.recipient_partner_id, v_new.recipient_listing_id, v_new.recipient_org_id, v_new.recipient_name,
        v_new.share_attendance, v_new.share_progress, v_new.share_assessment, v_new.share_treatment_plan, v_new.share_discharge,
        v_new.share_other, v_new.program_use, v_new.purpose, v_new.signed_on, v_new.expires_on, v_new.expires_event, v_new.signed_how,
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
      share_other = v_new.share_other, program_use = v_new.program_use, purpose = v_new.purpose, signed_on = v_new.signed_on,
      expires_on = v_new.expires_on, expires_event = v_new.expires_event, signed_how = v_new.signed_how,
      document_id = v_new.document_id, note = v_new.note, updated_by = v_user,
      -- Program access is tied to this time. Filing the signed copy or editing
      -- the internal note changes nothing the client authorized.
      updated_at = CASE WHEN
        (v_old.signer_contact_id, v_old.signer_name, v_old.signer_relationship, v_old.client_signed,
         v_old.recipient_kind, v_old.recipient_partner_id, v_old.recipient_listing_id, v_old.recipient_org_id, v_old.recipient_name,
         v_old.share_attendance, v_old.share_progress, v_old.share_assessment, v_old.share_treatment_plan, v_old.share_discharge,
         v_old.share_other, v_old.program_use, v_old.purpose, v_old.signed_on, v_old.expires_on, v_old.expires_event, v_old.signed_how)
        IS NOT DISTINCT FROM
        (v_new.signer_contact_id, v_new.signer_name, v_new.signer_relationship, v_new.client_signed,
         v_new.recipient_kind, v_new.recipient_partner_id, v_new.recipient_listing_id, v_new.recipient_org_id, v_new.recipient_name,
         v_new.share_attendance, v_new.share_progress, v_new.share_assessment, v_new.share_treatment_plan, v_new.share_discharge,
         v_new.share_other, v_new.program_use, v_new.purpose, v_new.signed_on, v_new.expires_on, v_new.expires_event, v_new.signed_how)
        THEN updated_at ELSE now() END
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

-- An admission dated the same day as an evening event was not counted (the
-- event's UTC day is the next one), and follow-up dates set in a US evening
-- were a day late.
CREATE OR REPLACE FUNCTION public.intervention_desk(p_action text,p_case uuid default null,p_input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=public.current_org_id(); uid uuid:=auth.uid(); c public.cases; b rf_exchange.preparation; latest rf_exchange.pathway;
 k text:=p_input->>'key'; v text:=p_input->>'value'; pid uuid; rid uuid; res jsonb;
 -- The member's own calendar day. The server's UTC day is tomorrow during a US evening.
 today date:=coalesce((p_input->>'today')::date,current_date);
begin
 if today not between current_date-1 and current_date+1 then today:=current_date; end if;
 if uid is null or org is null or jsonb_typeof(p_input) is distinct from 'object' then return null; end if;
 if p_action='alerts' then
   with results as (select distinct on(partner,criterion) partner,criterion,result,at from rf_exchange.program_log
     where practice=org and referral is null order by partner,criterion,at desc)
   select coalesce(jsonb_object_agg(partner,flags),'{}') into res from
    (select partner,jsonb_agg(criterion) flags from results where result='conflict' group by partner) q;
   return res;
 end if;
 if p_action='brief' then
  select jsonb_build_object('owner',public.current_org_role()='owner','conflicts',
    coalesce((select jsonb_agg(jsonb_build_object('id',z.partner,'name',pt.organization,'key',z.criterion)) from
     (select distinct on(partner,criterion) * from rf_exchange.program_log where practice=org and referral is null order by partner,criterion,at desc) z
     join public.partners pt on pt.id=z.partner and pt.org_id=org and not pt.is_sample where z.result='conflict'),'[]'),
    'cases',coalesce(jsonb_agg(jsonb_build_object('id',cc.id,'facts',rf_exchange.support_facts(a.answers,cardinality(a.urgent)>0),
   'event',ev.event,'tasks',ev.tasks,'since',ev.at,'due',pr.next_contact,'checks',pr.checks,'started',pr.started,
   'admitted',ad.admission_day,'submitted',a.submitted_at,'open',cc.status not in ('closed','lost'),
   'first',first_event.at,'firstChecks',first_event.preparation,'declined',refusal.at,'decision',decision.at,
   'converted',exists(select from public.referrals rr where rr.org_id=org and rr.case_id=cc.id and rr.direction='outbound' and not rr.is_sample and rr.admitted and rr.admitted_on between refusal.at::date-1 and refusal.at::date+30),
   'recovery',annual.result)),'[]')) into res
  from public.cases cc left join rf_exchange.preparation pr on pr.case_id=cc.id and pr.practice=org
  left join lateral (select * from rf_exchange.pathway where case_id=pr.case_id order by at desc limit 1) ev on true
  left join lateral (select at,preparation from rf_exchange.pathway where case_id=pr.case_id and event in ('accepted','refused','delayed') order by at limit 1) first_event on true
  left join lateral (select at from rf_exchange.pathway where case_id=pr.case_id and event='refused' order by at limit 1) refusal on true
  left join lateral (select at from rf_exchange.pathway where case_id=pr.case_id and event='accepted' order by at limit 1) decision on true
  left join lateral (select min(coalesce(r.admitted_on,r.referred_on)) as admission_day from public.referrals r where r.case_id=cc.id and r.org_id=org and not r.is_sample and r.direction='outbound' and r.admitted is true and r.admitted_on>=first_event.at::date-1) ad on true
  left join lateral (select l.result from rf_exchange.program_log l join public.referrals r on r.id=l.referral where r.case_id=cc.id and l.practice=org and l.criterion='year' and r.org_id=org and r.admitted is true and r.admitted_on=ad.admission_day and l.at::date>=ad.admission_day+365 order by l.at desc limit 1) annual on true
  left join lateral (select answers,urgent,submitted_at from public.family_assessments where case_id=cc.id and status='submitted' order by submitted_at desc limit 1) a on true
  where cc.org_id=org and not cc.is_sample and (pr.case_id is not null or a.submitted_at is not null);
  return res;
 end if;
 if p_action in ('criteria','verify') then
   pid:=(p_input->>'partner')::uuid;
   if not exists(select from public.partners where id=pid and org_id=org and not is_sample) then return null; end if;
   if p_action='verify' then
     if (k in ('population','specialty','acuity','insurance','availability') and v in ('confirmed','pending','conflict','requested')) is not true then return null; end if;
     perform 1 from public.partners where id=pid and org_id=org for update;
     if (select result from rf_exchange.program_log where practice=org and partner=pid and referral is null and criterion=k order by at desc limit 1)='conflict' and public.current_org_role() is distinct from 'owner' then return null;end if;
     insert into rf_exchange.program_log(practice,partner,criterion,result,actor) values(org,pid,k,v,uid);
   end if;
   return rf_exchange.program_status(org,pid,null);
 end if;
 select * into c from public.cases where id=p_case and org_id=org and not is_sample for share;
 if not found then return null; end if;
 if p_action<>'read' then
   if c.status in ('lost','closed') then return null; end if;
   insert into rf_exchange.preparation(case_id,practice) values(p_case,org) on conflict do nothing;
   select * into b from rf_exchange.preparation where case_id=p_case and practice=org for update;
   if not found or b.version::text is distinct from p_input->>'version' then return null; end if;
   if p_action='check' and k in ('alignment','letters','limits','money','placement','benefits','transport','refusal','coaching') and v in ('review','confirmed','na') then
     update rf_exchange.preparation set checks=checks||jsonb_build_object(k,v) where case_id=p_case;
   elsif p_action='event' and v in ('accepted','refused','delayed','early','completed','returned') then
     insert into rf_exchange.pathway(case_id,event,preparation,actor) values(p_case,v,b.checks,uid);
     update rf_exchange.preparation set next_contact=today+1 where case_id=p_case;
   elsif p_action='task' and k in ('0','1','2') and v in ('open','done') then
     select * into latest from rf_exchange.pathway where case_id=p_case order by at desc limit 1;
     if not found or latest.id::text is distinct from p_input->>'eventId' then return null; end if;
     update rf_exchange.pathway set tasks=tasks||jsonb_build_object(k,v) where id=latest.id;
   elsif p_action='due' and v in ('0','1','3','7','30','90','180','365','clear') then
     update rf_exchange.preparation set next_contact=case when v='clear' then null else today+v::int end where case_id=p_case;
   elsif p_action='track' then
     rid:=(p_input->>'referral')::uuid;
     select r.partner_id into pid from public.referrals r join public.partners pt on pt.id=r.partner_id and pt.org_id=org and not pt.is_sample
     where r.id=rid and r.org_id=org and r.case_id=p_case and r.direction='outbound' and not r.is_sample;
     if pid is null or ((k='decline' and v in ('population','specialty','acuity','insurance','availability','other','clear')) or
       (k in ('0','1','2','3','4','5','6','year') and v in ('yes','no','unknown','na'))) is not true then return null; end if;
     if k='year' and not exists(select from public.referrals where id=rid and admitted is true and admitted_on<=current_date-365) then return null; end if;
     insert into rf_exchange.program_log(practice,partner,referral,criterion,result,actor) values(org,pid,rid,k,v,uid);
   else return null; end if;
   update rf_exchange.preparation set version=version+1,observed=clock_timestamp() where case_id=p_case;
 end if;
 select jsonb_build_object('version',coalesce(pr.version,0),'checks',coalesce(pr.checks,'{}'),'due',pr.next_contact,'started',pr.started,
 'facts',rf_exchange.support_facts(a.answers,cardinality(a.urgent)>0),'submitted',a.submitted_at,
 'people',case when jsonb_typeof(a.answers->'familyMembersParticipating')='array' then jsonb_array_length(a.answers->'familyMembersParticipating') end,
 'history',coalesce((select jsonb_agg(jsonb_build_object('id',x.id,'event',x.event,'tasks',x.tasks,'at',x.at,'checks',x.preparation) order by x.at desc) from rf_exchange.pathway x where x.case_id=pr.case_id),'[]'),
 'programs',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'name',pt.organization,'admission',case when r.admitted then r.admitted_on end,'date',r.referred_on,'partner',pt.id,'log',rf_exchange.program_status(org,pt.id,r.id)) order by r.referred_on desc)
 from public.referrals r join public.partners pt on pt.id=r.partner_id and pt.org_id=org and not pt.is_sample
 where r.case_id=p_case and r.org_id=org and not r.is_sample and r.direction='outbound'),'[]'))
 into res from (select p_case id) base left join rf_exchange.preparation pr on pr.case_id=base.id and pr.practice=org
 left join lateral (select * from public.family_assessments where case_id=base.id and status='submitted' order by submitted_at desc limit 1) a on true;
 return res;
end $$;

-- Asking the same program twice from an earlier app version showed a request
-- and a reminder that were never saved.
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
    -- App versions before 1.9.1 keep the id they sent, so the returned one
    -- would leave them showing a request that does not exist.
    IF NOT p_request ? 'plan_revision' THEN
      RAISE EXCEPTION 'This program already has an open benefits request on this case. Refresh to see it.' USING ERRCODE = '22023';
    END IF;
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

-- Reopening an answered request while a newer one is open failed with a raw
-- database error.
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
  IF v_status IN ('requested', 'pending') AND v_old.status NOT IN ('requested', 'pending') AND v_old.plan_revision IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.vob_requests r
                  WHERE r.org_id = v_org AND r.case_id = v_old.case_id AND r.id <> v_old.id
                    AND r.plan_revision = v_old.plan_revision AND r.status IN ('requested', 'pending')
                    AND r.partner_id IS NOT DISTINCT FROM v_old.partner_id
                    AND (v_old.partner_id IS NOT NULL OR lower(btrim(r.program_name)) = lower(btrim(v_old.program_name)))) THEN
    RAISE EXCEPTION 'A newer request to this program is still open. Record the answer there.' USING ERRCODE = '22023';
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

NOTIFY pgrst, 'reload schema';
COMMIT;
