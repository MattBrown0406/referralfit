-- Refuses while any request is open. Never discard a person's request.
BEGIN;
SET LOCAL lock_timeout='3s';
LOCK TABLE rf_requests.erasure IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS(SELECT FROM rf_requests.erasure) THEN RAISE EXCEPTION 'Preserve deletion requests'; END IF;
END $$;
DROP FUNCTION public.request_account_erasure(uuid,uuid,boolean),public.account_erasure_status(uuid),rf_requests.viewer(uuid);
DROP TABLE rf_requests.erasure;
DROP SCHEMA rf_requests;
COMMIT;
