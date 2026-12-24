-- Only before any clients depend on the endpoints. Never discard records.
BEGIN;
SET LOCAL lock_timeout='3s';
LOCK TABLE rf_safety.blocks, rf_safety.reports IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS(SELECT FROM rf_safety.reports) OR EXISTS(SELECT FROM rf_safety.blocks)
    -- PostgreSQL 16+ records the creating role as an administrator when that role
    -- is not a superuser, as on Supabase. That row alone is not an assignment.
    OR EXISTS(SELECT FROM pg_auth_members WHERE member='rf_content_reviewer'::regrole
      OR (roleid='rf_content_reviewer'::regrole
        AND NOT (member=current_user::regrole AND admin_option AND NOT inherit_option AND NOT set_option))) THEN
    RAISE EXCEPTION 'Preserve reports, blocks and role assignments';
  END IF;
END $$;
DO $check$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_proc WHERE oid='public.list_case_team_posts(uuid)'::regprocedure
    AND prosecdef AND proowner=current_user::regrole AND proconfig=ARRAY['search_path=public']
    AND md5(prosrc)='33b5fd53552317e0cc1f5e1bafd90028') THEN
    RAISE EXCEPTION 'Case team routine changed. Stop for review.';
  END IF;
END $check$;
DO $check$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_proc WHERE oid='public.case_team_notify(uuid,uuid,uuid,boolean,text)'::regprocedure
    AND prosecdef AND proowner=current_user::regrole AND proconfig=ARRAY['search_path=public']
    AND md5(prosrc)='bbaa2ffe91b873ba9ae7b7b0d2ac24ee') THEN
    RAISE EXCEPTION 'Case team routine changed. Stop for review.';
  END IF;
END $check$;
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
DROP FUNCTION public.content_safety_flags(text,uuid[],uuid),
 public.content_safety_action(uuid,text,uuid,uuid,text,text,text);
DROP VIEW rf_safety.inbox;
DROP FUNCTION rf_safety.resolve(uuid,text),rf_safety.prune_closed(),
 rf_safety.viewer(),rf_safety.targets(text,uuid[],uuid);
DROP TABLE rf_safety.reports,rf_safety.blocks;
DROP SCHEMA rf_safety;
DROP ROLE rf_content_reviewer;
COMMIT;
