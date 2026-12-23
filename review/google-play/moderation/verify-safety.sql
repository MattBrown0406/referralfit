-- Read-only metadata. No user records or function calls to application routines.
WITH expected(signature) AS (VALUES
  ('public.content_safety_flags(text,uuid[],uuid)'),
  ('public.content_safety_action(uuid,text,uuid,uuid,text,text,text)'))
SELECT e.signature,CASE WHEN p.oid IS NULL THEN 'MISSING'
  WHEN p.prosecdef AND has_function_privilege('authenticated',p.oid,'EXECUTE')
    AND NOT has_function_privilege('anon',p.oid,'EXECUTE')
    AND NOT has_function_privilege('service_role',p.oid,'EXECUTE')
    AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
  THEN 'OK' ELSE 'REVIEW' END AS result
FROM expected e LEFT JOIN pg_catalog.pg_proc p ON p.oid=to_regprocedure(e.signature)
UNION ALL SELECT 'reviewer boundary',CASE
  WHEN to_regnamespace('rf_safety') IS NULL OR to_regrole('rf_content_reviewer') IS NULL THEN 'MISSING'
  WHEN NOT EXISTS (SELECT FROM pg_roles r WHERE r.rolname IN ('anon','authenticated','service_role')
    AND (has_schema_privilege(r.oid,to_regnamespace('rf_safety'),'USAGE') OR pg_has_role(r.oid,to_regrole('rf_content_reviewer'),'MEMBER')))
  AND (SELECT NOT rolcanlogin AND NOT rolbypassrls AND NOT rolsuper FROM pg_roles WHERE rolname='rf_content_reviewer')
  THEN 'OK' ELSE 'REVIEW' END
UNION ALL SELECT 'team redaction and alert guards',CASE WHEN
  (SELECT count(*) FROM pg_proc WHERE oid IN (to_regprocedure('public.list_case_team_posts(uuid)'),
    to_regprocedure('public.case_team_notify(uuid,uuid,uuid,boolean,text)')) AND prosrc LIKE '%rf_safety.blocks%')=2
  THEN 'OK' ELSE 'REVIEW' END;
