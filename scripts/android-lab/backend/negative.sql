-- No committed test changes, no real provider requests.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
CREATE FUNCTION pg_temp.must_refuse(stmt text, expected text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE stmt;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE<>expected THEN RAISE; END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Expected failure % for %',expected,stmt;
END $$;
-- Invoker rights only. The quarantine removed even default helper grants.
GRANT EXECUTE ON FUNCTION pg_temp.must_refuse(text,text) TO anon,authenticated,service_role;
CREATE FUNCTION pg_temp.expect_drift(stmt text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE stmt;
    PERFORM rf_lab.assert_closed();
    RAISE EXCEPTION 'Undetected drift %',stmt;
  EXCEPTION WHEN SQLSTATE 'P9002' THEN NULL;
  END;
  PERFORM rf_lab.assert_closed();
END $$;

DO $$
DECLARE rel text; api_role text; operation text;
BEGIN
  ASSERT rf_lab.assert_closed();
  ASSERT public.email_dispatch_tick() IS FALSE;
  ASSERT public.push_dispatch_tick() IS FALSE;
  FOREACH rel IN ARRAY rf_lab.surfaces() LOOP
    -- Statement guards fire before defaults, FK checks or creation of rows.
    PERFORM pg_temp.must_refuse(format('INSERT INTO %s DEFAULT VALUES',rel::regclass),'P9001');
    PERFORM pg_temp.must_refuse(format('DELETE FROM %s',rel::regclass),'P9001');
    PERFORM pg_temp.must_refuse(format('TRUNCATE %s CASCADE',rel::regclass),'P9001');
  END LOOP;
  PERFORM pg_temp.must_refuse('INSERT INTO public.email_outbox(kind,data) VALUES
    (''daily_summary'',''{"to":"unreachable@example.test"}'')','P9001');
  PERFORM pg_temp.must_refuse('INSERT INTO public.notification_outbox(kind,title,body)
    VALUES(''new_lead'',''Fixture'',''Fictional notice'')','P9001');
  FOREACH operation IN ARRAY ARRAY['square','pandadoc','revenuecat'] LOOP
    PERFORM pg_temp.must_refuse(format('INSERT INTO public.integration_webhook_events(provider,external_event_id,payload)
       VALUES(%L,''fixture'',''{}'')',operation),'P9001');
  END LOOP;
  -- Visit mail is claimed by UPDATE, independently of email_outbox.
  PERFORM pg_temp.must_refuse('SELECT public.claim_visit_mail()','P9001');
  PERFORM pg_temp.must_refuse('SELECT public.email_outbox_claim(1)','P9001');
  PERFORM pg_temp.must_refuse('SELECT public.push_outbox_claim(1)','P9001');
  FOREACH api_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    EXECUTE format('SET LOCAL ROLE %I',api_role);
    FOREACH operation IN ARRAY ARRAY['email_dispatch_tick()','push_dispatch_tick()','claim_visit_mail()',
      'email_outbox_claim(1)','push_outbox_claim(1)','push_receipts_pending(1)','notify_daily_summaries()',
      'notify_bed_reminders()','notify_missed_first_calls()','notify_overdue_follow_ups()'] LOOP
      PERFORM pg_temp.must_refuse('SELECT public.'||operation,'42501');
    END LOOP;
    PERFORM pg_temp.must_refuse('SELECT count(*) FROM public.global_partners','42501');
    PERFORM pg_temp.must_refuse('INSERT INTO public.integration_webhook_events DEFAULT VALUES','42501');
    RESET ROLE;
  END LOOP;
  PERFORM pg_temp.expect_drift('CREATE SCHEMA cron');
  PERFORM pg_temp.expect_drift('CREATE SCHEMA vault');
  PERFORM pg_temp.expect_drift('CREATE SCHEMA net');
  PERFORM pg_temp.expect_drift('SET LOCAL app.push_dispatch_url = ''https://disabled.invalid''');
  PERFORM pg_temp.expect_drift('ALTER TABLE public.email_outbox DISABLE TRIGGER rf_lab_deny');
  PERFORM pg_temp.expect_drift('ALTER TABLE public.integration_webhook_events DISABLE TRIGGER rf_lab_deny');
  PERFORM pg_temp.expect_drift('GRANT EXECUTE ON FUNCTION public.claim_visit_mail() TO service_role');
  PERFORM pg_temp.expect_drift('GRANT SELECT ON TABLE public.notification_outbox TO authenticated');
  PERFORM pg_temp.expect_drift('UPDATE public.global_partners SET name=''Changed fixture''');
  ASSERT rf_lab.assert_closed();
END $$;
ROLLBACK;
SELECT rf_lab.assert_closed();
