-- Read-only deployment prerequisites. Run on the isolated candidate before
-- testing. The migration ledger alone does not establish schema parity.
do $$
begin
  if not exists(select from information_schema.columns where table_schema='public'
    and table_name='cases' and column_name='lead_captured_at')
    or to_regprocedure('public.global_partner_synced_fields()') is null
    or to_regprocedure('public.directory_website_domain(text)') is null
    or to_regclass('public.intake_rate_limits') is null
    or to_regclass('public.notification_outbox') is null
    or to_regclass('public.discharge_handoffs') is null then
    raise exception 'Incomplete schema. Rebuild staging from the ordered repository migrations.';
  end if;
  if not (has_table_privilege('authenticated','public.cases','select')
    and has_table_privilege('authenticated','public.family_assessments','select')
    and has_function_privilege('authenticated','public.unread_assessments()','execute')
    and has_function_privilege('authenticated','public.open_assessment_notice(uuid)','execute')
    and has_function_privilege('authenticated','public.assessment_care_stage(uuid)','execute')
    and has_function_privilege('authenticated','public.program_inbox(uuid)','execute')
    and has_function_privilege('service_role','public.rf_provider_mailbox(uuid,text,text,text)','execute'))
    or has_function_privilege('anon','public.unread_assessments()','execute')
    or has_function_privilege('authenticated','public.rf_provider_mailbox(uuid,text,text,text)','execute')
    or has_table_privilege('authenticated','rf_exchange.assessment_reads','select')
    or not exists(select from pg_trigger where tgrelid='public.family_assessments'::regclass
      and tgname='assessment_ready' and tgenabled in ('O','A')) then
    raise exception 'Assessment delivery or access check failed.';
  end if;
end $$;
select 'ReferralFit prerequisites passed' as result;
