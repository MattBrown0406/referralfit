begin;
CREATE OR REPLACE FUNCTION public.family_assessment_urgent(p_answers jsonb)
RETURNS text[]
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT array_remove(ARRAY[
    CASE WHEN regexp_replace(coalesce(p_answers ->> 'suicideIdeation', ''), '^[[:space:]]+|[[:space:]]+$', '', 'g') = 'yes' THEN 'suicidal_thoughts' END,
    CASE WHEN regexp_replace(coalesce(p_answers ->> 'homicidalIdeation', ''), '^[[:space:]]+|[[:space:]]+$', '', 'g') = 'yes' THEN 'homicidal_thoughts' END,
    CASE WHEN regexp_replace(coalesce(p_answers ->> 'urgencyLevel', ''), '^[[:space:]]+|[[:space:]]+$', '', 'g') = 'crisis' THEN 'crisis' END,
    CASE WHEN p_answers->>'limitFear' IN ('once','repeated') OR c.concern <> ''
              AND c.concern !~ '^(none|no|nope|n/?a|na|not applicable|nothing|no concerns?|no safety concerns?|no immediate( safety)? concerns?|no concerns? (at this time|right now|currently)|none (at this time|currently|right now|so far|known|that i know of|that im aware of)|not (at this time|right now|currently|that i know of|that im aware of)|nothing (at this time|right now|that i know of|that im aware of)|-+)$'
         THEN 'safety_concern' END
  ], NULL)
    FROM (SELECT btrim(regexp_replace(regexp_replace(regexp_replace(lower(
                   CASE WHEN jsonb_typeof(p_answers -> 'immediateSafetyConcerns') = 'string' THEN p_answers ->> 'immediateSafetyConcerns' ELSE '' END),
                   '[[:space:]]+', ' ', 'g'), '[^a-z0-9/ -]+', '', 'g'), ' +', ' ', 'g')) AS concern) c
$$;

-- Preserve the existing authorization, preview, purpose and redaction path. Never extend insurance data.
alter function rf_exchange.project_answers(uuid,text) rename to project_before_support;
create function rf_exchange.project_answers(p_assessment uuid,p_purpose text) returns jsonb
language sql stable set search_path='' as $$
 select rf_exchange.project_before_support(p_assessment,p_purpose) ||
 case when p_purpose in ('clinical','both') then coalesce((
   select jsonb_object_agg(j.key,j.value) from public.family_assessments a,
   lateral jsonb_each(a.answers) j where a.id=p_assessment and a.status='submitted'
   and j.key in ('limitTrust','limitKept','limitSplit','rescueMoney','rescueFeelings','rescueCover','rescueSecrets','rescueConflict','rescueControl','rescueSelf','limitFear')
   and jsonb_typeof(j.value)='string' and j.value#>>'{}' in ('never','once','repeated','na','unsure','skip')), '{}')
 else '{}'::jsonb end
$$;
revoke all on function rf_exchange.project_answers(uuid,text) from public,anon,authenticated;

create table rf_exchange.preparation(
 case_id uuid primary key references public.cases(id) on delete cascade,
 practice uuid not null, checks jsonb not null default '{}', version integer not null default 0,
 started timestamptz default now(), next_contact date, observed timestamptz default now());
create table rf_exchange.pathway(
 id uuid primary key default gen_random_uuid(), case_id uuid references rf_exchange.preparation(case_id) on delete cascade,
 event text not null, at timestamptz not null default clock_timestamp(), tasks jsonb not null default '{}',
 preparation jsonb not null, actor uuid references auth.users on delete set null);
create index pathway_recent on rf_exchange.pathway(case_id,at desc);
create table rf_exchange.program_log(
 id uuid primary key default gen_random_uuid(),practice uuid not null,
 partner uuid not null references public.partners(id) on delete cascade,
 referral uuid references public.referrals(id) on delete cascade,
 criterion text not null, result text not null, at timestamptz not null default clock_timestamp(),
 actor uuid references auth.users on delete set null);
create index program_recent on rf_exchange.program_log(partner,at desc);
create index program_by_referral on rf_exchange.program_log(referral,criterion,at desc);
alter table rf_exchange.preparation enable row level security;
alter table rf_exchange.pathway enable row level security;
alter table rf_exchange.program_log enable row level security;
revoke all on rf_exchange.preparation,rf_exchange.pathway,rf_exchange.program_log from public,anon,authenticated;

-- A case read returns only these structured indicators. Do not copy free text, contacts or diagnoses into the brief.
create function rf_exchange.support_facts(a jsonb,urgent boolean) returns jsonb
language sql immutable set search_path='' as $$
 select coalesce(jsonb_object_agg(key,value),'{}') ||
 jsonb_build_object('urgent',coalesce(urgent,false))
 from jsonb_each(a) where key in ('limitTrust','limitKept','limitSplit','rescueMoney','rescueFeelings','rescueCover','rescueSecrets','rescueConflict','rescueControl','rescueSelf','limitFear','familyUnityLevel','familyEnabling','violenceHistory','suicideIdeation','suicideAttemptsHistory','homicidalIdeation')
 and value#>>'{}' in ('never','once','repeated','na','unsure','skip','unified','mostly-unified','divided','conflicted','yes','no','some')
$$;
create function rf_exchange.program_status(org uuid,pid uuid,rid uuid) returns jsonb
language sql stable set search_path='' as $$
 with latest as (select distinct on(criterion) criterion,result,at from rf_exchange.program_log
 where practice=org and partner=pid and referral is not distinct from rid order by criterion,at desc),
 declines as (select distinct on(referral) referral,result from rf_exchange.program_log
 where practice=org and partner=pid and referral is not null and criterion='decline' and at>now()-interval '90 days'
 order by referral,at desc)
 select jsonb_build_object('latest',coalesce((select jsonb_object_agg(criterion,jsonb_build_object('result',result,'at',at)) from latest),'{}'),
 'summary',coalesce((select jsonb_object_agg(criterion,totals) from (select criterion,jsonb_build_array(count(*) filter(where result='yes'),count(*)) totals from
 (select distinct on(referral,criterion) referral,criterion,result from rf_exchange.program_log where practice=org and partner=pid and referral is not null and criterion in ('0','1','2','3','4','5','6') order by referral,criterion,at desc) x
 where result in ('yes','no') group by criterion) t),'{}'),
 'repeat',coalesce((select jsonb_agg(reason) from (select result as reason from declines where result<>'clear' group by result having count(*)>=2) d),'[]'))
$$;
revoke all on function rf_exchange.support_facts(jsonb,boolean), rf_exchange.program_status(uuid,uuid,uuid) from public,anon,authenticated;

create function public.intervention_desk(p_action text,p_case uuid default null,p_input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=public.current_org_id(); uid uuid:=auth.uid(); c public.cases; b rf_exchange.preparation; latest rf_exchange.pathway;
 k text:=p_input->>'key'; v text:=p_input->>'value'; pid uuid; rid uuid; res jsonb;
begin
 if uid is null or org is null or jsonb_typeof(p_input) is distinct from 'object' then return null; end if;
 if p_action='alerts' then
   with results as (select distinct on(partner,criterion) partner,criterion,result,at from rf_exchange.program_log
     where practice=org and referral is null order by partner,criterion,at desc)
   select coalesce(jsonb_object_agg(partner,flags),'{}') into res from
    (select partner,jsonb_agg(criterion) flags from results where result='conflict' group by partner) q;
   return res;
 end if;
 if p_action='brief' then
  select jsonb_build_object('owner',public.current_org_role()='owner','conflicts',
    coalesce((select jsonb_agg(jsonb_build_object('id',z.partner,'name',pt.organization,'key',z.criterion)) from
     (select distinct on(partner,criterion) * from rf_exchange.program_log where practice=org and referral is null order by partner,criterion,at desc) z
     join public.partners pt on pt.id=z.partner and pt.org_id=org and not pt.is_sample where z.result='conflict'),'[]'),
    'cases',coalesce(jsonb_agg(jsonb_build_object('id',cc.id,'facts',rf_exchange.support_facts(a.answers,cardinality(a.urgent)>0),
   'event',ev.event,'tasks',ev.tasks,'since',ev.at,'due',pr.next_contact,'checks',pr.checks,'started',pr.started,
   'admitted',ad.admission_day,'submitted',a.submitted_at,'open',cc.status not in ('closed','lost'),
   'first',first_event.at,'firstChecks',first_event.preparation,'declined',refusal.at,'decision',decision.at,
   'converted',exists(select from public.referrals rr where rr.org_id=org and rr.case_id=cc.id and rr.direction='outbound' and not rr.is_sample and rr.admitted and rr.admitted_on between refusal.at::date and refusal.at::date+30),
   'recovery',annual.result)),'[]')) into res
  from public.cases cc left join rf_exchange.preparation pr on pr.case_id=cc.id and pr.practice=org
  left join lateral (select * from rf_exchange.pathway where case_id=pr.case_id order by at desc limit 1) ev on true
  left join lateral (select at,preparation from rf_exchange.pathway where case_id=pr.case_id and event in ('accepted','refused','delayed') order by at limit 1) first_event on true
  left join lateral (select at from rf_exchange.pathway where case_id=pr.case_id and event='refused' order by at limit 1) refusal on true
  left join lateral (select at from rf_exchange.pathway where case_id=pr.case_id and event='accepted' order by at limit 1) decision on true
  left join lateral (select min(coalesce(r.admitted_on,r.referred_on)) as admission_day from public.referrals r where r.case_id=cc.id and r.org_id=org and not r.is_sample and r.direction='outbound' and r.admitted is true and r.admitted_on>=first_event.at::date) ad on true
  left join lateral (select l.result from rf_exchange.program_log l join public.referrals r on r.id=l.referral where r.case_id=cc.id and l.practice=org and l.criterion='year' and r.org_id=org and r.admitted is true and r.admitted_on=ad.admission_day and l.at::date>=ad.admission_day+365 order by l.at desc limit 1) annual on true
  left join lateral (select answers,urgent,submitted_at from public.family_assessments where case_id=cc.id and status='submitted' order by submitted_at desc limit 1) a on true
  where cc.org_id=org and not cc.is_sample and (pr.case_id is not null or a.submitted_at is not null);
  return res;
 end if;
 if p_action in ('criteria','verify') then
   pid:=(p_input->>'partner')::uuid;
   if not exists(select from public.partners where id=pid and org_id=org and not is_sample) then return null; end if;
   if p_action='verify' then
     if (k in ('population','specialty','acuity','insurance','availability') and v in ('confirmed','pending','conflict','requested')) is not true then return null; end if;
     perform 1 from public.partners where id=pid and org_id=org for update;
     if (select result from rf_exchange.program_log where practice=org and partner=pid and referral is null and criterion=k order by at desc limit 1)='conflict' and public.current_org_role() is distinct from 'owner' then return null;end if;
     insert into rf_exchange.program_log(practice,partner,criterion,result,actor) values(org,pid,k,v,uid);
   end if;
   return rf_exchange.program_status(org,pid,null);
 end if;
 select * into c from public.cases where id=p_case and org_id=org and not is_sample for share;
 if not found then return null; end if;
 if p_action<>'read' then
   if c.status in ('lost','closed') then return null; end if;
   insert into rf_exchange.preparation(case_id,practice) values(p_case,org) on conflict do nothing;
   select * into b from rf_exchange.preparation where case_id=p_case and practice=org for update;
   if not found or b.version::text is distinct from p_input->>'version' then return null; end if;
   if p_action='check' and k in ('alignment','letters','limits','money','placement','benefits','transport','refusal','coaching') and v in ('review','confirmed','na') then
     update rf_exchange.preparation set checks=checks||jsonb_build_object(k,v) where case_id=p_case;
   elsif p_action='event' and v in ('accepted','refused','delayed','early','completed','returned') then
     insert into rf_exchange.pathway(case_id,event,preparation,actor) values(p_case,v,b.checks,uid);
     update rf_exchange.preparation set next_contact=current_date+1 where case_id=p_case;
   elsif p_action='task' and k in ('0','1','2') and v in ('open','done') then
     select * into latest from rf_exchange.pathway where case_id=p_case order by at desc limit 1;
     if not found or latest.id::text is distinct from p_input->>'eventId' then return null; end if;
     update rf_exchange.pathway set tasks=tasks||jsonb_build_object(k,v) where id=latest.id;
   elsif p_action='due' and v in ('0','1','3','7','30','90','180','365','clear') then
     update rf_exchange.preparation set next_contact=case when v='clear' then null else current_date+v::int end where case_id=p_case;
   elsif p_action='track' then
     rid:=(p_input->>'referral')::uuid;
     select r.partner_id into pid from public.referrals r join public.partners pt on pt.id=r.partner_id and pt.org_id=org and not pt.is_sample
     where r.id=rid and r.org_id=org and r.case_id=p_case and r.direction='outbound' and not r.is_sample;
     if pid is null or ((k='decline' and v in ('population','specialty','acuity','insurance','availability','other','clear')) or
       (k in ('0','1','2','3','4','5','6','year') and v in ('yes','no','unknown','na'))) is not true then return null; end if;
     if k='year' and not exists(select from public.referrals where id=rid and admitted is true and admitted_on<=current_date-365) then return null; end if;
     insert into rf_exchange.program_log(practice,partner,referral,criterion,result,actor) values(org,pid,rid,k,v,uid);
   else return null; end if;
   update rf_exchange.preparation set version=version+1,observed=clock_timestamp() where case_id=p_case;
 end if;
 select jsonb_build_object('version',coalesce(pr.version,0),'checks',coalesce(pr.checks,'{}'),'due',pr.next_contact,'started',pr.started,
 'facts',rf_exchange.support_facts(a.answers,cardinality(a.urgent)>0),'submitted',a.submitted_at,
 'people',case when jsonb_typeof(a.answers->'familyMembersParticipating')='array' then jsonb_array_length(a.answers->'familyMembersParticipating') end,
 'history',coalesce((select jsonb_agg(jsonb_build_object('id',x.id,'event',x.event,'tasks',x.tasks,'at',x.at,'checks',x.preparation) order by x.at desc) from rf_exchange.pathway x where x.case_id=pr.case_id),'[]'),
 'programs',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'name',pt.organization,'admission',case when r.admitted then r.admitted_on end,'date',r.referred_on,'partner',pt.id,'log',rf_exchange.program_status(org,pt.id,r.id)) order by r.referred_on desc)
 from public.referrals r join public.partners pt on pt.id=r.partner_id and pt.org_id=org and not pt.is_sample
 where r.case_id=p_case and r.org_id=org and not r.is_sample and r.direction='outbound'),'[]'))
 into res from (select p_case id) base left join rf_exchange.preparation pr on pr.case_id=base.id and pr.practice=org
 left join lateral (select * from public.family_assessments where case_id=base.id and status='submitted' order by submitted_at desc limit 1) a on true;
 return res;
end $$;
revoke all on function public.intervention_desk(text,uuid,jsonb) from public,anon;
grant execute on function public.intervention_desk(text,uuid,jsonb) to authenticated;
commit;
