-- Disposable, account-free fixture only. Never a Supabase migration.
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'rf_lab_fixture'
    OR current_setting('listen_addresses') <> ''
    OR current_setting('unix_socket_directories') !~ '^/tmp/rf-isolated-[a-z0-9_]+$'
    OR current_setting('rf_lab.purpose',true) IS DISTINCT FROM 'empty-fixture-only'
    OR inet_server_addr() IS NOT NULL
    OR EXISTS (SELECT FROM auth.users)
    OR EXISTS (SELECT FROM pg_extension WHERE extname NOT IN ('plpgsql','pgcrypto','pg_trgm'))
    OR EXISTS (SELECT FROM pg_namespace WHERE nspname IN ('cron','net','vault'))
  THEN RAISE EXCEPTION 'Expected private disposable fixture'; END IF;
END $$;

-- No frontend, Auth or service clients in this rehearsal. Do not grant a
-- worker privileges to claim work even when there are no pending rows.
REVOKE ALL ON ALL TABLES IN SCHEMA public,auth,storage FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public,auth,storage FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public,auth,storage FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SCHEMA public,auth,storage FROM PUBLIC,anon,authenticated,service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon,authenticated,service_role;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE SCHEMA rf_lab;
REVOKE ALL ON SCHEMA rf_lab FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION rf_lab.surfaces() RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['auth.users','auth.sessions','auth.identities','auth.refresh_tokens','storage.objects',
    'public.email_outbox','public.notification_outbox','public.push_tokens','public.visit_access',
    'public.integration_webhook_events','public.case_integrations','public.practice_square_cash',
    'public.org_revenuecat_grants','public.program_email_suppressions']
$$;

CREATE FUNCTION rf_lab.refuse_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'External operations disabled in lab' USING ERRCODE='P9001';
END $$;

DO $$
DECLARE rel text;
BEGIN
  FOREACH rel IN ARRAY rf_lab.surfaces() LOOP
    EXECUTE format('CREATE TRIGGER rf_lab_deny BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON %s
      FOR EACH STATEMENT EXECUTE FUNCTION rf_lab.refuse_write()',rel::regclass);
    EXECUTE format('ALTER TABLE %s ENABLE ALWAYS TRIGGER rf_lab_deny',rel::regclass);
  END LOOP;
END $$;

-- No account, login or contact. One invented listing for fixture identity.
INSERT INTO public.global_partners(id,name,status) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000001','Fictional isolated listing','active');

-- This is only a DB health check. It cannot attest TLS, identity, egress,
-- external systems, application configuration or the real contents of backups.
CREATE FUNCTION rf_lab.assert_closed() RETURNS boolean LANGUAGE plpgsql
SET search_path=pg_catalog,pg_temp AS $$
DECLARE rel text; dirty boolean;
BEGIN
  IF current_database()<>'rf_lab_fixture' OR current_setting('listen_addresses')<>''
     OR current_setting('unix_socket_directories') !~ '^/tmp/rf-isolated-[a-z0-9_]+$'
     OR current_setting('rf_lab.purpose',true) IS DISTINCT FROM 'empty-fixture-only'
     OR current_setting('shared_preload_libraries')<>'' OR current_setting('session_preload_libraries')<>''
     OR current_setting('local_preload_libraries')<>'' OR inet_server_addr() IS NOT NULL
     OR current_setting('max_worker_processes')<>'0' OR current_setting('max_logical_replication_workers')<>'0'
     OR current_setting('session_replication_role')<>'origin'
     OR EXISTS (SELECT FROM pg_extension WHERE extname NOT IN ('plpgsql','pgcrypto','pg_trgm'))
     OR EXISTS (SELECT FROM pg_namespace WHERE nspname IN ('cron','net','vault'))
     OR EXISTS (SELECT FROM pg_foreign_server) OR EXISTS (SELECT FROM pg_subscription)
     OR EXISTS (SELECT FROM pg_replication_slots)
     OR EXISTS (SELECT FROM pg_roles WHERE rolcanlogin AND rolname<>session_user)
     OR EXISTS (SELECT FROM pg_db_role_setting)
     OR EXISTS (SELECT FROM pg_settings WHERE name LIKE 'app.%' AND setting<>'')
     OR coalesce(current_setting('app.push_dispatch_url',true),'')<>''
     OR coalesce(current_setting('app.push_dispatch_secret',true),'')<>''
     OR coalesce(current_setting('app.email_dispatch_url',true),'')<>''
     OR coalesce(current_setting('app.email_dispatch_secret',true),'')<>''
     OR EXISTS (SELECT FROM pg_roles r CROSS JOIN pg_namespace n
          WHERE r.rolname IN ('anon','authenticated','service_role')
            AND n.nspname IN ('public','auth','storage','rf_lab')
            AND (has_schema_privilege(r.oid,n.oid,'USAGE') OR has_schema_privilege(r.oid,n.oid,'CREATE')))
     OR EXISTS (SELECT FROM pg_roles r CROSS JOIN pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE r.rolname IN ('anon','authenticated','service_role')
            AND n.nspname IN ('auth','storage','public','rf_lab') AND has_function_privilege(r.oid,p.oid,'EXECUTE'))
     OR EXISTS (SELECT FROM pg_roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE r.rolname IN ('anon','authenticated','service_role') AND c.relkind IN ('r','v','m','p')
            AND n.nspname IN ('auth','storage','public','rf_lab')
            AND has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
     OR (SELECT count(*) FROM public.global_partners)<>1
     OR NOT EXISTS(SELECT FROM public.global_partners
          WHERE id='aaaaaaaa-0000-4000-8000-000000000001' AND name='Fictional isolated listing')
  THEN RAISE EXCEPTION 'Lab database drift' USING ERRCODE='P9002'; END IF;
  FOREACH rel IN ARRAY rf_lab.surfaces() LOOP
    IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=rel::regclass AND tgname='rf_lab_deny'
      AND tgenabled='A' AND tgtype=62 AND tgfoid='rf_lab.refuse_write()'::regprocedure)
    THEN RAISE EXCEPTION 'Missing lab guard' USING ERRCODE='P9002'; END IF;
    EXECUTE format('SELECT EXISTS(SELECT FROM %s)',rel::regclass) INTO dirty;
    IF dirty THEN RAISE EXCEPTION 'Lab table not empty' USING ERRCODE='P9002'; END IF;
  END LOOP;
  RETURN true;
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA rf_lab FROM PUBLIC,anon,authenticated,service_role;
SELECT rf_lab.assert_closed();
COMMIT;
