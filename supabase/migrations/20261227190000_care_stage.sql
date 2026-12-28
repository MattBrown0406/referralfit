-- Derive only one current milestone. No listing, dates, or case details go to the other app.
create function public.assessment_care_stage(p_assessment uuid) returns text
language plpgsql stable security definer set search_path='' as $$
declare c public.cases; admitted uuid;
begin
 select k.* into c from public.cases k join public.family_assessments a on k.id=a.case_id
 where a.id=p_assessment and a.status='submitted' and not k.is_sample and k.status not in ('lost','closed')
   and k.org_id=public.current_org_id() and auth.uid() is not null
   and a.id=(select id from public.family_assessments where case_id=k.id order by created_at desc,id desc limit 1);
 if not found then return null; end if;
 select r.id into admitted from public.referrals r
 where r.case_id=c.id and r.org_id=c.org_id and not r.is_sample and r.direction='outbound'
   and r.admitted is true order by coalesce(r.admitted_on,r.referred_on) desc nulls last,r.id desc limit 1;
 if c.status='aftercare' or exists(select from public.discharge_handoffs h where h.referral_id=admitted and h.discharged_on<=current_date)
   then return 'aftercare'; end if;
 if exists(select from public.discharge_plans p where p.referral_id=admitted and p.planned_on is not null)
    or exists(select from public.discharge_handoffs h where h.referral_id=admitted) then return 'transition'; end if;
 if admitted is not null then return 'admission'; end if;
 if exists (
   select from (select distinct on (listing) id from rf_exchange.deliveries
    where assessment=p_assessment and purpose in ('clinical','both') order by listing,granted_at desc,id) latest
   join rf_exchange.active d on d.id=latest.id
   where (select clinical from rf_exchange.replies where delivery=d.id order by revision desc limit 1)='accepted'
 ) then return 'acceptance'; end if;
 return null;
end $$;
revoke all on function public.assessment_care_stage(uuid) from public,anon;
grant execute on function public.assessment_care_stage(uuid) to authenticated;
