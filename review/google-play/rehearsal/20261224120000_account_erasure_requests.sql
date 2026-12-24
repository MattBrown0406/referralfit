-- DRAFT, outside automatic migrations. Not approved for production.
-- Records a deletion request from Android 1.9.0 (3) so the in-app button gives a
-- receipt. It deletes nothing and grants nobody the right to delete anything.
-- prepare_account_deletion and delete_own_account, which released iPhone builds
-- use, are deliberately unchanged. Support fulfils each request by hand.
BEGIN;
SET LOCAL lock_timeout='3s';
CREATE SCHEMA rf_requests;
REVOKE ALL ON SCHEMA rf_requests FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE rf_requests.erasure (
  subject uuid PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- What the person confirmed on screen. Advice for support, never authority.
  org_id uuid,
  sole_owner boolean NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','reviewing','action_required','blocked')),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE rf_requests.erasure ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON rf_requests.erasure FROM PUBLIC,anon,authenticated,service_role;

-- A signed-out, expired, banned or mismatched session cannot file or read a request.
CREATE FUNCTION rf_requests.viewer(p_expected uuid) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE u uuid:=auth.uid(); claims jsonb:=auth.jwt();
BEGIN
  IF u IS NULL OR u IS DISTINCT FROM p_expected OR claims->>'sub' IS DISTINCT FROM u::text
     OR coalesce((claims->>'exp')::numeric,0)<=extract(epoch FROM clock_timestamp())
     OR NOT EXISTS (SELECT FROM auth.users a JOIN auth.sessions s ON s.user_id=a.id
       WHERE a.id=u AND a.deleted_at IS NULL AND (a.banned_until IS NULL OR a.banned_until<=clock_timestamp())
         AND s.id=(claims->>'session_id')::uuid AND (s.not_after IS NULL OR s.not_after>clock_timestamp()))
  THEN RAISE EXCEPTION 'Sign in again.' USING ERRCODE='28000'; END IF;
  RETURN u;
END $$;
REVOKE ALL ON FUNCTION rf_requests.viewer(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.account_erasure_status(p_expected_user uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE u uuid:=rf_requests.viewer(p_expected_user);
BEGIN
  RETURN (SELECT jsonb_build_object('status',r.status,'requested_at',r.requested_at)
    FROM rf_requests.erasure r WHERE r.subject=u);
END $$;

CREATE FUNCTION public.request_account_erasure(p_expected_user uuid,p_expected_org uuid,p_sole_owner boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE u uuid:=rf_requests.viewer(p_expected_user); v_org uuid; v_role text; v_sole boolean; v_status text:='pending';
BEGIN
  IF p_sole_owner IS NULL THEN RAISE EXCEPTION 'Invalid request' USING ERRCODE='22023'; END IF;
  SELECT m.org_id,m.role INTO v_org,v_role FROM public.org_members m WHERE m.user_id=u;
  v_sole:=coalesce(v_role='owner' AND NOT EXISTS
    (SELECT FROM public.org_members o WHERE o.org_id=v_org AND o.user_id<>u),false);
  -- The practice changed since the person confirmed: keep the request, but a
  -- workspace nobody confirmed is never recorded as confirmed.
  IF v_org IS NULL OR v_org IS DISTINCT FROM p_expected_org OR v_sole IS DISTINCT FROM p_sole_owner THEN
    v_status:='action_required'; v_org:=NULL; v_sole:=false;
  ELSE
    -- The same refusals as the existing routine: owner with members, last Director with staff.
    BEGIN PERFORM public.account_deletion_check(u);
    EXCEPTION WHEN invalid_parameter_value THEN v_status:='action_required'; END;
  END IF;
  -- Asking again keeps the first date. It can only clear action_required.
  INSERT INTO rf_requests.erasure(subject,org_id,sole_owner,status) VALUES(u,v_org,v_sole,v_status)
    ON CONFLICT (subject) DO UPDATE SET org_id=excluded.org_id,sole_owner=excluded.sole_owner,
      status='pending',updated_at=clock_timestamp()
      WHERE erasure.status='action_required' AND excluded.status='pending';
  RETURN public.account_erasure_status(u);
END $$;
REVOKE ALL ON FUNCTION public.account_erasure_status(uuid),public.request_account_erasure(uuid,uuid,boolean)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.account_erasure_status(uuid),public.request_account_erasure(uuid,uuid,boolean) TO authenticated;
COMMIT;
