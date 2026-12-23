-- ReferralFit 1.9.0 (2). SELECT only. Metadata only. Does not run app functions.
-- Use in the correct project's SQL Editor as an authorized administrator.
-- Outputs generic status labels only. No user, file, ticket, auth or secret values.
WITH expected(label,signature) AS (
  VALUES ('Request intake','public.request_account_erasure(uuid,uuid,boolean)'),
         ('Request status','public.account_erasure_status(uuid)'),
         ('Old preflight stopped','public.prepare_account_deletion()'),
         ('Old deletion stopped','public.delete_own_account()')
), checks AS (
 SELECT e.label, CASE
   WHEN p.oid IS NULL THEN 'MISSING'
   WHEN e.label LIKE 'Old %' THEN CASE WHEN position('55000' in p.prosrc)>0
     AND position('request deletion at referralfit.com/support' in p.prosrc)>0
     AND position('DELETE FROM' in upper(p.prosrc))=0 THEN 'GUARD MARKERS FOUND' ELSE 'CHECK OLD PATH' END
   WHEN NOT p.prosecdef OR NOT has_function_privilege('authenticated',p.oid,'EXECUTE')
     OR has_function_privilege('anon',p.oid,'EXECUTE')
     OR has_function_privilege('service_role',p.oid,'EXECUTE') THEN 'CHECK PERMISSIONS'
   ELSE 'PRESENT WITH EXPECTED CALLERS' END AS result
 FROM expected e LEFT JOIN pg_catalog.pg_proc p ON p.oid=to_regprocedure(e.signature)
 UNION ALL
 SELECT 'Private operator boundary', CASE
    WHEN to_regnamespace('rf_erasure') IS NULL THEN 'MISSING'
    WHEN EXISTS (SELECT FROM pg_catalog.pg_roles r WHERE rolname IN ('anon','authenticated','service_role')
      AND has_schema_privilege(r.oid,to_regnamespace('rf_erasure'),'USAGE')) THEN 'CHECK PERMISSIONS'
    WHEN EXISTS (SELECT FROM pg_catalog.pg_proc f WHERE f.pronamespace=to_regnamespace('rf_erasure')
      AND EXISTS(SELECT FROM pg_catalog.pg_roles r WHERE rolname IN ('anon','authenticated','service_role')
          AND has_function_privilege(r.oid,f.oid,'EXECUTE'))) THEN 'CHECK PERMISSIONS'
    ELSE 'NO APP ROLE ACCESS FOUND' END
 UNION ALL
 SELECT 'Review and delivery safeguards', CASE WHEN
   to_regprocedure('rf_erasure.allow_review(uuid,uuid,uuid)') IS NOT NULL
   AND to_regprocedure('rf_erasure.allow_notice(uuid,uuid,uuid)') IS NOT NULL
   AND to_regprocedure('rf_erasure.record_cutoff(uuid,uuid,timestamptz,uuid)') IS NOT NULL
   AND to_regprocedure('rf_erasure.health()') IS NOT NULL
   AND to_regprocedure('rf_erasure.approve(uuid,uuid,uuid)') IS NOT NULL
   AND to_regprocedure('rf_erasure.sweep()') IS NOT NULL
   THEN 'PRESENT' ELSE 'MISSING OR INCOMPLETE' END
 UNION ALL
 SELECT 'Hosted Auth and file metadata shape', CASE WHEN
   EXISTS(SELECT FROM (VALUES ('auth.users','banned_until'),('auth.users','deleted_at'),
     ('auth.sessions','not_after'),('auth.sessions','user_id'),('auth.refresh_tokens','revoked'),
     ('auth.refresh_tokens','user_id'),('auth.identities','user_id'),('storage.objects','owner'),
     ('storage.objects','owner_id'),('storage.objects','bucket_id'),('storage.objects','name')) v(rel,col)
     WHERE NOT EXISTS (SELECT FROM pg_catalog.pg_attribute a WHERE a.attrelid=to_regclass(v.rel)
       AND a.attname=v.col AND a.attnum>0 AND NOT a.attisdropped)) THEN 'SCHEMA REVIEW NEEDED'
       ELSE 'EXPECTED COLUMN NAMES FOUND' END
)
SELECT label AS check_name,result FROM checks ORDER BY label;
