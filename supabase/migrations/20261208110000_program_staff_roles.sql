-- Program staff roles (Matt, 2026-12-08). A treatment program that claimed
-- its directory listing can have several staff in the program portal, each
-- with a role:
--
--   director    everything: the listing, beds, placement requests and
--               referrals, and the staff (invite, change roles, remove).
--               A listing with staff always keeps at least one Director.
--   admissions  the people side: placement requests, the families it refers,
--               bed counts. Sees the client and family details that needs.
--   marketing   the listing (description, levels of care, prices, insurance,
--               website, credentials) and aggregate counts. Never a client's
--               or family's details.
--
-- Until now every center account had equal access and a listing had at most
-- one (center_members_one_manager_per_listing). Production has no
-- center_members rows today; any row that exists becomes a Director, and
-- every claim path (a claim code, an approved request, a claim proved by
-- email) still makes its account the listing's Director (the column default).
-- A second person joins only through a Director's one-time staff invitation.
--
-- Access is enforced here, never only in the portal:
--
--   capability  roles                       what it gates
--   view        all                         reading the listing (RLS read)
--   counts      all                         center_listing_import_count,
--                                           program_referral_stats
--   listing     director, marketing         global_partners update (RLS),
--                                           program credentials writes
--   beds        director, admissions        set_listing_beds, the weekly
--                                           bed check-in email and its link
--   clients     director, admissions        list_center_placement_requests,
--                                           mark_placement_request_viewed,
--                                           respond_to_placement_request,
--                                           list_program_referrals,
--                                           program_referral_targets,
--                                           program_refer_family(_scoped)
--   staff       director                    the staff RPCs below
--
-- Helpers later features call (aftercare handoffs, outcome reports):
--   center_role_can(role, capability)     the table above, pure
--   current_center_role()                 the caller's role, or null
--   center_can(capability)                the caller may, on its own listing
--   center_listing_for(capability)        the caller's listing if it may
--   listing_caller_can(listing, capability)
--                                         a center member of that listing
--                                         who may, or a member of the
--                                         workspace that owns it
--   center_staff_recipients(listing, capability)
--                                         user ids to email (service only)
--
-- A workspace that owns its listing (owner_org_id) is unchanged: its members
-- keep full access. Roles are about program staff only.
--
-- Older app builds never read center_members; nothing they call changes
-- shape. The portal reads the role through my_center_access (deploy the
-- database first; the new portal falls back to full access on a database
-- without it).
BEGIN;

-- ===========================================================================
-- 1. The role on center_members
-- ===========================================================================

ALTER TABLE public.center_members
  ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'director',
  ADD COLUMN IF NOT EXISTS joined_via text NOT NULL DEFAULT 'claim',
  ADD COLUMN IF NOT EXISTS invited_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.center_members DROP CONSTRAINT IF EXISTS center_members_role_check;
ALTER TABLE public.center_members
  ADD CONSTRAINT center_members_role_check CHECK (role IN ('director', 'admissions', 'marketing'));
ALTER TABLE public.center_members DROP CONSTRAINT IF EXISTS center_members_joined_via_check;
ALTER TABLE public.center_members
  ADD CONSTRAINT center_members_joined_via_check CHECK (joined_via IN ('claim', 'invite'));

-- Several staff per listing now. The old index also kept two claims of one
-- listing from both landing at once; one claimer per listing keeps that.
DROP INDEX IF EXISTS public.center_members_one_manager_per_listing;
CREATE UNIQUE INDEX IF NOT EXISTS center_members_one_claimer_per_listing
  ON public.center_members (global_partner_id) WHERE joined_via = 'claim';

COMMENT ON COLUMN public.center_members.role IS
  'director, admissions or marketing (20261208110000). See public.center_role_can.';

-- What a role may do. Unknown roles and capabilities may do nothing.
CREATE OR REPLACE FUNCTION public.center_role_can(p_role text, p_capability text)
RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT coalesce(CASE p_capability
           WHEN 'view'    THEN p_role IN ('director', 'admissions', 'marketing')
           WHEN 'counts'  THEN p_role IN ('director', 'admissions', 'marketing')
           WHEN 'listing' THEN p_role IN ('director', 'marketing')
           WHEN 'beds'    THEN p_role IN ('director', 'admissions')
           WHEN 'clients' THEN p_role IN ('director', 'admissions')
           WHEN 'staff'   THEN p_role = 'director'
           ELSE false END, false)
$$;
REVOKE ALL ON FUNCTION public.center_role_can(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.center_role_can(text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.center_capabilities(p_role text)
RETURNS text[]
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT coalesce(array_agg(c ORDER BY o), '{}'::text[])
    FROM unnest(ARRAY['view', 'counts', 'listing', 'beds', 'clients', 'staff']) WITH ORDINALITY AS t(c, o)
   WHERE public.center_role_can(p_role, c)
$$;
REVOKE ALL ON FUNCTION public.center_capabilities(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.center_capabilities(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.current_center_role()
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$ SELECT m.role FROM public.center_members m WHERE m.user_id = auth.uid() $$;
REVOKE ALL ON FUNCTION public.current_center_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_center_role() TO authenticated;

CREATE OR REPLACE FUNCTION public.center_can(p_capability text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.center_members m
     WHERE m.user_id = auth.uid() AND public.center_role_can(m.role, p_capability))
$$;
REVOKE ALL ON FUNCTION public.center_can(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.center_can(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.center_listing_for(p_capability text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT m.global_partner_id FROM public.center_members m
   WHERE m.user_id = auth.uid() AND public.center_role_can(m.role, p_capability)
$$;
REVOKE ALL ON FUNCTION public.center_listing_for(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.center_listing_for(text) TO authenticated;

-- global_listing_claimed_by_caller, with the program side narrowed by role.
CREATE OR REPLACE FUNCTION public.listing_caller_can(p_global_id uuid, p_capability text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL AND p_global_id IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.center_members c
             WHERE c.global_partner_id = p_global_id AND c.user_id = auth.uid()
               AND public.center_role_can(c.role, p_capability))
    OR EXISTS (
      SELECT 1
        FROM public.global_partners g
        JOIN public.org_members m ON m.org_id = g.owner_org_id
       WHERE g.id = p_global_id
         AND m.user_id = auth.uid()
    )
  )
$$;
REVOKE ALL ON FUNCTION public.listing_caller_can(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.listing_caller_can(uuid, text) TO authenticated;

-- Who on a program's staff may get an email of a kind (service code only).
-- An email carrying a client's or family's details uses 'clients'.
CREATE OR REPLACE FUNCTION public.center_staff_recipients(p_global_id uuid, p_capability text)
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT m.user_id FROM public.center_members m
   WHERE m.global_partner_id = p_global_id AND public.center_role_can(m.role, p_capability)
   ORDER BY m.created_at, m.user_id
$$;
REVOKE ALL ON FUNCTION public.center_staff_recipients(uuid, text) FROM PUBLIC, anon, authenticated;

-- The portal's view of the signed-in account.
CREATE OR REPLACE FUNCTION public.my_center_access()
RETURNS TABLE (global_partner_id uuid, role text, capabilities text[])
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT m.global_partner_id, m.role, public.center_capabilities(m.role)
    FROM public.center_members m
   WHERE m.user_id = auth.uid()
$$;
REVOKE ALL ON FUNCTION public.my_center_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_center_access() TO authenticated;

-- ===========================================================================
-- 2. At least one Director
-- ===========================================================================

-- After any change, a listing that still has staff has a Director. AFTER ROW
-- triggers run at the end of the statement, so removing every manager at
-- once (ReferralFit's Remove this manager) or moving them all (a merge) is
-- fine.
CREATE OR REPLACE FUNCTION public.center_members_keep_director()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_listing uuid;
BEGIN
  FOREACH v_listing IN ARRAY ARRAY[CASE WHEN TG_OP <> 'INSERT' THEN OLD.global_partner_id END,
                                   CASE WHEN TG_OP <> 'DELETE' THEN NEW.global_partner_id END] LOOP
    CONTINUE WHEN v_listing IS NULL;
    IF EXISTS (SELECT 1 FROM public.center_members m WHERE m.global_partner_id = v_listing)
       AND NOT EXISTS (SELECT 1 FROM public.center_members m
                        WHERE m.global_partner_id = v_listing AND m.role = 'director') THEN
      RAISE EXCEPTION 'A program must keep at least one Director. Make someone else a Director first.'
        USING ERRCODE = '22023';
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION public.center_members_keep_director() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS center_members_keep_director ON public.center_members;
CREATE TRIGGER center_members_keep_director
AFTER INSERT OR DELETE OR UPDATE OF role, global_partner_id ON public.center_members
FOR EACH ROW EXECUTE FUNCTION public.center_members_keep_director();

-- ===========================================================================
-- 3. Staff invitations
-- ===========================================================================

-- One-time link a Director makes for a role: /join#<token> in the portal.
-- 256 random bits, kept only as a hash, good for 7 days and for one account.
CREATE TABLE IF NOT EXISTS public.center_staff_invites (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  global_partner_id uuid NOT NULL REFERENCES public.global_partners(id) ON DELETE CASCADE,
  role              text NOT NULL CHECK (role IN ('director', 'admissions', 'marketing')),
  label             text NOT NULL DEFAULT '' CHECK (length(label) <= 80),
  token_hash        bytea NOT NULL UNIQUE,
  created_by        uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL,
  used_by           uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  used_at           timestamptz,
  revoked_at        timestamptz,
  CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS center_staff_invites_listing_idx
  ON public.center_staff_invites (global_partner_id, created_at DESC);
ALTER TABLE public.center_staff_invites ENABLE ROW LEVEL SECURITY;
-- No policies: read and written only through the functions below.
REVOKE ALL ON public.center_staff_invites FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.center_staff_invite_days()
RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT 7 $$;
CREATE OR REPLACE FUNCTION public.center_staff_max()
RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT 25 $$;
REVOKE ALL ON FUNCTION public.center_staff_invite_days(), public.center_staff_max() FROM PUBLIC, anon, authenticated;

-- The caller's listing when they are a Director of it; else 42501.
CREATE OR REPLACE FUNCTION public.center_director_listing()
RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_listing uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  v_listing := public.center_listing_for('staff');
  IF v_listing IS NULL THEN
    RAISE EXCEPTION 'Only a Director of the program can manage its staff' USING ERRCODE = '42501';
  END IF;
  RETURN v_listing;
END
$$;
REVOKE ALL ON FUNCTION public.center_director_listing() FROM PUBLIC, anon, authenticated;

-- Why an invitation cannot be used now, or null when it can.
CREATE OR REPLACE FUNCTION public.center_staff_invite_problem(i public.center_staff_invites)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN i.used_at IS NOT NULL THEN 'used'
    WHEN i.revoked_at IS NOT NULL OR i.expires_at <= now() THEN 'inactive'
    -- The Director who made it must still be one, on this listing.
    WHEN NOT EXISTS (SELECT 1 FROM public.center_members m
                      WHERE m.user_id = i.created_by AND m.global_partner_id = i.global_partner_id
                        AND m.role = 'director') THEN 'inactive'
    WHEN NOT EXISTS (SELECT 1 FROM public.global_partners g
                      WHERE g.id = i.global_partner_id AND g.merged_into IS NULL AND g.status <> 'archived') THEN 'inactive'
    ELSE NULL END
$$;
REVOKE ALL ON FUNCTION public.center_staff_invite_problem(public.center_staff_invites) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_center_staff_invite(p_role text, p_label text DEFAULT '')
RETURNS TABLE (invite_id uuid, token text, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_listing uuid := public.center_director_listing();
  v_role text := lower(btrim(coalesce(p_role, '')));
  v_label text := btrim(regexp_replace(coalesce(p_label, ''), '[[:cntrl:]]+', ' ', 'g'));
  v_token text := pg_catalog.encode(extensions.gen_random_bytes(32), 'hex');
  v_expires timestamptz := now() + make_interval(days => public.center_staff_invite_days());
  v_open integer;
  v_staff integer;
  v_id uuid;
BEGIN
  IF v_role NOT IN ('director', 'admissions', 'marketing') THEN
    RAISE EXCEPTION 'Choose Director, Admissions or Marketing' USING ERRCODE = '22023';
  END IF;
  IF length(v_label) > 80 THEN
    RAISE EXCEPTION 'Keep the name under 80 characters' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('center_staff:' || v_listing::text));
  SELECT count(*) INTO v_open FROM public.center_staff_invites i
   WHERE i.global_partner_id = v_listing AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now();
  SELECT count(*) INTO v_staff FROM public.center_members m WHERE m.global_partner_id = v_listing;
  IF v_open >= 10 THEN
    RAISE EXCEPTION 'Your program has 10 open invitations. Cancel one, or wait until one is used.' USING ERRCODE = '22023';
  END IF;
  IF v_staff + v_open >= public.center_staff_max() THEN
    RAISE EXCEPTION 'A program can have up to % staff in ReferralFit, counting open invitations.', public.center_staff_max()
      USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(*) FROM public.center_staff_invites i
       WHERE i.global_partner_id = v_listing AND i.created_at > now() - interval '24 hours') >= 20 THEN
    RAISE EXCEPTION 'Your program made 20 invitations today. Try again tomorrow.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.center_staff_invites (global_partner_id, role, label, token_hash, created_by, expires_at)
  VALUES (v_listing, v_role, v_label, extensions.digest(v_token, 'sha256'), auth.uid(), v_expires)
  RETURNING id INTO v_id;
  RETURN QUERY SELECT v_id, v_token, v_expires;
END
$$;

CREATE OR REPLACE FUNCTION public.list_center_staff_invites()
RETURNS TABLE (invite_id uuid, role text, label text, created_at timestamptz, expires_at timestamptz, created_by_email text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_listing uuid := public.center_director_listing();
BEGIN
  RETURN QUERY
  SELECT i.id, i.role, i.label, i.created_at, i.expires_at, coalesce(u.email, '')::text
    FROM public.center_staff_invites i
    LEFT JOIN auth.users u ON u.id = i.created_by
   WHERE i.global_partner_id = v_listing AND public.center_staff_invite_problem(i) IS NULL
   ORDER BY i.created_at DESC;
END
$$;

CREATE OR REPLACE FUNCTION public.revoke_center_staff_invite(p_invite_id uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_listing uuid := public.center_director_listing();
BEGIN
  UPDATE public.center_staff_invites i SET revoked_at = now()
   WHERE i.id = p_invite_id AND i.global_partner_id = v_listing AND i.used_at IS NULL AND i.revoked_at IS NULL;
  RETURN FOUND;
END
$$;

CREATE OR REPLACE FUNCTION public.center_staff_invite_for_token(p_token text)
RETURNS public.center_staff_invites
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT i.* FROM public.center_staff_invites i
   WHERE coalesce(p_token, '') ~ '^[0-9a-f]{64}$'
     AND i.token_hash = extensions.digest(lower(p_token), 'sha256')
$$;
REVOKE ALL ON FUNCTION public.center_staff_invite_for_token(text) FROM PUBLIC, anon, authenticated;

-- What the link says, before signing in. Changes nothing.
CREATE OR REPLACE FUNCTION public.public_center_staff_invite_open(p_token text)
RETURNS TABLE (listing_name text, role text, status text, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.listing_display_name(i.global_partner_id), i.role,
         coalesce(public.center_staff_invite_problem(i), 'open'), i.expires_at
    FROM public.center_staff_invite_for_token(lower(btrim(coalesce(p_token, '')))) AS i
   WHERE i.id IS NOT NULL
$$;
REVOKE ALL ON FUNCTION public.public_center_staff_invite_open(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_center_staff_invite_open(text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.join_center_staff(p_token text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_id uuid;
  i public.center_staff_invites%ROWTYPE;
  v_problem text;
  v_mine uuid;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  v_id := (public.center_staff_invite_for_token(lower(btrim(coalesce(p_token, ''))))).id;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'This invitation link is not valid. Ask your program''s Director for a new one.' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO i FROM public.center_staff_invites x WHERE x.id = v_id FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtext('center_staff:' || i.global_partner_id::text));
  SELECT m.global_partner_id INTO v_mine FROM public.center_members m WHERE m.user_id = v_user;
  -- Opening the link again after joining.
  IF i.used_by = v_user AND v_mine = i.global_partner_id THEN
    RETURN i.global_partner_id;
  END IF;
  v_problem := public.center_staff_invite_problem(i);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'This invitation is no longer active. Ask your program''s Director for a new one.' USING ERRCODE = '22023';
  END IF;
  IF v_mine IS NOT NULL THEN
    RAISE EXCEPTION 'This account already works with a program in ReferralFit. Sign in with another account to join.'
      USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(*) FROM public.center_members m WHERE m.global_partner_id = i.global_partner_id) >= public.center_staff_max() THEN
    RAISE EXCEPTION 'This program already has % staff in ReferralFit.', public.center_staff_max() USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.center_members (user_id, global_partner_id, role, joined_via, invited_by)
  VALUES (v_user, i.global_partner_id, i.role, 'invite', i.created_by);
  UPDATE public.center_staff_invites x SET used_by = v_user, used_at = now() WHERE x.id = i.id;
  -- A request to claim a listing this account no longer needs.
  UPDATE public.program_claim_requests r SET status = 'cancelled', decided_at = now()
   WHERE r.user_id = v_user AND r.status = 'pending';
  RETURN i.global_partner_id;
END
$$;

-- ===========================================================================
-- 4. Managing staff
-- ===========================================================================

CREATE OR REPLACE FUNCTION public.list_center_staff()
RETURNS TABLE (user_id uuid, email text, role text, joined_at timestamptz, joined_via text, is_me boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_listing uuid := public.center_director_listing();
BEGIN
  RETURN QUERY
  SELECT m.user_id, coalesce(u.email, '')::text, m.role, m.created_at, m.joined_via, m.user_id = auth.uid()
    FROM public.center_members m
    LEFT JOIN auth.users u ON u.id = m.user_id
   WHERE m.global_partner_id = v_listing
   ORDER BY (m.role = 'director') DESC, m.created_at, m.user_id;
END
$$;

-- A Director of the same listing, or ReferralFit (a platform admin, or the
-- server itself with no signed-in user: the SQL editor, the service role, as
-- approve_center_claim_request allows), may change a role. The last
-- Director cannot step down (the trigger).
CREATE OR REPLACE FUNCTION public.center_staff_target_listing(p_user_id uuid)
RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_listing uuid;
  v_staff boolean := auth.uid() IS NULL OR public.is_platform_admin();
BEGIN
  SELECT m.global_partner_id INTO v_listing FROM public.center_members m WHERE m.user_id = p_user_id;
  IF v_listing IS NOT NULL
     AND (v_staff OR v_listing = public.center_listing_for('staff')) THEN
    RETURN v_listing;
  END IF;
  IF NOT v_staff AND public.center_listing_for('staff') IS NULL THEN
    RAISE EXCEPTION 'Only a Director of the program can manage its staff' USING ERRCODE = '42501';
  END IF;
  RAISE EXCEPTION 'That person is not on your program''s staff' USING ERRCODE = 'P0002';
END
$$;
REVOKE ALL ON FUNCTION public.center_staff_target_listing(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.set_center_staff_role(p_user_id uuid, p_role text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_listing uuid := public.center_staff_target_listing(p_user_id);
  v_role text := lower(btrim(coalesce(p_role, '')));
BEGIN
  IF v_role NOT IN ('director', 'admissions', 'marketing') THEN
    RAISE EXCEPTION 'Choose Director, Admissions or Marketing' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('center_staff:' || v_listing::text));
  UPDATE public.center_members m SET role = v_role WHERE m.user_id = p_user_id AND m.global_partner_id = v_listing;
  RETURN v_role;
END
$$;

CREATE OR REPLACE FUNCTION public.remove_center_staff(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_listing uuid := public.center_staff_target_listing(p_user_id);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('center_staff:' || v_listing::text));
  DELETE FROM public.center_members m WHERE m.user_id = p_user_id AND m.global_partner_id = v_listing;
  RETURN FOUND;
END
$$;

REVOKE ALL ON FUNCTION
  public.create_center_staff_invite(text, text),
  public.list_center_staff_invites(),
  public.revoke_center_staff_invite(uuid),
  public.join_center_staff(text),
  public.list_center_staff(),
  public.set_center_staff_role(uuid, text),
  public.remove_center_staff(uuid)
FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.create_center_staff_invite(text, text),
  public.list_center_staff_invites(),
  public.revoke_center_staff_invite(uuid),
  public.join_center_staff(text),
  public.list_center_staff(),
  public.set_center_staff_role(uuid, text),
  public.remove_center_staff(uuid)
TO authenticated;

-- ===========================================================================
-- 5. Every program-side check now asks for a capability
-- ===========================================================================

-- 5a. The listing: Director and Marketing edit it. Everyone on staff reads
-- it ("center read own" is unchanged).
DROP POLICY IF EXISTS "global_partners: center update own" ON public.global_partners;
CREATE POLICY "global_partners: center update own" ON public.global_partners
  FOR UPDATE USING (id = public.center_listing_for('listing'))
  WITH CHECK (id = public.center_listing_for('listing'));

-- 5b. Credentials are part of the listing.
CREATE OR REPLACE FUNCTION public.program_credential_writer_scope(p_global_partner_id uuid, p_partner_id uuid)
RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org uuid;
  v_merged uuid;
BEGIN
  IF (p_global_partner_id IS NULL) = (p_partner_id IS NULL) THEN
    RAISE EXCEPTION 'A credential belongs to one directory listing or to one of your partners' USING ERRCODE = '22023';
  END IF;
  IF p_global_partner_id IS NOT NULL THEN
    SELECT g.merged_into INTO v_merged FROM public.global_partners g WHERE g.id = p_global_partner_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Directory listing not found' USING ERRCODE = 'P0002';
    END IF;
    IF NOT public.is_platform_admin() AND NOT public.listing_caller_can(p_global_partner_id, 'listing') THEN
      RAISE EXCEPTION 'Only the program that claimed this listing, or ReferralFit, can change its credentials' USING ERRCODE = '42501';
    END IF;
    IF v_merged IS NOT NULL AND NOT public.is_platform_admin() THEN
      RAISE EXCEPTION 'This listing was merged into another. Update the credentials there.' USING ERRCODE = '22023';
    END IF;
    RETURN NULL;
  END IF;
  SELECT p.org_id INTO v_org FROM public.partners p
   WHERE p.id = p_partner_id AND p.org_id = public.current_org_id();
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Partner not found in your workspace' USING ERRCODE = 'P0002';
  END IF;
  RETURN v_org;
END
$$;
REVOKE ALL ON FUNCTION public.program_credential_writer_scope(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- 5c. Beds: Director and Admissions, in the portal and by the weekly email.
CREATE OR REPLACE FUNCTION public.set_listing_beds(p_global_id uuid, p_beds_male integer, p_beds_female integer, p_contact_name text, p_contact_phone text)
RETURNS TABLE(beds_male integer, beds_female integer, beds_updated_at timestamp with time zone, beds_stale boolean, beds_cadence_days integer)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.global_partners g WHERE g.id = p_global_id) THEN
    RAISE EXCEPTION 'Directory listing not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.is_platform_admin() AND NOT public.listing_caller_can(p_global_id, 'beds') THEN
    RAISE EXCEPTION 'Only the program that claimed this listing or a platform admin can update its beds' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT * FROM public.apply_listing_beds(p_global_id, p_beds_male, p_beds_female, p_contact_name, p_contact_phone, v_user);
END
$$;
REVOKE ALL ON FUNCTION public.set_listing_beds(uuid, integer, integer, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_listing_beds(uuid, integer, integer, text, text) TO authenticated;

-- Also decides the bed check-in email (email_prepare_problem) and its link
-- (bed_link_target): a Marketing account gets neither.
CREATE OR REPLACE FUNCTION public.bed_reminder_eligible(p_user_id uuid, p_global_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.center_members m
      JOIN public.global_partners g ON g.id = m.global_partner_id
     WHERE m.user_id = p_user_id AND m.global_partner_id = p_global_id
       AND public.center_role_can(m.role, 'beds')
       AND g.status = 'active' AND public.listing_carries_beds(g.types))
$$;
REVOKE ALL ON FUNCTION public.bed_reminder_eligible(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.notify_bed_reminders()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row record;
  v_count integer := 0;
BEGIN
  FOR v_row IN SELECT m.user_id, m.global_partner_id
                 FROM public.center_members m
                 JOIN public.global_partners g ON g.id = m.global_partner_id
                WHERE g.status = 'active' AND public.listing_carries_beds(g.types)
                  AND public.center_role_can(m.role, 'beds')
                  AND (g.beds_updated_at IS NULL OR g.beds_updated_at < now() - interval '5 days')
                  AND NOT EXISTS (SELECT 1 FROM public.email_outbox o
                                   WHERE o.user_id = m.user_id AND o.kind = 'bed_reminder' AND o.error IS NULL
                                     AND o.created_at > now() - interval '4 days 20 hours') LOOP
    IF public.email_enqueue(v_row.user_id, 'bed_reminder', jsonb_build_object('global_partner_id', v_row.global_partner_id)) THEN
      v_count := v_count + 1;
    END IF;
  END LOOP;
  RETURN v_count;
END
$$;
REVOKE ALL ON FUNCTION public.notify_bed_reminders() FROM PUBLIC, anon, authenticated, service_role;

-- 5d. Placement requests carry a client's needs: Director and Admissions.
-- A workspace that owns its listing is unchanged.
CREATE OR REPLACE FUNCTION public.list_center_placement_requests(p_recipient_id uuid DEFAULT NULL::uuid)
RETURNS TABLE(recipient_id uuid, request_id uuid, practice_name text, payload jsonb, sent_at timestamp with time zone, respond_by timestamp with time zone, request_status text, status text, can_respond boolean, viewed_at timestamp with time zone, responded_at timestamp with time zone, bed_available text, likely_accept text, earliest_admit_on date, daily_rate integer, cost_note text, note text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  RETURN QUERY
  SELECT r.id, q.id, public.placement_practice_name(q.org_id), q.payload, q.created_at, q.respond_by, q.status,
         public.placement_recipient_status(CASE WHEN NOT r.entered_by_practice THEN r.status
                                                WHEN r.viewed_at IS NULL THEN 'sent' ELSE 'viewed' END, q.respond_by, now()),
         q.status = 'open' AND now() <= q.respond_by,
         r.viewed_at, a.responded_at, a.bed_available, a.likely_accept, a.earliest_admit_on,
         a.daily_rate, a.cost_note, a.note
    FROM public.placement_request_recipients r
    JOIN public.placement_requests q ON q.id = r.request_id
    LEFT JOIN public.placement_request_recipients a ON a.id = r.id AND NOT r.entered_by_practice
   WHERE r.channel = 'portal'
     AND r.global_partner_id IN (
           SELECT c.global_partner_id FROM public.center_members c
            WHERE c.user_id = auth.uid() AND public.center_role_can(c.role, 'clients')
           UNION
           SELECT g.id FROM public.global_partners g JOIN public.org_members m ON m.org_id = g.owner_org_id
            WHERE m.user_id = auth.uid())
     AND (p_recipient_id IS NULL OR r.id = p_recipient_id)
   ORDER BY q.created_at DESC, r.id
   LIMIT 200;
END
$$;
REVOKE ALL ON FUNCTION public.list_center_placement_requests(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_center_placement_requests(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_placement_request_viewed(p_recipient_id uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_listing uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  SELECT r.global_partner_id INTO v_listing FROM public.placement_request_recipients r
   WHERE r.id = p_recipient_id AND r.channel = 'portal';
  IF NOT FOUND OR NOT public.listing_caller_can(v_listing, 'clients') THEN
    RAISE EXCEPTION 'Placement request not found' USING ERRCODE = 'P0002';
  END IF;
  UPDATE public.placement_request_recipients r
     SET viewed_at = now(), status = CASE WHEN r.status = 'sent' THEN 'viewed' ELSE r.status END
   WHERE r.id = p_recipient_id AND r.viewed_at IS NULL;
  RETURN FOUND;
END
$$;
REVOKE ALL ON FUNCTION public.mark_placement_request_viewed(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_placement_request_viewed(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.respond_to_placement_request(p_recipient_id uuid, p_bed_available text, p_likely_accept text, p_earliest_admit_on date, p_daily_rate integer, p_cost_note text, p_note text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r public.placement_request_recipients%ROWTYPE;
  q public.placement_requests%ROWTYPE;
  v_problem text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  SELECT * INTO r FROM public.placement_request_recipients x WHERE x.id = p_recipient_id AND x.channel = 'portal';
  IF NOT FOUND OR NOT public.listing_caller_can(r.global_partner_id, 'clients') THEN
    RAISE EXCEPTION 'Placement request not found' USING ERRCODE = 'P0002';
  END IF;
  -- Locked: a cancel and an answer never cross.
  SELECT * INTO q FROM public.placement_requests WHERE id = r.request_id FOR UPDATE;
  IF q.status <> 'open' THEN
    RAISE EXCEPTION 'This request is closed. The practice is no longer waiting for answers.' USING ERRCODE = '22023';
  END IF;
  IF now() > q.respond_by THEN
    RAISE EXCEPTION 'The time to answer this request has passed' USING ERRCODE = '22023';
  END IF;
  v_problem := public.placement_answer_problem(p_bed_available, p_likely_accept, p_earliest_admit_on, p_daily_rate,
                                               p_cost_note, p_note, (q.created_at AT TIME ZONE 'UTC')::date);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION '%', v_problem USING ERRCODE = '22023';
  END IF;
  UPDATE public.placement_request_recipients x
     SET bed_available = p_bed_available, likely_accept = p_likely_accept, earliest_admit_on = p_earliest_admit_on,
         daily_rate = p_daily_rate, cost_note = btrim(coalesce(p_cost_note, '')), note = btrim(coalesce(p_note, '')),
         status = CASE WHEN p_likely_accept = 'no' THEN 'declined' ELSE 'responded' END,
         responded_at = now(), responded_by = auth.uid(), entered_by_practice = false,
         viewed_at = coalesce(x.viewed_at, now())
   WHERE x.id = r.id;
  RETURN (SELECT to_jsonb(v) FROM public.list_center_placement_requests(r.id) AS v);
END
$$;
REVOKE ALL ON FUNCTION public.respond_to_placement_request(uuid, text, text, date, integer, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_to_placement_request(uuid, text, text, date, integer, text, text) TO authenticated;

-- 5e. Families a program refers: Director and Admissions. This helper backs
-- list_program_referrals, program_referral_targets and
-- program_refer_family(_scoped); the counts below use their own.
CREATE OR REPLACE FUNCTION public.program_referral_caller_listing()
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT m.global_partner_id
    FROM public.center_members m
    JOIN public.global_partners g ON g.id = m.global_partner_id
   WHERE m.user_id = auth.uid() AND g.status = 'active'
     AND public.center_role_can(m.role, 'clients')
$$;
REVOKE ALL ON FUNCTION public.program_referral_caller_listing() FROM PUBLIC, anon, authenticated;

-- Aggregate counts per practice, no family: every role.
CREATE OR REPLACE FUNCTION public.program_referral_stats()
RETURNS TABLE(to_global_partner_id uuid, to_display text, sent integer, shared integer, reached_within_24h integer, median_minutes_to_reach integer, consult_or_intervention integer, entered_treatment integer, last_referred_at timestamp with time zone)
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
         max(r.created_at)
    FROM public.program_referral_rows(v_from) r
   GROUP BY r.to_org_id
   ORDER BY max(r.created_at) DESC;
END
$$;
REVOKE ALL ON FUNCTION public.program_referral_stats() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.program_referral_stats() TO authenticated;

-- ===========================================================================
-- 6. Deleting an account
-- ===========================================================================

-- As for a workspace owner with members: a program's only Director cannot
-- leave other staff behind with nobody to manage them.
CREATE OR REPLACE FUNCTION public.delete_own_account()
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid;
  v_role text;
  v_others integer := 0;
  v_staff integer := 0;
  v_prev_pub text := coalesce(current_setting('referralfit.seed_publish', true), '');
  v_prev_beds text := coalesce(current_setting('referralfit.beds_rpc', true), '');
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = v_user) THEN
    RAISE EXCEPTION 'This account no longer exists' USING ERRCODE = 'P0002';
  END IF;

  SELECT count(*) INTO v_staff
    FROM public.center_members me
    JOIN public.center_members m ON m.global_partner_id = me.global_partner_id AND m.user_id <> v_user
   WHERE me.user_id = v_user AND me.role = 'director'
     AND NOT EXISTS (SELECT 1 FROM public.center_members d
                      WHERE d.global_partner_id = me.global_partner_id AND d.user_id <> v_user AND d.role = 'director');
  IF v_staff > 0 THEN
    RAISE EXCEPTION
      'You are the only Director of your program, which has % other staff member(s) in ReferralFit. Make one of them a Director, or remove them, on the Staff page of the program portal, then delete your account.',
      v_staff
      USING ERRCODE = '22023';
  END IF;

  SELECT org_id, role INTO v_org, v_role
    FROM public.org_members
   WHERE user_id = v_user;

  IF v_org IS NOT NULL AND v_role = 'owner' THEN
    SELECT count(*) INTO v_others
      FROM public.org_members
     WHERE org_id = v_org AND user_id <> v_user;
    IF v_others > 0 THEN
      RAISE EXCEPTION
        'Your workspace still has % other member(s). Remove them from the Workspace screen first (each keeps their own workspace), or contact ReferralFit to transfer ownership, then delete your account.',
        v_others
        USING ERRCODE = '22023';
    END IF;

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

COMMIT;
