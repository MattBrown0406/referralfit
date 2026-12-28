-- One professional action. No invitations, replacement of an existing primary contact or clinical notes.
create function public.import_intervention_contacts(p_case uuid,p_assessment uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  org uuid:=public.current_org_id(); a public.family_assessments; item jsonb;
  person text; relation text; address text; tel text; digits text;
  needs_primary boolean;
  added int:=0; skipped int:=0;
begin
  perform 1 from public.cases where id=p_case and org_id=org and auth.uid() is not null
    and not is_sample and status not in ('closed','lost') for update;
  if not found then raise exception 'Case unavailable' using errcode='42501'; end if;
  select * into a from public.family_assessments where case_id=p_case order by created_at desc,id desc limit 1;
  if a.id is distinct from p_assessment or a.status is distinct from 'submitted'
     or a.answers->>'consideringIntervention' in ('no','false')
     or jsonb_typeof(a.answers->'familyMembersParticipating') is distinct from 'array' then
    raise exception 'Assessment unavailable' using errcode='42501';
  end if;
  -- Same rule as adding a contact manually. The case lock serializes imports.
  needs_primary:=not exists(select from public.case_contacts where case_id=p_case and org_id=org);
  for item in select value from jsonb_array_elements(a.answers->'familyMembersParticipating') loop
    person:=regexp_replace(btrim(item->>'name'),'[[:space:]]+',' ','g');
    relation:=btrim(coalesce(item->>'relationship',''));
    address:=btrim(coalesce(item->>'email',''));
    tel:=btrim(coalesce(item->>'phone',''));
    digits:=regexp_replace(tel,'[^0-9]','','g');
    if jsonb_typeof(item->'name') is distinct from 'string' or length(btrim(person)) not between 1 and 160
      or length(relation)>160 or length(address)>254 or length(tel)>40
      or (address<>'' and address !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$')
      or (tel<>'' and (length(digits) not between 7 and 15 or tel ~ '[^0-9+().[:space:]-]'))
      or exists(select from public.case_contacts c where c.case_id=p_case and c.org_id=org and (
        lower(regexp_replace(btrim(c.name),'[[:space:]]+',' ','g'))=lower(person)
        or (address<>'' and lower(btrim(c.email))=lower(address))
        or (digits<>'' and regexp_replace(regexp_replace(c.phone,'[^0-9]','','g'),'^1([0-9]{10})$','\1')
           =regexp_replace(digits,'^1([0-9]{10})$','\1')))) then
      skipped:=skipped+1;
    else
      insert into public.case_contacts(org_id,owner_id,case_id,name,relationship,phone,email,is_primary)
        values(org,auth.uid(),p_case,btrim(person),relation,tel,address,needs_primary);
      needs_primary:=false;
      added:=added+1;
    end if;
  end loop;
  return jsonb_build_object('added',added,'skipped',skipped);
end $$;
revoke all on function public.import_intervention_contacts(uuid,uuid) from public,anon;
grant execute on function public.import_intervention_contacts(uuid,uuid) to authenticated;
