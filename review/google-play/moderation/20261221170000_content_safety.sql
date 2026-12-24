-- New clients require these endpoints. Deploy before enabling the client.
BEGIN;
SET LOCAL lock_timeout='3s';
DO $check$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_proc WHERE oid='public.list_case_team_posts(uuid)'::regprocedure
    AND prosecdef AND proowner=current_user::regrole AND proconfig=ARRAY['search_path=public']
    AND md5(prosrc)='90acce2a938c861ea28949954d83a62d') THEN
    RAISE EXCEPTION 'Case team routine changed. Stop for review.';
  END IF;
END $check$;
DO $check$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_proc WHERE oid='public.case_team_notify(uuid,uuid,uuid,boolean,text)'::regprocedure
    AND prosecdef AND proowner=current_user::regrole AND proconfig=ARRAY['search_path=public']
    AND md5(prosrc)='e19dadc8fefa32f67c80be5281088a7f') THEN
    RAISE EXCEPTION 'Case team routine changed. Stop for review.';
  END IF;
END $check$;
CREATE SCHEMA rf_safety;
REVOKE ALL ON SCHEMA rf_safety FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE rf_safety.blocks (
  viewer uuid REFERENCES auth.users ON DELETE CASCADE NOT NULL,
  author uuid REFERENCES auth.users ON DELETE CASCADE,
  listing uuid REFERENCES public.global_partners ON DELETE CASCADE,
  post uuid REFERENCES public.case_team_posts ON DELETE CASCADE,
  CHECK (num_nonnulls(author, listing, post)=1 AND viewer IS DISTINCT FROM author),
  UNIQUE(viewer,author), UNIQUE(viewer,listing), UNIQUE(viewer,post)
);
CREATE TABLE rf_safety.reports (
  ticket uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter uuid NOT NULL REFERENCES auth.users ON DELETE CASCADE,
  post uuid REFERENCES public.case_team_posts ON DELETE CASCADE,
  listing uuid REFERENCES public.global_partners ON DELETE CASCADE,
  author uuid REFERENCES auth.users ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('post','listing','ai')),
  concern text NOT NULL CHECK (concern IN ('content','user','privacy','danger','inaccurate')),
  feature text CHECK (feature IN ('draft','assessment','planning','other')),
  received timestamptz NOT NULL DEFAULT clock_timestamp(),
  decision text CHECK (decision IN ('removed','restricted','no_violation','corrected')),
  reviewed timestamptz,
  CHECK ((decision IS NULL)=(reviewed IS NULL)),
  CHECK ((post IS NOT NULL)=(kind='post') AND (listing IS NOT NULL)=(kind='listing')
    AND (feature IS NOT NULL)=(kind='ai'))
);
CREATE INDEX ON rf_safety.reports(reporter,received);
CREATE INDEX ON rf_safety.reports(received) WHERE reviewed IS NULL;
ALTER TABLE rf_safety.blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE rf_safety.reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA rf_safety FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION rf_safety.viewer() RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE u uuid:=auth.uid(); claims jsonb:=auth.jwt();
BEGIN
  IF u IS NULL OR claims->>'sub' IS DISTINCT FROM u::text OR
      coalesce((claims->>'exp')::numeric,0)<=extract(epoch FROM clock_timestamp()) THEN
    RAISE EXCEPTION 'Sign in again';
  END IF;
  PERFORM 1 FROM auth.users a JOIN auth.sessions s ON s.user_id=a.id
    JOIN public.org_members m ON m.user_id=a.id AND m.org_id=public.current_org_id()
    WHERE a.id=u AND a.deleted_at IS NULL AND (a.banned_until IS NULL OR a.banned_until<=clock_timestamp())
      AND s.id=(claims->>'session_id')::uuid AND (s.not_after IS NULL OR s.not_after>clock_timestamp())
    -- KEY SHARE: an ordinary token refresh on another device updates these rows
    -- and must not make this read fail. Deleting the session still conflicts.
    FOR KEY SHARE OF a,s,m NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sign in again'; END IF;
  RETURN u;
END $$;

-- Resolve targets from the caller's authorized views. No arbitrary author IDs.
-- A listing may have multiple contributors. Never attribute it to a claimant,
-- importer, original submitter or bed editor without reviewing provenance.
CREATE FUNCTION rf_safety.targets(k text, ids uuid[], c uuid)
RETURNS TABLE(target uuid, actor uuid) LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF cardinality(ids)>500 THEN RAISE EXCEPTION 'Too many targets'; END IF;
  IF k='post' AND c IS NOT NULL THEN
    RETURN QUERY SELECT p.id,p.author_id FROM public.list_case_team_posts(c) v
      JOIN public.case_team_posts p ON p.id=v.id WHERE p.id=ANY(ids);
  ELSIF k='listing' AND c IS NULL AND (public.org_has_entitlement('directory') OR public.is_platform_admin()) THEN
    RETURN QUERY SELECT g.id,NULL::uuid FROM public.global_partners g
      WHERE g.status='active' AND g.merged_into IS NULL AND g.id=ANY(ids);
  END IF;
END $$;

CREATE FUNCTION public.content_safety_flags(p_kind text,p_ids uuid[],p_case uuid)
RETURNS TABLE(id uuid, blocked boolean, blockable boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE u uuid:=rf_safety.viewer();
BEGIN
  RETURN QUERY SELECT t.target, EXISTS(SELECT FROM rf_safety.blocks b WHERE b.viewer=u
    AND ((p_kind='listing' AND b.listing=t.target) OR b.author=t.actor OR (p_kind='post' AND b.post=t.target))),
    (p_kind='listing' OR (t.actor IS NOT NULL AND t.actor<>u))
    FROM rf_safety.targets(p_kind,p_ids,p_case) t;
END $$;

CREATE FUNCTION public.content_safety_action(p_expected_user uuid,p_kind text,p_id uuid,p_case uuid,
    p_action text,p_concern text,p_feature text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE u uuid:=rf_safety.viewer(); actor_id uuid; post_id uuid; listing_id uuid; receipt uuid;
BEGIN
  IF u IS DISTINCT FROM p_expected_user THEN RAISE EXCEPTION 'Account changed'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('rf-safety/'||u,0));
  IF p_kind='ai' THEN
    IF p_action IS DISTINCT FROM 'report' OR p_id IS NOT NULL OR p_case IS NOT NULL
       OR p_concern='user' OR p_feature IS NULL THEN RAISE EXCEPTION 'Invalid report'; END IF;
  ELSE
    SELECT t.actor INTO actor_id FROM rf_safety.targets(p_kind,ARRAY[p_id],p_case) t;
    IF NOT FOUND OR p_feature IS NOT NULL THEN RAISE EXCEPTION 'Unavailable'; END IF;
    IF p_kind='post' THEN post_id:=p_id; ELSE listing_id:=p_id; END IF;
  END IF;
  IF p_action='report' THEN
    SELECT ticket INTO receipt FROM rf_safety.reports WHERE reporter=u AND reviewed IS NULL
      AND kind=p_kind AND post IS NOT DISTINCT FROM post_id AND listing IS NOT DISTINCT FROM listing_id
      AND concern=p_concern AND feature IS NOT DISTINCT FROM p_feature;
    IF receipt IS NULL THEN
      IF (SELECT count(*) FROM rf_safety.reports WHERE reporter=u
          AND received>clock_timestamp()-interval '1 hour')>=50 THEN RAISE EXCEPTION 'Try later'; END IF;
      INSERT INTO rf_safety.reports(reporter,post,listing,author,kind,concern,feature)
        VALUES(u,post_id,listing_id,actor_id,p_kind,p_concern,p_feature) RETURNING ticket INTO receipt;
    END IF;
    RETURN jsonb_build_object('action','report','ticket',receipt);
  END IF;
  IF p_concern IS NOT NULL OR (p_kind='post' AND actor_id=u) THEN
    RAISE EXCEPTION 'Unavailable';
  END IF;
  IF p_action='block' THEN
    -- A deleted author's old post can still be hidden without guessing identity.
    INSERT INTO rf_safety.blocks(viewer,author,listing,post)
      VALUES(u,actor_id,listing_id,CASE WHEN actor_id IS NULL THEN post_id END) ON CONFLICT DO NOTHING;
  ELSIF p_action='unblock' THEN
    DELETE FROM rf_safety.blocks WHERE viewer=u AND (author=actor_id OR listing=listing_id OR post=post_id);
  ELSE RAISE EXCEPTION 'Invalid action'; END IF;
  RETURN jsonb_build_object('action',p_action);
END $$;

-- Explicit, non-inherited triage. No grants to app roles. No contents, reporter or
-- clinical details in this worklist. Check current attribution before action.
CREATE ROLE rf_content_reviewer NOLOGIN NOINHERIT;
CREATE VIEW rf_safety.inbox AS SELECT ticket,received,kind,concern,feature,post,listing
  FROM rf_safety.reports WHERE reviewed IS NULL;
CREATE FUNCTION rf_safety.resolve(p_ticket uuid,p_decision text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF p_decision IS NULL THEN RAISE EXCEPTION 'Decision required'; END IF;
  UPDATE rf_safety.reports SET reviewed=clock_timestamp(),decision=p_decision
    WHERE ticket=p_ticket AND reviewed IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'No open report'; END IF;
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA rf_safety FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON rf_safety.inbox FROM PUBLIC,anon,authenticated,service_role;
GRANT USAGE ON SCHEMA rf_safety TO rf_content_reviewer;
GRANT SELECT ON rf_safety.inbox TO rf_content_reviewer;
GRANT EXECUTE ON FUNCTION rf_safety.resolve(uuid,text) TO rf_content_reviewer;
REVOKE ALL ON FUNCTION public.content_safety_flags(text,uuid[],uuid),
 public.content_safety_action(uuid,text,uuid,uuid,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.content_safety_flags(text,uuid[],uuid),
 public.content_safety_action(uuid,text,uuid,uuid,text,text,text) TO authenticated;
-- Existing release checks, signatures and grants stay in place. Redact only
-- for the blocker. Suppress future case-team notification enqueue to them.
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
  SELECT p.id, p.scope, CASE WHEN b.viewer IS NULL THEN p.body ELSE 'Team post hidden' END,
         p.created_at, p.edited_at, CASE WHEN b.viewer IS NULL THEN p.author_name ELSE 'Blocked user' END,
         CASE WHEN b.viewer IS NOT NULL THEN '' WHEN p.from_home THEN public.case_team_org_label(p.org_id)
              WHEN p.author_org_id IS NOT NULL THEN public.case_team_org_label(p.author_org_id)
              ELSE p.author_org_name END,
         p.from_home,
         CASE WHEN v_standing = 'home' THEN p.from_home ELSE (NOT p.from_home AND p.author_org_id = v_org) END,
         p.author_id = v_user,
         p.author_id = v_user AND now() <= p.created_at + interval '15 minutes'
           AND CASE WHEN v_standing = 'home' THEN p.from_home ELSE (NOT p.from_home AND p.author_org_id = v_org) END
    FROM public.case_team_posts p
    LEFT JOIN rf_safety.blocks b ON b.viewer=v_user AND (b.author=p.author_id OR (p.author_id IS NULL AND b.post=p.id))
   WHERE p.case_id = p_case_id
     AND (v_standing = 'home'
          OR ((p.from_home OR p.author_org_id = v_org)
              AND public.case_release_covers(p_case_id, v_org, NULL, p.scope)))
   ORDER BY p.created_at DESC
   LIMIT 500;
END
$$;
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
    IF EXISTS(SELECT FROM rf_safety.blocks WHERE viewer=v_member AND author=p_author) THEN CONTINUE; END IF;
    PERFORM public.notify_enqueue(v_member, 'case_team_post', jsonb_build_object('case_id', p_case_id));
  END LOOP;
END
$$;

-- Operator task. No hosted scheduler is created by this change.
CREATE FUNCTION rf_safety.prune_closed() RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE n bigint;
BEGIN
  DELETE FROM rf_safety.reports WHERE reviewed <= clock_timestamp()-interval '30 days';
  GET DIAGNOSTICS n=ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION rf_safety.prune_closed() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION rf_safety.prune_closed() TO rf_content_reviewer;
COMMIT;
