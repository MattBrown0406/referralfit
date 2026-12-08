-- Discharge and aftercare handoffs (docs/DISCHARGE_HANDOFFS.md).
--
-- When a treatment program discharges a client that a ReferralFit practice
-- placed there, the program sends the discharge and aftercare plan back to
-- that practice, and the practice's case moves into aftercare.
--
-- The link between a program and a practice's client already exists: the
-- practice's outbound referral (referrals, direction 'outbound') on a case,
-- to a partner of the practice linked to the program's Directory listing
-- (partners.global_partner_id), recorded as admitted (admitted = true, or
-- the older outcome 'Placed' with admitted not answered). That is what
-- "placed with this program" means here (discharge_placements). Nothing new
-- matches clients: a referral the practice never linked to the listing, or
-- never recorded as admitted, is not shown to the program.
--
-- 1. discharge_plans: a planned discharge date the program may set early
--    (one per referral, changeable until the handoff is sent).
-- 2. discharge_handoffs: the handoff (one per referral). Append-only: never
--    edited or deleted while its referral exists; the practice's receipt
--    (received_at / received_by) is set once.
-- 3. discharge_handoff_notes: corrections and follow-up notes from the
--    program. Append-only.
-- 4. Program side (center staff with the 'clients' capability: Director,
--    Admissions; never Marketing): list_program_placements,
--    set_planned_discharge, send_discharge_handoff,
--    add_discharge_handoff_note. The program attests that the client signed
--    a release allowing it to share this with the referring practice (who
--    and when are stored).
-- 5. Practice side (every member, Staff included): list_case_discharges,
--    upcoming_planned_discharges, acknowledge_discharge_handoff. Sending
--    writes the case timeline, moves a 'placed' case to 'aftercare', makes
--    a follow-up "Call the family about the aftercare plan" due the next
--    day, and queues a push (kind discharge_handoff, ids only, preference
--    notification_preferences.discharge_handoff, on by default).
-- 6. placement_discharge_outcomes(): per practice and program, each
--    placement with its referral, admit, planned and actual discharge dates
--    and discharge type, for the outcome reports that come next.
--
-- The push kind is added without re-creating notify_enqueue or
-- notification_copy (a parallel feature may re-create them): the kind is
-- appended to whatever list the outbox constraint has, and
-- discharge_push_enqueue applies notify_enqueue's rules itself.
--
-- Old app builds and the old portal never call any of this. They see the
-- follow-up as an ordinary follow-up, the timeline entries as system and
-- status entries, the case in Aftercare, and a push they cannot open (a tap
-- on an unknown kind does nothing).
--
-- Transit-safe: ASCII only, no backslashes.

BEGIN;

-- ===========================================================================
-- 1. Which placements a program sees
-- ===========================================================================

-- Placed clients: the practice's outbound referral on a real (not sample)
-- case to a partner linked to a Directory listing, recorded as admitted.
-- Filter by listing (the program) and/or workspace (the practice).
CREATE OR REPLACE FUNCTION public.discharge_placements(p_listing uuid, p_org uuid)
RETURNS TABLE (referral_id uuid, org_id uuid, case_id uuid, partner_id uuid, global_partner_id uuid,
               client_label text, referred_on date, admitted_on date)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT r.id, r.org_id, r.case_id, p.id, p.global_partner_id, coalesce(r.client_label, ''), r.referred_on, r.admitted_on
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

-- A listing's display name.
CREATE OR REPLACE FUNCTION public.discharge_program_name(p_listing uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce((SELECT coalesce(nullif(btrim(g.organization), ''), nullif(btrim(g.name), ''))
                     FROM public.global_partners g WHERE g.id = p_listing), 'The program')
$$;
REVOKE ALL ON FUNCTION public.discharge_program_name(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.discharge_type_label(p_type text)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE p_type
    WHEN 'completed' THEN 'completed the program'
    WHEN 'stepped_down' THEN 'stepped down to another level of care'
    WHEN 'transferred' THEN 'transferred'
    WHEN 'ama' THEN 'left against advice'
    WHEN 'administrative' THEN 'administrative discharge'
    ELSE coalesce(p_type, '') END
$$;
REVOKE ALL ON FUNCTION public.discharge_type_label(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.discharge_type_label(text) TO authenticated, service_role;

-- ===========================================================================
-- 2. Tables
-- ===========================================================================

CREATE TABLE public.discharge_plans (
  referral_id       uuid PRIMARY KEY REFERENCES public.referrals(id) ON DELETE CASCADE,
  global_partner_id uuid REFERENCES public.global_partners(id) ON DELETE SET NULL,
  planned_on        date NOT NULL,
  set_by            uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  set_at            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.discharge_handoffs (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referral_id            uuid NOT NULL UNIQUE REFERENCES public.referrals(id) ON DELETE CASCADE,
  -- The program's listing that sent it.
  global_partner_id      uuid REFERENCES public.global_partners(id) ON DELETE SET NULL,
  discharged_on          date NOT NULL,
  discharge_type         text NOT NULL CHECK (discharge_type IN ('completed', 'stepped_down', 'transferred', 'ama', 'administrative')),
  next_level_of_care     text NOT NULL DEFAULT '' CHECK (length(next_level_of_care) <= 120),
  next_provider          text NOT NULL DEFAULT '' CHECK (length(next_provider) <= 200),
  next_listing_id        uuid REFERENCES public.global_partners(id) ON DELETE SET NULL,
  aftercare_plan         text NOT NULL CHECK (length(btrim(aftercare_plan)) BETWEEN 1 AND 4000),
  -- [{"on": "2026-12-15", "with": "Dr. Lee, outpatient psychiatry"}], at most 6.
  appointments           jsonb NOT NULL DEFAULT '[]'::jsonb
                         CHECK (jsonb_typeof(appointments) = 'array' AND jsonb_array_length(appointments) <= 6),
  family_recommendations text NOT NULL DEFAULT '' CHECK (length(family_recommendations) <= 4000),
  contact_name           text NOT NULL CHECK (length(btrim(contact_name)) BETWEEN 1 AND 120),
  contact_phone          text NOT NULL CHECK (length(btrim(contact_phone)) BETWEEN 7 AND 40),
  -- The program confirmed the client signed a release allowing it to share
  -- this with the referring practice.
  release_attested_at    timestamptz NOT NULL,
  release_attested_by    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  sent_at                timestamptz NOT NULL DEFAULT now(),
  -- The practice's "Received", once.
  received_at            timestamptz,
  received_by            uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  -- The follow-up made for the practice when it arrived.
  follow_up_id           uuid REFERENCES public.follow_ups(id) ON DELETE SET NULL
);
CREATE INDEX discharge_handoffs_listing_idx ON public.discharge_handoffs (global_partner_id, sent_at DESC);

CREATE TABLE public.discharge_handoff_notes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  handoff_id  uuid NOT NULL REFERENCES public.discharge_handoffs(id) ON DELETE CASCADE,
  body        text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
  created_by  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX discharge_handoff_notes_handoff_idx ON public.discharge_handoff_notes (handoff_id, created_at);

-- Every read and write goes through the functions below.
ALTER TABLE public.discharge_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discharge_handoffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discharge_handoff_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discharge_plans, public.discharge_handoffs, public.discharge_handoff_notes FROM PUBLIC, anon, authenticated;

-- ===========================================================================
-- 3. Append-only
-- ===========================================================================

-- A sent handoff never changes. Let through: the practice's receipt, set
-- once, and a link cleared because the listing, account or follow-up it
-- named was deleted.
CREATE OR REPLACE FUNCTION public.discharge_handoffs_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_links constant text[] := ARRAY['global_partner_id', 'next_listing_id', 'release_attested_by', 'received_by', 'follow_up_id'];
  v_old jsonb := to_jsonb(OLD);
  v_new jsonb := to_jsonb(NEW);
  v_key text;
BEGIN
  FOR v_key IN SELECT jsonb_object_keys(v_new) LOOP
    CONTINUE WHEN v_old -> v_key IS NOT DISTINCT FROM v_new -> v_key;
    CONTINUE WHEN v_key = ANY (v_links) AND v_new -> v_key = 'null'::jsonb;
    CONTINUE WHEN v_key IN ('received_at', 'received_by') AND OLD.received_at IS NULL AND NEW.received_at IS NOT NULL;
    RAISE EXCEPTION 'A sent discharge handoff cannot be changed. Add a note instead.' USING ERRCODE = '42501';
  END LOOP;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.discharge_handoffs_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER discharge_handoffs_guard BEFORE UPDATE ON public.discharge_handoffs
  FOR EACH ROW EXECUTE FUNCTION public.discharge_handoffs_guard();

-- Deleted only with its referral (the referral, the partner, the workspace
-- or the account going), never on its own.
CREATE OR REPLACE FUNCTION public.discharge_handoffs_no_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.referrals r WHERE r.id = OLD.referral_id) THEN
    RAISE EXCEPTION 'A sent discharge handoff cannot be deleted.' USING ERRCODE = '42501';
  END IF;
  RETURN OLD;
END
$$;
REVOKE ALL ON FUNCTION public.discharge_handoffs_no_delete() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER discharge_handoffs_no_delete BEFORE DELETE ON public.discharge_handoffs
  FOR EACH ROW EXECUTE FUNCTION public.discharge_handoffs_no_delete();

CREATE OR REPLACE FUNCTION public.discharge_handoff_notes_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM public.discharge_handoffs h WHERE h.id = OLD.handoff_id) THEN
      RAISE EXCEPTION 'A discharge note cannot be deleted. Add another note instead.' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF (NEW.id, NEW.handoff_id, NEW.body, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.handoff_id, OLD.body, OLD.created_at)
     OR (NEW.created_by IS DISTINCT FROM OLD.created_by AND NEW.created_by IS NOT NULL) THEN
    RAISE EXCEPTION 'A discharge note cannot be changed. Add another note instead.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.discharge_handoff_notes_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER discharge_handoff_notes_guard BEFORE UPDATE OR DELETE ON public.discharge_handoff_notes
  FOR EACH ROW EXECUTE FUNCTION public.discharge_handoff_notes_guard();

-- ===========================================================================
-- 4. The push: kind, preference, enqueue
-- ===========================================================================

ALTER TABLE public.notification_preferences ADD COLUMN IF NOT EXISTS discharge_handoff boolean NOT NULL DEFAULT true;

-- Add the kind to the outbox's list, whatever else is on it.
DO $$
DECLARE
  v_def text;
  v_kinds text[];
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO v_def FROM pg_constraint c
   WHERE c.conrelid = 'public.notification_outbox'::regclass AND c.conname = 'notification_outbox_kind_check';
  SELECT coalesce(array_agg(m[1]), '{}'::text[]) INTO v_kinds FROM regexp_matches(coalesce(v_def, ''), '''([a-z_]+)''', 'g') AS m;
  IF 'discharge_handoff' = ANY (v_kinds) THEN RETURN; END IF;
  v_kinds := v_kinds || 'discharge_handoff'::text;
  ALTER TABLE public.notification_outbox DROP CONSTRAINT IF EXISTS notification_outbox_kind_check;
  EXECUTE format('ALTER TABLE public.notification_outbox ADD CONSTRAINT notification_outbox_kind_check CHECK (kind = ANY (%L::text[]))', v_kinds);
END
$$;

-- notify_enqueue's rules for this kind: the member has push on, wants it,
-- has a device, and the same push is not already waiting. Generic copy;
-- the data is ids only.
CREATE OR REPLACE FUNCTION public.discharge_push_enqueue(p_user_id uuid, p_data jsonb)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_data jsonb := coalesce(p_data, '{}') || jsonb_build_object('kind', 'discharge_handoff', 'user_id', p_user_id);
BEGIN
  IF p_user_id IS NULL THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.notification_preferences n
                  WHERE n.user_id = p_user_id AND n.push_enabled AND n.discharge_handoff) THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.push_tokens t WHERE t.user_id = p_user_id) THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM public.notification_outbox o
              WHERE o.user_id = p_user_id AND o.kind = 'discharge_handoff' AND o.data = v_data
                AND o.sent_at IS NULL AND o.error IS NULL) THEN
    RETURN false;
  END IF;
  INSERT INTO public.notification_outbox (user_id, kind, title, body, data)
  VALUES (p_user_id, 'discharge_handoff', 'Discharge handoff',
          'A program sent a discharge and aftercare update. Open ReferralFit to read it.', v_data);
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION public.discharge_push_enqueue(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- To the case's assignee while a member; otherwise every member.
CREATE OR REPLACE FUNCTION public.discharge_notify_practice(p_case_id uuid, p_handoff_id uuid)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c record;
  v_user uuid;
  v_count integer := 0;
  v_data jsonb := jsonb_build_object('case_id', p_case_id, 'discharge_handoff_id', p_handoff_id);
BEGIN
  SELECT x.org_id, x.assigned_to INTO c FROM public.cases x WHERE x.id = p_case_id;
  IF NOT FOUND THEN RETURN 0; END IF;
  IF c.assigned_to IS NOT NULL AND EXISTS (SELECT 1 FROM public.org_members m WHERE m.org_id = c.org_id AND m.user_id = c.assigned_to) THEN
    IF public.discharge_push_enqueue(c.assigned_to, v_data) THEN v_count := 1; END IF;
    RETURN v_count;
  END IF;
  FOR v_user IN SELECT m.user_id FROM public.org_members m WHERE m.org_id = c.org_id ORDER BY m.user_id LOOP
    IF public.discharge_push_enqueue(v_user, v_data) THEN v_count := v_count + 1; END IF;
  END LOOP;
  RETURN v_count;
END
$$;
REVOKE ALL ON FUNCTION public.discharge_notify_practice(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ===========================================================================
-- 5. Writing on the practice's case
-- ===========================================================================

-- A timeline entry on the practice's case, written as the case's owner with
-- the program's claims cleared (as program_referral_lead does), so no
-- program account is recorded on the practice's rows.
CREATE OR REPLACE FUNCTION public.discharge_case_event(p_case_id uuid, p_referral_id uuid, p_kind text, p_body text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub text := coalesce(current_setting('request.jwt.claim.sub', true), '');
  v_claims text := coalesce(current_setting('request.jwt.claims', true), '');
  c record;
BEGIN
  SELECT x.owner_id, x.org_id INTO c FROM public.cases x WHERE x.id = p_case_id;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
  INSERT INTO public.case_events (owner_id, org_id, case_id, kind, body, referral_id, occurred_at)
  VALUES (c.owner_id, c.org_id, p_case_id, p_kind, left(p_body, 2000), p_referral_id, now());
  PERFORM set_config('request.jwt.claim.sub', v_sub, true);
  PERFORM set_config('request.jwt.claims', v_claims, true);
END
$$;
REVOKE ALL ON FUNCTION public.discharge_case_event(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;

-- A handoff arrived: the follow-up, the timeline, a placed case into
-- aftercare. Returns the follow-up id. The follow-up has no assignee of its
-- own, so it belongs to whoever has the case (docs/TEAM_BASICS.md), and no
-- "assigned to you" push doubles the discharge push. Due the next day in
-- the time zone of whoever has the case (else its owner).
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
BEGIN
  SELECT x.owner_id, x.org_id, x.status, x.assigned_to INTO c FROM public.cases x WHERE x.id = p_case_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT public.email_local_now(p.tz_name, p.tz_offset_minutes)::date INTO v_day
    FROM public.email_preferences p WHERE p.user_id = coalesce(c.assigned_to, c.owner_id);
  v_day := coalesce(v_day, current_date) + 1;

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
  IF c.status = 'placed' THEN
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

-- ===========================================================================
-- 6. The handoff as both sides read it
-- ===========================================================================

CREATE OR REPLACE FUNCTION public.discharge_handoff_json(p_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
           'id', h.id,
           'referral_id', h.referral_id,
           'program_name', public.discharge_program_name(h.global_partner_id),
           'discharged_on', h.discharged_on,
           'discharge_type', h.discharge_type,
           'next_level_of_care', h.next_level_of_care,
           'next_provider', h.next_provider,
           'next_listing_id', h.next_listing_id,
           'next_listing_name', CASE WHEN h.next_listing_id IS NULL THEN NULL ELSE public.discharge_program_name(h.next_listing_id) END,
           'aftercare_plan', h.aftercare_plan,
           'appointments', h.appointments,
           'family_recommendations', h.family_recommendations,
           'contact_name', h.contact_name,
           'contact_phone', h.contact_phone,
           'release_attested_at', h.release_attested_at,
           'sent_at', h.sent_at,
           'received_at', h.received_at,
           'notes', coalesce((SELECT jsonb_agg(jsonb_build_object('id', n.id, 'body', n.body, 'created_at', n.created_at)
                                               ORDER BY n.created_at, n.id)
                                FROM public.discharge_handoff_notes n WHERE n.handoff_id = h.id), '[]'::jsonb))
    FROM public.discharge_handoffs h
   WHERE h.id = p_id
$$;
REVOKE ALL ON FUNCTION public.discharge_handoff_json(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ===========================================================================
-- 7. Program side (Director, Admissions)
-- ===========================================================================

-- The caller's listing when it may see clients, else a refusal.
CREATE OR REPLACE FUNCTION public.discharge_caller_listing()
RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_listing uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000'; END IF;
  v_listing := public.center_listing_for('clients');
  IF v_listing IS NULL THEN
    RAISE EXCEPTION 'Only a program''s Directors and Admissions staff can see its clients' USING ERRCODE = '42501';
  END IF;
  RETURN v_listing;
END
$$;
REVOKE ALL ON FUNCTION public.discharge_caller_listing() FROM PUBLIC, anon, authenticated, service_role;

-- Clients ReferralFit practices placed with the caller's program: still in
-- care (admitted in the last year, no handoff yet) first, then the handoffs
-- sent in the last year. The practice's name and its label for the client
-- (the label its referral packet carried), the referral and admit dates, the
-- planned discharge date, and the handoff with its notes and whether the
-- practice marked it received.
CREATE OR REPLACE FUNCTION public.list_program_placements()
RETURNS TABLE (referral_id uuid, practice_name text, client_label text, referred_on date, admitted_on date,
               planned_discharge_on date, handoff jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_listing uuid := public.discharge_caller_listing();
BEGIN
  RETURN QUERY
  SELECT d.referral_id, public.placement_practice_name(d.org_id), d.client_label, d.referred_on, d.admitted_on,
         pl.planned_on, CASE WHEN h.id IS NULL THEN NULL ELSE public.discharge_handoff_json(h.id) END
    FROM public.discharge_placements(v_listing, NULL) d
    LEFT JOIN public.discharge_plans pl ON pl.referral_id = d.referral_id
    LEFT JOIN public.discharge_handoffs h ON h.referral_id = d.referral_id
   WHERE (h.id IS NULL AND coalesce(d.admitted_on, d.referred_on) >= current_date - 365)
      OR (h.id IS NOT NULL AND h.sent_at >= now() - interval '365 days')
   ORDER BY (h.id IS NOT NULL), pl.planned_on NULLS LAST, h.sent_at DESC NULLS LAST,
            coalesce(d.admitted_on, d.referred_on) DESC, d.referral_id
   LIMIT 300;
END
$$;
REVOKE ALL ON FUNCTION public.list_program_placements() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_program_placements() TO authenticated;

-- The placement on the caller's program, locked, or P0002.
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
   WHERE d.referral_id = p_referral_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This client is not on your list. The practice may have changed its record.' USING ERRCODE = 'P0002';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION public.discharge_caller_placement(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Set, change or clear (null) the planned discharge date. Only until the
-- handoff is sent. The practice's timeline says so; no push.
CREATE OR REPLACE FUNCTION public.set_planned_discharge(p_referral_id uuid, p_planned_on date)
RETURNS date
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  d record;
  v_old date;
  v_program text;
BEGIN
  SELECT * INTO d FROM public.discharge_caller_placement(p_referral_id);
  IF EXISTS (SELECT 1 FROM public.discharge_handoffs h WHERE h.referral_id = d.referral_id) THEN
    RAISE EXCEPTION 'The discharge handoff was already sent for this client.' USING ERRCODE = '22023';
  END IF;
  IF p_planned_on IS NOT NULL AND (p_planned_on < current_date - 1 OR p_planned_on > current_date + 366) THEN
    RAISE EXCEPTION 'Pick a planned discharge date from today to a year from now.' USING ERRCODE = '22023';
  END IF;
  SELECT pl.planned_on INTO v_old FROM public.discharge_plans pl WHERE pl.referral_id = d.referral_id FOR UPDATE;
  IF v_old IS NOT DISTINCT FROM p_planned_on THEN RETURN p_planned_on; END IF;
  v_program := public.discharge_program_name(d.global_partner_id);
  IF p_planned_on IS NULL THEN
    DELETE FROM public.discharge_plans WHERE referral_id = d.referral_id;
    PERFORM public.discharge_case_event(d.case_id, d.referral_id, 'system',
      v_program || ' removed its planned discharge date.');
  ELSE
    INSERT INTO public.discharge_plans (referral_id, global_partner_id, planned_on, set_by, set_at)
    VALUES (d.referral_id, d.global_partner_id, p_planned_on, auth.uid(), now())
    ON CONFLICT (referral_id) DO UPDATE
      SET planned_on = EXCLUDED.planned_on, global_partner_id = EXCLUDED.global_partner_id,
          set_by = EXCLUDED.set_by, set_at = EXCLUDED.set_at;
    PERFORM public.discharge_case_event(d.case_id, d.referral_id, 'system',
      v_program || ' plans to discharge the client on ' || public.case_release_day(p_planned_on)
        || CASE WHEN v_old IS NOT NULL THEN ' (was ' || public.case_release_day(v_old) || ').' ELSE '.' END);
  END IF;
  RETURN p_planned_on;
END
$$;
REVOKE ALL ON FUNCTION public.set_planned_discharge(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_planned_discharge(uuid, date) TO authenticated;

-- Normalized follow-up appointments, or a refusal.
CREATE OR REPLACE FUNCTION public.discharge_appointments(p_value jsonb)
RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog
AS $$
DECLARE
  v_item jsonb;
  v_out jsonb := '[]'::jsonb;
  v_on date;
  v_with text;
BEGIN
  IF p_value IS NULL OR p_value = 'null'::jsonb THEN RETURN '[]'::jsonb; END IF;
  IF jsonb_typeof(p_value) <> 'array' THEN
    RAISE EXCEPTION 'Follow-up appointments must be a list' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_value) > 6 THEN
    RAISE EXCEPTION 'Add at most 6 follow-up appointments' USING ERRCODE = '22023';
  END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_value) LOOP
    v_with := btrim(coalesce(v_item ->> 'with', ''));
    BEGIN
      v_on := nullif(v_item ->> 'on', '')::date;
    EXCEPTION WHEN OTHERS THEN
      v_on := NULL;
    END;
    IF v_on IS NULL OR v_with = '' THEN
      RAISE EXCEPTION 'Each follow-up appointment needs a date and who it is with' USING ERRCODE = '22023';
    END IF;
    IF length(v_with) > 200 THEN
      RAISE EXCEPTION 'Keep who the appointment is with under 200 characters' USING ERRCODE = '22023';
    END IF;
    v_out := v_out || jsonb_build_array(jsonb_build_object('on', v_on, 'with', v_with));
  END LOOP;
  RETURN v_out;
END
$$;
REVOKE ALL ON FUNCTION public.discharge_appointments(jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Send the handoff. p_handoff: id (made by the portal, so a retry does not
-- send twice), discharged_on, discharge_type, next_level_of_care,
-- next_provider, next_listing_id, aftercare_plan, appointments,
-- family_recommendations, contact_name, contact_phone, release_attested
-- (must be true). One per client: a replay with the same id returns it; any
-- other second send is refused (add a note to correct it). Returns the id.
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

  PERFORM public.discharge_notify_practice(d.case_id, v_id);
  RETURN v_id;
END
$$;
REVOKE ALL ON FUNCTION public.send_discharge_handoff(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_discharge_handoff(uuid, jsonb) TO authenticated;

-- A correction or addition to a sent handoff. Written to the practice's
-- timeline and pushed like the handoff. A replay with the same id returns it.
CREATE OR REPLACE FUNCTION public.add_discharge_handoff_note(p_handoff_id uuid, p_body text, p_id uuid DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid := coalesce(p_id, gen_random_uuid());
  v_body text := btrim(coalesce(p_body, ''));
  v_referral uuid;
  d record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000'; END IF;
  SELECT h.referral_id INTO v_referral FROM public.discharge_handoffs h WHERE h.id = p_handoff_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Discharge handoff not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO d FROM public.discharge_caller_placement(v_referral);
  IF EXISTS (SELECT 1 FROM public.discharge_handoff_notes n WHERE n.id = v_id) THEN
    IF EXISTS (SELECT 1 FROM public.discharge_handoff_notes n WHERE n.id = v_id AND n.handoff_id = p_handoff_id) THEN
      RETURN v_id;
    END IF;
    RAISE EXCEPTION 'Discharge details are not valid' USING ERRCODE = '22023';
  END IF;
  IF v_body = '' THEN RAISE EXCEPTION 'Write the note' USING ERRCODE = '22023'; END IF;
  IF length(v_body) > 2000 THEN RAISE EXCEPTION 'Keep the note under 2,000 characters' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.discharge_handoff_notes (id, handoff_id, body, created_by) VALUES (v_id, p_handoff_id, v_body, auth.uid());
  PERFORM public.discharge_case_event(d.case_id, d.referral_id, 'system',
    'Note from ' || public.discharge_program_name(d.global_partner_id) || ' on the discharge handoff: ' || left(v_body, 1000));
  PERFORM public.discharge_notify_practice(d.case_id, p_handoff_id);
  RETURN v_id;
END
$$;
REVOKE ALL ON FUNCTION public.add_discharge_handoff_note(uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_discharge_handoff_note(uuid, text, uuid) TO authenticated;

-- ===========================================================================
-- 8. Practice side (every member)
-- ===========================================================================

-- The programs on this case that set a planned discharge date or sent a
-- handoff. A case outside the caller's workspace returns nothing.
CREATE OR REPLACE FUNCTION public.list_case_discharges(p_case_id uuid)
RETURNS TABLE (referral_id uuid, global_partner_id uuid, program_name text, planned_discharge_on date,
               planned_set_at timestamptz, handoff jsonb, received_by uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT d.referral_id, d.global_partner_id, public.discharge_program_name(coalesce(h.global_partner_id, d.global_partner_id)),
         pl.planned_on, pl.set_at, CASE WHEN h.id IS NULL THEN NULL ELSE public.discharge_handoff_json(h.id) END,
         h.received_by
    FROM public.discharge_placements(NULL, public.current_org_id()) d
    LEFT JOIN public.discharge_plans pl ON pl.referral_id = d.referral_id
    LEFT JOIN public.discharge_handoffs h ON h.referral_id = d.referral_id
   WHERE auth.uid() IS NOT NULL
     AND d.org_id = public.current_org_id()
     AND d.case_id = p_case_id
     AND (pl.referral_id IS NOT NULL OR h.id IS NOT NULL)
   ORDER BY h.sent_at DESC NULLS FIRST, pl.planned_on, d.referral_id
$$;
REVOKE ALL ON FUNCTION public.list_case_discharges(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_case_discharges(uuid) TO authenticated;

-- Planned discharges with no handoff yet, from yesterday to eight days out
-- (the server's day; the app keeps today to seven days out in the member's
-- own day), on open cases of the caller's workspace.
CREATE OR REPLACE FUNCTION public.upcoming_planned_discharges()
RETURNS TABLE (case_id uuid, referral_id uuid, program_name text, planned_on date, assigned_to uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT d.case_id, d.referral_id, public.discharge_program_name(d.global_partner_id), pl.planned_on, c.assigned_to
    FROM public.discharge_placements(NULL, public.current_org_id()) d
    JOIN public.discharge_plans pl ON pl.referral_id = d.referral_id
    JOIN public.cases c ON c.id = d.case_id
   WHERE auth.uid() IS NOT NULL
     AND d.org_id = public.current_org_id()
     AND NOT EXISTS (SELECT 1 FROM public.discharge_handoffs h WHERE h.referral_id = d.referral_id)
     AND c.status NOT IN ('closed', 'lost')
     AND pl.planned_on BETWEEN current_date - 1 AND current_date + 8
   ORDER BY pl.planned_on, d.case_id
   LIMIT 100
$$;
REVOKE ALL ON FUNCTION public.upcoming_planned_discharges() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upcoming_planned_discharges() TO authenticated;

-- "Received": the program then sees "Received by <practice>". Once; again
-- returns the first time.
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
    JOIN public.discharge_placements(NULL, public.current_org_id()) d ON d.referral_id = x.referral_id
   WHERE x.id = p_handoff_id
     AND d.org_id = public.current_org_id()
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
-- 9. The read for outcome reports
-- ===========================================================================

-- Every placement (as defined by discharge_placements) with what is known
-- about its discharge, one row per placement:
--   a practice member      its own workspace's placements (case_id included)
--   program Director or    its own program's placements from every practice
--   Admissions             (case_id null: the practice's internal id)
--   the service role       everything (case_id included)
-- Anyone else gets nothing. Aggregate reports for Marketing should count
-- from this in a function of their own that checks 'counts'.
CREATE OR REPLACE FUNCTION public.placement_discharge_outcomes()
RETURNS TABLE (practice_org_id uuid, practice_name text, global_partner_id uuid, program_name text,
               referral_id uuid, case_id uuid, referred_on date, admitted_on date, planned_discharge_on date,
               discharged_on date, discharge_type text, next_level_of_care text, handoff_sent_at timestamptz,
               received_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_org uuid;
  v_listing uuid;
  v_server boolean := auth.uid() IS NULL;
BEGIN
  IF NOT v_server THEN
    v_org := public.current_org_id();
    v_listing := public.center_listing_for('clients');
    IF v_org IS NULL AND v_listing IS NULL THEN RETURN; END IF;
  END IF;
  RETURN QUERY
  SELECT d.org_id, public.placement_practice_name(d.org_id), d.global_partner_id,
         public.discharge_program_name(d.global_partner_id), d.referral_id,
         CASE WHEN v_server OR d.org_id = v_org THEN d.case_id END,
         d.referred_on, d.admitted_on, pl.planned_on, h.discharged_on, h.discharge_type, h.next_level_of_care,
         h.sent_at, h.received_at
    FROM public.discharge_placements(NULL, NULL) d
    LEFT JOIN public.discharge_plans pl ON pl.referral_id = d.referral_id
    LEFT JOIN public.discharge_handoffs h ON h.referral_id = d.referral_id
   WHERE v_server OR d.org_id = v_org OR d.global_partner_id = v_listing
   ORDER BY coalesce(d.admitted_on, d.referred_on) DESC, d.referral_id;
END
$$;
REVOKE ALL ON FUNCTION public.placement_discharge_outcomes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.placement_discharge_outcomes() TO authenticated, service_role;

COMMIT;
