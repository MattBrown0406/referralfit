-- Releases of information (ROIs) on a case (docs/RELEASES.md).
--
-- Per case: who signed (the client or a family member), who may receive the
-- information (a partner in the practice's network, a Directory listing,
-- another ReferralFit practice, or a name typed in), what may be shared,
-- the purpose, signed date, expiration (a date, an event, or both), how it
-- was signed, the signed copy (an existing case document), and revocation.
-- ReferralFit tracks releases; the signed document is the legal record.
--
-- 1. case_releases: practice workspace scoped. Every member reads (RLS);
--    writes only through save_case_release and revoke_case_release, so each
--    change lands on the timeline in the same transaction.
-- 2. Revocation is one way: a revoked release never changes again (trigger),
--    and the open reminder for it is skipped.
-- 3. case_release_status(revoked_at, expires_on, today): active, expiring
--    (expires within 30 days), expired, revoked. The app mirrors it
--    (src/lib/case-release-rules.ts).
-- 4. A follow-up reminder before a release expires (14 days before, or the
--    day it is saved when that is later), an ordinary follow_ups row of kind
--    follow_up on the case, so it shows on Today in every app build.
-- 5. case_release_active(case, recipient org, recipient listing, scope): the
--    stable gate later features (a shared case team, a discharge handoff)
--    call before sharing anything. Client-signed, unrevoked, in date, for
--    that recipient, covering that scope.
-- 6. list_case_releases(case): the read the app uses.
--
-- Old app builds never read or write case_releases. They see the reminder as
-- an ordinary follow-up and the timeline entries as system entries.
--
-- Transit-safe: ASCII only, no backslashes.

BEGIN;

-- ===========================================================================
-- 1. The table
-- ===========================================================================

CREATE TABLE public.case_releases (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id               uuid NOT NULL,
  case_id              uuid NOT NULL,
  -- Who signed. The contact is a link; the name and relationship are kept as
  -- signed, so the record still reads right if the contact is edited or
  -- removed.
  signer_contact_id    uuid REFERENCES public.case_contacts(id) ON DELETE SET NULL,
  signer_name          text NOT NULL CHECK (length(btrim(signer_name)) BETWEEN 1 AND 120),
  signer_relationship  text NOT NULL DEFAULT '' CHECK (length(signer_relationship) <= 60),
  -- The client's own release is what permits sharing the client's
  -- treatment information.
  client_signed        boolean NOT NULL,
  -- Who may receive it. recipient_kind is what the member picked; the ids
  -- are filled in from it (a partner's Directory listing, a listing's
  -- practice workspace) so the gate can match however it was entered.
  recipient_kind       text NOT NULL CHECK (recipient_kind IN ('partner', 'listing', 'practice', 'other')),
  recipient_partner_id uuid REFERENCES public.partners(id) ON DELETE SET NULL,
  recipient_listing_id uuid REFERENCES public.global_partners(id) ON DELETE SET NULL,
  recipient_org_id     uuid REFERENCES public.orgs(id) ON DELETE SET NULL,
  recipient_name       text NOT NULL CHECK (length(btrim(recipient_name)) BETWEEN 1 AND 200),
  -- What may be shared.
  share_attendance     boolean NOT NULL DEFAULT false,
  share_progress       boolean NOT NULL DEFAULT false,
  share_assessment     boolean NOT NULL DEFAULT false,
  share_treatment_plan boolean NOT NULL DEFAULT false,
  share_discharge      boolean NOT NULL DEFAULT false,
  share_other          text NOT NULL DEFAULT '' CHECK (length(share_other) <= 300),
  purpose              text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 1 AND 300),
  signed_on            date NOT NULL,
  expires_on           date,
  expires_event        text NOT NULL DEFAULT '' CHECK (length(expires_event) <= 200),
  signed_how           text NOT NULL CHECK (signed_how IN ('paper', 'e_signature')),
  document_id          uuid REFERENCES public.case_documents(id) ON DELETE SET NULL,
  note                 text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  revoked_at           timestamptz,
  revoked_by           uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  revoke_note          text NOT NULL DEFAULT '' CHECK (length(revoke_note) <= 500),
  -- The reminder before it expires, and the expiry it was made for.
  reminder_follow_up_id uuid REFERENCES public.follow_ups(id) ON DELETE SET NULL,
  reminder_expires_on  date,
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  updated_by           uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  CONSTRAINT case_releases_scope_check CHECK (
    share_attendance OR share_progress OR share_assessment OR share_treatment_plan OR share_discharge
    OR length(btrim(share_other)) > 0),
  CONSTRAINT case_releases_expiry_check CHECK (expires_on IS NOT NULL OR length(btrim(expires_event)) > 0),
  CONSTRAINT case_releases_expiry_order_check CHECK (expires_on IS NULL OR expires_on >= signed_on),
  CONSTRAINT case_releases_revoked_check CHECK (revoked_at IS NOT NULL OR (revoked_by IS NULL AND revoke_note = '')),
  -- Like case_engagements (20261203100000): the row follows its case when a
  -- workspace moves (org_move_workspace_rows updates cases.org_id), and goes
  -- with it when the case is deleted.
  CONSTRAINT case_releases_case_org_fk FOREIGN KEY (case_id, org_id) REFERENCES public.cases (id, org_id)
    ON UPDATE CASCADE ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE
);
CREATE INDEX case_releases_case_idx ON public.case_releases (org_id, case_id);
CREATE INDEX case_releases_listing_idx ON public.case_releases (recipient_listing_id) WHERE recipient_listing_id IS NOT NULL;
CREATE INDEX case_releases_recipient_org_idx ON public.case_releases (recipient_org_id) WHERE recipient_org_id IS NOT NULL;
CREATE INDEX case_releases_partner_idx ON public.case_releases (recipient_partner_id) WHERE recipient_partner_id IS NOT NULL;

ALTER TABLE public.case_releases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.case_releases FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.case_releases TO authenticated;
CREATE POLICY "case_releases: org read" ON public.case_releases
  FOR SELECT TO authenticated USING (org_id = public.current_org_id());

-- ===========================================================================
-- 2. Revocation is one way
-- ===========================================================================

-- A revoked release never changes again: not its content, not its
-- revocation. Only what the database itself does is let through: a
-- workspace move (org_id) and a link cleared because the contact, document,
-- partner, listing, practice, reminder or account it named was deleted.
-- Revocation itself can only set revoked_at once.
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
    RAISE EXCEPTION 'A revoked release cannot be changed. Add a new release instead.'
      USING ERRCODE = '42501', HINT = 'revoked';
  END LOOP;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.case_releases_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER case_releases_guard BEFORE UPDATE ON public.case_releases
  FOR EACH ROW EXECUTE FUNCTION public.case_releases_guard();

-- ===========================================================================
-- 3. Status
-- ===========================================================================

-- Valid through expires_on (inclusive). An expiration by event only has no
-- date to pass: it stays active until a date is entered or it is revoked.
CREATE OR REPLACE FUNCTION public.case_release_status(p_revoked_at timestamptz, p_expires_on date, p_today date DEFAULT current_date)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE
           WHEN p_revoked_at IS NOT NULL THEN 'revoked'
           WHEN p_expires_on IS NOT NULL AND p_expires_on < p_today THEN 'expired'
           WHEN p_expires_on IS NOT NULL AND p_expires_on <= p_today + 30 THEN 'expiring'
           ELSE 'active'
         END
$$;
REVOKE ALL ON FUNCTION public.case_release_status(timestamptz, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.case_release_status(timestamptz, date, date) TO authenticated, service_role;

-- "Mar 5, 2027" for timeline entries and reminder titles.
CREATE OR REPLACE FUNCTION public.case_release_day(p_day date)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $$ SELECT to_char(p_day, 'Mon FMDD, YYYY') $$;
REVOKE ALL ON FUNCTION public.case_release_day(date) FROM PUBLIC, anon, authenticated;

-- ===========================================================================
-- 4. The reminder before a release expires
-- ===========================================================================

-- Keeps the release's reminder in step with it:
--   * revoked, no expiry date, or already past it: an open reminder is
--     skipped; nothing new is made;
--   * an open reminder: its title and due date follow the expiry;
--   * otherwise a new reminder, unless one was already made for this same
--     expiry (done, skipped, or deleted by a member: not made again).
-- Due 14 days before the expiry, or today when that is later.
CREATE OR REPLACE FUNCTION public.case_release_sync_reminder(p_release_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r public.case_releases%ROWTYPE;
  v_open boolean := false;
  v_due date;
  v_title text;
  v_id uuid;
BEGIN
  SELECT * INTO r FROM public.case_releases WHERE id = p_release_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF r.reminder_follow_up_id IS NOT NULL THEN
    SELECT f.status = 'open' INTO v_open FROM public.follow_ups f WHERE f.id = r.reminder_follow_up_id;
    v_open := coalesce(v_open, false);
  END IF;
  IF r.revoked_at IS NOT NULL OR r.expires_on IS NULL OR r.expires_on < current_date THEN
    IF v_open THEN
      UPDATE public.follow_ups SET status = 'skipped', completed_at = now()
       WHERE id = r.reminder_follow_up_id AND status = 'open';
    END IF;
    RETURN;
  END IF;
  v_due := greatest(current_date, r.expires_on - 14);
  v_title := 'Release for ' || left(btrim(r.recipient_name), 80) || ' expires ' || public.case_release_day(r.expires_on);
  IF v_open THEN
    UPDATE public.follow_ups SET title = v_title, due_on = v_due
     WHERE id = r.reminder_follow_up_id AND (title IS DISTINCT FROM v_title OR due_on IS DISTINCT FROM v_due);
    UPDATE public.case_releases SET reminder_expires_on = r.expires_on
     WHERE id = r.id AND reminder_expires_on IS DISTINCT FROM r.expires_on;
    RETURN;
  END IF;
  IF r.reminder_expires_on IS NOT DISTINCT FROM r.expires_on THEN RETURN; END IF;
  -- auth.uid() is the member saving the release (set_row_org_from_owner
  -- requires it). No assignee: it belongs to whoever the case is assigned to.
  INSERT INTO public.follow_ups (owner_id, org_id, case_id, title, due_on, kind, status, note)
  VALUES (auth.uid(), r.org_id, r.case_id, v_title, v_due, 'follow_up', 'open',
          'Ask about renewing the release before it expires.')
  RETURNING id INTO v_id;
  UPDATE public.case_releases SET reminder_follow_up_id = v_id, reminder_expires_on = r.expires_on WHERE id = r.id;
END
$$;
REVOKE ALL ON FUNCTION public.case_release_sync_reminder(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ===========================================================================
-- 5. Save (add or edit) and revoke
-- ===========================================================================

-- Who may receive it, resolved in the caller's workspace:
--   partner  a partner of this workspace; its Directory listing and that
--            listing's practice workspace come along when it has them
--   listing  a live Directory listing; claimed by a practice workspace, it is
--            stored as kind practice with that workspace
--   other    a name typed in, nothing linked
CREATE OR REPLACE FUNCTION public.case_release_recipient(p_org uuid, p_kind text, p_partner uuid, p_listing uuid, p_name text,
  OUT kind text, OUT partner_id uuid, OUT listing_id uuid, OUT org_id uuid, OUT name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_partner record;
  v_listing record;
BEGIN
  IF p_kind = 'partner' THEN
    SELECT p.id, p.is_sample, p.global_partner_id, coalesce(nullif(btrim(p.organization), ''), btrim(p.name)) AS label
      INTO v_partner FROM public.partners p WHERE p.id = p_partner AND p.org_id = p_org;
    IF NOT FOUND THEN RAISE EXCEPTION 'Pick a program or person from your network' USING ERRCODE = '22023'; END IF;
    IF v_partner.is_sample THEN
      RAISE EXCEPTION 'This is sample data. Pick a real program or person.' USING ERRCODE = '22023';
    END IF;
    kind := 'partner';
    partner_id := v_partner.id;
    listing_id := v_partner.global_partner_id;
    SELECT g.owner_org_id INTO org_id FROM public.global_partners g WHERE g.id = listing_id;
    name := v_partner.label;
  ELSIF p_kind IN ('listing', 'practice') THEN
    SELECT g.id, g.owner_org_id, coalesce(nullif(btrim(g.organization), ''), btrim(g.name)) AS label
      INTO v_listing FROM public.global_partners g WHERE g.id = p_listing AND g.status = 'active';
    IF NOT FOUND THEN RAISE EXCEPTION 'That Directory listing is not available' USING ERRCODE = '22023'; END IF;
    IF v_listing.owner_org_id = p_org THEN
      RAISE EXCEPTION 'That listing is your own practice' USING ERRCODE = '22023';
    END IF;
    kind := CASE WHEN v_listing.owner_org_id IS NOT NULL THEN 'practice' ELSE 'listing' END;
    listing_id := v_listing.id;
    org_id := v_listing.owner_org_id;
    name := v_listing.label;
  ELSIF p_kind = 'other' THEN
    kind := 'other';
    name := btrim(coalesce(p_name, ''));
    IF name = '' THEN RAISE EXCEPTION 'Enter who may receive the information' USING ERRCODE = '22023'; END IF;
  ELSE
    RAISE EXCEPTION 'Choose who may receive the information' USING ERRCODE = '22023';
  END IF;
  name := left(name, 200);
END
$$;
REVOKE ALL ON FUNCTION public.case_release_recipient(uuid, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- "through Mar 5, 2027", "until discharge", or both.
CREATE OR REPLACE FUNCTION public.case_release_until(p_expires_on date, p_event text)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
           WHEN p_expires_on IS NOT NULL AND btrim(coalesce(p_event, '')) <> ''
             THEN 'through ' || public.case_release_day(p_expires_on) || ' or ' || btrim(p_event) || ', whichever is first'
           WHEN p_expires_on IS NOT NULL THEN 'through ' || public.case_release_day(p_expires_on)
           ELSE 'until ' || btrim(coalesce(p_event, ''))
         END
$$;
REVOKE ALL ON FUNCTION public.case_release_until(date, text) FROM PUBLIC, anon, authenticated, service_role;

-- Add or edit a release. p_release carries the fields by column name, plus
-- recipient_kind / recipient_partner_id / recipient_listing_id /
-- recipient_name for the recipient. An id the client made (so a retry does
-- not add a second release) is used when it is new; an id already saved in
-- this workspace edits that release. A revoked release is never edited.
-- Returns the release id. An edit that changes nothing writes nothing.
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

  SELECT * INTO v_to FROM public.case_release_recipient(v_org, p_release ->> 'recipient_kind',
    nullif(p_release ->> 'recipient_partner_id', '')::uuid, nullif(p_release ->> 'recipient_listing_id', '')::uuid,
    p_release ->> 'recipient_name');
  v_new.recipient_kind := v_to.kind;
  v_new.recipient_partner_id := v_to.partner_id;
  v_new.recipient_listing_id := v_to.listing_id;
  v_new.recipient_org_id := v_to.org_id;
  v_new.recipient_name := v_to.name;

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

-- Record that the release was revoked. One way: there is no un-revoke, and a
-- revoked release is never edited (add a new release instead). Running it
-- again changes nothing and returns the first revocation's time. The open
-- reminder is skipped and the timeline says so.
CREATE OR REPLACE FUNCTION public.revoke_case_release(p_release_id uuid, p_note text DEFAULT '')
RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid := public.current_org_id();
  r public.case_releases%ROWTYPE;
  v_note text := left(btrim(coalesce(p_note, '')), 500);
  v_at timestamptz := now();
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000'; END IF;
  SELECT * INTO r FROM public.case_releases WHERE id = p_release_id AND org_id = v_org FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Release not found' USING ERRCODE = 'P0002'; END IF;
  IF r.revoked_at IS NOT NULL THEN RETURN r.revoked_at; END IF;
  UPDATE public.case_releases
     SET revoked_at = v_at, revoked_by = v_user, revoke_note = v_note, updated_at = v_at, updated_by = v_user
   WHERE id = r.id;
  INSERT INTO public.case_events (owner_id, org_id, case_id, kind, body, occurred_at)
  VALUES (v_user, r.org_id, r.case_id, 'system',
          'Release for ' || r.recipient_name || ' revoked' || CASE WHEN v_note <> '' THEN ': ' || v_note ELSE '' END,
          v_at);
  PERFORM public.case_release_sync_reminder(r.id);
  RETURN v_at;
END
$$;
REVOKE ALL ON FUNCTION public.revoke_case_release(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_case_release(uuid, text) TO authenticated;

-- ===========================================================================
-- 6. The read the app uses
-- ===========================================================================

-- The case's releases, newest first, with the derived status (today on the
-- server; the app derives it again with the member's own day), the signed
-- copy's label, and whether the recipient is a practice on ReferralFit. A
-- case outside the caller's workspace returns nothing.
CREATE OR REPLACE FUNCTION public.list_case_releases(p_case_id uuid)
RETURNS TABLE (
  id uuid, case_id uuid, signer_contact_id uuid, signer_name text, signer_relationship text, client_signed boolean,
  recipient_kind text, recipient_partner_id uuid, recipient_listing_id uuid, recipient_org_id uuid, recipient_name text,
  share_attendance boolean, share_progress boolean, share_assessment boolean, share_treatment_plan boolean,
  share_discharge boolean, share_other text, purpose text, signed_on date, expires_on date, expires_event text,
  signed_how text, document_id uuid, document_label text, note text, revoked_at timestamptz, revoked_by uuid,
  revoke_note text, reminder_follow_up_id uuid, created_at timestamptz, created_by uuid, updated_at timestamptz,
  updated_by uuid, status text
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT r.id, r.case_id, r.signer_contact_id, r.signer_name, r.signer_relationship, r.client_signed,
         r.recipient_kind, r.recipient_partner_id, coalesce(r.recipient_listing_id, p.global_partner_id),
         CASE WHEN g.id IS NOT NULL THEN g.owner_org_id ELSE r.recipient_org_id END, r.recipient_name,
         r.share_attendance, r.share_progress, r.share_assessment, r.share_treatment_plan,
         r.share_discharge, r.share_other, r.purpose, r.signed_on, r.expires_on, r.expires_event,
         r.signed_how, r.document_id, d.label, r.note, r.revoked_at, r.revoked_by,
         r.revoke_note, r.reminder_follow_up_id, r.created_at, r.created_by, r.updated_at,
         r.updated_by, public.case_release_status(r.revoked_at, r.expires_on, current_date)
    FROM public.case_releases r
    LEFT JOIN public.partners p ON p.id = r.recipient_partner_id AND p.org_id = r.org_id
    LEFT JOIN public.global_partners g ON g.id = coalesce(r.recipient_listing_id, p.global_partner_id)
    LEFT JOIN public.case_documents d ON d.id = r.document_id AND d.org_id = r.org_id
   WHERE r.case_id = p_case_id
     AND r.org_id = public.current_org_id()
     AND auth.uid() IS NOT NULL
   ORDER BY r.signed_on DESC, r.created_at DESC
$$;
REVOKE ALL ON FUNCTION public.list_case_releases(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_case_releases(uuid) TO authenticated;

-- ===========================================================================
-- 7. The gate for later features
-- ===========================================================================

-- Is there a release on this case that lets the case's practice share with
-- this recipient now? True only when one release is all of:
--   * signed by the client (client_signed): the client's own release is what
--     permits sharing the client's treatment information; a family member's
--     release never opens this gate;
--   * not revoked, signed on or before today, and not expired (valid through
--     expires_on; a release that ends on an event only, with no date, counts
--     until a date is entered or it is revoked). Today is the server's day
--     (UTC);
--   * for this recipient: its practice workspace equals p_recipient_org, or
--     its Directory listing equals p_recipient_listing. The workspace and
--     listing are read live: a partner's listing, and a listing's practice
--     workspace, count as they are now. With both null the answer is false;
--   * covering p_scope when one is given: 'attendance', 'progress',
--     'assessment', 'treatment_plan', 'discharge' or 'other' (any text in
--     Other). Null means any scope. Anything else is an error (22023).
-- Who may ask: a member of the case's workspace (about any recipient), a
-- member of the recipient workspace about itself (p_recipient_org must be
-- their own workspace; p_recipient_listing is then ignored), or the server
-- (service role, no signed-in user). Anyone else gets false, and so does a
-- case that does not exist.
CREATE OR REPLACE FUNCTION public.case_release_active(
  p_case_id uuid,
  p_recipient_org uuid DEFAULT NULL,
  p_recipient_listing uuid DEFAULT NULL,
  p_scope text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_case_org uuid;
  v_caller_org uuid;
  v_listing uuid := p_recipient_listing;
BEGIN
  IF p_scope IS NOT NULL AND p_scope NOT IN ('attendance', 'progress', 'assessment', 'treatment_plan', 'discharge', 'other') THEN
    RAISE EXCEPTION 'Unknown release scope: %', p_scope USING ERRCODE = '22023';
  END IF;
  IF p_case_id IS NULL OR (p_recipient_org IS NULL AND p_recipient_listing IS NULL) THEN RETURN false; END IF;
  SELECT c.org_id INTO v_case_org FROM public.cases c WHERE c.id = p_case_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF auth.uid() IS NOT NULL THEN
    v_caller_org := public.current_org_id();
    IF v_caller_org IS NULL THEN RETURN false; END IF;
    IF v_caller_org IS DISTINCT FROM v_case_org THEN
      IF p_recipient_org IS DISTINCT FROM v_caller_org THEN RETURN false; END IF;
      v_listing := NULL;
    END IF;
  END IF;
  RETURN EXISTS (
    SELECT 1
      FROM public.case_releases r
      LEFT JOIN public.partners p ON p.id = r.recipient_partner_id AND p.org_id = r.org_id
      LEFT JOIN public.global_partners g ON g.id = coalesce(r.recipient_listing_id, p.global_partner_id)
     WHERE r.case_id = p_case_id
       AND r.org_id = v_case_org
       AND r.client_signed
       AND r.revoked_at IS NULL
       AND r.signed_on <= current_date
       AND (r.expires_on IS NULL OR r.expires_on >= current_date)
       AND ((v_listing IS NOT NULL AND coalesce(r.recipient_listing_id, p.global_partner_id) = v_listing)
         OR (p_recipient_org IS NOT NULL
             AND CASE WHEN g.id IS NOT NULL THEN g.owner_org_id ELSE r.recipient_org_id END = p_recipient_org))
       AND (p_scope IS NULL OR CASE p_scope
             WHEN 'attendance' THEN r.share_attendance
             WHEN 'progress' THEN r.share_progress
             WHEN 'assessment' THEN r.share_assessment
             WHEN 'treatment_plan' THEN r.share_treatment_plan
             WHEN 'discharge' THEN r.share_discharge
             WHEN 'other' THEN btrim(r.share_other) <> ''
           END)
  );
END
$$;
REVOKE ALL ON FUNCTION public.case_release_active(uuid, uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.case_release_active(uuid, uuid, uuid, text) TO authenticated, service_role;

COMMIT;
