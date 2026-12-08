-- A shared case team (docs/CASE_TEAMS.md).
--
-- Several ReferralFit practices (an interventionist, a family coach and a
-- therapist, each in its own practice workspace) work one family together.
-- The case stays owned by its home practice. The home practice invites other
-- practice workspaces onto the case team; they share a display title, the
-- team, and a thread of posts, and only while the client's release covers it.
--
-- 1. case_releases_in_force / case_release_scope_ok: the release rules of
--    20261208120000 in one place. case_release_active (the gate) is
--    rewritten on top of them with the same signature, callers and answers;
--    the team code below uses the same helpers, so there is one rule.
-- 2. case_teams (one row per shared case: the display title the home
--    practice sets), case_team_practices (one row per invited practice and
--    its status), case_team_posts (the shared thread). RLS on, no client
--    grants: every read and write goes through the RPCs below, which check
--    the caller's workspace and the release at read time. Revocation and
--    expiry cut access the moment they happen, with no cleanup job.
-- 3. Posts are append-only: editable by their author for 15 minutes, never
--    deleted (a trigger refuses both, for every role); they go only with
--    their case.
-- 4. Push: notification kind case_team_post and the preference of the same
--    name (on by default). The push says only that a shared case has a new
--    post; its data is the case id.
--
-- Nothing an older build (1.5.0, 1.6.0) reads or writes changes. They never
-- see the new tables; the new preference column has a default.
--
-- Transit-safe: ASCII only, no backslashes.

BEGIN;

-- ===========================================================================
-- 1. The release rules in one place
-- ===========================================================================

-- The client-signed releases on a case that are in force today for a
-- recipient (a practice workspace, or a Directory listing), as the gate of
-- 20261208120000 defines them: client-signed, not revoked, signed on or
-- before today, not past expires_on, and naming that recipient (its practice
-- workspace or listing read live through a partner's listing and a listing's
-- owner). A release that names a listing names whoever owns it now: the
-- practice stored when it was saved counts only when no listing is left.
-- Internal: no caller checks.
CREATE OR REPLACE FUNCTION public.case_releases_in_force(p_case_id uuid, p_recipient_org uuid, p_recipient_listing uuid)
RETURNS SETOF public.case_releases
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT r.*
    FROM public.case_releases r
    JOIN public.cases c ON c.id = r.case_id AND c.org_id = r.org_id
    LEFT JOIN public.partners p ON p.id = r.recipient_partner_id AND p.org_id = r.org_id
    LEFT JOIN public.global_partners g ON g.id = coalesce(r.recipient_listing_id, p.global_partner_id)
   WHERE r.case_id = p_case_id
     AND r.client_signed
     AND r.revoked_at IS NULL
     AND r.signed_on <= current_date
     AND (r.expires_on IS NULL OR r.expires_on >= current_date)
     AND ((p_recipient_listing IS NOT NULL AND coalesce(r.recipient_listing_id, p.global_partner_id) = p_recipient_listing)
       OR (p_recipient_org IS NOT NULL
           AND CASE WHEN g.id IS NOT NULL THEN g.owner_org_id ELSE r.recipient_org_id END = p_recipient_org))
$$;
REVOKE ALL ON FUNCTION public.case_releases_in_force(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Does this release cover the scope? Null scope: any.
CREATE OR REPLACE FUNCTION public.case_release_scope_ok(r public.case_releases, p_scope text)
RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT p_scope IS NULL OR coalesce(CASE p_scope
    WHEN 'attendance' THEN r.share_attendance
    WHEN 'progress' THEN r.share_progress
    WHEN 'assessment' THEN r.share_assessment
    WHEN 'treatment_plan' THEN r.share_treatment_plan
    WHEN 'discharge' THEN r.share_discharge
    WHEN 'other' THEN btrim(r.share_other) <> ''
  END, false)
$$;
REVOKE ALL ON FUNCTION public.case_release_scope_ok(public.case_releases, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.case_release_scope_valid(p_scope text)
RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $$ SELECT p_scope IN ('attendance', 'progress', 'assessment', 'treatment_plan', 'discharge', 'other') $$;
REVOKE ALL ON FUNCTION public.case_release_scope_valid(text) FROM PUBLIC, anon, authenticated, service_role;

-- Internal: a release in force for this practice covering the scope.
CREATE OR REPLACE FUNCTION public.case_release_covers(p_case_id uuid, p_recipient_org uuid, p_recipient_listing uuid, p_scope text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.case_releases_in_force(p_case_id, p_recipient_org, p_recipient_listing) r
     WHERE public.case_release_scope_ok(r, p_scope)
  )
$$;
REVOKE ALL ON FUNCTION public.case_release_covers(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- The gate, as in 20261208120000 (same signature, same callers, same
-- answers), on top of the helpers above.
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
  IF p_scope IS NOT NULL AND NOT public.case_release_scope_valid(p_scope) THEN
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
  RETURN public.case_release_covers(p_case_id, p_recipient_org, v_listing, p_scope);
END
$$;
REVOKE ALL ON FUNCTION public.case_release_active(uuid, uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.case_release_active(uuid, uuid, uuid, text) TO authenticated, service_role;

-- "through Mar 5, 2027" for the release in force that lasts longest (one that
-- ends on an event only counts as longest). Null when none is in force.
CREATE OR REPLACE FUNCTION public.case_team_release_until(p_case_id uuid, p_org uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.case_release_until(r.expires_on, r.expires_event)
    FROM public.case_releases_in_force(p_case_id, p_org, NULL) r
   ORDER BY (r.expires_on IS NULL) DESC, r.expires_on DESC, r.signed_on DESC
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.case_team_release_until(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The scopes the releases in force cover for this practice, in the app's order.
CREATE OR REPLACE FUNCTION public.case_team_release_scopes(p_case_id uuid, p_org uuid)
RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce(array_agg(s.scope ORDER BY s.ord), ARRAY[]::text[])
    FROM unnest(ARRAY['attendance', 'progress', 'assessment', 'treatment_plan', 'discharge', 'other']) WITH ORDINALITY AS s(scope, ord)
   WHERE public.case_release_covers(p_case_id, p_org, NULL, s.scope)
$$;
REVOKE ALL ON FUNCTION public.case_team_release_scopes(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ===========================================================================
-- 2. Tables
-- ===========================================================================

-- One row per shared case. org_id is the home practice (the case's own).
CREATE TABLE public.case_teams (
  case_id      uuid PRIMARY KEY,
  org_id       uuid NOT NULL,
  -- What the team sees instead of the case's internal title. The app
  -- suggests the client's first name and last initial.
  share_title  text NOT NULL CHECK (length(btrim(share_title)) BETWEEN 1 AND 80),
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  -- Like case_releases: follows its case when a workspace moves, goes with it.
  CONSTRAINT case_teams_case_org_fk FOREIGN KEY (case_id, org_id) REFERENCES public.cases (id, org_id)
    ON UPDATE CASCADE ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE
);
CREATE INDEX case_teams_org_idx ON public.case_teams (org_id);

-- One row per practice invited onto a case team. A practice that is removed,
-- declines or leaves can be invited again (the same row goes back to invited).
CREATE TABLE public.case_team_practices (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id       uuid NOT NULL REFERENCES public.case_teams(case_id) ON DELETE CASCADE,
  org_id        uuid NOT NULL,
  team_org_id   uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  status        text NOT NULL CHECK (status IN ('invited', 'active', 'declined', 'removed', 'left')),
  invited_by    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  invited_at    timestamptz NOT NULL DEFAULT now(),
  responded_by  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  responded_at  timestamptz,
  ended_by      uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ended_at      timestamptz,
  CONSTRAINT case_team_practices_one UNIQUE (case_id, team_org_id),
  CONSTRAINT case_team_practices_case_org_fk FOREIGN KEY (case_id, org_id) REFERENCES public.cases (id, org_id)
    ON UPDATE CASCADE ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE
);
CREATE INDEX case_team_practices_team_idx ON public.case_team_practices (team_org_id, status);

-- The shared thread. org_id is the home practice; from_home marks a post by
-- the home practice (it survives a workspace move); author_org_id is the
-- practice that posted. The names are kept as posted, so the record reads
-- right after someone leaves.
CREATE TABLE public.case_team_posts (
  id               uuid PRIMARY KEY,
  case_id          uuid NOT NULL,
  org_id           uuid NOT NULL,
  from_home        boolean NOT NULL,
  author_org_id    uuid REFERENCES public.orgs(id) ON DELETE SET NULL,
  author_org_name  text NOT NULL CHECK (length(author_org_name) <= 200),
  author_id        uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  author_name      text NOT NULL CHECK (length(author_name) <= 120),
  scope            text NOT NULL CHECK (scope IN ('attendance', 'progress', 'assessment', 'treatment_plan', 'discharge', 'other')),
  body             text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 4000),
  created_at       timestamptz NOT NULL DEFAULT now(),
  edited_at        timestamptz,
  CONSTRAINT case_team_posts_case_org_fk FOREIGN KEY (case_id, org_id) REFERENCES public.cases (id, org_id)
    ON UPDATE CASCADE ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE
);
CREATE INDEX case_team_posts_case_idx ON public.case_team_posts (case_id, created_at DESC);

ALTER TABLE public.case_teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.case_team_practices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.case_team_posts ENABLE ROW LEVEL SECURITY;
-- No policies and no grants: clients reach these rows only through the RPCs.
REVOKE ALL ON public.case_teams FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.case_team_practices FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.case_team_posts FROM PUBLIC, anon, authenticated;

-- Posts are append-only. Only the body (and edited_at) changes, and only in
-- the first 15 minutes; the database's own changes are let through: a
-- workspace move (org_id) and a link cleared because the practice or account
-- it named was deleted.
CREATE OR REPLACE FUNCTION public.case_team_posts_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Only with its case (a cascade runs inside the foreign key's trigger).
    IF pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'Case team posts are never deleted. Post a correction instead.' USING ERRCODE = '42501';
  END IF;
  IF (NEW.id, NEW.case_id, NEW.from_home, NEW.author_org_name, NEW.author_name, NEW.scope, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.case_id, OLD.from_home, OLD.author_org_name, OLD.author_name, OLD.scope, OLD.created_at)
     OR (NEW.author_org_id IS DISTINCT FROM OLD.author_org_id AND NEW.author_org_id IS NOT NULL)
     OR (NEW.author_id IS DISTINCT FROM OLD.author_id AND NEW.author_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Only the text of a post can be edited' USING ERRCODE = '42501';
  END IF;
  IF NEW.body IS DISTINCT FROM OLD.body OR NEW.edited_at IS DISTINCT FROM OLD.edited_at THEN
    IF now() > OLD.created_at + interval '15 minutes' THEN
      RAISE EXCEPTION 'A post can be edited for 15 minutes. Post a correction instead.'
        USING ERRCODE = '42501', HINT = 'edit_window';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.case_team_posts_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER case_team_posts_guard BEFORE UPDATE OR DELETE ON public.case_team_posts
  FOR EACH ROW EXECUTE FUNCTION public.case_team_posts_guard();

-- ===========================================================================
-- 3. Helpers
-- ===========================================================================

-- A practice's name as others see it: its Directory profile, else the
-- workspace name.
CREATE OR REPLACE FUNCTION public.case_team_org_label(p_org uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce(
    (SELECT coalesce(nullif(btrim(g.organization), ''), btrim(g.name))
       FROM public.global_partners g
      WHERE g.owner_org_id = p_org AND g.status <> 'archived'
      ORDER BY (g.status = 'active') DESC, g.created_at
      LIMIT 1),
    (SELECT btrim(o.name) FROM public.orgs o WHERE o.id = p_org),
    'A practice')
$$;
REVOKE ALL ON FUNCTION public.case_team_org_label(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- How the caller's workspace stands on a case: 'home' (the case is its own),
-- 'invited' or 'active' (a team practice), or null (nothing).
CREATE OR REPLACE FUNCTION public.case_team_standing(p_case_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
           WHEN auth.uid() IS NULL OR public.current_org_id() IS NULL THEN NULL
           WHEN EXISTS (SELECT 1 FROM public.cases c WHERE c.id = p_case_id AND c.org_id = public.current_org_id()) THEN 'home'
           ELSE (SELECT t.status FROM public.case_team_practices t
                  WHERE t.case_id = p_case_id AND t.team_org_id = public.current_org_id()
                    AND t.team_org_id <> t.org_id AND t.status IN ('invited', 'active'))
         END
$$;
REVOKE ALL ON FUNCTION public.case_team_standing(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ===========================================================================
-- 4. The home practice: who can join, invite, the title, remove
-- ===========================================================================

-- Practices on ReferralFit that a client-signed release in force on this
-- case names (through their claimed Directory listing, or a partner linked to
-- it), with where they stand on the team. Home practice members only.
CREATE OR REPLACE FUNCTION public.case_team_candidates(p_case_id uuid)
RETURNS TABLE (org_id uuid, name text, release_until text, scopes text[], status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.case_team_standing(p_case_id) IS DISTINCT FROM 'home' THEN RETURN; END IF;
  RETURN QUERY
  WITH named AS (
    SELECT DISTINCT CASE WHEN g.id IS NOT NULL THEN g.owner_org_id ELSE r.recipient_org_id END AS team_org
      FROM public.case_releases r
      LEFT JOIN public.partners p ON p.id = r.recipient_partner_id AND p.org_id = r.org_id
      LEFT JOIN public.global_partners g ON g.id = coalesce(r.recipient_listing_id, p.global_partner_id)
     WHERE r.case_id = p_case_id AND r.org_id = public.current_org_id() AND r.client_signed AND r.revoked_at IS NULL
  )
  SELECT n.team_org, public.case_team_org_label(n.team_org), public.case_team_release_until(p_case_id, n.team_org),
         public.case_team_release_scopes(p_case_id, n.team_org), t.status
    FROM named n
    JOIN public.orgs o ON o.id = n.team_org
    LEFT JOIN public.case_team_practices t ON t.case_id = p_case_id AND t.team_org_id = n.team_org
   WHERE n.team_org IS NOT NULL
     AND n.team_org <> public.current_org_id()
     AND public.case_release_covers(p_case_id, n.team_org, NULL, NULL)
   ORDER BY 2;
END
$$;
REVOKE ALL ON FUNCTION public.case_team_candidates(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.case_team_candidates(uuid) TO authenticated;

-- Invite a practice onto the case team. Any member of the home practice.
-- Allowed only while a client-signed release in force names that practice.
-- p_share_title sets the title the team sees (required the first time).
-- Returns the practice's status: 'invited', or 'active' when it already is.
CREATE OR REPLACE FUNCTION public.invite_case_team_practice(p_case_id uuid, p_team_org_id uuid, p_share_title text DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid := public.current_org_id();
  v_case record;
  v_title text := left(btrim(coalesce(p_share_title, '')), 80);
  v_row public.case_team_practices%ROWTYPE;
  v_name text;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000'; END IF;
  IF v_org IS NULL THEN RAISE EXCEPTION 'Workspace membership required' USING ERRCODE = '42501'; END IF;
  SELECT c.id, c.is_sample INTO v_case FROM public.cases c WHERE c.id = p_case_id AND c.org_id = v_org FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Case not found' USING ERRCODE = 'P0002'; END IF;
  IF v_case.is_sample THEN
    RAISE EXCEPTION 'Sample cases are not shared.' USING ERRCODE = '22023';
  END IF;
  IF p_team_org_id IS NULL OR p_team_org_id = v_org OR NOT EXISTS (SELECT 1 FROM public.orgs o WHERE o.id = p_team_org_id) THEN
    RAISE EXCEPTION 'Pick a practice on ReferralFit' USING ERRCODE = '22023';
  END IF;
  IF NOT public.case_release_covers(p_case_id, p_team_org_id, NULL, NULL) THEN
    RAISE EXCEPTION 'No release from the client names this practice right now. Add the release first.'
      USING ERRCODE = '42501', HINT = 'no_release';
  END IF;

  IF v_title <> '' THEN
    INSERT INTO public.case_teams (case_id, org_id, share_title, created_by, updated_by)
    VALUES (p_case_id, v_org, v_title, v_user, v_user)
    ON CONFLICT (case_id) DO UPDATE
      SET share_title = EXCLUDED.share_title, updated_at = now(), updated_by = v_user
      WHERE public.case_teams.share_title IS DISTINCT FROM EXCLUDED.share_title;
  ELSIF NOT EXISTS (SELECT 1 FROM public.case_teams t WHERE t.case_id = p_case_id) THEN
    RAISE EXCEPTION 'Enter the name the team will see for this case' USING ERRCODE = '22023';
  END IF;

  v_name := public.case_team_org_label(p_team_org_id);
  SELECT * INTO v_row FROM public.case_team_practices t WHERE t.case_id = p_case_id AND t.team_org_id = p_team_org_id FOR UPDATE;
  IF FOUND AND v_row.status IN ('invited', 'active') THEN
    RETURN v_row.status;
  END IF;
  IF FOUND THEN
    UPDATE public.case_team_practices
       SET status = 'invited', invited_by = v_user, invited_at = now(), responded_by = NULL, responded_at = NULL,
           ended_by = NULL, ended_at = NULL
     WHERE id = v_row.id;
  ELSE
    INSERT INTO public.case_team_practices (case_id, org_id, team_org_id, status, invited_by)
    VALUES (p_case_id, v_org, p_team_org_id, 'invited', v_user);
  END IF;
  INSERT INTO public.case_events (owner_id, org_id, case_id, kind, body, occurred_at)
  VALUES (v_user, v_org, p_case_id, 'system', 'Invited ' || v_name || ' to the case team', now());
  RETURN 'invited';
END
$$;
REVOKE ALL ON FUNCTION public.invite_case_team_practice(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.invite_case_team_practice(uuid, uuid, text) TO authenticated;

-- The title the team sees. Any member of the home practice.
CREATE OR REPLACE FUNCTION public.set_case_share_title(p_case_id uuid, p_share_title text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_title text := left(btrim(coalesce(p_share_title, '')), 80);
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000'; END IF;
  IF public.case_team_standing(p_case_id) IS DISTINCT FROM 'home' THEN
    RAISE EXCEPTION 'Case not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_title = '' THEN RAISE EXCEPTION 'Enter the name the team will see for this case' USING ERRCODE = '22023'; END IF;
  UPDATE public.case_teams SET share_title = v_title, updated_at = now(), updated_by = v_user
   WHERE case_id = p_case_id AND share_title IS DISTINCT FROM v_title;
  IF NOT EXISTS (SELECT 1 FROM public.case_teams WHERE case_id = p_case_id) THEN
    RAISE EXCEPTION 'Invite a practice first' USING ERRCODE = 'P0002';
  END IF;
  RETURN v_title;
END
$$;
REVOKE ALL ON FUNCTION public.set_case_share_title(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_case_share_title(uuid, text) TO authenticated;

-- Take a practice off the team (or cancel its invitation). Any member of the
-- home practice. Its posts stay on the record.
CREATE OR REPLACE FUNCTION public.remove_case_team_practice(p_case_id uuid, p_team_org_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_row public.case_team_practices%ROWTYPE;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000'; END IF;
  IF public.case_team_standing(p_case_id) IS DISTINCT FROM 'home' THEN
    RAISE EXCEPTION 'Case not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_row FROM public.case_team_practices t WHERE t.case_id = p_case_id AND t.team_org_id = p_team_org_id FOR UPDATE;
  IF NOT FOUND OR v_row.status NOT IN ('invited', 'active') THEN RETURN; END IF;
  UPDATE public.case_team_practices SET status = 'removed', ended_by = v_user, ended_at = now() WHERE id = v_row.id;
  INSERT INTO public.case_events (owner_id, org_id, case_id, kind, body, occurred_at)
  VALUES (v_user, v_row.org_id, p_case_id, 'system',
          CASE WHEN v_row.status = 'invited' THEN 'Cancelled the case team invitation to ' ELSE 'Removed from the case team: ' END
            || public.case_team_org_label(p_team_org_id),
          now());
END
$$;
REVOKE ALL ON FUNCTION public.remove_case_team_practice(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_case_team_practice(uuid, uuid) TO authenticated;

-- ===========================================================================
-- 5. The invited practice: accept, decline, leave
-- ===========================================================================

-- Accept or decline an invitation. The owner or an admin of the invited
-- practice. Returns the new status.
CREATE OR REPLACE FUNCTION public.respond_case_team_invite(p_case_id uuid, p_accept boolean)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid := public.current_org_id();
  v_row public.case_team_practices%ROWTYPE;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000'; END IF;
  SELECT * INTO v_row FROM public.case_team_practices t
   WHERE t.case_id = p_case_id AND t.team_org_id = v_org AND t.team_org_id <> t.org_id FOR UPDATE;
  IF NOT FOUND OR v_row.status NOT IN ('invited', 'active') THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.current_org_is_manager() THEN
    RAISE EXCEPTION 'Only the owner or an admin can answer a case team invitation' USING ERRCODE = '42501';
  END IF;
  IF v_row.status = 'active' THEN
    IF coalesce(p_accept, false) THEN RETURN 'active'; END IF;
    RAISE EXCEPTION 'Already on this case team. Leave it instead.' USING ERRCODE = '22023';
  END IF;
  IF p_accept IS NULL THEN RAISE EXCEPTION 'Accept or decline' USING ERRCODE = '22023'; END IF;
  UPDATE public.case_team_practices
     SET status = CASE WHEN p_accept THEN 'active' ELSE 'declined' END, responded_by = v_user, responded_at = now()
   WHERE id = v_row.id;
  RETURN CASE WHEN p_accept THEN 'active' ELSE 'declined' END;
END
$$;
REVOKE ALL ON FUNCTION public.respond_case_team_invite(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_case_team_invite(uuid, boolean) TO authenticated;

-- Leave a case team. The owner or an admin of the team practice.
CREATE OR REPLACE FUNCTION public.leave_case_team(p_case_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid := public.current_org_id();
  v_row public.case_team_practices%ROWTYPE;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000'; END IF;
  SELECT * INTO v_row FROM public.case_team_practices t
   WHERE t.case_id = p_case_id AND t.team_org_id = v_org AND t.team_org_id <> t.org_id FOR UPDATE;
  IF NOT FOUND OR v_row.status NOT IN ('invited', 'active') THEN RETURN; END IF;
  IF NOT public.current_org_is_manager() THEN
    RAISE EXCEPTION 'Only the owner or an admin can leave a case team' USING ERRCODE = '42501';
  END IF;
  UPDATE public.case_team_practices SET status = 'left', ended_by = v_user, ended_at = now() WHERE id = v_row.id;
END
$$;
REVOKE ALL ON FUNCTION public.leave_case_team(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.leave_case_team(uuid) TO authenticated;

-- ===========================================================================
-- 6. Reads
-- ===========================================================================

-- "Shared with me": the cases other practices invited the caller's practice
-- onto. Without a client release in force for this practice, a row says only
-- which practice it is from (access false; no title, no dates).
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
            WHERE p.case_id = m.case_id AND public.case_release_covers(m.case_id, public.current_org_id(), NULL, p.scope))
         END
    FROM mine m
    JOIN public.case_teams ct ON ct.case_id = m.case_id
   ORDER BY (m.status = 'invited') DESC, m.invited_at DESC
$$;
REVOKE ALL ON FUNCTION public.list_shared_cases() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_shared_cases() TO authenticated;

-- The case team, for the home practice or a team practice.
--   home: { role, share_title, team: [{ org_id, name, status, invited_at,
--           responded_at, ended_at, release_in_force, release_until, scopes }] }
--   team without a release in force: { role: 'team', status, home_name, paused: true }
--   team: { role: 'team', status, home_name, paused: false, share_title,
--           release_until, scopes (what this practice may read and post),
--           team: [{ org_id, name, is_home, is_me }] (the home practice and
--           the practices on the team now) }
-- Anyone else: P0002 Case not found.
CREATE OR REPLACE FUNCTION public.get_case_team(p_case_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org uuid := public.current_org_id();
  v_standing text := public.case_team_standing(p_case_id);
  v_team public.case_teams%ROWTYPE;
  v_home uuid;
BEGIN
  IF v_standing IS NULL THEN RAISE EXCEPTION 'Case not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_team FROM public.case_teams WHERE case_id = p_case_id;
  IF v_standing = 'home' THEN
    RETURN jsonb_build_object(
      'role', 'home',
      'share_title', v_team.share_title,
      'team', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'org_id', t.team_org_id, 'name', public.case_team_org_label(t.team_org_id), 'status', t.status,
                 'invited_at', t.invited_at, 'responded_at', t.responded_at, 'ended_at', t.ended_at,
                 'release_in_force', public.case_release_covers(p_case_id, t.team_org_id, NULL, NULL),
                 'release_until', public.case_team_release_until(p_case_id, t.team_org_id),
                 'scopes', to_jsonb(public.case_team_release_scopes(p_case_id, t.team_org_id)))
               ORDER BY (t.status IN ('invited', 'active')) DESC, t.invited_at)
          FROM public.case_team_practices t
         WHERE t.case_id = p_case_id AND t.team_org_id <> t.org_id), '[]'::jsonb));
  END IF;
  v_home := v_team.org_id;
  IF NOT public.case_release_covers(p_case_id, v_org, NULL, NULL) THEN
    RETURN jsonb_build_object('role', 'team', 'status', v_standing, 'home_name', public.case_team_org_label(v_home), 'paused', true);
  END IF;
  RETURN jsonb_build_object(
    'role', 'team',
    'status', v_standing,
    'home_name', public.case_team_org_label(v_home),
    'paused', false,
    'share_title', v_team.share_title,
    'release_until', public.case_team_release_until(p_case_id, v_org),
    'scopes', to_jsonb(public.case_team_release_scopes(p_case_id, v_org)),
    'team', (
      SELECT jsonb_agg(x.item ORDER BY x.ord, x.name)
        FROM (
          SELECT 0 AS ord, public.case_team_org_label(v_home) AS name,
                 jsonb_build_object('org_id', v_home, 'name', public.case_team_org_label(v_home), 'is_home', true, 'is_me', false) AS item
          UNION ALL
          SELECT 1, public.case_team_org_label(t.team_org_id),
                 jsonb_build_object('org_id', t.team_org_id, 'name', public.case_team_org_label(t.team_org_id),
                                    'is_home', false, 'is_me', t.team_org_id = v_org)
            FROM public.case_team_practices t
           WHERE t.case_id = p_case_id AND t.status = 'active' AND t.team_org_id <> t.org_id
        ) AS x));
END
$$;
REVOKE ALL ON FUNCTION public.get_case_team(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_case_team(uuid) TO authenticated;

-- The shared thread, newest first (the latest 500). The home practice reads
-- every post on its case. A team practice reads a post only while it is on
-- the team (accepted) and a client release in force for it covers the
-- post's scope: checked here, on every read.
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
     AND (v_standing = 'home' OR public.case_release_covers(p_case_id, v_org, NULL, p.scope))
   ORDER BY p.created_at DESC
   LIMIT 500;
END
$$;
REVOKE ALL ON FUNCTION public.list_case_team_posts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_case_team_posts(uuid) TO authenticated;

-- ===========================================================================
-- 7. Posting
-- ===========================================================================

-- Push to the other practices that can read the post: every member of the
-- home practice (when a team practice posted), and every member of each
-- other practice on the team whose release in force covers the scope. Never
-- the author. Generic copy; the data is the case id only.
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
       AND (p_from_home OR t.team_org_id <> p_author_org)
       AND m.user_id <> p_author
       AND public.case_release_covers(p_case_id, t.team_org_id, NULL, p_scope)
  LOOP
    PERFORM public.notify_enqueue(v_member, 'case_team_post', jsonb_build_object('case_id', p_case_id));
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION public.case_team_notify(uuid, uuid, uuid, boolean, text) FROM PUBLIC, anon, authenticated, service_role;

-- Post to the shared thread. Any member of the home practice (any scope), or
-- of a practice on the team (only in a scope its release in force covers).
-- The client makes the id, so a retry does not post twice. Returns the
-- post's time.
CREATE OR REPLACE FUNCTION public.post_case_team_message(p_post_id uuid, p_case_id uuid, p_scope text, p_body text)
RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid := public.current_org_id();
  v_standing text := public.case_team_standing(p_case_id);
  v_body text := btrim(coalesce(p_body, ''));
  v_existing public.case_team_posts%ROWTYPE;
  v_home uuid;
  v_at timestamptz := now();
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000'; END IF;
  IF p_post_id IS NULL THEN RAISE EXCEPTION 'A post id is required' USING ERRCODE = '22023'; END IF;
  SELECT * INTO v_existing FROM public.case_team_posts WHERE id = p_post_id;
  IF FOUND THEN
    IF v_existing.author_id = v_user AND v_existing.case_id = p_case_id THEN RETURN v_existing.created_at; END IF;
    RAISE EXCEPTION 'That post id is already used' USING ERRCODE = '22023';
  END IF;
  IF v_standing IS NULL OR v_standing = 'invited' THEN RAISE EXCEPTION 'Case not found' USING ERRCODE = 'P0002'; END IF;
  IF p_scope IS NULL OR NOT public.case_release_scope_valid(p_scope) THEN
    RAISE EXCEPTION 'Choose what kind of update this is' USING ERRCODE = '22023';
  END IF;
  IF v_body = '' THEN RAISE EXCEPTION 'Write the update first' USING ERRCODE = '22023'; END IF;
  IF length(v_body) > 4000 THEN RAISE EXCEPTION 'Keep a post under 4,000 characters' USING ERRCODE = '22023'; END IF;
  SELECT c.org_id INTO v_home FROM public.cases c WHERE c.id = p_case_id;
  IF v_standing = 'home' THEN
    IF NOT EXISTS (SELECT 1 FROM public.case_teams WHERE case_id = p_case_id) THEN
      RAISE EXCEPTION 'Invite a practice to the case team first' USING ERRCODE = '22023';
    END IF;
  ELSIF NOT public.case_release_covers(p_case_id, v_org, NULL, NULL) THEN
    RAISE EXCEPTION 'Access paused: no release in force' USING ERRCODE = '42501', HINT = 'paused';
  ELSIF NOT public.case_release_covers(p_case_id, v_org, NULL, p_scope) THEN
    RAISE EXCEPTION 'The client''s release does not cover this kind of update' USING ERRCODE = '42501', HINT = 'scope';
  END IF;
  INSERT INTO public.case_team_posts (id, case_id, org_id, from_home, author_org_id, author_org_name, author_id, author_name,
                                      scope, body, created_at)
  VALUES (p_post_id, p_case_id, v_home, v_standing = 'home', v_org, left(public.case_team_org_label(v_org), 200), v_user,
          left(coalesce((SELECT nullif(btrim(m.display_name), '') FROM public.org_members m WHERE m.user_id = v_user), 'Member'), 120),
          p_scope, v_body, v_at);
  PERFORM public.case_team_notify(p_case_id, v_user, v_org, v_standing = 'home', p_scope);
  RETURN v_at;
END
$$;
REVOKE ALL ON FUNCTION public.post_case_team_message(uuid, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_case_team_message(uuid, uuid, text, text) TO authenticated;

-- Fix a post's text in its first 15 minutes. Only its author, while still in
-- the practice they posted from and while that practice may still post in
-- the post's scope. Returns the edit time.
CREATE OR REPLACE FUNCTION public.edit_case_team_post(p_post_id uuid, p_body text)
RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid := public.current_org_id();
  v_post public.case_team_posts%ROWTYPE;
  v_standing text;
  v_body text := btrim(coalesce(p_body, ''));
  v_at timestamptz := now();
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000'; END IF;
  SELECT * INTO v_post FROM public.case_team_posts WHERE id = p_post_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Post not found' USING ERRCODE = 'P0002'; END IF;
  v_standing := public.case_team_standing(v_post.case_id);
  IF v_post.author_id IS DISTINCT FROM v_user
     OR v_standing IS NULL
     OR (v_standing = 'home') IS DISTINCT FROM v_post.from_home
     OR (v_standing <> 'home' AND (v_standing <> 'active' OR v_post.author_org_id IS DISTINCT FROM v_org
                                  OR NOT public.case_release_covers(v_post.case_id, v_org, NULL, v_post.scope))) THEN
    RAISE EXCEPTION 'Only the person who wrote a post can edit it' USING ERRCODE = '42501';
  END IF;
  IF v_body = '' THEN RAISE EXCEPTION 'A post cannot be empty. Post a correction instead.' USING ERRCODE = '22023'; END IF;
  IF length(v_body) > 4000 THEN RAISE EXCEPTION 'Keep a post under 4,000 characters' USING ERRCODE = '22023'; END IF;
  IF v_at > v_post.created_at + interval '15 minutes' THEN
    RAISE EXCEPTION 'A post can be edited for 15 minutes. Post a correction instead.' USING ERRCODE = '42501', HINT = 'edit_window';
  END IF;
  IF v_body = v_post.body THEN RETURN coalesce(v_post.edited_at, v_post.created_at); END IF;
  UPDATE public.case_team_posts SET body = v_body, edited_at = v_at WHERE id = v_post.id;
  RETURN v_at;
END
$$;
REVOKE ALL ON FUNCTION public.edit_case_team_post(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.edit_case_team_post(uuid, text) TO authenticated;

-- ===========================================================================
-- 8. Push: the preference and the kind
-- ===========================================================================

ALTER TABLE public.notification_preferences ADD COLUMN IF NOT EXISTS case_team_post boolean NOT NULL DEFAULT true;

ALTER TABLE public.notification_outbox DROP CONSTRAINT IF EXISTS notification_outbox_kind_check;
ALTER TABLE public.notification_outbox ADD CONSTRAINT notification_outbox_kind_check
  CHECK (kind IN ('new_lead', 'assigned_to_me', 'overdue_mine', 'directory_decision', 'directory_submission', 'bed_opened',
                  'placement_response', 'case_team_post'));

-- Same as 20261106120000 plus case_team_post.
CREATE OR REPLACE FUNCTION public.notification_copy(p_kind text, p_data jsonb)
RETURNS TABLE (title text, body text)
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE p_kind
           WHEN 'new_lead' THEN 'New lead waiting'
           WHEN 'assigned_to_me' THEN 'Assigned to you'
           WHEN 'overdue_mine' THEN 'Follow-ups past due'
           WHEN 'directory_decision' THEN 'Directory decision'
           WHEN 'directory_submission' THEN 'New directory submission'
           WHEN 'bed_opened' THEN 'A bed opened'
           WHEN 'placement_response' THEN 'A program answered'
           WHEN 'case_team_post' THEN 'Case team update'
           ELSE 'ReferralFit' END,
         CASE p_kind
           WHEN 'new_lead' THEN 'A new lead is waiting for its first call.'
           WHEN 'assigned_to_me' THEN CASE WHEN coalesce(p_data ->> 'follow_up_id', '') <> ''
                                           THEN 'A follow-up was assigned to you.'
                                           ELSE 'A case was assigned to you.' END
           WHEN 'overdue_mine' THEN 'Some of your follow-ups are past due. Open ReferralFit to catch up.'
           WHEN 'directory_decision' THEN 'There is a directory decision on one of your submissions.'
           WHEN 'directory_submission' THEN 'A practice submitted a listing for review.'
           WHEN 'bed_opened' THEN 'A program you follow has a bed open today.'
           WHEN 'placement_response' THEN 'A program answered your placement request. Open ReferralFit to compare.'
           WHEN 'case_team_post' THEN 'There is a new post on a shared case. Open ReferralFit to read it.'
           ELSE 'Open ReferralFit.' END;
$$;
REVOKE ALL ON FUNCTION public.notification_copy(text, jsonb) FROM PUBLIC, anon, authenticated;

-- Same as 20261106120000 plus the case_team_post branch.
CREATE OR REPLACE FUNCTION public.notify_enqueue(p_user_id uuid, p_kind text, p_data jsonb)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pref public.notification_preferences%ROWTYPE;
  v_wanted boolean;
  v_data jsonb := coalesce(p_data, '{}') || jsonb_build_object('kind', p_kind, 'user_id', p_user_id);
  v_copy record;
BEGIN
  IF p_user_id IS NULL THEN RETURN false; END IF;
  SELECT * INTO v_pref FROM public.notification_preferences WHERE user_id = p_user_id;
  IF NOT FOUND OR NOT v_pref.push_enabled THEN RETURN false; END IF;
  v_wanted := CASE p_kind
    WHEN 'new_lead' THEN v_pref.new_lead
    WHEN 'assigned_to_me' THEN v_pref.assigned_to_me
    WHEN 'overdue_mine' THEN v_pref.overdue_mine
    WHEN 'directory_decision' THEN v_pref.directory_decision
    WHEN 'directory_submission' THEN v_pref.directory_submission
      AND EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = p_user_id)
    WHEN 'bed_opened' THEN v_pref.bed_opened
    WHEN 'placement_response' THEN v_pref.placement_response
    WHEN 'case_team_post' THEN v_pref.case_team_post
    ELSE false END;
  IF NOT coalesce(v_wanted, false) THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.push_tokens t WHERE t.user_id = p_user_id) THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM public.notification_outbox o
              WHERE o.user_id = p_user_id AND o.kind = p_kind AND o.data = v_data AND o.sent_at IS NULL AND o.error IS NULL) THEN
    RETURN false;
  END IF;
  SELECT * INTO v_copy FROM public.notification_copy(p_kind, v_data);
  INSERT INTO public.notification_outbox (user_id, kind, title, body, data)
  VALUES (p_user_id, p_kind, v_copy.title, v_copy.body, v_data);
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION public.notify_enqueue(uuid, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
