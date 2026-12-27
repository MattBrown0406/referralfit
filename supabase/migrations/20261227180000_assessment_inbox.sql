begin;
alter table public.notification_preferences add column assessment_ready boolean not null default true;
do $$
declare kinds text[];
begin
  select array_agg(m[1]) into kinds from pg_constraint c,
    lateral regexp_matches(pg_get_constraintdef(c.oid),'''([a-z_]+)''','g') m
    where c.conrelid='public.notification_outbox'::regclass and c.conname='notification_outbox_kind_check';
  if kinds is null then raise exception 'Unknown notification schema'; end if;
  alter table public.notification_outbox drop constraint notification_outbox_kind_check;
  execute format('alter table public.notification_outbox add constraint notification_outbox_kind_check check(kind=any(%L::text[]))',
    array_append(kinds,'assessment_ready'));
end $$;

create table rf_exchange.assessment_reads (
  assessment uuid references public.family_assessments on delete cascade,
  reader uuid references auth.users on delete cascade,
  opened_at timestamptz not null default now(),
  primary key(assessment,reader)
);
alter table rf_exchange.assessment_reads enable row level security;
revoke all on rf_exchange.assessment_reads from public,anon,authenticated;

-- Resolve ownership on each read, including when the original sender leaves.
create function public.unread_assessments() returns table(assessment_id uuid,case_id uuid,urgent boolean,submitted_at timestamptz)
language sql stable security definer set search_path='' as $$
 select a.id,c.id,cardinality(a.urgent)>0,a.submitted_at
 from public.cases c join public.family_assessments a on a.case_id=c.id
 where c.org_id=public.current_org_id() and not c.is_sample and a.status='submitted'
 and public.family_assessment_notify_user(a.id)=auth.uid()
 and not exists(select from rf_exchange.assessment_reads r where r.reader=auth.uid() and r.assessment=a.id)
 order by (cardinality(a.urgent)>0) desc,a.submitted_at desc
$$;
create function public.open_assessment_notice(p_assessment uuid) returns void
language sql security definer set search_path='' as $$
 insert into rf_exchange.assessment_reads(assessment,reader)
 select a.id,auth.uid() from public.family_assessments a join public.cases c on c.id=a.case_id
 where a.id=p_assessment and a.status='submitted' and not c.is_sample and c.org_id=public.current_org_id()
 and public.family_assessment_notify_user(a.id)=auth.uid() on conflict do nothing
$$;
revoke all on function public.unread_assessments(),public.open_assessment_notice(uuid) from public,anon;
grant execute on function public.unread_assessments(),public.open_assessment_notice(uuid) to authenticated;

-- No names, clinical details, or urgency flags in push data. The existing
-- email and inbox remain available if the optional push queue is down.
create function rf_exchange.assessment_ready() returns trigger
language plpgsql security definer set search_path='' as $$
declare recipient uuid; urgent boolean:=cardinality(new.urgent)>0;
begin
 recipient:=public.family_assessment_notify_user(new.id);
 if exists(select from public.cases c where c.id=new.case_id and not c.is_sample)
   and exists(select from public.notification_preferences p where p.user_id=recipient and p.push_enabled and p.assessment_ready)
   and exists(select from public.push_tokens t where t.user_id=recipient) then
   insert into public.notification_outbox(user_id,kind,title,body,data) values(
     recipient,'assessment_ready',case when urgent then 'Priority review requested' else 'Assessment ready for review' end,
     case when urgent then 'Open ReferralFit to review now.' else 'A family finished an assessment. Tap to review.' end,
     jsonb_build_object('kind','assessment_ready','user_id',recipient,'case_id',new.case_id,'assessment_id',new.id));
 end if;
 return new;
exception when others then
 raise warning 'Assessment push unavailable (%)',sqlstate;
 return new;
end $$;
revoke all on function rf_exchange.assessment_ready() from public,anon,authenticated;
create trigger assessment_ready after update of status on public.family_assessments
 for each row when (new.status='submitted' and old.status is distinct from 'submitted')
 execute function rf_exchange.assessment_ready();
commit;
