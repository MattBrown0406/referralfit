-- LOCAL REVIEW ONLY. Run only through the isolated test harness.
-- This is NOT in the migration chain. Requires the 20261214 schema.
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
SET LOCAL search_path=public,extensions;
CREATE SCHEMA rf_erasure;
REVOKE ALL ON SCHEMA rf_erasure FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE rf_erasure.requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject uuid UNIQUE REFERENCES auth.users(id) ON DELETE RESTRICT,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  org_id uuid,
  member_role text,
  sole boolean NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','reviewing','action_required','blocked','awaiting','verifying','notice','closed')),
  version uuid NOT NULL DEFAULT gen_random_uuid(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  assigned oid,
  inventory_guard oid,
  inventory_proof uuid,
  inventory_until timestamptz,
  notice_guard oid,
  notice_proof uuid,
  notice_until timestamptz,
  intake_ref uuid,
  issue text,
  attempts integer NOT NULL DEFAULT 0,
  snapshot jsonb,
  decisions jsonb,
  evidence jsonb,
  prior_subject uuid,
  prior_cases uuid[],
  check_rows jsonb,
  -- Short-lived reconciliation data, never exposed to the client.
  prior_paths bytea[],
  reviewed_digest bytea,
  expiry_ref uuid,
  access_deadline timestamptz,
  CHECK ((subject IS NOT NULL AND prior_subject IS NULL AND status NOT IN ('verifying','notice','closed'))
      OR (subject IS NULL AND prior_subject IS NOT NULL AND status IN ('verifying','notice'))
      OR (subject IS NULL AND prior_subject IS NULL AND status='closed')),

  CHECK (NOT sole OR (org_id IS NOT NULL AND member_role IS NOT DISTINCT FROM 'owner'))
);
ALTER TABLE rf_erasure.requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON rf_erasure.requests FROM PUBLIC, anon, authenticated, service_role;

-- Older binaries must stop before removing a single file. Never return a
-- missing-function error here, since older clients may treat it as optional.
CREATE OR REPLACE FUNCTION public.prepare_account_deletion() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'Update ReferralFit or request deletion at referralfit.com/support.' USING ERRCODE='55000';
END $$;
CREATE OR REPLACE FUNCTION public.delete_own_account() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'Update ReferralFit or request deletion at referralfit.com/support.' USING ERRCODE='55000';
END $$;
-- Keep the existing ACL on both unconditional stop functions.

-- Fail closed on missing, expired, revoked, mismatched or disabled sessions.
-- Requires validation against the managed Auth schema before adoption.
CREATE FUNCTION rf_erasure.check_session(u uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog, pg_temp AS $$
DECLARE claims jsonb := auth.jwt();
BEGIN
  IF claims->>'sub' IS DISTINCT FROM u::text OR u IS NULL OR
     coalesce((claims->>'exp')::numeric,0) <= extract(epoch FROM clock_timestamp()) THEN
    RAISE EXCEPTION 'Sign in again.' USING ERRCODE='28000';
  END IF;
  PERFORM 1 FROM auth.sessions s JOIN auth.users a ON a.id=s.user_id
    WHERE s.user_id=u AND s.id=(claims->>'session_id')::uuid
      AND (s.not_after IS NULL OR s.not_after>clock_timestamp())
      AND a.deleted_at IS NULL AND (a.banned_until IS NULL OR a.banned_until<=clock_timestamp())
    FOR SHARE OF s,a NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sign in again.' USING ERRCODE='28000'; END IF;
END $$;

CREATE FUNCTION public.account_erasure_status(p_expected_user uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE u uuid := auth.uid();
BEGIN
  IF u IS NULL OR u IS DISTINCT FROM p_expected_user OR NOT EXISTS (SELECT FROM auth.users WHERE id=u)
    THEN RAISE EXCEPTION 'Sign in again.' USING ERRCODE='28000'; END IF;
  PERFORM rf_erasure.check_session(u);
  RETURN (SELECT jsonb_build_object('status',CASE WHEN status='awaiting' THEN 'reviewing' ELSE status END,'requested_at',requested_at)
          FROM rf_erasure.requests WHERE subject=u);
END $$;

CREATE FUNCTION public.request_account_erasure(p_expected_user uuid, p_expected_org uuid, p_sole_owner boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  u uuid := auth.uid();
  practice uuid;
  member_role_now text;
  solo_now boolean;
  initial_status text := 'pending';
BEGIN
  IF u IS NULL OR u IS DISTINCT FROM p_expected_user OR p_sole_owner IS NULL THEN
    RAISE EXCEPTION 'Sign in again.' USING ERRCODE='28000';
  END IF;
  PERFORM 1 FROM auth.users WHERE id=u FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sign in again.' USING ERRCODE='28000'; END IF;
  PERFORM rf_erasure.check_session(u);
  -- Only a separately confirmed eligible scope can re-open an action
  -- required case. Submitting an existing pending request is idempotent.
  PERFORM 1 FROM rf_erasure.requests WHERE subject=u FOR UPDATE;
  IF FOUND AND NOT EXISTS (SELECT FROM rf_erasure.requests WHERE subject=u AND status='action_required') THEN
    RETURN public.account_erasure_status(u);
  END IF;
  SELECT m.org_id, m.role INTO practice, member_role_now FROM public.org_members m WHERE m.user_id=u FOR UPDATE;
  solo_now := coalesce(member_role_now='owner' AND NOT EXISTS
    (SELECT FROM public.org_members WHERE org_id=practice AND user_id<>u), false);
  IF p_expected_org IS DISTINCT FROM practice OR p_sole_owner IS DISTINCT FROM solo_now OR practice IS NULL THEN
    initial_status := 'action_required';
    -- No implied authorization for a workspace the user did not confirm.
    practice := NULL;
    member_role_now := NULL;
    solo_now := false;
  ELSE
    BEGIN
      PERFORM public.account_deletion_check(u);
    EXCEPTION WHEN invalid_parameter_value THEN initial_status := 'action_required';
    END;
  END IF;
  INSERT INTO rf_erasure.requests(subject,org_id,member_role,sole,status)
    VALUES (u,practice,member_role_now,solo_now,initial_status)
    ON CONFLICT(subject) DO UPDATE
      SET id=gen_random_uuid(),org_id=excluded.org_id,member_role=excluded.member_role,
          sole=excluded.sole,status='pending',assigned=NULL,issue=NULL,version=gen_random_uuid(),
          updated_at=clock_timestamp(),decisions=NULL,evidence=NULL,snapshot=NULL
      WHERE requests.status='action_required' AND excluded.status='pending';
  RETURN public.account_erasure_status(u);
END $$;
REVOKE ALL ON FUNCTION public.request_account_erasure(uuid,uuid,boolean), public.account_erasure_status(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_account_erasure(uuid,uuid,boolean), public.account_erasure_status(uuid)
  TO authenticated;

-- Internal triage only. Age never means approval, completion or expiry.
CREATE VIEW rf_erasure.work_queue AS
SELECT id, requested_at, status,
       requested_at + interval '24 hours' AS first_review_target,
       requested_at + interval '72 hours' AS escalation_target,
       requested_at + interval '7 days' AS unresolved_review_target
FROM rf_erasure.requests WHERE status<>'closed';

-- Do not delete Storage catalog rows. An isolated operator must verify
-- ownership and use the Storage API. Shared ownership may require migration.
CREATE VIEW rf_erasure.remaining_objects AS
SELECT r.id AS request_id, o.id, o.bucket_id, o.name, o.xmin::text AS revision,
       EXISTS (SELECT FROM public.case_documents d WHERE o.bucket_id='case-documents'
         AND d.storage_path=o.name AND (NOT r.sole OR d.org_id<>r.org_id))
       OR EXISTS (SELECT FROM public.orgs p WHERE o.bucket_id='org-logos' AND p.logo_path=o.name
         AND (NOT r.sole OR p.id<>r.org_id))
       OR EXISTS (SELECT FROM public.family_assessments a JOIN public.cases c ON c.id=a.case_id
         WHERE o.bucket_id='assessment-files' AND o.name IN (a.card_front_path,a.card_back_path)
           AND (NOT r.sole OR c.org_id<>r.org_id)) AS shared_reference,
       CASE WHEN r.sole AND (
         (o.bucket_id='org-logos' AND split_part(o.name,'/',1)=r.org_id::text)
         OR EXISTS (SELECT FROM public.cases c WHERE c.org_id=r.org_id AND
           ((o.bucket_id='case-documents' AND split_part(o.name,'/',2)=c.id::text) OR
            (o.bucket_id='assessment-files' AND split_part(o.name,'/',1)=c.id::text)))
       ) THEN 'check sole workspace' ELSE 'review ownership and references' END AS disposition
FROM rf_erasure.requests r JOIN storage.objects o ON (
  sha256(convert_to(o.bucket_id||':'||o.name,'UTF8'))=ANY(r.prior_paths)
  OR o.owner=coalesce(r.subject,r.prior_subject)
  OR o.owner_id=coalesce(r.subject,r.prior_subject)::text
  OR split_part(o.name,'/',1)=coalesce(r.subject,r.prior_subject)::text
  OR (o.bucket_id='case-documents' AND split_part(o.name,'/',2)=ANY(r.prior_cases::text[]))
  OR (o.bucket_id='assessment-files' AND split_part(o.name,'/',1)=ANY(r.prior_cases::text[]))
  OR (r.sole AND (
    (o.bucket_id='org-logos' AND EXISTS (SELECT FROM public.orgs p WHERE p.id=r.org_id AND p.logo_path=o.name))
    OR (o.bucket_id='assessment-files' AND EXISTS (SELECT FROM public.family_assessments a
      JOIN public.cases c ON c.id=a.case_id WHERE c.org_id=r.org_id AND o.name IN (a.card_front_path,a.card_back_path)))
    OR (o.bucket_id='org-logos' AND split_part(o.name,'/',1)=r.org_id::text)
    OR (o.bucket_id='case-documents' AND EXISTS (SELECT FROM public.case_documents d
          WHERE d.org_id=r.org_id AND d.storage_path=o.name))
    OR EXISTS (SELECT FROM public.cases c WHERE c.org_id=r.org_id AND
       ((o.bucket_id='case-documents' AND split_part(o.name,'/',2)=c.id::text)
        OR (o.bucket_id='assessment-files' AND split_part(o.name,'/',1)=c.id::text)))
  ))
);

-- Deliberately comprehensive for this local prototype. No persistent copy
-- of the original contents. xmin is a short-lived optimistic concurrency
-- check, never evidence of authorship. Include detached local partners too.
CREATE VIEW rf_erasure.inventory AS
SELECT 'global_partners' AS kind, x.id AS row_id, x.xmin::text AS revision FROM public.global_partners x
UNION ALL
SELECT 'partners' AS kind, x.id AS row_id, x.xmin::text AS revision FROM public.partners x
UNION ALL
SELECT 'directory_review_requests' AS kind, x.id AS row_id, x.xmin::text AS revision FROM public.directory_review_requests x
UNION ALL
SELECT 'center_claim_requests' AS kind, x.id AS row_id, x.xmin::text AS revision FROM public.center_claim_requests x
UNION ALL
SELECT 'program_claim_requests' AS kind, x.id AS row_id, x.xmin::text AS revision FROM public.program_claim_requests x
UNION ALL
SELECT 'program_credentials' AS kind, x.id AS row_id, x.xmin::text AS revision FROM public.program_credentials x
UNION ALL
SELECT 'listing_bed_updates' AS kind, x.id AS row_id, x.xmin::text AS revision FROM public.listing_bed_updates x
UNION ALL
SELECT 'center_staff_invites' AS kind, x.id AS row_id, x.xmin::text AS revision FROM public.center_staff_invites x
UNION ALL
SELECT 'program_invites' AS kind, x.id AS row_id, x.xmin::text AS revision FROM public.program_invites x
UNION ALL
SELECT 'placement_request_recipients' AS kind, x.id AS row_id, x.xmin::text AS revision FROM public.placement_request_recipients x
UNION ALL
SELECT 'vob_requests' AS kind, x.id AS row_id, x.xmin::text AS revision FROM public.vob_requests x
UNION ALL
SELECT 'program_referrals' AS kind, x.id AS row_id, x.xmin::text AS revision FROM public.program_referrals x
UNION ALL
SELECT 'referral_handoffs' AS kind, x.id AS row_id, x.xmin::text AS revision FROM public.referral_handoffs x
UNION ALL
SELECT 'case_releases' AS kind, x.id AS row_id, x.xmin::text AS revision FROM public.case_releases x
UNION ALL
SELECT 'case_team_posts' AS kind, x.id AS row_id, x.xmin::text AS revision FROM public.case_team_posts x
UNION ALL
SELECT 'email_outbox' AS kind, x.id AS row_id, x.xmin::text AS revision FROM public.email_outbox x
UNION ALL
SELECT 'notification_outbox' AS kind, x.id AS row_id, x.xmin::text AS revision FROM public.notification_outbox x
UNION ALL SELECT 'discharge_handoff_notes',id,xmin::text FROM public.discharge_handoff_notes
UNION ALL SELECT 'discharge_handoffs',id,xmin::text FROM public.discharge_handoffs
UNION ALL SELECT 'program_claim_codes',id,xmin::text FROM public.program_claim_codes
UNION ALL SELECT 'program_credential_listing_notes',credential_id,xmin::text FROM public.program_credential_listing_notes
UNION ALL SELECT 'listing_website_changes',global_partner_id,xmin::text FROM public.listing_website_changes;

-- Block new copies and edits to previously independent records as well as
-- planned mutations. Never store a second copy of the row contents.
CREATE FUNCTION rf_erasure.surface_digest() RETURNS bytea
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT sha256(convert_to(coalesce(string_agg(k,',' ORDER BY k COLLATE "C"),''),'UTF8'))
 FROM (
   SELECT kind||':'||row_id||':'||revision AS k FROM rf_erasure.inventory
   UNION ALL SELECT 'webhook:'||encode(sha256(convert_to(provider||':'||external_event_id,'UTF8')),'hex')||':'||xmin
      FROM public.integration_webhook_events
 ) surfaces
$$;

-- Signed URLs and nonstandard migrated keys can outlive their metadata.
-- Hash the bucket and exact path before dropping the workspace references.
CREATE VIEW rf_erasure.file_refs AS
 SELECT 'case-documents'::text AS bucket,storage_path AS name,org_id FROM public.case_documents
 UNION ALL SELECT 'org-logos',logo_path,id FROM public.orgs
 UNION ALL SELECT 'assessment-files',p.name,c.org_id FROM public.family_assessments a
   JOIN public.cases c ON c.id=a.case_id
   CROSS JOIN LATERAL (VALUES (a.card_front_path),(a.card_back_path)) p(name);

-- Fixed clear-only operations. No caller-chosen relation or replacement text.
-- Defaults clear the actual columns (including arrays and JSON) in this schema.
CREATE FUNCTION rf_erasure.clear_fields(kind text, target uuid, fields jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog, pg_temp AS $$
DECLARE
  common constant text[] := ARRAY['name','organization','email','phone','website','city','state','regions',
    'types','levels','insurance','insurance_networks','therapies','populations','monthly_cost','stay_cost','stay_days'];
  allowed text[];
  column_name text;
  assignments text[] := '{}';
  touched int;
BEGIN
  allowed := CASE kind
    WHEN 'global_partners' THEN common || ARRAY['description','npi','coaching_note','coaching_offered',
      'coaching_hourly_rate','admissions_contact_name','admissions_contact_phone','review_note',
      'beds_male','beds_female','beds_updated_at','beds_updated_by']
    WHEN 'partners' THEN common || ARRAY['note','directory_review_note','cash_min','cash_max','financial_relationship_note']
    WHEN 'discharge_handoffs' THEN ARRAY['next_provider']
    WHEN 'placement_request_recipients' THEN ARRAY['program_name']
    WHEN 'vob_requests' THEN ARRAY['program_name']
    WHEN 'program_referrals' THEN ARRAY['from_display','to_display']
    WHEN 'referral_handoffs' THEN ARRAY['recipient_display','sender_practice_display']
    WHEN 'directory_review_requests' THEN ARRAY['note','collisions','proposed']
    WHEN 'center_claim_requests' THEN ARRAY['note','payload']
    WHEN 'program_claim_requests' THEN ARRAY['decision_note','note','contact_phone','contact_role']
    WHEN 'program_credentials' THEN ARRAY['note','verification_note','npi_lookup_name','npi_checked_at','proof_url']
    ELSE NULL END;
  IF allowed IS NULL OR jsonb_typeof(fields) IS DISTINCT FROM 'array' OR jsonb_array_length(fields)=0 THEN
    RAISE EXCEPTION 'Review requires explicit permitted fields'; END IF;
  FOR column_name IN SELECT jsonb_array_elements_text(fields) LOOP
    IF column_name IS NULL OR NOT column_name=ANY(allowed) THEN RAISE EXCEPTION 'Unsupported field'; END IF;
    assignments := array_append(assignments,format('%I = %s',column_name,CASE
      WHEN column_name IN ('name','from_display','to_display','sender_practice_display','recipient_display')
        THEN quote_literal('Removed')
      WHEN kind='program_credentials' AND column_name IN ('note','verification_note') THEN quote_literal('')
      ELSE 'DEFAULT' END));
  END LOOP;
  -- Changing the price can recalculate other prices. Never implicitly keep them.
  IF fields ?| ARRAY['stay_cost','stay_days','monthly_cost'] AND NOT fields ?& ARRAY['stay_cost','stay_days','monthly_cost']
    THEN RAISE EXCEPTION 'Review the price fields as a group'; END IF;
  EXECUTE format('UPDATE public.%I SET %s WHERE id=$1',kind,array_to_string(assignments,', ')) USING target;
  GET DIAGNOSTICS touched = ROW_COUNT;
  IF touched<>1 THEN RAISE EXCEPTION 'Stale record'; END IF;
END $$;

-- Existing guard from 20261208130000. Clear only snapshots for identity
-- links actually removed, after enforcing the original immutability checks.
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
  IF OLD.author_id IS NOT NULL AND NEW.author_id IS NULL
     AND pg_trigger_depth()>1 THEN
    NEW.author_name := 'Former member';
  END IF;
  IF OLD.author_org_id IS NOT NULL AND NEW.author_org_id IS NULL
     AND current_setting('referralfit.workspace_delete',true)='on' THEN
    NEW.author_org_name := 'Former practice';
  END IF;
  RETURN NEW;
END
$$;


-- Operator only. All options are explicit. No default to retention or erasure.
-- A plan is transient and scoped to a single job. No original content in it.
CREATE FUNCTION rf_erasure.finish(p_request uuid, plan jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog, pg_temp AS $$
DECLARE
  job rf_erasure.requests%ROWTYPE;
  v_user uuid;
  v_org uuid;
  v_role text;
  r record;
  item jsonb;
  k text;
  affected uuid[] := '{}';
  retiring uuid[] := '{}';
  links jsonb;
  email_key text;
  prev_sync text := coalesce(current_setting('referralfit.syncing',true),'');
  prev_pub text := coalesce(current_setting('referralfit.seed_publish',true),'');
  prev_beds text := coalesce(current_setting('referralfit.beds_rpc',true),'');
  prev_delete text := coalesce(current_setting('referralfit.workspace_delete',true),'');
BEGIN
  IF auth.uid() IS NOT NULL OR current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Requires isolated operator transaction' USING ERRCODE='42501';
  END IF;
  SELECT * INTO STRICT job FROM rf_erasure.requests WHERE id=p_request FOR UPDATE;
  v_user := job.subject;
  IF job.status<>'reviewing' OR job.subject IS NULL OR (plan->>'request') IS DISTINCT FROM job.id::text
    OR (plan->>'subject') IS DISTINCT FROM job.subject::text OR (plan->>'org') IS DISTINCT FROM job.org_id::text
    OR plan->'sole' IS DISTINCT FROM to_jsonb(job.sole)
    OR plan->'external_review' IS DISTINCT FROM 'true'::jsonb
    OR jsonb_typeof(plan->'items') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Scope or review incomplete'; END IF;
  -- Offline maintenance window only. Fail fast if a writer is active.
  LOCK TABLE auth.sessions, auth.identities, auth.refresh_tokens,
    public.org_members, public.orgs, public.center_members, public.org_invites,
    public.cases, public.case_documents, public.family_assessments, storage.objects, public.listing_website_changes,
    public.program_credential_listing_notes, public.discharge_handoffs, public.discharge_handoff_notes,
    public.integration_webhook_events, public.program_claim_codes,
    public.global_partners,
    public.partners,
    public.directory_review_requests,
    public.center_claim_requests,
    public.program_claim_requests,
    public.program_credentials,
    public.listing_bed_updates,
    public.center_staff_invites,
    public.program_invites,
    public.placement_request_recipients,
    public.vob_requests,
    public.program_referrals,
    public.referral_handoffs,
    public.case_releases,
    public.case_team_posts,
    public.email_outbox,
    public.notification_outbox
    IN SHARE ROW EXCLUSIVE MODE NOWAIT;
  SELECT nullif(lower(btrim(email)),'') INTO STRICT email_key FROM auth.users WHERE id=v_user FOR UPDATE NOWAIT;
  SELECT o_org,o_role INTO v_org,v_role FROM public.account_deletion_check(v_user);
  IF (v_org,v_role,coalesce(v_role='owner',false)) IS DISTINCT FROM (job.org_id,job.member_role,job.sole) THEN
    RAISE EXCEPTION 'Reconfirm changed workspace or role'; END IF;
  IF job.snapshot IS NOT NULL AND (job.snapshot IS DISTINCT FROM rf_erasure.scope_snapshot(v_user,v_org)
     OR NOT EXISTS(SELECT FROM auth.users WHERE id=v_user AND banned_until>clock_timestamp()+interval '1 hour')) THEN
    RAISE EXCEPTION 'Changed review scope'; END IF;
  IF EXISTS(SELECT FROM auth.sessions WHERE user_id=v_user)
    OR EXISTS(SELECT FROM auth.refresh_tokens WHERE user_id=v_user::text AND revoked IS NOT TRUE)
    THEN RAISE EXCEPTION 'Session review incomplete'; END IF;
  IF EXISTS (SELECT FROM public.case_documents d WHERE (NOT job.sole OR d.org_id<>v_org)
     AND (split_part(d.storage_path,'/',1)=v_user::text OR (job.sole AND EXISTS(
        SELECT FROM public.cases c WHERE c.org_id=v_org AND c.id::text=split_part(d.storage_path,'/',2))))) THEN
    RAISE EXCEPTION 'Resolve shared file references before deletion'; END IF;
  IF job.sole THEN
    SELECT ARRAY(SELECT DISTINCT sha256(convert_to(bucket||':'||name,'UTF8'))
        FROM rf_erasure.file_refs WHERE org_id=v_org AND nullif(name,'') IS NOT NULL)
      INTO job.prior_paths;
    IF EXISTS(SELECT FROM rf_erasure.file_refs WHERE org_id IS DISTINCT FROM v_org
        AND sha256(convert_to(bucket||':'||name,'UTF8'))=ANY(job.prior_paths)) THEN
      RAISE EXCEPTION 'Resolve shared file references before deletion'; END IF;
    UPDATE rf_erasure.requests SET prior_paths=job.prior_paths WHERE id=p_request;
  END IF;
  IF EXISTS(SELECT FROM rf_erasure.remaining_objects WHERE request_id=p_request) THEN
    RAISE EXCEPTION 'Storage review incomplete'; END IF;

  IF (SELECT count(*) FROM jsonb_object_keys(plan->'items'))<>(SELECT count(*) FROM rf_erasure.inventory)
    THEN RAISE EXCEPTION 'Review inventory changed'; END IF;
  FOR r IN SELECT * FROM rf_erasure.inventory LOOP
    k := r.kind||':'||r.row_id;
    item := plan->'items'->k;
    IF jsonb_typeof(item->'evidence') IS DISTINCT FROM 'string'
       OR (item->>'revision') IS DISTINCT FROM r.revision OR
       coalesce(item->>'action','') NOT IN ('independent','clear','erase') OR
       coalesce(item->>'evidence','') !~ '^[A-Za-z0-9_-]{3,64}$' THEN
      RAISE EXCEPTION 'Missing, unresolved or stale evidence for %',k;
    END IF;
    IF r.kind='global_partners' AND item->>'action'<>'independent' THEN
      affected := array_append(affected,r.row_id);
      IF item->>'action'='erase' THEN retiring := array_append(retiring,r.row_id); END IF;
    END IF;
  END LOOP;
  -- A nullable creator ID or a subsequent edit alone cannot establish
  -- independent sourcing. Positive links that would survive require a second
  -- reference, even if another field of that row is cleared.
  FOR k IN
    SELECT 'global_partners:'||g.id FROM public.global_partners g WHERE
      g.created_by=v_user OR (job.sole AND v_org IN (g.owner_org_id,g.suggested_by_org_id))
      OR EXISTS (SELECT FROM public.center_members m WHERE m.global_partner_id=g.id AND m.user_id=v_user)
      OR EXISTS (SELECT FROM public.listing_website_changes w WHERE w.global_partner_id=g.id AND w.changed_by=v_user)
      OR EXISTS (SELECT FROM public.directory_review_requests q WHERE q.global_partner_id=g.id AND q.requested_by=v_user)
    UNION SELECT 'program_credentials:'||c.id FROM public.program_credentials c
      WHERE c.global_partner_id IS NOT NULL AND v_user IN (c.created_by,c.updated_by,c.verified_by)
    UNION SELECT 'partners:'||p.id FROM public.partners p WHERE p.global_partner_id=ANY(affected)
      AND NOT (job.sole AND p.org_id=v_org)
  LOOP
    item := plan->'items'->k;
    IF item->>'action'<>'erase' AND
        (coalesce(item->>'independent_source','') !~ '^[A-Za-z0-9_-]{3,64}$'
         OR item->>'independent_source'=item->>'evidence') THEN
      RAISE EXCEPTION 'Separate evidence required for retained content on %',k;
    END IF;
  END LOOP;
  -- Clinical narratives are never edited on inference. Review before a
  -- SET NULL can remove the last authorship link.
  IF EXISTS (SELECT FROM public.discharge_handoff_notes n WHERE n.created_by=v_user
      AND coalesce(plan->'items'->('discharge_handoff_notes:'||n.id)->>'record_review','')='')
    THEN RAISE EXCEPTION 'Review handoff notes before unlinking'; END IF;
  -- A record authored by the departing user outside the Directory
  -- cannot be classified as unrelated merely because another case owns it.
  -- Require separate review of clinical record obligations before proceeding.
  IF EXISTS (SELECT FROM public.case_team_posts post
      WHERE post.author_id=v_user AND NOT (job.sole AND post.org_id=v_org)
        AND coalesce(plan->'items'->('case_team_posts:'||post.id)->>'record_review','')
            !~ '^[A-Za-z0-9_-]{3,64}$') THEN
    RAISE EXCEPTION 'Resolve shared clinical content'; END IF;
  IF EXISTS (SELECT FROM public.program_credential_listing_notes n
    WHERE plan->'items'->('program_credentials:'||n.credential_id)->>'action'='erase'
      AND plan->'items'->('program_credential_listing_notes:'||n.credential_id)->>'action'<>'erase') THEN
    RAISE EXCEPTION 'Review credential note cascade'; END IF;
  IF EXISTS(SELECT FROM public.global_partners WHERE id=ANY(retiring) AND owner_org_id IS NOT NULL
    AND NOT (job.sole AND owner_org_id=v_org)) OR EXISTS(SELECT FROM public.center_members
    WHERE global_partner_id=ANY(retiring) AND user_id<>v_user) THEN
    RAISE EXCEPTION 'Another practice or program still manages a listing'; END IF;

  PERFORM set_config('referralfit.syncing','on',true);
  PERFORM set_config('referralfit.seed_publish','on',true);
  PERFORM set_config('referralfit.beds_rpc','on',true);
  -- Detach while applying explicit decisions. The normal global propagation
  -- trigger would otherwise overwrite independently sourced local fields.
  SELECT jsonb_object_agg(id,global_partner_id) INTO links FROM public.partners WHERE global_partner_id=ANY(affected);
  UPDATE public.partners SET global_partner_id=NULL WHERE global_partner_id=ANY(affected);

  FOR k,item IN SELECT * FROM jsonb_each(plan->'items') LOOP
    CONTINUE WHEN item->>'action'='independent';
    DECLARE
      kind text := split_part(k,':',1);
      target uuid := split_part(k,':',2)::uuid;
    BEGIN
      IF item->>'action'='clear' THEN
        PERFORM rf_erasure.clear_fields(kind,target,item->'fields');
      ELSIF kind='global_partners' THEN
        -- Removing the row itself can cascade through program_referrals and
        -- other people's records. Leave only a non-public structural shell.
        UPDATE public.global_partners SET status='archived',name='Removed',organization='',
          types='{}',city='',state='',regions='{}',phone='',email='',website=NULL,
          monthly_cost=0,stay_cost=NULL,stay_days=NULL,insurance='{}',insurance_networks='{}',
          therapies='{}',populations='{}',levels='{}',description='',npi=NULL,
          verified_at=NULL,reviewed_at=NULL,review_note='',reviewed_by=NULL,
          created_by=NULL,suggested_by_org_id=NULL,owner_org_id=NULL,
          beds_male=NULL,beds_female=NULL,beds_updated_at=NULL,beds_updated_by=NULL,
          admissions_contact_name='',admissions_contact_phone='',coaching_offered=false,
          coaching_hourly_rate=NULL,coaching_note=''
        WHERE id=target;
      ELSIF kind='program_credential_listing_notes' THEN
        DELETE FROM public.program_credential_listing_notes WHERE credential_id=target;
      ELSIF kind IN ('directory_review_requests','center_claim_requests','program_claim_requests',
          'program_credentials','program_claim_codes','listing_bed_updates','program_invites','center_staff_invites',
          'email_outbox','notification_outbox') THEN
        EXECUTE format('DELETE FROM public.%I WHERE id=$1',kind) USING target;
      ELSE
        RAISE EXCEPTION 'Whole-row erasure unsafe for %',kind;
      END IF;
    END;
  END LOOP;
  UPDATE public.partners p SET global_partner_id=l.value::uuid
    FROM jsonb_each_text(links) l WHERE p.id=l.key::uuid AND NOT l.value::uuid=ANY(retiring);
  UPDATE public.partners p SET global_listing_status=DEFAULT,global_synced_at=NULL
    FROM jsonb_each_text(links) l WHERE p.id=l.key::uuid AND l.value::uuid=ANY(retiring);

  -- Immutable, directly attributed history must not turn anonymous.
  -- Directory reviews can survive on SET NULL when independently sourced.
  -- Claim history uses CASCADE. Refuse collateral removal without explicit disposition.
  IF job.sole AND EXISTS(SELECT FROM public.center_claim_requests WHERE org_id=v_org
        AND requested_by IS DISTINCT FROM v_user) THEN
    RAISE EXCEPTION 'Resolve other claimant history before workspace deletion'; END IF;
  DELETE FROM public.directory_review_requests WHERE requested_by=v_user;
  DELETE FROM public.center_claim_requests WHERE requested_by=v_user;
  DELETE FROM public.listing_bed_updates WHERE updated_by=v_user;
  UPDATE public.global_partners SET beds_male=NULL,beds_female=NULL,beds_updated_at=NULL,beds_updated_by=NULL
    WHERE beds_updated_by=v_user;
  DELETE FROM public.listing_bed_links WHERE global_partner_id=ANY(retiring);
  DELETE FROM public.program_claim_codes WHERE global_partner_id=ANY(retiring);
  DELETE FROM public.center_claim_codes WHERE global_partner_id=ANY(retiring);
  UPDATE public.center_staff_invites SET revoked_at=now()
    WHERE global_partner_id=ANY(retiring) AND revoked_at IS NULL AND used_at IS NULL;
  UPDATE public.global_partners SET review_note='',reviewed_at=NULL,reviewed_by=NULL WHERE reviewed_by=v_user;
  UPDATE public.listing_website_changes SET confirmed_at=NULL,confirmed_by=NULL,by_staff=false
    WHERE confirmed_by=v_user;
  -- Verification metadata cannot itself serve as independent provenance.
  IF EXISTS (SELECT FROM public.program_credentials c WHERE
       (c.created_by=v_user OR c.updated_by=v_user OR c.verified_by=v_user)
       AND c.global_partner_id IS NOT NULL AND c.global_partner_id=ANY(retiring)) THEN
    RAISE EXCEPTION 'Resolve attributed credential history before retirement'; END IF;
  -- Preserve only opaque keys needed to detect late uploads until confirmation.
  IF job.sole THEN
    UPDATE rf_erasure.requests SET prior_cases=ARRAY(SELECT id FROM public.cases WHERE org_id=v_org) WHERE id=p_request;
  END IF;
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

  -- Leave the independent records in a shared workspace. Membership cascades.
  DELETE FROM public.center_members WHERE user_id = v_user;

  UPDATE public.org_entitlements SET rc_app_user_id='' WHERE rc_app_user_id=v_user::text;
  DELETE FROM public.center_staff_invites WHERE used_by=v_user;
  DELETE FROM public.program_claim_requests WHERE user_id=v_user;
  UPDATE public.program_claim_requests SET decision_note='' WHERE decided_by=v_user;
  -- Block known residual identifiers even if someone chose "independent".
  -- Never delete a different person's records on a text match.
  IF email_key IS NOT NULL AND EXISTS (
    SELECT FROM (
      SELECT to_jsonb(x)::text AS content FROM public.global_partners x
      UNION ALL SELECT to_jsonb(x)::text FROM public.discharge_handoffs x
      UNION ALL SELECT to_jsonb(x)::text FROM public.discharge_handoff_notes x
      UNION ALL SELECT to_jsonb(x)::text FROM public.program_invites x
      UNION ALL SELECT to_jsonb(x)::text FROM public.integration_webhook_events x
      UNION ALL SELECT to_jsonb(x)::text FROM public.orgs x
      UNION ALL SELECT to_jsonb(x)::text FROM public.case_documents x
      UNION ALL SELECT to_jsonb(x)::text FROM public.email_outbox x WHERE user_id<>v_user
      UNION ALL SELECT to_jsonb(x)::text FROM public.notification_outbox x WHERE user_id<>v_user
      UNION ALL SELECT to_jsonb(x)::text FROM public.program_claim_codes x WHERE user_id<>v_user
      UNION ALL
      SELECT to_jsonb(x)::text AS content FROM public.partners x
      UNION ALL
      SELECT to_jsonb(x)::text AS content FROM public.program_credentials x
      UNION ALL
      SELECT to_jsonb(x)::text AS content FROM public.program_credential_listing_notes x
      UNION ALL
      SELECT to_jsonb(x)::text AS content FROM public.directory_review_requests x
      UNION ALL
      SELECT to_jsonb(x)::text AS content FROM public.center_claim_requests x
      UNION ALL
      SELECT to_jsonb(x)::text AS content FROM public.program_claim_requests x
      UNION ALL
      SELECT to_jsonb(x)::text AS content FROM public.center_staff_invites x
      UNION ALL
      SELECT to_jsonb(x)::text AS content FROM public.program_referrals x
      UNION ALL
      SELECT to_jsonb(x)::text AS content FROM public.referral_handoffs x
      UNION ALL
      SELECT to_jsonb(x)::text AS content FROM public.placement_request_recipients x
      UNION ALL
      SELECT to_jsonb(x)::text AS content FROM public.vob_requests x
      UNION ALL
      SELECT to_jsonb(x)::text AS content FROM public.case_team_posts x
      UNION ALL
      SELECT to_jsonb(x)::text AS content FROM public.case_releases x
    ) a WHERE strpos(lower(a.content),email_key)>0
  ) THEN RAISE EXCEPTION 'Resolve residual contact matches before completing'; END IF;
  -- This commits only the database phase. Keep a restricted verification ticket.
  UPDATE rf_erasure.requests SET status='verifying',prior_subject=v_user,subject=NULL,
    inventory_guard=NULL,inventory_proof=NULL,inventory_until=NULL,
    decisions=NULL,snapshot=NULL,issue=NULL,version=gen_random_uuid(),updated_at=clock_timestamp()
    WHERE id=job.id;
  DELETE FROM auth.users WHERE id=v_user;
  IF NOT FOUND THEN RAISE EXCEPTION 'Auth deletion did not complete'; END IF;
  IF EXISTS (SELECT FROM auth.sessions WHERE user_id=v_user)
    OR EXISTS (SELECT FROM auth.identities WHERE user_id=v_user)
    OR EXISTS (SELECT FROM auth.refresh_tokens WHERE user_id=v_user::text)
    OR EXISTS (SELECT FROM public.org_members WHERE user_id=v_user)
    OR EXISTS (SELECT FROM public.center_members WHERE user_id=v_user)
    OR (job.sole AND EXISTS(SELECT FROM public.orgs WHERE id=v_org)) THEN
    RAISE EXCEPTION 'Residual identity'; END IF;
  IF EXISTS (SELECT FROM public.global_partners WHERE id=ANY(retiring)
     AND (status<>'archived' OR name<>'Removed' OR phone_digits<>'' OR website_domain<>'')) THEN
    RAISE EXCEPTION 'Listing withdrawal verification failed'; END IF;
  -- Also seal the full covered inventory, including independent rows.
  UPDATE rf_erasure.requests SET reviewed_digest=rf_erasure.surface_digest(), check_rows=coalesce((
    SELECT jsonb_object_agg(k0.key,coalesce(to_jsonb(i.revision),'null'::jsonb))
    FROM jsonb_each(plan->'items') k0 LEFT JOIN rf_erasure.inventory i
       ON i.kind||':'||i.row_id=k0.key WHERE k0.value->>'action'<>'independent'
  ),'{}') WHERE id=p_request;
  PERFORM set_config('referralfit.syncing',prev_sync,true);
  PERFORM set_config('referralfit.workspace_delete',prev_delete,true);
  PERFORM set_config('referralfit.seed_publish',prev_pub,true);
  PERFORM set_config('referralfit.beds_rpc',prev_beds,true);
END $$;

-- No login, membership, API exposure or direct table grants. Require distinct
-- individual DB sessions. Reject shared API pools and dual-role accounts.
CREATE ROLE rf_erasure_reviewer NOLOGIN;
CREATE ROLE rf_erasure_verifier NOLOGIN;

CREATE FUNCTION rf_erasure.actor(p_verify boolean) RETURNS oid
LANGUAGE plpgsql SET search_path=pg_catalog, pg_temp AS $$
DECLARE who oid := session_user::regrole::oid;
BEGIN
  IF auth.uid() IS NOT NULL OR auth.jwt() IS NOT NULL OR current_setting('transaction_isolation')<>'read committed'
    OR pg_has_role(who,'rf_erasure_reviewer','MEMBER') IS DISTINCT FROM NOT p_verify
    OR pg_has_role(who,'rf_erasure_verifier','MEMBER') IS DISTINCT FROM p_verify
    OR NOT EXISTS(SELECT FROM pg_roles WHERE oid=who AND rolcanlogin AND NOT rolsuper
         AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication
         AND (rolvaliduntil IS NULL OR rolvaliduntil>clock_timestamp()))
    THEN RAISE EXCEPTION 'Dedicated operator required' USING ERRCODE='42501'; END IF;
  RETURN who;
END $$;

CREATE FUNCTION rf_erasure.scope_snapshot(u uuid,o uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog, pg_temp AS $$
 SELECT jsonb_build_object(
   'identity',(SELECT xmin::text FROM auth.users WHERE id=u),
   -- Bind unstructured webhook inventory before review as well as after.
   'webhook_revision',(SELECT encode(sha256(convert_to(coalesce(string_agg(
      provider||':'||encode(sha256(convert_to(external_event_id,'UTF8')),'hex')||':'||xmin,','
      ORDER BY provider,external_event_id),''),'UTF8')),'hex') FROM public.integration_webhook_events),
   'practice',(SELECT xmin::text FROM public.orgs WHERE id=o),
   'members',(SELECT jsonb_object_agg(user_id,xmin::text) FROM public.org_members WHERE org_id=o OR user_id=u),
   'staff',(SELECT jsonb_object_agg(global_partner_id::text||':'||user_id,xmin::text)
     FROM public.center_members WHERE global_partner_id IN (SELECT global_partner_id FROM public.center_members WHERE user_id=u)),
   'cases',(SELECT jsonb_object_agg(id,xmin::text) FROM public.cases WHERE org_id=o),
   'assessments',(SELECT jsonb_object_agg(a.id,a.xmin::text) FROM public.family_assessments a
     JOIN public.cases c ON c.id=a.case_id WHERE c.org_id=o),
   'documents',(SELECT jsonb_object_agg(id,xmin::text) FROM public.case_documents WHERE org_id=o),
   'invites',(SELECT jsonb_object_agg(id,xmin::text) FROM public.org_invites WHERE org_id=o))
$$;

CREATE FUNCTION rf_erasure.queue() RETURNS TABLE (
  request_id uuid, token uuid, stage text, issue_code text, mine boolean, attempts integer,
  received timestamptz, changed timestamptz, escalation_due timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, pg_temp AS $$
BEGIN
  PERFORM rf_erasure.actor(pg_has_role(session_user,'rf_erasure_verifier','MEMBER'));
  RETURN QUERY SELECT r.id,r.version,r.status,r.issue,r.assigned=session_user::regrole::oid,r.attempts,
    r.requested_at,r.updated_at,r.requested_at+interval '72 hours'
    FROM rf_erasure.requests r WHERE r.status<>'closed' OR r.updated_at>clock_timestamp()-interval '7 days'
    ORDER BY r.requested_at;
END $$;

-- Each sweep commits its own successful heartbeat. No personal data here.
CREATE TABLE rf_erasure.monitor (
  singleton boolean PRIMARY KEY CHECK(singleton), swept_at timestamptz NOT NULL
);
ALTER TABLE rf_erasure.monitor ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION rf_erasure.health() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ts timestamptz:=clock_timestamp(); last_run timestamptz;
BEGIN
  PERFORM rf_erasure.actor(pg_has_role(session_user,'rf_erasure_verifier','MEMBER'));
  SELECT swept_at INTO last_run FROM rf_erasure.monitor WHERE singleton;
  RETURN (SELECT jsonb_build_object(
    'as_of',ts,'last_sweep',last_run,'sweep_due',last_run IS NULL OR last_run<=ts-interval '1 hour',
    'open',count(*) FILTER (WHERE status<>'closed'),
    'unassigned',count(*) FILTER (WHERE status<>'closed' AND assigned IS NULL),
    'needs_help',count(*) FILTER (WHERE status IN ('blocked','action_required') OR issue IS NOT NULL),
    'day_old',count(*) FILTER (WHERE status<>'closed' AND requested_at<=ts-interval '24 hours'),
    'escalate',count(*) FILTER (WHERE status<>'closed' AND requested_at<=ts-interval '72 hours'),
    'week_old',count(*) FILTER (WHERE status<>'closed' AND requested_at<=ts-interval '7 days'),
    'confirmations',count(*) FILTER (WHERE status='notice'),
    'lost_assignment',count(*) FILTER (WHERE status<>'closed' AND assigned IS NOT NULL
       AND NOT rf_erasure.eligible(assigned,false)),
    'expired_notice',count(*) FILTER (WHERE status='notice' AND notice_until<=ts),
    'expired_access',count(*) FILTER (WHERE status IN ('reviewing','awaiting') AND inventory_until<=ts),
    'purge_due',count(*) FILTER (WHERE status='closed' AND updated_at<=ts-interval '7 days')
  ) FROM rf_erasure.requests);
END $$;

CREATE FUNCTION rf_erasure.eligible(person oid, verifier boolean) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS (SELECT FROM pg_roles WHERE oid=person AND rolcanlogin AND NOT rolsuper
   AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication
   AND (rolvaliduntil IS NULL OR rolvaliduntil>clock_timestamp())
   AND pg_has_role(oid,'rf_erasure_reviewer','MEMBER')=NOT verifier
   AND pg_has_role(oid,'rf_erasure_verifier','MEMBER')=verifier)
$$;

-- Compare-and-swap on every transition, including negative decisions.
CREATE FUNCTION rf_erasure.lock_job(j uuid,t uuid) RETURNS rf_erasure.requests
LANGUAGE plpgsql SET search_path=pg_catalog, pg_temp AS $$
DECLARE r rf_erasure.requests;
BEGIN
  SELECT * INTO r FROM rf_erasure.requests WHERE id=j AND version=t FOR UPDATE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reload queue'; END IF;
  RETURN r;
END $$;

-- Only create an intake record after separate identity verification. It cannot
-- alter an existing request or authorize a broader scope on retry.
CREATE FUNCTION rf_erasure.intake(u uuid,o uuid,solo boolean,received timestamptz,proof uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, pg_temp AS $$
DECLARE j uuid; role_now text; org_now uuid; state text:='pending';
BEGIN
  PERFORM rf_erasure.actor(false);
  IF u IS NULL OR solo IS NULL OR proof IS NULL OR received IS NULL OR NOT isfinite(received)
     OR received>clock_timestamp() THEN RAISE EXCEPTION 'Verified intake required'; END IF;
  PERFORM 1 FROM auth.users WHERE id=u FOR UPDATE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'Verify identity'; END IF;
  SELECT org_id,role INTO org_now,role_now FROM public.org_members WHERE user_id=u FOR UPDATE NOWAIT;
  IF org_now IS DISTINCT FROM o OR solo IS DISTINCT FROM coalesce(role_now='owner' AND NOT EXISTS
      (SELECT FROM public.org_members WHERE org_id=o AND user_id<>u),false)
    THEN RAISE EXCEPTION 'Verify scope'; END IF;
  BEGIN PERFORM public.account_deletion_check(u);
  EXCEPTION WHEN invalid_parameter_value THEN state:='action_required'; END;
  INSERT INTO rf_erasure.requests(subject,org_id,member_role,sole,requested_at,status,intake_ref)
    VALUES(u,o,role_now,solo,received,state,proof) RETURNING id INTO j;
  RETURN j;
END $$;

CREATE FUNCTION rf_erasure.claim(j uuid,t uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, pg_temp AS $$
DECLARE who oid:=rf_erasure.actor(false); r rf_erasure.requests:=rf_erasure.lock_job(j,t);
BEGIN
  IF r.status NOT IN ('pending','reviewing','blocked','verifying','action_required')
     OR (r.assigned IS NOT NULL AND r.assigned<>who AND r.updated_at>clock_timestamp()-interval '24 hours')
    THEN RAISE EXCEPTION 'Unavailable'; END IF;
  -- Support may contact a blocked requester. Claiming never supplies consent.
  UPDATE rf_erasure.requests SET assigned=who,
    inventory_guard=NULL,inventory_proof=NULL,inventory_until=NULL,
    notice_guard=NULL,notice_proof=NULL,notice_until=NULL,version=gen_random_uuid(),updated_at=clock_timestamp(),
    status=CASE WHEN status='action_required' THEN status WHEN subject IS NULL THEN 'verifying' ELSE 'reviewing' END,
    issue=CASE WHEN status='action_required' THEN issue END,
    snapshot=CASE WHEN subject IS NOT NULL AND status<>'action_required' THEN rf_erasure.scope_snapshot(subject,org_id) END,
    expiry_ref=CASE WHEN subject IS NULL THEN expiry_ref END,
    access_deadline=CASE WHEN subject IS NULL THEN access_deadline END,
    decisions=NULL
    WHERE id=j RETURNING version INTO t;
  RETURN t;
END $$;

-- Support-only equivalent of a fresh request after documented reconfirmation.
-- No caller-selected subject. A different request ID invalidates old packets.
CREATE FUNCTION rf_erasure.reconfirm(j uuid,t uuid,o uuid,solo boolean,proof uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, pg_temp AS $$
DECLARE who oid:=rf_erasure.actor(false); r rf_erasure.requests:=rf_erasure.lock_job(j,t);
  fresh uuid; org_now uuid; role_now text;
BEGIN
  IF r.status<>'action_required' OR r.assigned IS DISTINCT FROM who OR proof IS NULL
      OR proof IS NOT DISTINCT FROM r.intake_ref OR r.updated_at<=clock_timestamp()-interval '24 hours'
    THEN RAISE EXCEPTION 'New verified consent required'; END IF;
  PERFORM 1 FROM auth.users WHERE id=r.subject FOR UPDATE NOWAIT;
  SELECT o_org,o_role INTO org_now,role_now FROM public.account_deletion_check(r.subject);
  IF org_now IS DISTINCT FROM o OR coalesce(role_now='owner',false) IS DISTINCT FROM solo
    THEN RAISE EXCEPTION 'Verify scope'; END IF;
  UPDATE rf_erasure.requests SET id=gen_random_uuid(),version=gen_random_uuid(),updated_at=clock_timestamp(),
    status='pending',org_id=o,member_role=role_now,sole=solo,intake_ref=proof,
    assigned=NULL,issue=NULL,decisions=NULL,snapshot=NULL,evidence=NULL
    WHERE id=j RETURNING id INTO fresh;
  RETURN fresh;
END $$;

-- A reviewer cannot self-authorize broad inventory access. The verifier
-- must check a separate restricted identity/consent ticket before disclosure.
CREATE FUNCTION rf_erasure.allow_review(j uuid,t uuid,proof uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who oid:=rf_erasure.actor(true); r rf_erasure.requests:=rf_erasure.lock_job(j,t);
BEGIN
  IF r.status<>'reviewing' OR r.assigned IS NULL OR r.assigned=who OR r.issue IS NOT NULL
    OR r.inventory_proof IS NOT NULL OR proof IS NULL OR proof=r.intake_ref
    OR NOT rf_erasure.eligible(r.assigned,false)
    OR r.updated_at<=clock_timestamp()-interval '24 hours'
    OR r.snapshot IS DISTINCT FROM rf_erasure.scope_snapshot(r.subject,r.org_id)
    THEN RAISE EXCEPTION 'Independent scope approval required'; END IF;
  UPDATE rf_erasure.requests SET inventory_guard=who,inventory_proof=proof,
     inventory_until=r.updated_at+interval '24 hours',version=gen_random_uuid()
     WHERE id=j RETURNING version INTO t;
  RETURN t;
END $$;

CREATE FUNCTION rf_erasure.disclosed(r rf_erasure.requests) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(r.status IN ('reviewing','awaiting') AND r.inventory_until>clock_timestamp()
   AND r.inventory_proof IS NOT NULL AND r.inventory_guard<>r.assigned
   AND rf_erasure.eligible(r.inventory_guard,true) AND rf_erasure.eligible(r.assigned,false)
   AND r.snapshot IS NOT DISTINCT FROM rf_erasure.scope_snapshot(r.subject,r.org_id),false)
$$;

CREATE FUNCTION rf_erasure.check_refs(refs jsonb, keys text[]) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog, pg_temp AS $$
BEGIN
  IF jsonb_typeof(refs) IS DISTINCT FROM 'object' OR NOT refs ?& keys OR refs-keys<>'{}'
     OR (SELECT count(DISTINCT value) FROM jsonb_each_text(refs) WHERE value ~
       '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')<>cardinality(keys)
    THEN RAISE EXCEPTION 'Distinct evidence references required'; END IF;
END $$;

CREATE FUNCTION rf_erasure.verify_absence(r rf_erasure.requests) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog, pg_temp AS $$
BEGIN
  IF r.reviewed_digest IS DISTINCT FROM rf_erasure.surface_digest()
    OR EXISTS(SELECT FROM rf_erasure.file_refs f
       WHERE sha256(convert_to(f.bucket||':'||f.name,'UTF8'))=ANY(r.prior_paths)
          OR (f.bucket='assessment-files' AND split_part(f.name,'/',1)=ANY(r.prior_cases::text[]))
          OR (r.sole AND f.bucket='org-logos' AND split_part(f.name,'/',1)=r.org_id::text))
    OR r.check_rows IS NULL OR EXISTS (
    SELECT FROM jsonb_each(r.check_rows) a LEFT JOIN rf_erasure.inventory i
      ON i.kind||':'||i.row_id=a.key
      WHERE a.value IS DISTINCT FROM coalesce(to_jsonb(i.revision),'null'::jsonb))
    OR r.prior_subject IS NULL OR EXISTS(SELECT FROM auth.users WHERE id=r.prior_subject)
    OR EXISTS(SELECT FROM auth.identities WHERE user_id=r.prior_subject)
    OR EXISTS(SELECT FROM auth.sessions WHERE user_id=r.prior_subject)
    OR EXISTS(SELECT FROM auth.refresh_tokens WHERE user_id=r.prior_subject::text)
    OR EXISTS(SELECT FROM public.org_members WHERE user_id=r.prior_subject)
    OR EXISTS(SELECT FROM public.center_members WHERE user_id=r.prior_subject)
    OR EXISTS(SELECT FROM rf_erasure.remaining_objects WHERE request_id=r.id)
    OR EXISTS(SELECT FROM public.case_documents WHERE split_part(storage_path,'/',1)=r.prior_subject::text
          OR split_part(storage_path,'/',2)=ANY(r.prior_cases::text[]))
    OR (r.sole AND EXISTS(SELECT FROM public.orgs WHERE id=r.org_id))
    THEN RAISE EXCEPTION 'Verification outstanding'; END IF;
END $$;

-- Never expose names, file paths, chart bodies or account emails. Reviewers
-- correlate opaque IDs with separately authorized records. No bulk defaults.
CREATE FUNCTION rf_erasure.inspect(j uuid,t uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, pg_temp AS $$
DECLARE verify boolean:=pg_has_role(session_user,'rf_erasure_verifier','MEMBER');
  who oid:=rf_erasure.actor(verify); r rf_erasure.requests; can_notify boolean:=false;
BEGIN
  SELECT * INTO STRICT r FROM rf_erasure.requests WHERE id=j AND version=t;
  IF (verify AND r.status NOT IN ('awaiting','notice')) OR (NOT verify AND r.assigned IS DISTINCT FROM who)
    OR r.updated_at<=clock_timestamp()-interval '24 hours' THEN RAISE EXCEPTION 'Unavailable'; END IF;
  IF r.subject IS NOT NULL AND NOT rf_erasure.disclosed(r) THEN
    RETURN jsonb_build_object('request',j,'status',r.status,'needs_scope_approval',true,
      'items',NULL,'files','[]'::jsonb);
  END IF;
  IF r.status='notice' AND r.notice_until>clock_timestamp()
     AND rf_erasure.eligible(r.notice_guard,true) AND rf_erasure.eligible(r.assigned,false)
     AND r.notice_guard<>r.assigned AND r.issue IS NULL THEN
    BEGIN
      PERFORM rf_erasure.verify_absence(r);
      can_notify:=true;
    EXCEPTION WHEN raise_exception THEN can_notify:=false;
    END;
  END IF;
  RETURN jsonb_build_object('request',j,'inventory_until',r.inventory_until,
    'notice_until',r.notice_until,'notice_authorized',can_notify,'subject',coalesce(r.subject,r.prior_subject),'org',r.org_id,
    'role',r.member_role,'sole',r.sole,'intake_ref',r.intake_ref,'evidence',r.evidence,
    'decisions',r.decisions,'issue',r.issue,'access_deadline',r.access_deadline,'expiry_ref',r.expiry_ref,
    'inventory_changed',CASE WHEN r.prior_subject IS NOT NULL THEN
        r.reviewed_digest IS DISTINCT FROM rf_erasure.surface_digest() END,
    'sessions',(SELECT count(*) FROM auth.sessions WHERE user_id=coalesce(r.subject,r.prior_subject)),
    'files',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'bucket',bucket_id,
        'revision',revision,'check',disposition,'shared_reference',shared_reference)) FROM rf_erasure.remaining_objects WHERE request_id=j),'[]'),
    'items',CASE WHEN r.subject IS NOT NULL AND r.status<>'action_required' THEN coalesce((SELECT jsonb_object_agg(kind||':'||row_id,
       jsonb_build_object('revision',revision)) FROM rf_erasure.inventory),'{}') END);
END $$;

CREATE FUNCTION rf_erasure.hold(j uuid,t uuid,reason text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, pg_temp AS $$
DECLARE verify boolean:=pg_has_role(session_user,'rf_erasure_verifier','MEMBER');
  who oid:=rf_erasure.actor(verify); r rf_erasure.requests:=rf_erasure.lock_job(j,t);
BEGIN
  IF reason IS NULL OR reason NOT IN ('scope','identity','storage','sessions','processors','records',
      'delivery','unknown','stale','retention') OR r.status='closed'
    OR (NOT verify AND r.assigned IS DISTINCT FROM who)
    OR (verify AND r.status NOT IN ('awaiting','notice'))
    THEN RAISE EXCEPTION 'Unavailable'; END IF;
  UPDATE rf_erasure.requests SET version=gen_random_uuid(),updated_at=clock_timestamp(),
    inventory_guard=NULL,inventory_proof=NULL,inventory_until=NULL,
    notice_guard=NULL,notice_proof=NULL,notice_until=NULL,
    issue=reason,status=CASE WHEN subject IS NULL THEN 'verifying'
      WHEN status='action_required' OR reason='scope' THEN 'action_required' ELSE 'blocked' END,
    snapshot=NULL,decisions=NULL,evidence=CASE WHEN subject IS NULL THEN evidence-'post' END
    WHERE id=j RETURNING version INTO t;
  RETURN t;
END $$;
-- An evidence-backed cutoff for already issued JWTs, signed links and
-- clock skew. Never infer a provider TTL. Reclaiming invalidates the cutoff.
CREATE FUNCTION rf_erasure.record_cutoff(j uuid,t uuid,deadline timestamptz,proof uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who oid:=rf_erasure.actor(false); r rf_erasure.requests:=rf_erasure.lock_job(j,t);
BEGIN
  IF r.assigned IS DISTINCT FROM who OR r.status<>'reviewing' OR r.issue IS NOT NULL
    OR r.updated_at<=clock_timestamp()-interval '24 hours'
    OR proof IS NULL OR proof=r.intake_ref OR deadline IS NULL OR NOT isfinite(deadline)
    OR NOT rf_erasure.disclosed(r) OR proof=r.inventory_proof
    OR deadline<r.requested_at OR r.expiry_ref IS NOT NULL
    OR r.snapshot IS DISTINCT FROM rf_erasure.scope_snapshot(r.subject,r.org_id)
    OR EXISTS(SELECT FROM auth.sessions WHERE user_id=r.subject)
    OR EXISTS(SELECT FROM auth.refresh_tokens WHERE user_id=r.subject::text AND revoked IS NOT TRUE)
    OR NOT EXISTS(SELECT FROM auth.users WHERE id=r.subject
        AND banned_until>greatest(deadline,clock_timestamp())+interval '1 hour')
    THEN RAISE EXCEPTION 'Verify access freeze and expiry'; END IF;
  UPDATE rf_erasure.requests SET access_deadline=deadline,expiry_ref=proof,version=gen_random_uuid()
    WHERE id=j RETURNING version INTO t;
  RETURN t;
END $$;

-- Decisions are a short-lived immutable packet for a second person. No
-- arbitrary payload or SQL from operators. Evidence is an opaque reference
-- to an independently checked record, not proof of its truth.
CREATE FUNCTION rf_erasure.submit(j uuid,t uuid,items jsonb,refs jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, pg_temp AS $$
DECLARE who oid:=rf_erasure.actor(false); r rf_erasure.requests:=rf_erasure.lock_job(j,t);
  rec record; item jsonb;
BEGIN
  IF r.assigned IS DISTINCT FROM who OR r.status NOT IN ('reviewing','verifying') OR r.issue IS NOT NULL
    OR r.updated_at<=clock_timestamp()-interval '24 hours' THEN RAISE EXCEPTION 'Reclaim and recheck'; END IF;
  IF r.status='verifying' THEN
    IF items IS DISTINCT FROM '{}'::jsonb THEN RAISE EXCEPTION 'Verification only'; END IF;
    PERFORM rf_erasure.check_refs(refs,ARRAY['auth','storage','processors','devices','backups','records',
      'object_versions','restore_filter','outboxes','links','logs','third_party_decisions']);
    IF EXISTS(SELECT FROM jsonb_each_text(refs) x WHERE x.value IN
       (r.evidence->>'approval',r.evidence->>'scope',r.expiry_ref::text,r.intake_ref::text))
      THEN RAISE EXCEPTION 'Fresh verification required'; END IF;
    IF EXISTS(SELECT FROM jsonb_each_text(refs) a JOIN jsonb_each_text(r.evidence->'pre') b USING(value))
       THEN RAISE EXCEPTION 'Fresh verification required'; END IF;
    PERFORM rf_erasure.verify_absence(r);
    UPDATE rf_erasure.requests SET status='notice',evidence=evidence||jsonb_build_object('post',refs),
      version=gen_random_uuid(),updated_at=clock_timestamp() WHERE id=j RETURNING version INTO t;
    RETURN t;
  END IF;
  PERFORM rf_erasure.check_refs(refs,ARRAY['identity','consent','storage','sessions','processors','records',
    'retention','freeze','backups','offline','aliases','outboxes','links','logs','restore_filter']);
  IF r.expiry_ref IS NULL OR r.access_deadline IS NULL OR r.access_deadline>clock_timestamp()
    OR NOT rf_erasure.disclosed(r)
    OR EXISTS(SELECT FROM jsonb_each_text(refs) x WHERE x.value IN (r.expiry_ref::text,r.intake_ref::text,r.inventory_proof::text))
    THEN RAISE EXCEPTION 'Verify access cutoff and fresh evidence'; END IF;
  IF r.snapshot IS DISTINCT FROM rf_erasure.scope_snapshot(r.subject,r.org_id)
     OR EXISTS(SELECT FROM rf_erasure.remaining_objects WHERE request_id=j)
     OR EXISTS(SELECT FROM auth.sessions WHERE user_id=r.subject)
     OR EXISTS(SELECT FROM auth.refresh_tokens WHERE user_id=r.subject::text AND revoked IS NOT TRUE)
     OR NOT EXISTS(SELECT FROM auth.users WHERE id=r.subject AND banned_until>clock_timestamp()+interval '1 hour')
     THEN RAISE EXCEPTION 'Recheck scope, files and access freeze'; END IF;
  PERFORM public.account_deletion_check(r.subject);
  IF jsonb_typeof(items) IS DISTINCT FROM 'object' OR
    (SELECT count(*) FROM jsonb_object_keys(items))<>(SELECT count(*) FROM rf_erasure.inventory)
    THEN RAISE EXCEPTION 'Review every record'; END IF;
  FOR rec IN SELECT * FROM rf_erasure.inventory LOOP
    item:=items->(rec.kind||':'||rec.row_id);
    IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR item->'revision' IS DISTINCT FROM to_jsonb(rec.revision)
       OR coalesce(item->>'action','') NOT IN ('erase','clear','independent')
       OR (item ? 'fields') IS DISTINCT FROM (item->>'action'='clear')
       OR (item ? 'fields' AND (jsonb_typeof(item->'fields')<>'array' OR jsonb_array_length(item->'fields')=0
          OR EXISTS(SELECT FROM jsonb_array_elements_text(item->'fields') f WHERE f IS NULL OR f !~ '^[a-z_]{1,48}$')))
      THEN RAISE EXCEPTION 'Unresolved item or invalid revision'; END IF;
    PERFORM rf_erasure.check_refs(item-ARRAY['action','revision','fields'],ARRAY['evidence']||
      CASE WHEN item ? 'independent_source' THEN ARRAY['independent_source'] ELSE '{}'::text[] END||
      CASE WHEN item ? 'record_review' THEN ARRAY['record_review'] ELSE '{}'::text[] END);
  END LOOP;
  UPDATE rf_erasure.requests SET status='awaiting',updated_at=clock_timestamp(),version=gen_random_uuid(),
    evidence=jsonb_build_object('pre',refs,'scope',r.inventory_proof),decisions=items WHERE id=j RETURNING version INTO t;
  RETURN t;
END $$;

-- The verifier can accept exactly the inspected version or return it for
-- review. No caller-selected edits. A failed inner transaction leaves an
-- actionable retry in the outer transaction. Commit the returned result.
CREATE FUNCTION rf_erasure.approve(j uuid,t uuid,proof uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, pg_temp AS $$
DECLARE who oid:=rf_erasure.actor(true); r rf_erasure.requests:=rf_erasure.lock_job(j,t);
  failure text; outcome text;
BEGIN
  IF proof=r.notice_proof OR proof::text=r.evidence->>'scope'
     OR EXISTS (SELECT FROM jsonb_each_text(r.evidence->'pre') WHERE value=proof::text)
     OR EXISTS (SELECT FROM jsonb_each_text(r.evidence->'post') WHERE value=proof::text)
     OR proof=r.expiry_ref OR proof::text=r.evidence->>'approval' OR proof=r.intake_ref THEN RAISE EXCEPTION 'New evidence required'; END IF;
  IF r.status NOT IN ('awaiting','notice') OR r.assigned IS NULL OR r.assigned=who OR proof IS NULL
     OR r.updated_at<=clock_timestamp()-interval '24 hours'
     OR NOT EXISTS(SELECT FROM pg_roles WHERE oid=r.assigned AND rolcanlogin AND NOT rolsuper
       AND NOT rolcreaterole AND NOT rolbypassrls AND NOT rolcreatedb AND NOT rolreplication
       AND (rolvaliduntil IS NULL OR rolvaliduntil>clock_timestamp()) AND pg_has_role(oid,'rf_erasure_reviewer','MEMBER')
       AND NOT pg_has_role(oid,'rf_erasure_verifier','MEMBER'))
     THEN RAISE EXCEPTION 'Independent current review required'; END IF;
  IF r.status='notice' AND (r.notice_guard IS DISTINCT FROM who OR r.notice_proof IS NULL
      OR r.notice_until IS NULL OR r.notice_until<=clock_timestamp())
    THEN RAISE EXCEPTION 'Independent pre-notice verification required'; END IF;
  BEGIN
    IF r.status='awaiting' THEN
      IF NOT rf_erasure.disclosed(r) OR r.expiry_ref IS NULL OR r.access_deadline IS NULL OR r.access_deadline>clock_timestamp()
         OR r.snapshot IS NULL OR r.evidence->'pre' IS NULL OR r.decisions IS NULL THEN RAISE EXCEPTION 'Incomplete'; END IF;
      IF NOT EXISTS(SELECT FROM auth.users WHERE id=r.subject AND banned_until>clock_timestamp()+interval '1 hour')
        THEN RAISE EXCEPTION 'Access freeze expired'; END IF;
      UPDATE rf_erasure.requests SET status='reviewing',attempts=attempts+1,
        evidence=evidence||jsonb_build_object('approval',proof) WHERE id=j;
      PERFORM rf_erasure.finish(j,jsonb_build_object('subject',r.subject,'request',j,'org',r.org_id,
        'sole',r.sole,'external_review',true,'items',r.decisions));
      outcome:='verification_required';
    ELSE
      IF r.evidence->'post' IS NULL OR r.evidence->'approval' IS NULL THEN RAISE EXCEPTION 'Missing verification'; END IF;
      LOCK TABLE storage.objects,auth.users,auth.sessions,auth.identities,auth.refresh_tokens,
        public.org_members,public.orgs,public.center_members,public.cases,public.case_documents,
        public.family_assessments,public.integration_webhook_events,rf_erasure.inventory IN SHARE MODE NOWAIT;
      PERFORM rf_erasure.verify_absence(r);
      -- proof here must reference independently checked confirmation delivery.
      UPDATE rf_erasure.requests SET status='closed',version=gen_random_uuid(),updated_at=clock_timestamp(),
        prior_subject=NULL,org_id=NULL,member_role=NULL,sole=false,prior_cases=NULL,check_rows=NULL,assigned=NULL,
        prior_paths=NULL,reviewed_digest=NULL,access_deadline=NULL,expiry_ref=NULL,
        inventory_guard=NULL,inventory_proof=NULL,inventory_until=NULL,
        notice_guard=NULL,notice_proof=NULL,notice_until=NULL,
        intake_ref=NULL,evidence=NULL,snapshot=NULL,decisions=NULL,issue=NULL WHERE id=j;
      outcome:='closed';
    END IF;
  EXCEPTION
    WHEN lock_not_available OR deadlock_detected THEN failure:='busy';
    WHEN OTHERS THEN failure:=CASE WHEN r.status='notice' THEN 'verification' ELSE 'recheck' END;
  END;
  IF failure IS NOT NULL THEN
    UPDATE rf_erasure.requests SET status=CASE WHEN subject IS NULL THEN 'verifying' ELSE 'blocked' END,
      attempts=attempts+1,version=gen_random_uuid(),updated_at=clock_timestamp(),snapshot=NULL,decisions=NULL,
      inventory_guard=NULL,inventory_proof=NULL,inventory_until=NULL,
      notice_guard=NULL,notice_proof=NULL,notice_until=NULL,
      evidence=CASE WHEN subject IS NULL THEN evidence-'post' END,issue=failure WHERE id=j;
    RETURN 'blocked_'||failure;
  END IF;
  RETURN outcome;
END $$;

-- Commit verification separately BEFORE authorizing a completion message.
-- No messages are sent here. A second, different receipt proves delivery
-- only after manual review. Failure or expiry requires fresh verification.
CREATE FUNCTION rf_erasure.allow_notice(j uuid,t uuid,proof uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who oid:=rf_erasure.actor(true); r rf_erasure.requests:=rf_erasure.lock_job(j,t);
BEGIN
  IF r.status<>'notice' OR r.assigned IS NULL OR r.assigned=who OR r.issue IS NOT NULL
    OR r.notice_proof IS NOT NULL OR proof IS NULL OR proof=r.intake_ref OR proof=r.expiry_ref
    OR proof::text IN (r.evidence->>'scope',r.evidence->>'approval')
    OR r.evidence->'post' IS NULL OR r.evidence->'approval' IS NULL
    OR r.updated_at<=clock_timestamp()-interval '24 hours'
    OR NOT rf_erasure.eligible(r.assigned,false)
    OR EXISTS(SELECT FROM jsonb_each_text(r.evidence->'pre') WHERE value=proof::text)
    OR EXISTS(SELECT FROM jsonb_each_text(r.evidence->'post') WHERE value=proof::text)
    THEN RAISE EXCEPTION 'Separate notice review required'; END IF;
  LOCK TABLE storage.objects,auth.users,auth.sessions,auth.identities,auth.refresh_tokens,
    public.org_members,public.orgs,public.center_members,public.cases,public.case_documents,
    public.family_assessments,public.integration_webhook_events,rf_erasure.inventory IN SHARE MODE NOWAIT;
  PERFORM rf_erasure.verify_absence(r);
  UPDATE rf_erasure.requests SET notice_guard=who,notice_proof=proof,
    notice_until=least(clock_timestamp()+interval '15 minutes', r.updated_at+interval '24 hours'),
    version=gen_random_uuid() WHERE id=j RETURNING version INTO t;
  RETURN t;
END $$;

-- A scheduled caller is NOT supplied. Overdue work stays open.
CREATE FUNCTION rf_erasure.sweep() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, pg_temp AS $$
DECLARE n integer;
BEGIN
  PERFORM rf_erasure.actor(true);
  DELETE FROM rf_erasure.requests WHERE status='closed' AND updated_at<=clock_timestamp()-interval '7 days';
  GET DIAGNOSTICS n=ROW_COUNT;
  UPDATE rf_erasure.requests SET version=gen_random_uuid(),snapshot=NULL,decisions=NULL,
    inventory_guard=NULL,inventory_proof=NULL,inventory_until=NULL,
    notice_guard=NULL,notice_proof=NULL,notice_until=NULL,
    evidence=CASE WHEN subject IS NULL THEN evidence-'post' END,assigned=NULL,issue='stale',
    status=CASE WHEN subject IS NULL THEN 'verifying' ELSE 'blocked' END
    WHERE status IN ('reviewing','awaiting','notice','verifying') AND assigned IS NOT NULL
      AND (updated_at<=clock_timestamp()-interval '24 hours'
        OR (status IN ('reviewing','awaiting') AND inventory_until<=clock_timestamp())
        OR (status='notice' AND notice_until<=clock_timestamp()));
  INSERT INTO rf_erasure.monitor VALUES(true,clock_timestamp())
    ON CONFLICT(singleton) DO UPDATE SET swept_at=excluded.swept_at;
  RETURN n;
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA rf_erasure FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA rf_erasure FROM PUBLIC,anon,authenticated,service_role;
GRANT USAGE ON SCHEMA rf_erasure TO rf_erasure_reviewer,rf_erasure_verifier;
GRANT EXECUTE ON FUNCTION rf_erasure.health(),rf_erasure.queue(),rf_erasure.inspect(uuid,uuid),rf_erasure.hold(uuid,uuid,text)
 TO rf_erasure_reviewer,rf_erasure_verifier;
GRANT EXECUTE ON FUNCTION rf_erasure.record_cutoff(uuid,uuid,timestamptz,uuid),rf_erasure.claim(uuid,uuid),rf_erasure.submit(uuid,uuid,jsonb,jsonb),
 rf_erasure.reconfirm(uuid,uuid,uuid,boolean,uuid),
 rf_erasure.intake(uuid,uuid,boolean,timestamptz,uuid) TO rf_erasure_reviewer;
GRANT EXECUTE ON FUNCTION rf_erasure.allow_review(uuid,uuid,uuid),rf_erasure.allow_notice(uuid,uuid,uuid),rf_erasure.approve(uuid,uuid,uuid),rf_erasure.sweep() TO rf_erasure_verifier;
SET LOCAL search_path=pg_catalog,pg_temp;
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
COMMIT;
