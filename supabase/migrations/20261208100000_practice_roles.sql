-- ReferralFit 1.7: three roles in every practice workspace (Matt, 2026-12-08).
--
--                                              Owner  Admin  Staff
--   Leads, cases, partners, follow-ups, timeline  yes    yes    yes
--   See and enter the quoted fee on a case        yes    yes    yes
--   Payments, paid revenue, balances, Business,   yes    yes    no
--     Square / PandaDoc records
--   Invite or remove people, change roles         yes    yes*   no
--   Billing, transfer ownership, delete practice,  yes    no     no
--     the per-person view switch
--   * an admin cannot remove or demote the owner or make anyone owner.
--
-- Staff is stored as 'member' (older builds compare against 'owner' and
-- 'member'); 'admin' is new. Existing non-owner members stay Staff.
--
-- Payments move to their own table, case_payments, that only the owner and
-- admins can read or write. The quote stays on cases, where everyone reads
-- and writes it. Older builds read paid_amount and payment_status from
-- cases (select *), so those columns stay as a mirror: the real values in a
-- workspace with no Staff, and blank (paid 0, status 'quoted' or 'none' from
-- the quote) in a workspace with any Staff. The mirror follows every
-- membership and role change. See docs/PRACTICE_ROLES.md.
--
--   1. Roles: 'admin', one owner per workspace, helpers
--   2. case_payments (owner and admins only) and the cases mirror
--   3. Payment RPCs: managers record payments; anyone sets the quote
--   4. Timeline payment entries, receipts, balances, Square / PandaDoc
--   5. Team management: invites, roles, removal, transfer of ownership
--   6. Per-person view (owner switch, owner and admins read)
--   7. Backfill

BEGIN;

-- ===========================================================================
-- 1. Roles
-- ===========================================================================

ALTER TABLE public.org_members DROP CONSTRAINT org_members_role_check;
ALTER TABLE public.org_members ADD CONSTRAINT org_members_role_check
  CHECK (role IN ('owner', 'admin', 'member'));

-- Exactly one owner: never two (this index), and the RPCs below never leave
-- a workspace without one.
CREATE UNIQUE INDEX org_members_one_owner ON public.org_members (org_id) WHERE role = 'owner';

-- The owner or an admin of the caller's workspace: sees money, manages the team.
CREATE OR REPLACE FUNCTION public.current_org_is_manager()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce((SELECT role IN ('owner', 'admin') FROM public.org_members WHERE user_id = auth.uid()), false)
$$;
REVOKE ALL ON FUNCTION public.current_org_is_manager() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_org_is_manager() TO authenticated;

-- Does the workspace have anyone in the Staff role? Internal.
CREATE OR REPLACE FUNCTION public.org_has_staff(p_org uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.org_members WHERE org_id = p_org AND role = 'member')
$$;
REVOKE ALL ON FUNCTION public.org_has_staff(uuid) FROM PUBLIC, anon, authenticated;

-- The same for the caller's own workspace (members can see the team anyway).
CREATE OR REPLACE FUNCTION public.current_org_has_staff()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.org_has_staff(public.current_org_id())
$$;
REVOKE ALL ON FUNCTION public.current_org_has_staff() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_org_has_staff() TO authenticated;

-- The per-person work view: off until the owner turns it on.
ALTER TABLE public.orgs ADD COLUMN per_person_view boolean NOT NULL DEFAULT false;

-- ===========================================================================
-- 2. case_payments and the cases mirror
-- ===========================================================================

CREATE TABLE public.case_payments (
  case_id        uuid PRIMARY KEY,
  org_id         uuid NOT NULL DEFAULT public.current_org_id(),
  payment_status text NOT NULL DEFAULT 'none'
                 CHECK (payment_status IN ('none','quoted','deposit','paid','partial','refunded')),
  paid_amount    integer NOT NULL DEFAULT 0,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  -- Follows its case to another workspace (org_move_workspace_rows), as the
  -- other case tables do since 20261203100000.
  CONSTRAINT case_payments_case_id_org_id_fkey FOREIGN KEY (case_id, org_id)
    REFERENCES public.cases (id, org_id) ON UPDATE CASCADE ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE
);
CREATE INDEX case_payments_org_idx ON public.case_payments (org_id);

ALTER TABLE public.case_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.case_payments FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.case_payments TO authenticated;
GRANT ALL ON public.case_payments TO service_role;
CREATE POLICY "case_payments: managers read" ON public.case_payments
  FOR SELECT TO authenticated
  USING (org_id = public.current_org_id() AND (SELECT public.current_org_is_manager()));
CREATE POLICY "case_payments: managers add" ON public.case_payments
  FOR INSERT TO authenticated
  WITH CHECK (org_id = public.current_org_id() AND (SELECT public.current_org_is_manager()));
CREATE POLICY "case_payments: managers change" ON public.case_payments
  FOR UPDATE TO authenticated
  USING (org_id = public.current_org_id() AND (SELECT public.current_org_is_manager()))
  WITH CHECK (org_id = public.current_org_id() AND (SELECT public.current_org_is_manager()));

CREATE OR REPLACE FUNCTION public.case_payments_stamp()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.case_id <> OLD.case_id THEN
    RAISE EXCEPTION 'Case cannot change' USING ERRCODE = '22023';
  END IF;
  NEW.updated_at := pg_catalog.now();
  NEW.updated_by := coalesce(auth.uid(), NEW.updated_by);
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.case_payments_stamp() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER case_payments_stamp BEFORE INSERT OR UPDATE ON public.case_payments
  FOR EACH ROW EXECUTE FUNCTION public.case_payments_stamp();

-- The status a case shows: a payment status when there is one, otherwise
-- 'quoted' when there is a quote and 'none' when not.
CREATE OR REPLACE FUNCTION public.case_payment_effective_status(p_status text, p_quote integer)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN p_status IN ('deposit','paid','partial','refunded') THEN p_status
    WHEN p_quote IS NOT NULL THEN 'quoted'
    ELSE 'none'
  END
$$;

-- The status after the quote or the paid total changes, as
-- update_case_payment_with_event has always derived it.
CREATE OR REPLACE FUNCTION public.case_payment_derived_status(p_paid integer, p_quote integer)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN coalesce(p_paid, 0) = 0 AND p_quote IS NULL THEN 'none'
    WHEN coalesce(p_paid, 0) = 0 THEN 'quoted'
    WHEN p_quote IS NOT NULL AND p_paid >= p_quote THEN 'paid'
    ELSE 'partial'
  END
$$;
REVOKE ALL ON FUNCTION public.case_payment_effective_status(text, integer), public.case_payment_derived_status(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.case_payment_effective_status(text, integer), public.case_payment_derived_status(integer, integer) TO authenticated;

-- Rewrites the cases mirror of one workspace (or one case) from
-- case_payments. Before blanking, payment values a mirror still holds with
-- no case_payments row are kept in case_payments: a workspace with no Staff
-- had the real values there. referralfit.payment_sync tells the cases
-- trigger that this write is the mirror itself, not a client's change.
CREATE OR REPLACE FUNCTION public.case_payments_refresh(p_org uuid, p_case uuid DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_staff boolean;
  v_prev text := coalesce(current_setting('referralfit.payment_sync', true), '');
BEGIN
  IF p_org IS NULL OR NOT EXISTS (SELECT 1 FROM public.orgs WHERE id = p_org) THEN
    RETURN;
  END IF;
  v_staff := public.org_has_staff(p_org);
  PERFORM set_config('referralfit.payment_sync', 'on', true);

  INSERT INTO public.case_payments (case_id, org_id, payment_status, paid_amount)
  SELECT c.id, c.org_id, c.payment_status, c.paid_amount
    FROM public.cases c
   WHERE c.org_id = p_org
     AND (p_case IS NULL OR c.id = p_case)
     AND (c.paid_amount <> 0 OR c.payment_status NOT IN ('none', 'quoted'))
     AND NOT EXISTS (SELECT 1 FROM public.case_payments p WHERE p.case_id = c.id)
  ON CONFLICT (case_id) DO NOTHING;

  UPDATE public.cases c
     SET paid_amount = m.paid, payment_status = m.status
    FROM (
      SELECT c2.id,
             CASE WHEN v_staff THEN 0 ELSE coalesce(p.paid_amount, 0) END AS paid,
             public.case_payment_effective_status(CASE WHEN v_staff THEN NULL ELSE p.payment_status END, c2.quoted_amount) AS status
        FROM public.cases c2
        LEFT JOIN public.case_payments p ON p.case_id = c2.id
       WHERE c2.org_id = p_org AND (p_case IS NULL OR c2.id = p_case)
    ) m
   WHERE c.id = m.id
     AND (c.paid_amount IS DISTINCT FROM m.paid OR c.payment_status IS DISTINCT FROM m.status);

  PERFORM set_config('referralfit.payment_sync', v_prev, true);
END
$$;
REVOKE ALL ON FUNCTION public.case_payments_refresh(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Every write to the money columns of cases comes through here.
--   * The mirror rewrite (referralfit.payment_sync on): the values come from
--     case_payments.
--   * A client or older RPC (sync off): a change to paid_amount or
--     payment_status is applied to case_payments when the writer is the
--     owner, an admin, or the server itself (no signed-in user), in a
--     workspace with no Staff. In a workspace with Staff a signed-in
--     writer's change is refused (42501): the mirror there is blank, so an
--     older build would overwrite the real total with what it shows. The
--     current app writes payments through save_case_payment, which marks
--     its own write (sync on). A save that leaves both columns as they are
--     goes through. A change of quote re-derives the payment status, as it
--     always has.
-- Then the mirror is set: blank where the workspace has Staff.
CREATE OR REPLACE FUNCTION public.cases_payment_mirror()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sync boolean := coalesce(current_setting('referralfit.payment_sync', true), '') = 'on';
  v_uid uuid := auth.uid();
  v_manager boolean;
  v_staff boolean := public.org_has_staff(NEW.org_id);
  v_p public.case_payments%ROWTYPE;
  v_has_p boolean := false;
  v_paid integer;
  v_status text;
  v_prev text;
  v_org uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT v_sync THEN
      -- BEFORE triggers fire by name, so cases_set_org has not filled in
      -- org_id yet when the client left it out: resolve it the same way.
      v_org := coalesce(NEW.org_id, (SELECT m.org_id FROM public.org_members m WHERE m.user_id = NEW.owner_id));
      v_manager := v_uid IS NULL OR EXISTS (
        SELECT 1 FROM public.org_members m
         WHERE m.user_id = v_uid AND m.org_id = v_org AND m.role IN ('owner', 'admin'));
      IF NOT v_manager THEN
        NEW.paid_amount := 0;
        NEW.payment_status := 'none';
      END IF;
    END IF;
    NEW.paid_amount := coalesce(NEW.paid_amount, 0);
    IF NEW.payment_status IN ('none', 'quoted') THEN
      NEW.payment_status := public.case_payment_effective_status(NULL, NEW.quoted_amount);
    END IF;
    -- A manager's payment values stay for now: cases_payment_capture copies
    -- them to case_payments, which then blanks the mirror where Staff are.
    RETURN NEW;
  END IF;

  SELECT * INTO v_p FROM public.case_payments WHERE case_id = NEW.id;
  v_has_p := FOUND;

  IF NOT v_sync THEN
    v_manager := v_uid IS NULL OR EXISTS (
      SELECT 1 FROM public.org_members m
       WHERE m.user_id = v_uid AND m.org_id = NEW.org_id AND m.role IN ('owner', 'admin'));
    IF v_staff AND v_uid IS NOT NULL
       AND (NEW.paid_amount IS DISTINCT FROM OLD.paid_amount
            OR NEW.payment_status IS DISTINCT FROM OLD.payment_status) THEN
      IF v_manager THEN
        RAISE EXCEPTION 'Update ReferralFit to change payments. This version of the app cannot change payments in a practice with Staff.'
          USING ERRCODE = '42501';
      END IF;
      RAISE EXCEPTION 'Only the owner or an admin can record payments' USING ERRCODE = '42501';
    END IF;
    IF v_has_p THEN
      v_paid := v_p.paid_amount;
      v_status := v_p.payment_status;
    ELSIF NOT v_staff AND (OLD.paid_amount <> 0 OR OLD.payment_status NOT IN ('none', 'quoted')) THEN
      -- No row yet, but a mirror with no Staff behind it is the real record.
      v_paid := OLD.paid_amount;
      v_status := OLD.payment_status;
    ELSE
      v_paid := 0;
      v_status := 'none';
    END IF;

    IF v_manager AND (NEW.paid_amount IS DISTINCT FROM OLD.paid_amount
                      OR NEW.payment_status IS DISTINCT FROM OLD.payment_status) THEN
      v_paid := coalesce(NEW.paid_amount, 0);
      v_status := NEW.payment_status;
    ELSIF NEW.quoted_amount IS DISTINCT FROM OLD.quoted_amount
          AND (v_paid <> 0 OR v_status NOT IN ('none', 'quoted')) THEN
      v_status := public.case_payment_derived_status(v_paid, NEW.quoted_amount);
    END IF;

    IF (v_has_p AND (v_p.paid_amount IS DISTINCT FROM v_paid OR v_p.payment_status IS DISTINCT FROM v_status))
       OR (NOT v_has_p AND (v_paid <> 0 OR v_status NOT IN ('none', 'quoted'))) THEN
      v_prev := coalesce(current_setting('referralfit.payment_sync', true), '');
      PERFORM set_config('referralfit.payment_sync', 'on', true);
      INSERT INTO public.case_payments (case_id, org_id, payment_status, paid_amount)
      VALUES (NEW.id, NEW.org_id, v_status, v_paid)
      ON CONFLICT (case_id) DO UPDATE
        SET payment_status = EXCLUDED.payment_status, paid_amount = EXCLUDED.paid_amount;
      PERFORM set_config('referralfit.payment_sync', v_prev, true);
      v_has_p := true;
    END IF;
    v_p.paid_amount := v_paid;
    v_p.payment_status := v_status;
  END IF;

  IF v_staff OR NOT v_has_p THEN
    NEW.paid_amount := 0;
    NEW.payment_status := public.case_payment_effective_status(NULL, NEW.quoted_amount);
  ELSE
    NEW.paid_amount := v_p.paid_amount;
    NEW.payment_status := public.case_payment_effective_status(v_p.payment_status, NEW.quoted_amount);
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.cases_payment_mirror() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER cases_payment_mirror BEFORE INSERT OR UPDATE OF payment_status, paid_amount, quoted_amount ON public.cases
  FOR EACH ROW EXECUTE FUNCTION public.cases_payment_mirror();

CREATE OR REPLACE FUNCTION public.cases_payment_capture()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.case_payments (case_id, org_id, payment_status, paid_amount)
  VALUES (NEW.id, NEW.org_id, NEW.payment_status, NEW.paid_amount)
  ON CONFLICT (case_id) DO NOTHING;
  -- case_payments_after then sets the mirror (blank where Staff are).
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION public.cases_payment_capture() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER cases_payment_capture AFTER INSERT ON public.cases
  FOR EACH ROW WHEN (NEW.paid_amount <> 0 OR NEW.payment_status NOT IN ('none', 'quoted'))
  EXECUTE FUNCTION public.cases_payment_capture();

-- A direct write to case_payments (an RPC, or an owner or admin through the
-- API) sets the case's mirror. Skipped while the cases trigger itself writes.
CREATE OR REPLACE FUNCTION public.case_payments_after()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF coalesce(current_setting('referralfit.payment_sync', true), '') <> 'on' THEN
    PERFORM public.case_payments_refresh(NEW.org_id, NEW.case_id);
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION public.case_payments_after() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER case_payments_after AFTER INSERT OR UPDATE OF payment_status, paid_amount ON public.case_payments
  FOR EACH ROW EXECUTE FUNCTION public.case_payments_after();

-- Joining, leaving, removal, a role change or a deleted account: the mirror
-- of each workspace involved is rewritten (blank while it has Staff, filled
-- again when the last Staff member leaves or is promoted).
CREATE OR REPLACE FUNCTION public.org_members_payment_mirror()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM public.case_payments_refresh(OLD.org_id);
  END IF;
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.org_id IS DISTINCT FROM OLD.org_id) THEN
    PERFORM public.case_payments_refresh(NEW.org_id);
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION public.org_members_payment_mirror() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER org_members_payment_mirror AFTER INSERT OR DELETE OR UPDATE OF org_id, role ON public.org_members
  FOR EACH ROW EXECUTE FUNCTION public.org_members_payment_mirror();

-- Moving a workspace's rows: case_payments follows its case (ON UPDATE
-- CASCADE); listed here so the move stays complete if that ever changes.
CREATE OR REPLACE FUNCTION public.org_move_workspace_rows(p_from uuid, p_to uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.sample_delete_rows(p_from);
  UPDATE public.partners              SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.touches               SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.referrals             SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.match_profiles        SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.follow_ups            SET org_id = p_to WHERE org_id = p_from;
  UPDATE public.cases                 SET org_id = p_to WHERE org_id = p_from;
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
REVOKE ALL ON FUNCTION public.org_move_workspace_rows(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- ===========================================================================
-- 3. Payment RPCs
-- ===========================================================================

-- Same contract as 20260819120000, for the owner and admins only. The total
-- is read from and written to case_payments; the cases mirror follows.
CREATE OR REPLACE FUNCTION public.record_case_payment(
  p_case_id uuid,
  p_event_id uuid,
  p_amount integer,
  p_note text DEFAULT ''
)
RETURNS TABLE (
  paid_amount integer,
  payment_status text,
  occurred_at timestamptz,
  event_body text
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  v_owner_id uuid := auth.uid();
  v_org_id uuid := public.current_org_id();
  v_dot text := ' ' || pg_catalog.chr(183) || ' ';
  v_paid_amount integer;
  v_payment_status text;
  v_quote integer;
  v_occurred_at timestamptz;
  v_event_body text;
  v_event_prefix text;
  v_existing public.case_events%ROWTYPE;
  v_prev text;
  v_note text := pg_catalog.left(
    pg_catalog.btrim(
      pg_catalog.regexp_replace(coalesce(p_note, ''), '[' || pg_catalog.chr(13) || pg_catalog.chr(10) || ']+', ' ', 'g')
    ),
    200
  );
BEGIN
  IF v_owner_id IS NULL OR v_org_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  IF NOT public.current_org_is_manager() THEN
    RAISE EXCEPTION 'Only the owner or an admin can record payments' USING ERRCODE = '42501';
  END IF;
  IF p_case_id IS NULL OR p_event_id IS NULL THEN
    RAISE EXCEPTION 'Case and payment event IDs are required' USING ERRCODE = '22023';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > 10000000 THEN
    RAISE EXCEPTION 'Payment amount must be between 1 and 10000000 whole dollars' USING ERRCODE = '22023';
  END IF;

  v_event_prefix := 'Payment received: $'
    || pg_catalog.to_char(p_amount, 'FM999G999G999G990')
    || CASE WHEN v_note <> '' THEN v_dot || v_note ELSE '' END
    || v_dot || 'Total paid: $';

  SELECT c.quoted_amount INTO v_quote
    FROM public.cases AS c
   WHERE c.id = p_case_id
     AND c.org_id = v_org_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Case not found for the authenticated owner' USING ERRCODE = 'P0002';
  END IF;

  SELECT p.paid_amount, p.payment_status INTO v_paid_amount, v_payment_status
    FROM public.case_payments AS p
   WHERE p.case_id = p_case_id
   FOR UPDATE;
  IF NOT FOUND THEN
    v_paid_amount := 0;
    v_payment_status := 'none';
  END IF;
  v_payment_status := public.case_payment_effective_status(v_payment_status, v_quote);

  SELECT e.*
    INTO v_existing
    FROM public.case_events AS e
   WHERE e.id = p_event_id
     AND e.org_id = v_org_id;

  IF FOUND THEN
    IF v_existing.case_id <> p_case_id
       OR v_existing.kind <> 'payment'
       OR pg_catalog.left(v_existing.body, pg_catalog.length(v_event_prefix)) <> v_event_prefix THEN
      RAISE EXCEPTION 'Payment event ID is already used by a different payment request' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_paid_amount, v_payment_status, v_existing.occurred_at, v_existing.body;
    RETURN;
  END IF;

  v_occurred_at := pg_catalog.clock_timestamp();
  v_paid_amount := v_paid_amount + p_amount;
  v_payment_status := CASE
    WHEN v_quote IS NOT NULL AND v_paid_amount >= v_quote THEN 'paid'
    ELSE 'partial'
  END;

  INSERT INTO public.case_payments AS p (case_id, org_id, payment_status, paid_amount)
  VALUES (p_case_id, v_org_id, v_payment_status, v_paid_amount)
  ON CONFLICT (case_id) DO UPDATE
    SET payment_status = EXCLUDED.payment_status, paid_amount = EXCLUDED.paid_amount;

  v_prev := coalesce(pg_catalog.current_setting('referralfit.payment_sync', true), '');
  PERFORM pg_catalog.set_config('referralfit.payment_sync', 'on', true);
  UPDATE public.cases AS c
     SET updated_at = v_occurred_at, paid_amount = c.paid_amount
   WHERE c.id = p_case_id
     AND c.org_id = v_org_id;
  PERFORM pg_catalog.set_config('referralfit.payment_sync', v_prev, true);

  v_event_body := v_event_prefix || pg_catalog.to_char(v_paid_amount, 'FM999G999G999G990');

  INSERT INTO public.case_events (
    id, owner_id, case_id, kind, body, occurred_at
  ) VALUES (
    p_event_id, v_owner_id, p_case_id, 'payment', v_event_body, v_occurred_at
  );

  RETURN QUERY SELECT v_paid_amount, v_payment_status, v_occurred_at, v_event_body;
END
$$;
REVOKE ALL ON FUNCTION public.record_case_payment(uuid, uuid, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_case_payment(uuid, uuid, integer, text) TO authenticated;

-- The 1.7 app's payment and quote changes. Same contract as
-- update_case_payment_with_event (20260819120000), with roles:
--   * Staff may change the quote only (quoted_amount, and a payment_status
--     of 'quoted' or 'none' alongside it). Paid totals and any other status
--     are refused (42501). Staff get the blank values back.
--   * A change that only touches the quote is a 'system' timeline entry
--     ("Fee quote: $5,000"), which everyone sees. A change to payments stays
--     a 'payment' entry, which only the owner and admins see; so does a
--     quote change by the owner or an admin that changes the payment record
--     (a refund set back to none, a balance paid off by a lower quote).
-- Older builds never call it: they call update_case_payment_with_event
-- below, which refuses their paid totals in a workspace with Staff.
CREATE OR REPLACE FUNCTION public.save_case_payment(
  p_case_id uuid,
  p_event_id uuid,
  p_patch jsonb
)
RETURNS TABLE (
  paid_amount integer,
  payment_status text,
  quoted_amount integer,
  occurred_at timestamptz,
  event_body text
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  v_owner_id uuid := auth.uid();
  v_org_id uuid := public.current_org_id();
  v_manager boolean := public.current_org_is_manager();
  v_dot text := ' ' || pg_catalog.chr(183) || ' ';
  v_paid integer;
  v_status text;
  v_quote integer;
  v_has_p boolean := false;
  v_quote_only boolean;
  v_paid_before integer := 0;
  v_status_before text := 'none';
  v_money_changed boolean;
  v_kind text;
  v_occurred_at timestamptz;
  v_body text;
  v_pay_body text := 'Payment updated';
  v_existing public.case_events%ROWTYPE;
  v_prev text;
BEGIN
  IF v_owner_id IS NULL OR v_org_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  IF p_patch IS NULL OR p_patch = '{}'::jsonb OR EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_object_keys(p_patch) AS key
    WHERE key NOT IN ('payment_status', 'quoted_amount', 'paid_amount')
  ) THEN
    RAISE EXCEPTION 'Payment patch contains no supported fields' USING ERRCODE = '22023';
  END IF;

  v_quote_only := NOT (p_patch ? 'paid_amount')
    AND (NOT (p_patch ? 'payment_status') OR coalesce(p_patch ->> 'payment_status', '') IN ('none', 'quoted'));
  IF NOT v_manager AND NOT v_quote_only THEN
    RAISE EXCEPTION 'Only the owner or an admin can record payments' USING ERRCODE = '42501';
  END IF;

  SELECT c.quoted_amount INTO v_quote
    FROM public.cases AS c
   WHERE c.id = p_case_id AND c.org_id = v_org_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Case not found for the authenticated owner' USING ERRCODE = 'P0002';
  END IF;

  IF v_manager THEN
    SELECT p.paid_amount, p.payment_status INTO v_paid, v_status
      FROM public.case_payments AS p
     WHERE p.case_id = p_case_id
     FOR UPDATE;
    v_has_p := FOUND;
  END IF;
  IF NOT v_has_p THEN
    v_paid := 0;
    v_status := 'none';
  END IF;
  v_paid_before := v_paid;
  v_status_before := v_status;
  v_status := public.case_payment_effective_status(v_status, v_quote);

  IF p_patch ? 'paid_amount' THEN
    IF pg_catalog.jsonb_typeof(p_patch -> 'paid_amount') <> 'number' THEN
      RAISE EXCEPTION 'Paid amount must be a whole-dollar number' USING ERRCODE = '22023';
    END IF;
    v_paid := (p_patch ->> 'paid_amount')::integer;
    IF v_paid < 0 OR v_paid > 10000000 THEN
      RAISE EXCEPTION 'Paid amount is outside the supported range' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_patch ? 'quoted_amount' THEN
    IF p_patch -> 'quoted_amount' = 'null'::jsonb THEN
      v_quote := NULL;
    ELSIF pg_catalog.jsonb_typeof(p_patch -> 'quoted_amount') = 'number' THEN
      v_quote := (p_patch ->> 'quoted_amount')::integer;
      IF v_quote < 0 OR v_quote > 10000000 THEN
        RAISE EXCEPTION 'Quoted amount is outside the supported range' USING ERRCODE = '22023';
      END IF;
    ELSE
      RAISE EXCEPTION 'Quoted amount must be null or a whole-dollar number' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF NOT v_manager THEN
    -- Staff: the quote only. A status of 'quoted' needs a quote; 'none' is
    -- what an empty quote already shows.
    IF p_patch ->> 'payment_status' = 'quoted' AND v_quote IS NULL THEN
      RAISE EXCEPTION 'Quoted status requires a quote and zero paid' USING ERRCODE = '22023';
    END IF;
    v_paid := 0;
    v_status := public.case_payment_effective_status(NULL, v_quote);
  ELSE
    IF p_patch ? 'payment_status' THEN
      v_status := p_patch ->> 'payment_status';
      IF v_status NOT IN ('none','quoted','deposit','paid','partial','refunded') THEN
        RAISE EXCEPTION 'Unsupported payment status' USING ERRCODE = '22023';
      END IF;
      IF v_status = 'refunded' THEN
        v_paid := 0;
        v_quote := NULL;
      END IF;
    ELSIF p_patch ? 'paid_amount' OR p_patch ? 'quoted_amount' THEN
      v_status := public.case_payment_derived_status(v_paid, v_quote);
    END IF;

    IF v_status = 'none' AND (v_paid <> 0 OR v_quote IS NOT NULL) THEN
      RAISE EXCEPTION 'No-payment status requires zero paid and no quote' USING ERRCODE = '22023';
    ELSIF v_status = 'quoted' AND (v_paid <> 0 OR v_quote IS NULL) THEN
      RAISE EXCEPTION 'Quoted status requires a quote and zero paid' USING ERRCODE = '22023';
    ELSIF v_status IN ('deposit', 'partial') AND (v_paid <= 0 OR (v_status = 'partial' AND v_quote IS NOT NULL AND v_paid >= v_quote)) THEN
      RAISE EXCEPTION 'Deposit/partial status is inconsistent with payment totals' USING ERRCODE = '22023';
    ELSIF v_status = 'paid' AND (v_paid <= 0 OR (v_quote IS NOT NULL AND v_paid < v_quote)) THEN
      RAISE EXCEPTION 'Paid status requires paid revenue meeting the quote when present' USING ERRCODE = '22023';
    ELSIF v_status = 'refunded' AND (v_paid <> 0 OR v_quote IS NOT NULL) THEN
      RAISE EXCEPTION 'Refunded status requires zero net paid and no open quote' USING ERRCODE = '22023';
    END IF;
  END IF;

  -- A save by the owner or an admin that sends only the quote can still
  -- change the payment record (a refund set back to none, a partial paid
  -- off by a lower quote): that is a payment entry, never a shared one.
  v_money_changed := v_manager AND (v_paid_before <> v_paid
    OR CASE WHEN v_status_before IN ('none', 'quoted') THEN 'none' ELSE v_status_before END
       <> CASE WHEN v_status IN ('none', 'quoted') THEN 'none' ELSE v_status END);

  IF p_patch ? 'payment_status' OR v_quote_only THEN v_pay_body := v_pay_body || v_dot || 'Status: ' || v_status; END IF;
  IF v_status = 'refunded' AND p_patch ? 'payment_status' THEN
    v_pay_body := v_pay_body || v_dot || 'Paid total: $0' || v_dot || 'Quote cleared';
  END IF;
  IF p_patch ? 'quoted_amount' THEN
    v_pay_body := v_pay_body || v_dot || 'Quoted: ' || coalesce('$' || pg_catalog.to_char(v_quote, 'FM999G999G999G990'), pg_catalog.chr(8212));
  END IF;
  IF p_patch ? 'paid_amount' THEN v_pay_body := v_pay_body || v_dot || 'Paid total: $' || pg_catalog.to_char(v_paid, 'FM999G999G999G990'); END IF;

  IF v_quote_only AND NOT v_money_changed THEN
    v_kind := 'system';
    v_body := CASE WHEN v_quote IS NULL THEN 'Fee quote cleared'
                   ELSE 'Fee quote: $' || pg_catalog.to_char(v_quote, 'FM999G999G999G990') END;
  ELSE
    v_kind := 'payment';
    v_body := v_pay_body;
  END IF;

  SELECT e.* INTO v_existing
    FROM public.case_events AS e
   WHERE e.id = p_event_id AND e.org_id = v_org_id;
  IF FOUND THEN
    -- A retry of a quote-only save that changed the payment record finds
    -- the record already changed: its payment entry is the same request.
    IF v_existing.case_id <> p_case_id
       OR ((v_existing.kind <> v_kind OR v_existing.body <> v_body)
           AND NOT (v_quote_only AND v_manager AND v_existing.kind = 'payment' AND v_existing.body = v_pay_body)) THEN
      RAISE EXCEPTION 'Payment event ID is already used by a different correction request' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_paid, v_status, v_quote, v_existing.occurred_at, v_existing.body;
    RETURN;
  END IF;

  v_occurred_at := pg_catalog.clock_timestamp();

  IF v_manager THEN
    IF v_has_p OR v_paid <> 0 OR v_status NOT IN ('none', 'quoted') THEN
      INSERT INTO public.case_payments AS p (case_id, org_id, payment_status, paid_amount)
      VALUES (p_case_id, v_org_id, v_status, v_paid)
      ON CONFLICT (case_id) DO UPDATE
        SET payment_status = EXCLUDED.payment_status, paid_amount = EXCLUDED.paid_amount;
    END IF;
    v_prev := coalesce(pg_catalog.current_setting('referralfit.payment_sync', true), '');
    PERFORM pg_catalog.set_config('referralfit.payment_sync', 'on', true);
    UPDATE public.cases AS c
       SET quoted_amount = v_quote,
           updated_at = v_occurred_at
     WHERE c.id = p_case_id AND c.org_id = v_org_id;
    PERFORM pg_catalog.set_config('referralfit.payment_sync', v_prev, true);
  ELSE
    -- The cases trigger re-derives the payment status from the new quote.
    UPDATE public.cases AS c
       SET quoted_amount = v_quote,
           updated_at = v_occurred_at
     WHERE c.id = p_case_id AND c.org_id = v_org_id;
  END IF;

  INSERT INTO public.case_events (id, owner_id, case_id, kind, body, occurred_at)
  VALUES (p_event_id, v_owner_id, p_case_id, v_kind, v_body, v_occurred_at);

  RETURN QUERY SELECT v_paid, v_status, v_quote, v_occurred_at, v_body;
END
$$;
REVOKE ALL ON FUNCTION public.save_case_payment(uuid, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_case_payment(uuid, uuid, jsonb) TO authenticated;

-- Older builds (1.5, 1.6): same signature and return shape as before.
-- In a workspace with no Staff, and for Staff anywhere, it is
-- save_case_payment. In a workspace with Staff an older build shows the
-- blank mirror (paid 0), so an owner's or admin's paid total or payment
-- status from it would overwrite the real record: refused (42501) with
-- words that say to update the app. A quote change still goes through,
-- including a status of 'quoted' or 'none' that matches what the quote
-- gives anyway.
CREATE OR REPLACE FUNCTION public.update_case_payment_with_event(
  p_case_id uuid,
  p_event_id uuid,
  p_patch jsonb
)
RETURNS TABLE (
  paid_amount integer,
  payment_status text,
  quoted_amount integer,
  occurred_at timestamptz,
  event_body text
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  v_org_id uuid := public.current_org_id();
  v_quote integer;
  v_paid integer;
  v_real text;
  v_wanted text;
BEGIN
  IF v_org_id IS NOT NULL AND p_patch IS NOT NULL AND pg_catalog.jsonb_typeof(p_patch) = 'object'
     AND public.current_org_is_manager() AND public.current_org_has_staff() THEN
    IF p_patch ? 'paid_amount' THEN
      RAISE EXCEPTION 'Update ReferralFit to change payments. This version of the app cannot change payments in a practice with Staff.'
        USING ERRCODE = '42501';
    END IF;
    IF p_patch ? 'payment_status' THEN
      v_wanted := p_patch ->> 'payment_status';
      IF v_wanted IS NULL OR v_wanted NOT IN ('none', 'quoted') THEN
        RAISE EXCEPTION 'Update ReferralFit to change payments. This version of the app cannot change payments in a practice with Staff.'
          USING ERRCODE = '42501';
      END IF;
      SELECT c.quoted_amount INTO v_quote
        FROM public.cases AS c
       WHERE c.id = p_case_id AND c.org_id = v_org_id;
      IF p_patch ? 'quoted_amount' THEN
        IF p_patch -> 'quoted_amount' = 'null'::jsonb THEN
          v_quote := NULL;
        ELSIF pg_catalog.jsonb_typeof(p_patch -> 'quoted_amount') = 'number' THEN
          v_quote := (p_patch ->> 'quoted_amount')::integer;
        END IF;
      END IF;
      SELECT p.paid_amount, p.payment_status INTO v_paid, v_real
        FROM public.case_payments AS p
       WHERE p.case_id = p_case_id;
      -- 'quoted' or 'none' only where that is what the case is anyway: no
      -- payment on record (a refund included) and the status the quote gives.
      IF coalesce(v_paid, 0) <> 0
         OR coalesce(v_real, 'none') NOT IN ('none', 'quoted')
         OR public.case_payment_derived_status(0, v_quote) <> v_wanted THEN
        RAISE EXCEPTION 'Update ReferralFit to change payments. This version of the app cannot change payments in a practice with Staff.'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;
  RETURN QUERY SELECT * FROM public.save_case_payment(p_case_id, p_event_id, p_patch);
END
$$;
REVOKE ALL ON FUNCTION public.update_case_payment_with_event(uuid, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_case_payment_with_event(uuid, uuid, jsonb) TO authenticated;

-- ===========================================================================
-- 4. Timeline payment entries, receipts, balances, Square / PandaDoc
-- ===========================================================================

-- 'payment' entries carry amounts: the owner and admins only. Every other
-- timeline entry stays shared with the whole workspace.
DROP POLICY "case_events: org all" ON public.case_events;
CREATE POLICY "case_events: org all" ON public.case_events
  USING (org_id = public.current_org_id() AND (kind <> 'payment' OR (SELECT public.current_org_is_manager())))
  WITH CHECK (org_id = public.current_org_id() AND (kind <> 'payment' OR (SELECT public.current_org_is_manager())));

-- Square invoices, payments, refunds and PandaDoc documents.
DROP POLICY "case_integrations: org all" ON public.case_integrations;
CREATE POLICY "case_integrations: org all" ON public.case_integrations
  USING (org_id = public.current_org_id() AND (SELECT public.current_org_is_manager()))
  WITH CHECK (org_id = public.current_org_id() AND (SELECT public.current_org_is_manager()));

-- Balance decisions and which receipt paid for which service.
DROP POLICY practice_member ON public.case_balance_decisions;
CREATE POLICY practice_manager ON public.case_balance_decisions FOR ALL TO authenticated
  USING (org_id = public.current_org_id() AND (SELECT public.current_org_is_manager()))
  WITH CHECK (org_id = public.current_org_id() AND (SELECT public.current_org_is_manager()));
DROP POLICY practice_member ON public.case_receipt_assignments;
CREATE POLICY practice_manager ON public.case_receipt_assignments FOR ALL TO authenticated
  USING (org_id = public.current_org_id() AND (SELECT public.current_org_is_manager()))
  WITH CHECK (org_id = public.current_org_id() AND (SELECT public.current_org_is_manager()));

-- Same as 20261202110000 for any workspace, without the client-facing check
-- (internal). Rewritten without backslashes: [$] is a literal dollar sign and
-- chr(183) the middle dot.
CREATE OR REPLACE FUNCTION public.practice_receipts_in(p_org uuid)
RETURNS TABLE(case_id uuid,receipt text,occurred_at timestamptz,cents bigint,currency text,engagement_id uuid,cash_state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
WITH cases AS (SELECT c.id,c.org_id FROM public.cases c WHERE c.org_id=p_org AND NOT c.is_sample),
links AS (SELECT i.* FROM public.case_integrations i JOIN cases c ON c.id=i.case_id WHERE i.provider='square' AND i.last_synced_at IS NOT NULL),
square_rows AS (
 SELECT DISTINCT ON(t.owner_id,t.type,t.external_id) i.case_id, 'sq:'||t.type||':'||t.external_id receipt,
 t.occurred_at, CASE WHEN t.type='refund' THEN -t.cents ELSE t.cents END cents,t.currency
 FROM public.practice_square_cash t JOIN links i ON i.owner_id=t.owner_id AND (
 (i.record_type=t.type AND i.external_id=t.external_id) OR
 (i.record_type='invoice' AND i.metadata->>'square_order_id'=coalesce(t.order_id,(SELECT parent.order_id FROM public.practice_square_cash parent WHERE t.type='refund' AND parent.type='payment' AND parent.owner_id=t.owner_id AND parent.external_id=t.payment_id))) OR
 (i.record_type='payment' AND t.type='refund' AND i.external_id=t.payment_id))
 ORDER BY t.owner_id,t.type,t.external_id,(i.record_type=t.type) DESC,i.id
), historical AS (
 SELECT DISTINCT ON(i.record_type,i.external_id) i.case_id,'sq:'||i.record_type||':'||i.external_id receipt,i.completed_at,
 CASE WHEN i.record_type='refund' THEN -i.amount_cents ELSE i.amount_cents END cents,i.currency
 FROM links i WHERE i.record_type IN ('payment','refund') AND i.status='completed' AND i.completed_at IS NOT NULL
 AND i.amount_cents IS NOT NULL AND NOT EXISTS(SELECT 1 FROM square_rows s WHERE s.receipt='sq:'||i.record_type||':'||i.external_id)
 ORDER BY i.record_type,i.external_id,i.id
), all_rows AS (
 SELECT * FROM square_rows UNION ALL SELECT * FROM historical
 UNION ALL SELECT e.case_id,'manual:'||e.id,e.occurred_at,replace(substring(e.body from '^Payment received: [$]([0-9,]+)'),',','')::bigint*100,'USD'
 FROM public.case_events e JOIN cases c ON c.id=e.case_id
 WHERE e.kind='payment' AND e.body ~ ('^Payment received: [$][0-9][0-9,]{0,13} ' || chr(183))
)
SELECT r.*,a.engagement_id,CASE
 WHEN r.receipt NOT LIKE 'manual:%' THEN 'counted'
 WHEN a.manual_choice='duplicate' THEN 'duplicate'
 WHEN a.manual_choice='separate' THEN 'counted'
 WHEN EXISTS(SELECT FROM links i WHERE i.case_id=r.case_id AND i.record_type IN ('payment','invoice') AND i.status NOT IN ('draft','canceled')) THEN 'review'
 ELSE 'counted' END FROM all_rows r LEFT JOIN public.case_receipt_assignments a ON a.receipt=r.receipt AND a.case_id=r.case_id
$$;
REVOKE ALL ON FUNCTION public.practice_receipts_in(uuid) FROM PUBLIC, anon, authenticated;

-- Dated receipts: the owner and admins. Staff get no rows (not an error, so
-- an older build's case file still loads its services).
CREATE OR REPLACE FUNCTION public.practice_receipts()
RETURNS TABLE(case_id uuid,receipt text,occurred_at timestamptz,cents bigint,currency text,engagement_id uuid,cash_state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT r.* FROM public.practice_receipts_in(public.current_org_id()) r WHERE public.current_org_is_manager()
$$;
REVOKE ALL ON FUNCTION public.practice_receipts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.practice_receipts() TO authenticated;

-- "Paid coaching, next appointment needed" stays on everyone's Home: a
-- piece of work, with no amount. SECURITY DEFINER now (so Staff can be told
-- a service is paid without reading receipts), scoped to the caller's
-- workspace by hand.
CREATE OR REPLACE FUNCTION public.practice_coaching_due() RETURNS TABLE(id uuid,case_id uuid,goal text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT e.id,e.case_id,e.goal FROM public.case_engagements e
 WHERE e.org_id=public.current_org_id()
 AND e.kind='Coaching' AND NOT e.finished AND (e.purchased=0 OR e.used<e.purchased) AND (e.next_session IS NULL OR e.next_session<=now())
 AND EXISTS (SELECT FROM public.practice_receipts_in(public.current_org_id()) r WHERE r.engagement_id=e.id AND r.cash_state='counted' GROUP BY r.currency HAVING sum(r.cents)>0)
$$;
REVOKE ALL ON FUNCTION public.practice_coaching_due() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.practice_coaching_due() TO authenticated;

-- ===========================================================================
-- 5. Team management
-- ===========================================================================

-- Invite codes are credentials: the owner and admins read them.
DROP POLICY "org_invites: owner read" ON public.org_invites;
CREATE POLICY "org_invites: managers read" ON public.org_invites
  FOR SELECT
  USING (org_id = public.current_org_id() AND (SELECT public.current_org_is_manager()));

-- Every open invite of a workspace stops working (expires now). Used when
-- an admin, who could read every code, is removed or made Staff. Internal.
CREATE OR REPLACE FUNCTION public.org_expire_open_invites(p_org uuid)
RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.org_invites
     SET expires_at = now()
   WHERE org_id = p_org AND accepted_at IS NULL AND expires_at > now()
$$;
REVOKE ALL ON FUNCTION public.org_expire_open_invites(uuid) FROM PUBLIC, anon, authenticated;

-- Same as 20261024120000, for the owner or an admin. New people join as Staff.
CREATE OR REPLACE FUNCTION public.create_org_invite()
RETURNS TABLE (code text, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid;
  v_code text;
  v_expires timestamptz := now() + interval '7 days';
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  SELECT org_id INTO v_org FROM public.org_members WHERE user_id = v_user AND role IN ('owner', 'admin');
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Only the owner or an admin can create invites' USING ERRCODE = '42501';
  END IF;
  IF NOT public.org_has_entitlement('pro') THEN
    RAISE EXCEPTION 'Team workspace invites require the Pro plan' USING ERRCODE = '42501';
  END IF;

  v_code := lower(substr(md5(gen_random_uuid()::text || clock_timestamp()::text), 1, 16));
  INSERT INTO public.org_invites (org_id, code, invited_by, expires_at)
  VALUES (v_org, v_code, v_user, v_expires);

  RETURN QUERY SELECT v_code, v_expires;
END
$$;
REVOKE ALL ON FUNCTION public.create_org_invite() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_org_invite() TO authenticated;

-- Same as 20260819120000, for the owner or an admin. Nobody removes the
-- owner (the owner leaves by transferring ownership first) or themselves.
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
END
$$;
REVOKE ALL ON FUNCTION public.remove_org_member(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_org_member(uuid) TO authenticated;

-- Admin or Staff ('admin' / 'member'), set by the owner or an admin. The
-- owner's role changes only through transfer_org_ownership.
CREATE OR REPLACE FUNCTION public.set_org_member_role(p_user_id uuid, p_role text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid;
  v_target_role text;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  IF p_role IS NULL OR p_role NOT IN ('admin', 'member') THEN
    RAISE EXCEPTION 'A role is admin or member (Staff)' USING ERRCODE = '22023';
  END IF;
  SELECT org_id INTO v_org FROM public.org_members WHERE user_id = v_user AND role IN ('owner', 'admin');
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Only the owner or an admin can change roles' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_target_role FROM public.org_members
   WHERE user_id = p_user_id AND org_id = v_org
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Member not found in your workspace' USING ERRCODE = 'P0002';
  END IF;
  IF v_target_role = 'owner' THEN
    RAISE EXCEPTION 'The owner''s role changes only by transferring ownership' USING ERRCODE = '42501';
  END IF;
  IF v_target_role = p_role THEN
    RETURN;
  END IF;

  UPDATE public.org_members SET role = p_role WHERE user_id = p_user_id;
  -- An admin made Staff saw every open invite code: they stop working.
  IF v_target_role = 'admin' THEN
    PERFORM public.org_expire_open_invites(v_org);
  END IF;
END
$$;
REVOKE ALL ON FUNCTION public.set_org_member_role(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_org_member_role(uuid, text) TO authenticated;

-- The owner hands the workspace to another member and becomes an admin.
CREATE OR REPLACE FUNCTION public.transfer_org_ownership(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  SELECT org_id INTO v_org FROM public.org_members WHERE user_id = v_user AND role = 'owner' FOR UPDATE;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Only the owner can transfer ownership' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_user_id = v_user THEN
    RAISE EXCEPTION 'Choose another member to make owner' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.org_members WHERE user_id = p_user_id AND org_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Member not found in your workspace' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.org_members SET role = 'admin' WHERE user_id = v_user;
  UPDATE public.org_members SET role = 'owner' WHERE user_id = p_user_id;
END
$$;
REVOKE ALL ON FUNCTION public.transfer_org_ownership(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transfer_org_ownership(uuid) TO authenticated;

-- ===========================================================================
-- 6. Per-person view
-- ===========================================================================

CREATE OR REPLACE FUNCTION public.set_per_person_view(p_on boolean)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  SELECT org_id INTO v_org FROM public.org_members WHERE user_id = auth.uid() AND role = 'owner';
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Only the owner can turn the per-person view on or off' USING ERRCODE = '42501';
  END IF;
  IF p_on IS NULL THEN
    RAISE EXCEPTION 'Choose on or off' USING ERRCODE = '22023';
  END IF;
  UPDATE public.orgs SET per_person_view = p_on WHERE id = v_org;
  RETURN p_on;
END
$$;
REVOKE ALL ON FUNCTION public.set_per_person_view(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_per_person_view(boolean) TO authenticated;

-- Work per member over the last p_days days (1 to 366), for the owner and
-- admins while the owner has the view on. No money. Sample rows are left
-- out. "Overdue" is as of today, not the period: p_today is the device's own
-- date (follow-ups are due on the member's local day), the server date when
-- missing or more than a day away from it.
--   open_cases          open cases assigned to the member now
--   leads_taken         leads captured in the period now assigned to the member
--   follow_ups_done     follow-ups the member marked done in the period
--   follow_ups_overdue  open follow-ups past due, the member's own or, with no
--                       assignee of their own, on a case assigned to the member
--   placements          cases assigned to the member that reached Placed in the period
CREATE OR REPLACE FUNCTION public.team_work_by_person(p_days integer DEFAULT 30, p_today date DEFAULT NULL)
RETURNS TABLE (
  user_id uuid,
  display_name text,
  role text,
  open_cases integer,
  leads_taken integer,
  follow_ups_done integer,
  follow_ups_overdue integer,
  placements integer
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org uuid := public.current_org_id();
  v_since timestamptz;
  v_today date := CASE WHEN p_today BETWEEN current_date - 1 AND current_date + 1 THEN p_today ELSE current_date END;
BEGIN
  IF auth.uid() IS NULL OR v_org IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  IF NOT public.current_org_is_manager() THEN
    RAISE EXCEPTION 'Only the owner or an admin can see per-person work' USING ERRCODE = '42501';
  END IF;
  IF NOT coalesce((SELECT o.per_person_view FROM public.orgs o WHERE o.id = v_org), false) THEN
    RAISE EXCEPTION 'The per-person view is off for this workspace' USING ERRCODE = '42501', HINT = 'per_person_view_off';
  END IF;
  IF p_days IS NULL OR p_days < 1 OR p_days > 366 THEN
    RAISE EXCEPTION 'Choose a period of 1 to 366 days' USING ERRCODE = '22023';
  END IF;
  v_since := now() - make_interval(days => p_days);

  RETURN QUERY
  SELECT m.user_id, m.display_name, m.role,
    (SELECT count(*) FROM public.cases c
      WHERE c.org_id = v_org AND c.assigned_to = m.user_id AND NOT c.is_sample
        AND c.status NOT IN ('closed', 'lost'))::integer,
    (SELECT count(*) FROM public.cases c
      WHERE c.org_id = v_org AND c.assigned_to = m.user_id AND NOT c.is_sample
        AND c.lead_captured_at >= v_since)::integer,
    (SELECT count(*) FROM public.follow_ups f
      WHERE f.org_id = v_org AND f.completed_by = m.user_id AND NOT f.is_sample
        AND f.status = 'done' AND f.completed_at >= v_since)::integer,
    (SELECT count(*) FROM public.follow_ups f
       LEFT JOIN public.cases c ON c.id = f.case_id
      WHERE f.org_id = v_org AND NOT f.is_sample AND f.status = 'open'
        AND coalesce(f.assigned_to, c.assigned_to) = m.user_id
        AND f.due_on < v_today
        AND (f.snoozed_until IS NULL OR f.snoozed_until <= v_today))::integer,
    (SELECT count(DISTINCT h.case_id) FROM public.case_stage_history h
       JOIN public.cases c ON c.id = h.case_id
      WHERE h.org_id = v_org AND h.status = 'placed' AND h.entered_at >= v_since
        AND c.assigned_to = m.user_id AND NOT c.is_sample)::integer
    FROM public.org_members m
   WHERE m.org_id = v_org
   ORDER BY (m.role = 'owner') DESC, (m.role = 'admin') DESC, m.created_at;
END
$$;
REVOKE ALL ON FUNCTION public.team_work_by_person(integer, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.team_work_by_person(integer, date) TO authenticated;

-- ===========================================================================
-- 7. Backfill
-- ===========================================================================

-- Every case with any payment on it gets its case_payments row; then every
-- workspace with Staff has its mirror blanked (no other workspace changes).
ALTER TABLE public.cases DISABLE TRIGGER cases_payment_mirror;
INSERT INTO public.case_payments (case_id, org_id, payment_status, paid_amount)
SELECT c.id, c.org_id, c.payment_status, c.paid_amount
  FROM public.cases c
 WHERE c.paid_amount <> 0 OR c.payment_status NOT IN ('none', 'quoted')
ON CONFLICT (case_id) DO NOTHING;
ALTER TABLE public.cases ENABLE TRIGGER cases_payment_mirror;

DO $$
DECLARE
  v_org uuid;
BEGIN
  FOR v_org IN SELECT DISTINCT m.org_id FROM public.org_members m WHERE m.role = 'member' LOOP
    PERFORM public.case_payments_refresh(v_org);
  END LOOP;
END $$;

COMMIT;
