-- Restore prior definitions only. Review stale binaries before allowing
-- rollback. Never abandon pending requests or restore erased personal data.
BEGIN;
-- Disposable fixture only. Refuse ordinary database sessions.
SET LOCAL search_path=pg_catalog,pg_temp;
SET LOCAL lock_timeout='2s';
DO $$ BEGIN
 IF current_setting('listen_addresses')<>'' OR inet_server_addr() IS NOT NULL
   OR current_setting('unix_socket_directories') NOT LIKE '/private/tmp/rf-sql-%/db-%'
 THEN RAISE EXCEPTION 'Isolated test harness required'; END IF;
END $$;
DO $compat$
DECLARE e record; p pg_catalog.pg_proc%ROWTYPE;
BEGIN
 FOR e IN SELECT * FROM (VALUES
  ('public.prepare_account_deletion()', '1b8dc1967b9c5cf85b7194453582d6be8e282b19b4afa6b704edc3b64ceffd4c', False, True, True, 'search_path=pg_catalog, pg_temp'),
  ('public.delete_own_account()', '1b8dc1967b9c5cf85b7194453582d6be8e282b19b4afa6b704edc3b64ceffd4c', False, True, True, 'search_path=pg_catalog, pg_temp'),
  ('public.case_team_posts_guard()', '6893b040a01863ebfc5ed8d57eb2fc756b5988e0009344cf8a6ef527636c2c20', False, False, True, 'search_path=public'),
  ('public.account_deletion_check(uuid)', '3f562b5bbb4bf6ca6d4886db30572e2908faa5daa08738e1e9063081faca3ff9', True, False, False, 'search_path=public')
 ) v(sig,digest,definer,member_ok,svc_ok,config) LOOP
 SELECT * INTO p FROM pg_catalog.pg_proc WHERE oid=to_regprocedure(e.sig);
 IF NOT FOUND OR p.proowner<>current_user::regrole OR p.prolang<>(SELECT oid FROM pg_language WHERE lanname='plpgsql')
  OR encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') IS DISTINCT FROM e.digest
  OR p.prosecdef IS DISTINCT FROM e.definer OR p.proconfig IS DISTINCT FROM ARRAY[e.config]
  OR p.prokind<>'f' OR p.proisstrict OR p.provolatile<>'v' OR p.proparallel<>'u'
  OR p.proacl IS NULL OR has_function_privilege('anon',p.oid,'EXECUTE')
  OR has_function_privilege('authenticated',p.oid,'EXECUTE') IS DISTINCT FROM e.member_ok
  OR has_function_privilege('service_role',p.oid,'EXECUTE') IS DISTINCT FROM e.svc_ok
  OR EXISTS(SELECT FROM aclexplode(p.proacl) a WHERE a.grantee<>p.proowner
      AND (a.grantor<>p.proowner OR a.is_grantable OR a.grantee NOT IN ('authenticated'::regrole,'service_role'::regrole)))
  OR EXISTS(SELECT FROM aclexplode(p.proacl) a WHERE a.grantee='authenticated'::regrole) IS DISTINCT FROM e.member_ok
  OR EXISTS(SELECT FROM aclexplode(p.proacl) a WHERE a.grantee='service_role'::regrole) IS DISTINCT FROM e.svc_ok
 THEN RAISE EXCEPTION 'Compatibility mismatch for %',e.sig; END IF;
 END LOOP;
END $compat$;
SET LOCAL search_path=public,extensions;
LOCK TABLE rf_erasure.requests IN ACCESS EXCLUSIVE MODE NOWAIT;
DO $$ BEGIN
  IF EXISTS(SELECT FROM rf_erasure.requests) THEN RAISE EXCEPTION 'Outstanding deletion requests'; END IF;
END $$;
DROP FUNCTION rf_erasure.allow_notice(uuid,uuid,uuid),rf_erasure.allow_review(uuid,uuid,uuid),
  rf_erasure.disclosed(rf_erasure.requests),rf_erasure.eligible(oid,boolean),rf_erasure.health();
DROP TABLE rf_erasure.monitor;
DROP FUNCTION public.request_account_erasure(uuid,uuid,boolean), public.account_erasure_status(uuid);
DROP FUNCTION rf_erasure.queue(),rf_erasure.inspect(uuid,uuid),rf_erasure.hold(uuid,uuid,text),
  rf_erasure.claim(uuid,uuid),rf_erasure.submit(uuid,uuid,jsonb,jsonb),rf_erasure.approve(uuid,uuid,uuid),
  rf_erasure.reconfirm(uuid,uuid,uuid,boolean,uuid),rf_erasure.intake(uuid,uuid,boolean,timestamptz,uuid),rf_erasure.sweep(),rf_erasure.lock_job(uuid,uuid),
  rf_erasure.verify_absence(rf_erasure.requests),rf_erasure.scope_snapshot(uuid,uuid),
  rf_erasure.check_refs(jsonb,text[]),rf_erasure.actor(boolean),rf_erasure.check_session(uuid);
DROP FUNCTION rf_erasure.record_cutoff(uuid,uuid,timestamptz,uuid),rf_erasure.surface_digest();
DROP VIEW rf_erasure.file_refs;
DROP FUNCTION rf_erasure.finish(uuid,jsonb), rf_erasure.clear_fields(text,uuid,jsonb);
DROP VIEW rf_erasure.work_queue, rf_erasure.inventory, rf_erasure.remaining_objects;
DROP TABLE rf_erasure.requests;
DROP SCHEMA rf_erasure;
DROP ROLE rf_erasure_reviewer,rf_erasure_verifier;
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

CREATE OR REPLACE FUNCTION public.prepare_account_deletion()
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid;
  v_role text;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = v_user) THEN
    RAISE EXCEPTION 'This account no longer exists' USING ERRCODE = 'P0002';
  END IF;

  -- The caller's membership row is locked first (account_deletion_check
  -- locks it too), then the workspace, then its open invites go.
  SELECT m.org_id, m.role INTO v_org, v_role FROM public.org_members m WHERE m.user_id = v_user FOR UPDATE;
  IF v_org IS NOT NULL AND v_role = 'owner' THEN
    PERFORM 1 FROM public.orgs WHERE id = v_org FOR NO KEY UPDATE;
    DELETE FROM public.org_invites WHERE org_id = v_org AND accepted_at IS NULL;
  END IF;

  -- The same refusals delete_own_account makes, before the app removes
  -- any file: the only Director of a program with staff, an owner with
  -- other members.
  PERFORM public.account_deletion_check(v_user);
END
$$;

CREATE OR REPLACE FUNCTION public.delete_own_account()
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid;
  v_role text;
  v_prev_pub text := coalesce(current_setting('referralfit.seed_publish', true), '');
  v_prev_beds text := coalesce(current_setting('referralfit.beds_rpc', true), '');
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = v_user) THEN
    RAISE EXCEPTION 'This account no longer exists' USING ERRCODE = 'P0002';
  END IF;

  -- Refusals (the only Director of a program with staff, an owner with
  -- other members), with the caller's membership row locked.
  SELECT c.o_org, c.o_role INTO v_org, v_role FROM public.account_deletion_check(v_user) c;

  IF v_org IS NOT NULL AND v_role = 'owner' THEN
    -- Sole owner: the workspace goes with the account. Delete the data tables
    -- whose org_id foreign key has no ON DELETE action, children first. The
    -- remaining tables cascade from orgs.
    PERFORM set_config('referralfit.workspace_delete', 'on', true);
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
  ELSIF v_org IS NOT NULL AND v_role = 'admin' THEN
    -- An admin read every open invite code: they stop working.
    PERFORM public.org_expire_open_invites(v_org);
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

SET LOCAL search_path=pg_catalog,pg_temp;
DO $compat$
DECLARE e record; p pg_catalog.pg_proc%ROWTYPE;
BEGIN
 FOR e IN SELECT * FROM (VALUES
  ('public.case_team_posts_guard()', '7eaad23d7dced4ef825e64da333153e961c43d2708142c87791be78d55f5bf85', False, False, True, 'search_path=public'),
  ('public.prepare_account_deletion()', 'e92513bad3e348023da14c356db54693ba615cbf3b488a7e9e55bffdac85c107', True, True, True, 'search_path=public'),
  ('public.delete_own_account()', '3b43736b1e2865341204ac7d11b85ac34a25c62da6dfecb71e9e5f6fb9663eb8', True, True, True, 'search_path=public'),
  ('public.account_deletion_check(uuid)', '3f562b5bbb4bf6ca6d4886db30572e2908faa5daa08738e1e9063081faca3ff9', True, False, False, 'search_path=public')
 ) v(sig,digest,definer,member_ok,svc_ok,config) LOOP
 SELECT * INTO p FROM pg_catalog.pg_proc WHERE oid=to_regprocedure(e.sig);
 IF NOT FOUND OR p.proowner<>current_user::regrole OR p.prolang<>(SELECT oid FROM pg_language WHERE lanname='plpgsql')
  OR encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') IS DISTINCT FROM e.digest
  OR p.prosecdef IS DISTINCT FROM e.definer OR p.proconfig IS DISTINCT FROM ARRAY[e.config]
  OR p.prokind<>'f' OR p.proisstrict OR p.provolatile<>'v' OR p.proparallel<>'u'
  OR p.proacl IS NULL OR has_function_privilege('anon',p.oid,'EXECUTE')
  OR has_function_privilege('authenticated',p.oid,'EXECUTE') IS DISTINCT FROM e.member_ok
  OR has_function_privilege('service_role',p.oid,'EXECUTE') IS DISTINCT FROM e.svc_ok
  OR EXISTS(SELECT FROM aclexplode(p.proacl) a WHERE a.grantee<>p.proowner
      AND (a.grantor<>p.proowner OR a.is_grantable OR a.grantee NOT IN ('authenticated'::regrole,'service_role'::regrole)))
  OR EXISTS(SELECT FROM aclexplode(p.proacl) a WHERE a.grantee='authenticated'::regrole) IS DISTINCT FROM e.member_ok
  OR EXISTS(SELECT FROM aclexplode(p.proacl) a WHERE a.grantee='service_role'::regrole) IS DISTINCT FROM e.svc_ok
 THEN RAISE EXCEPTION 'Compatibility mismatch for %',e.sig; END IF;
 END LOOP;
END $compat$;
COMMIT;
