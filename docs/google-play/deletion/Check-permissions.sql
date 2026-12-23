-- ReferralFit. Read-only catalog check. No account data or application function calls.
WITH wanted(fn) AS (VALUES ('prepare_account_deletion()'),
 ('delete_own_account()'), ('account_deletion_check(uuid)'), ('case_team_posts_guard()'))
SELECT w.fn,
 CASE WHEN p.oid IS NULL THEN 'MISSING' WHEN p.prosecdef THEN 'definer' ELSE 'invoker' END AS mode,
 has_function_privilege('anon',p.oid,'EXECUTE') AS anon,
 has_function_privilege('authenticated',p.oid,'EXECUTE') AS signed_in,
 has_function_privilege('service_role',p.oid,'EXECUTE') AS service,
 EXISTS (SELECT FROM pg_catalog.aclexplode(p.proacl) a
         WHERE a.grantee='service_role'::regrole AND a.privilege_type='EXECUTE') AS direct_service,
 EXISTS (SELECT FROM pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
         WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_exec
FROM wanted w LEFT JOIN pg_catalog.pg_proc p ON p.oid=pg_catalog.to_regprocedure('public.'||w.fn)
ORDER BY w.fn;
