-- Family permission is distinct from the client's signed release. No retroactive opt-in.
begin;
create schema if not exists rf_exchange;
revoke all on schema rf_exchange from public, anon, authenticated;
alter table public.family_assessments
  add column program_permission boolean not null default false,
  add column program_permission_text text,
  add column program_permission_org uuid,
  add column program_permission_practice text,
  add column program_withdrawn_at timestamptz,
  add column program_withdrawn_by uuid;

create or replace function public.family_assessment_consent_version() returns text
language sql immutable set search_path=pg_catalog as $$ select '2026-12-27' $$;

create or replace function public.family_assessment_consent_text(p_practice text)
returns text language sql immutable set search_path=pg_catalog as $$
  select concat_ws(chr(10)||chr(10),
    'I authorize '||p_practice||' to use my answers and any uploaded insurance cards to evaluate care options for my loved one. This includes identifying, insurance, medical, mental health and substance use information.',
    'Signing sends my assessment to '||p_practice||'. Sharing with treatment programs is a separate, optional choice. I can decline it and still submit this form.',
    'This permission for the practice lasts one year. I may withdraw permission in writing to '||p_practice||'. Withdrawal does not undo prior disclosures. I can decline to sign and contact the practice about other ways to get help.',
    'My answers are true to the best of my knowledge. Typing my name is my electronic signature. I can keep a copy.')
$$;

create or replace function public.public_family_assessment_submit_v2(
  p_token text,p_answers jsonb,p_agreed boolean,p_name text,p_consent_version text,
  p_client text,p_revision integer,p_program_permission boolean,p_program_text text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  a uuid:=public.family_assessment_for_token(p_token);
  practice text;
  words text;
  result jsonb;
begin
  select practice_name into practice from public.family_assessment_practice(a);
  words:='I authorize '||practice||' to share the information I submitted about '||btrim(p_answers->>'fullName')||
  ' with treatment programs selected by '||practice||' only to evaluate clinical appropriateness and verify insurance benefits. Insurance verification includes the individual’s full legal name and date of birth along with written insurance details. Clinical evaluation may include identifying information, substance use, mental health, medical and family history, and written responses. Card images are excluded. This permission lasts 90 days. I can withdraw it at any time by writing to '||practice||'. Withdrawal cannot undo prior disclosures. Recipients may redisclose information where permitted by law. I may decline without affecting this submission or requesting help. This permission does not replace the client’s own authorization when required.';
  if p_program_permission is true and (nullif(btrim(p_answers->>'fullName'),'') is null or words is distinct from p_program_text) then
    raise exception 'The sharing terms changed. Refresh and review them before signing.' using errcode='22023';
  end if;
  result:=public.public_family_assessment_submit(p_token,p_answers,p_agreed,p_name,p_consent_version,p_client,p_revision);
  update public.family_assessments f set program_permission=p_program_permission is true,program_permission_text=words,
    program_permission_org=c.org_id,program_permission_practice=practice
    from public.cases c where f.id=a and c.id=f.case_id;
  if not found then raise exception 'Assessment not found'; end if;
  return result;
end $$;
revoke all on function public.public_family_assessment_submit_v2(text,jsonb,boolean,text,text,text,integer,boolean,text) from public;
grant execute on function public.public_family_assessment_submit_v2(text,jsonb,boolean,text,text,text,integer,boolean,text) to authenticated,anon;

create table rf_exchange.deliveries(
  id uuid primary key default gen_random_uuid(),
  assessment uuid not null references public.family_assessments(id) on delete cascade,
  release_id uuid not null references public.case_releases(id) on delete cascade,
  release_updated timestamptz not null,
  org uuid not null, listing uuid not null, program text not null, practice text not null,
  purpose text not null check (purpose in ('insurance','clinical','both')),
  granted_by uuid not null, granted_at timestamptz not null default now(), ends timestamptz not null,
  stopped timestamptz, stopped_by uuid
);
create index delivery_assessment on rf_exchange.deliveries(assessment);
create index delivery_listing on rf_exchange.deliveries(listing,ends);
-- Closing or moving a case ends existing grants even if the case is later reopened.
create function rf_exchange.retire_deliveries() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  update rf_exchange.deliveries d set stopped=now(), stopped_by=auth.uid()
    from public.family_assessments a
    where a.case_id=old.id and d.assessment=a.id and d.stopped is null;
  return new;
end $$;
revoke all on function rf_exchange.retire_deliveries() from public,anon,authenticated;
create trigger rf_retire_deliveries after update on public.cases for each row
  when (new.org_id is distinct from old.org_id or new.status in ('closed','lost') or new.is_sample)
  execute function rf_exchange.retire_deliveries();

create table rf_exchange.views(
  delivery uuid references rf_exchange.deliveries(id) on delete cascade,
  viewer uuid not null, opened timestamptz not null default now()
);
create index delivery_access on rf_exchange.views(delivery);
alter table rf_exchange.deliveries enable row level security;
alter table rf_exchange.views enable row level security;

-- Incomplete identifiers must never produce an insurance packet. Clinical review remains independent.
create function rf_exchange.insurance_identity_ready(answers jsonb) returns boolean
language plpgsql stable set search_path='' as $$
begin
  if jsonb_typeof(answers->'fullName') is distinct from 'string' or (answers->>'fullName') !~ '[^[:space:]]'
    or jsonb_typeof(answers->'dateOfBirth') is distinct from 'string'
    or (answers->>'dateOfBirth') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then return false; end if;
  return (answers->>'dateOfBirth')::date <= current_date;
exception when invalid_datetime_format or datetime_field_overflow then return false;
end $$;
revoke all on function rf_exchange.insurance_identity_ready(jsonb) from public,anon,authenticated;

-- A class release is recorded explicitly in Releases, never inferred from free text.
-- Recheck the exact release, program and case on every portal read.
create view rf_exchange.eligible as
  select a.id assessment,c.org_id org,g.id listing,coalesce(nullif(btrim(g.organization),''),g.name) program,
         r.id release_id,r.updated_at release_updated,r.purpose,r.recipient_kind='other' as class_release,
         rf_exchange.insurance_identity_ready(a.answers) insurance_ready,
         r.expires_on,least(a.consent_at+interval '90 days',(r.expires_on+1)::timestamptz) consent_end
    from public.family_assessments a join public.cases c on c.id=a.case_id
    join public.case_releases r on r.case_id=c.id and r.org_id=c.org_id
    join public.global_partners g on g.id=r.recipient_listing_id or
      (r.recipient_kind='other' and r.recipient_listing_id is null and r.recipient_name='Treatment programs selected by this practice'
       and exists(select 1 from public.partners p where p.org_id=c.org_id and p.global_partner_id=g.id and not p.is_sample))
    where not c.is_sample and c.status not in ('lost','closed') and a.status='submitted'
      and a.program_permission_org=c.org_id and a.program_permission_practice=(select practice_name from public.family_assessment_practice(a.id))
      and a.program_permission and a.program_withdrawn_at is null and a.consent_at+interval '90 days'>now()
      and r.client_signed and r.share_assessment and r.revoked_at is null and r.signed_on<=current_date
      and (r.expires_on is null or r.expires_on>=current_date) and g.status='active'
      and g.owner_org_id is distinct from c.org_id and exists(select 1 from public.center_staff_recipients(g.id,'clients'));
create view rf_exchange.active as
 select d.* from rf_exchange.deliveries d join rf_exchange.eligible e
   on (d.assessment,d.org,d.listing,d.release_id,d.release_updated,d.program)=
      (e.assessment,e.org,e.listing,e.release_id,e.release_updated,e.program)
 where d.stopped is null and d.ends>now() and (d.purpose='clinical' or e.insurance_ready);
revoke all on all tables in schema rf_exchange from public,anon,authenticated;

-- Drop stale conditional fields and any nested data that the review screen cannot show.
create function rf_exchange.visible_answer(k text,v jsonb,answers jsonb) returns jsonb
language plpgsql immutable set search_path='' as $$
declare parent text; allowed text[]; filtered jsonb;
begin
  parent:=case k
    when 'naloxoneReversals' then 'overdoseHistory' when 'overdoseDetails' then 'overdoseHistory'
    when 'healthIssuesList' then 'healthIssues' when 'prescribedMedicationsList' then 'prescribedMedications'
    when 'traumaDetails' then 'traumaHistory' when 'psychiatricDetails' then 'psychiatricHistory'
    when 'treatmentHistory' then 'priorTreatment' when 'legalIssuesDetails' then 'legalIssues'
    when 'childrenImpacted' then 'childrenPresent' end;
  if parent is not null and (answers->>parent) is distinct from 'yes' then return null; end if;
  if k='enablingDetails' and coalesce(answers->>'familyEnabling','') not in ('yes','some') then return null; end if;
  if k='dsmBehaviors' then
    if jsonb_typeof(v)<>'object' then return null; end if;
    select jsonb_object_agg(key,value) into filtered from jsonb_each(v)
      where value='true'::jsonb and key in ('larger_amounts','desire_cut_down','time_spent','cravings',
        'failure_obligations','continued_despite_problems','activities_given_up','hazardous_use',
        'continued_despite_knowledge','tolerance','withdrawal');
    return filtered;
  end if;
  if k in ('physicalWithdrawalSymptoms','psychologicalWithdrawalSymptoms','currentMentalHealthSymptoms','relapseTriggers') then
    if jsonb_typeof(v)<>'array' then return null; end if;
    select jsonb_agg(value order by ordinality) into filtered from jsonb_array_elements(v) with ordinality
      where jsonb_typeof(value)='string';
    return filtered;
  end if;
  allowed:=case
    when k='substancesUsed' then array['substance','ageFirstUsed','routeOfAdministration','frequency','lastUsed','currentlyUsing']
    when k='treatmentHistory' then array['programName','programType','ageAtTreatment','dateAttended','successfulCompletion','aftercareFollowed']
    when k in ('familyAddictionHistory','familyMentalHealthHistory') then array['relationship','condition','details'] end;
  if allowed is not null then
    if jsonb_typeof(v)<>'array' then return null; end if;
    select jsonb_agg(item order by ordinality) into filtered from (
      select ordinality,(select jsonb_object_agg(key,value) from jsonb_each(case when jsonb_typeof(entry)='object' then entry else '{}' end)
        where key=any(allowed) and jsonb_typeof(value) in ('string','number','boolean')) item
      from jsonb_array_elements(v) with ordinality as rows_in(entry,ordinality)
    ) items where item is not null;
    return filtered;
  end if;
  if jsonb_typeof(v) in ('string','number','boolean') then return v; end if;
  return null;
end $$;
revoke all on function rf_exchange.visible_answer(text,jsonb,jsonb) from public,anon,authenticated;

create function rf_exchange.project_answers(p_assessment uuid,p_purpose text) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_strip_nulls(jsonb_object_agg(k,rf_exchange.visible_answer(k,v,a.answers))) from public.family_assessments a, lateral jsonb_each(a.answers) as kv(k,v)
    where a.id=p_assessment and (k in ('fullName','age','dateOfBirth')
       or (p_purpose in ('insurance','both') and k in ('insuranceProvider','insurancePolicyNumber','insuranceGroupNumber','insurancePhone','stateMedicaid'))
       or (p_purpose in ('clinical','both') and k in ('gender', 'maritalStatus', 'employmentStatus', 'occupation', 'educationLevel', 'livingSituation', 'veteranStatus', 'primarySubstances', 'substancesUsed', 'polysubstanceUse', 'ivDrugUse', 'overdoseHistory', 'naloxoneReversals', 'overdoseDetails', 'ageFirstUsed', 'durationOfUse', 'longestSobrietyPeriod', 'typicalDailyUse', 'dsmBehaviors', 'physicalWithdrawalSymptoms', 'psychologicalWithdrawalSymptoms', 'withdrawalDescription', 'seizureHistory', 'deliriumTremensHistory', 'hospitalizedDetox', 'healthIssues', 'healthIssuesList', 'chronicPain', 'recentERVisits', 'prescribedMedications', 'prescribedMedicationsList', 'mentalHealthSigns', 'currentMentalHealthSymptoms', 'suicideIdeation', 'suicideAttemptsHistory', 'selfHarmHistory', 'homicidalIdeation', 'traumaHistory', 'traumaDetails', 'psychiatricHistory', 'psychiatricDetails', 'stageOfChange', 'acknowledgesProblem', 'willingnessToChange', 'whatWorkedBefore', 'whatDidntWork', 'resistanceFactors', 'relapseTriggers', 'highRiskSituations', 'priorTreatment', 'treatmentHistory', 'twelveStepInvolvement', 'stableLiving', 'peopleUsingInHome', 'supportNetwork', 'legalIssues', 'probationParole', 'legalIssuesDetails', 'duiHistory', 'familyUnityLevel', 'familyEnabling', 'enablingDetails', 'whoHoldsLeverage', 'childrenPresent', 'childrenImpacted', 'familyTraumaHistory', 'familyAddictionHistory', 'generationalAddictionPattern', 'familyOverdoseDeaths', 'familyMentalHealthHistory', 'familySuicideHistory', 'violenceHistory', 'stolenFromFamily', 'financialImpact', 'familyReadyIntervention', 'whatMotivatesIndividual', 'treatmentPreferences', 'urgencyLevel', 'immediateSafetyConcerns', 'additionalInformation')));
$$;
revoke all on function rf_exchange.project_answers(uuid,text) from public,anon,authenticated;

create function public.assessment_delivery(p_assessment uuid,p_action text,p_target uuid default null,
  p_release uuid default null,p_purpose text default null,p_verified boolean default false,
  p_revision timestamptz default null,p_program text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid(); workspace uuid:=public.current_org_id(); a public.family_assessments;
  e rf_exchange.eligible; practice text; event text;
begin
  if actor is null or workspace is null then raise exception 'Sign in required'; end if;
  select x.* into strict a from public.family_assessments x join public.cases c on c.id=x.case_id
    where x.id=p_assessment and c.org_id=workspace and x.status='submitted' and not c.is_sample for update of x for share of c;
  if p_action='withdraw' and a.program_permission and a.program_withdrawn_at is null then
    update public.family_assessments set program_withdrawn_at=now(),program_withdrawn_by=actor where id=a.id;
    update rf_exchange.deliveries set stopped=now(),stopped_by=actor where assessment=a.id and stopped is null;
    event:='Program sharing permission withdrawn';
  elsif p_action='stop' then
    update rf_exchange.deliveries set stopped=now(),stopped_by=actor
      where assessment=a.id and id=p_target and org=workspace and stopped is null returning 'Program access ended for '||program into strict event;
  elsif p_action in ('preview','send') and p_purpose in ('clinical','insurance','both') then
    select * into strict e from rf_exchange.eligible where assessment=a.id and org=workspace
      and release_id=p_release and listing=p_target and release_updated=p_revision and program=p_program;
    if p_purpose in ('insurance','both') and not e.insurance_ready then
      raise exception 'Insurance verification requires the individual’s full legal name and valid date of birth.' using errcode='22023';
    end if;
    if p_action='preview' then return jsonb_build_object('answers',rf_exchange.project_answers(a.id,p_purpose)); end if;
    if p_verified is not true then raise exception 'Verify the authorization first'; end if;
    if exists(select from rf_exchange.active d where d.assessment=a.id and d.listing=p_target and d.purpose=p_purpose)
      then raise exception 'Already shared'; end if;
    select practice_name into strict practice from public.family_assessment_practice(a.id);
    insert into rf_exchange.deliveries(assessment,release_id,release_updated,org,listing,program,practice,purpose,granted_by,ends)
      values(a.id,e.release_id,e.release_updated,workspace,e.listing,e.program,practice,p_purpose,actor,least(e.consent_end,now()+interval '7 days'));
    event:='Assessment shared with '||e.program||' ('||p_purpose||')';
  elsif p_action is distinct from 'list' then raise exception 'Review sharing permission and release'; end if;
  if event is not null then
    insert into public.case_events(owner_id,org_id,case_id,kind,body,occurred_at) values(actor,workspace,a.case_id,'system',event,now());
  end if;
  return jsonb_build_object(
    'permission',(select case when not program_permission then 'absent' when program_withdrawn_at is not null then 'withdrawn'
      when consent_at+interval '90 days'>now() then 'approved' else 'expired' end from public.family_assessments where id=a.id),
    'programs',coalesce((select jsonb_agg(to_jsonb(x) order by x.program) from rf_exchange.eligible x where x.assessment=a.id and x.org=workspace),'[]'),
    'history',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'program',d.program,'purpose',d.purpose,'sent',d.granted_at,
      'ends',d.ends,'active',exists(select from rf_exchange.active v where v.id=d.id),
      'opens',(select count(*) from rf_exchange.views v where v.delivery=d.id)) order by d.granted_at desc)
      from rf_exchange.deliveries d where d.assessment=a.id and d.org=workspace),'[]'));
end $$;
revoke all on function public.assessment_delivery(uuid,text,uuid,uuid,text,boolean,timestamptz,text) from public,anon;
grant execute on function public.assessment_delivery(uuid,text,uuid,uuid,text,boolean,timestamptz,text) to authenticated;

create function public.program_assessments(p_delivery uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  dest uuid:=public.discharge_caller_listing(); d rf_exchange.active; result jsonb;
begin
  if p_delivery is null then
    return coalesce((select jsonb_agg(jsonb_build_object('id',id,'practice',practice,'purpose',purpose,'sent',granted_at,'ends',ends)
     order by granted_at desc) from rf_exchange.active where listing=dest),'[]');
  end if;
  select * into strict d from rf_exchange.active where listing=dest and id=p_delivery;
  result:=rf_exchange.project_answers(d.assessment,d.purpose);
  insert into rf_exchange.views(delivery,viewer) values(d.id,auth.uid());
  return jsonb_build_object('answers',coalesce(result,'{}'),'ends',d.ends,'purpose',d.purpose,'practice',d.practice,
    'submitted',(select submitted_at from public.family_assessments where id=d.assessment));
end $$;
revoke all on function public.program_assessments(uuid) from public,anon;
grant execute on function public.program_assessments(uuid) to authenticated;
commit;
