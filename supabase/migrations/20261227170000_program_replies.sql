-- A release's free text never authorizes a delivery. No implicit upgrades of older releases.
begin;
alter table public.case_releases add column program_use text
  check (program_use is null or (program_use in ('insurance','clinical','both') and client_signed and share_assessment));

-- Retain the hardened release validation, audit events and reminder behavior from 20261208180000.
CREATE OR REPLACE FUNCTION public.save_case_release(p_release jsonb)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_org uuid := public.current_org_id();
  v_id uuid := coalesce(nullif(p_release ->> 'id', '')::uuid, gen_random_uuid());
  v_old public.case_releases%ROWTYPE;
  v_new public.case_releases%ROWTYPE;
  v_exists boolean;
  v_case record;
  v_contact_name text := '';
  v_contact_rel text := '';
  v_to record;
  v_doc uuid := nullif(p_release ->> 'document_id', '')::uuid;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '28000'; END IF;
  IF v_org IS NULL THEN RAISE EXCEPTION 'Workspace membership required' USING ERRCODE = '42501'; END IF;
  IF p_release IS NULL OR jsonb_typeof(p_release) <> 'object' THEN
    RAISE EXCEPTION 'Release details are required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_old FROM public.case_releases WHERE id = v_id FOR UPDATE;
  v_exists := FOUND;
  IF v_exists AND v_old.org_id IS DISTINCT FROM v_org THEN
    RAISE EXCEPTION 'Release not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_exists AND v_old.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'A revoked release cannot be changed. Add a new release instead.' USING ERRCODE = '42501', HINT = 'revoked';
  END IF;
  IF v_exists AND nullif(p_release ->> 'case_id', '') IS NOT NULL AND (p_release ->> 'case_id')::uuid <> v_old.case_id THEN
    RAISE EXCEPTION 'A release stays on its case' USING ERRCODE = '22023';
  END IF;

  SELECT c.id, c.org_id, c.is_sample INTO v_case FROM public.cases c
   WHERE c.id = CASE WHEN v_exists THEN v_old.case_id ELSE nullif(p_release ->> 'case_id', '')::uuid END
     AND c.org_id = v_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'Case not found' USING ERRCODE = 'P0002'; END IF;
  IF v_case.is_sample THEN
    RAISE EXCEPTION 'Releases are not kept for sample cases.' USING ERRCODE = '22023';
  END IF;

  v_new.signer_contact_id := nullif(p_release ->> 'signer_contact_id', '')::uuid;
  IF v_new.signer_contact_id IS NOT NULL THEN
    SELECT cc.name, cc.relationship INTO v_contact_name, v_contact_rel FROM public.case_contacts cc
     WHERE cc.id = v_new.signer_contact_id AND cc.case_id = v_case.id AND cc.org_id = v_org;
    IF NOT FOUND THEN RAISE EXCEPTION 'The person who signed is not a contact on this case' USING ERRCODE = '22023'; END IF;
  END IF;
  v_new.signer_name := left(coalesce(nullif(btrim(p_release ->> 'signer_name'), ''), btrim(v_contact_name), ''), 120);
  v_new.signer_relationship := left(coalesce(nullif(btrim(p_release ->> 'signer_relationship'), ''), btrim(v_contact_rel), ''), 60);
  IF v_new.signer_name = '' THEN RAISE EXCEPTION 'Enter who signed the release' USING ERRCODE = '22023'; END IF;
  v_new.client_signed := (p_release ->> 'client_signed')::boolean;
  IF v_new.client_signed IS NULL THEN
    RAISE EXCEPTION 'Say whether the client signed' USING ERRCODE = '22023';
  END IF;

  IF v_exists AND v_old.recipient_listing_id IS NOT NULL
     AND p_release ->> 'recipient_kind' IN ('listing', 'practice')
     AND nullif(p_release ->> 'recipient_listing_id', '')::uuid = v_old.recipient_listing_id
     AND NOT EXISTS (SELECT 1 FROM public.global_partners g WHERE g.id = v_old.recipient_listing_id AND g.status = 'active') THEN
    -- The same Directory recipient, whose listing is no longer live: kept as
    -- saved.
    v_new.recipient_kind := v_old.recipient_kind;
    v_new.recipient_partner_id := v_old.recipient_partner_id;
    v_new.recipient_listing_id := v_old.recipient_listing_id;
    v_new.recipient_org_id := v_old.recipient_org_id;
    v_new.recipient_name := v_old.recipient_name;
  ELSE
    SELECT * INTO v_to FROM public.case_release_recipient(v_org, p_release ->> 'recipient_kind',
      nullif(p_release ->> 'recipient_partner_id', '')::uuid, nullif(p_release ->> 'recipient_listing_id', '')::uuid,
      p_release ->> 'recipient_name');
    v_new.recipient_kind := v_to.kind;
    v_new.recipient_partner_id := v_to.partner_id;
    v_new.recipient_listing_id := v_to.listing_id;
    v_new.recipient_org_id := v_to.org_id;
    v_new.recipient_name := v_to.name;
  END IF;

  v_new.share_attendance := coalesce((p_release ->> 'share_attendance')::boolean, false);
  v_new.share_progress := coalesce((p_release ->> 'share_progress')::boolean, false);
  v_new.share_assessment := coalesce((p_release ->> 'share_assessment')::boolean, false);
  v_new.share_treatment_plan := coalesce((p_release ->> 'share_treatment_plan')::boolean, false);
  v_new.share_discharge := coalesce((p_release ->> 'share_discharge')::boolean, false);
  v_new.share_other := btrim(coalesce(p_release ->> 'share_other', ''));
  IF NOT (v_new.share_attendance OR v_new.share_progress OR v_new.share_assessment OR v_new.share_treatment_plan
          OR v_new.share_discharge OR v_new.share_other <> '') THEN
    RAISE EXCEPTION 'Check what may be shared' USING ERRCODE = '22023';
  END IF;
  v_new.program_use := nullif(p_release ->> 'program_use','');
  IF v_new.program_use IS NOT NULL AND
    (NOT v_new.client_signed OR NOT v_new.share_assessment OR v_new.program_use NOT IN ('clinical','insurance','both'))
  THEN RAISE EXCEPTION 'Check client signature and authorized assessment use' USING ERRCODE='22023'; END IF;
  v_new.purpose := btrim(coalesce(p_release ->> 'purpose', ''));
  IF v_new.purpose = '' THEN RAISE EXCEPTION 'Enter the purpose of the release' USING ERRCODE = '22023'; END IF;

  v_new.signed_on := nullif(p_release ->> 'signed_on', '')::date;
  v_new.expires_on := nullif(p_release ->> 'expires_on', '')::date;
  v_new.expires_event := btrim(coalesce(p_release ->> 'expires_event', ''));
  IF v_new.signed_on IS NULL THEN RAISE EXCEPTION 'Enter the date it was signed' USING ERRCODE = '22023'; END IF;
  -- One day of slack: the member's local day can be ahead of the server's.
  IF v_new.signed_on > current_date + 1 THEN
    RAISE EXCEPTION 'The signed date cannot be in the future' USING ERRCODE = '22023';
  END IF;
  IF v_new.expires_on IS NULL AND v_new.expires_event = '' THEN
    RAISE EXCEPTION 'Enter when the release expires: a date, an event, or both' USING ERRCODE = '22023';
  END IF;
  IF v_new.expires_on < v_new.signed_on THEN
    RAISE EXCEPTION 'The release cannot expire before it was signed' USING ERRCODE = '22023';
  END IF;
  -- An expired release stays expired (one day of slack for the member's own
  -- day): renewing it takes a new signature, so a new release.
  IF v_exists AND v_old.expires_on IS NOT NULL AND v_old.expires_on < current_date - 1
     AND (v_old.expires_on, v_old.expires_event) IS DISTINCT FROM (v_new.expires_on, v_new.expires_event) THEN
    RAISE EXCEPTION 'This release has expired. Record a new release instead.' USING ERRCODE = '42501', HINT = 'expired';
  END IF;
  v_new.signed_how := p_release ->> 'signed_how';
  IF v_new.signed_how IS NULL OR v_new.signed_how NOT IN ('paper', 'e_signature') THEN
    RAISE EXCEPTION 'Choose how it was signed' USING ERRCODE = '22023';
  END IF;
  IF v_doc IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.case_documents d WHERE d.id = v_doc AND d.case_id = v_case.id AND d.org_id = v_org
  ) THEN
    RAISE EXCEPTION 'The signed copy must be a document on this case' USING ERRCODE = '22023';
  END IF;
  v_new.document_id := v_doc;
  v_new.note := btrim(coalesce(p_release ->> 'note', ''));

  IF NOT v_exists THEN
    INSERT INTO public.case_releases (
      id, org_id, case_id, signer_contact_id, signer_name, signer_relationship, client_signed,
      recipient_kind, recipient_partner_id, recipient_listing_id, recipient_org_id, recipient_name,
      share_attendance, share_progress, share_assessment, share_treatment_plan, share_discharge, share_other,
      program_use, purpose, signed_on, expires_on, expires_event, signed_how, document_id, note, created_by, updated_by
    ) VALUES (
      v_id, v_org, v_case.id, v_new.signer_contact_id, v_new.signer_name, v_new.signer_relationship, v_new.client_signed,
      v_new.recipient_kind, v_new.recipient_partner_id, v_new.recipient_listing_id, v_new.recipient_org_id, v_new.recipient_name,
      v_new.share_attendance, v_new.share_progress, v_new.share_assessment, v_new.share_treatment_plan, v_new.share_discharge,
      v_new.share_other, v_new.program_use, v_new.purpose, v_new.signed_on, v_new.expires_on, v_new.expires_event, v_new.signed_how,
      v_new.document_id, v_new.note, v_user, v_user
    );
    INSERT INTO public.case_events (owner_id, org_id, case_id, kind, body, occurred_at)
    VALUES (v_user, v_org, v_case.id, 'system',
            'Release on file: ' || v_new.signer_name
              || CASE WHEN v_new.client_signed THEN ' (client)'
                      WHEN v_new.signer_relationship <> '' THEN ' (' || v_new.signer_relationship || ')' ELSE '' END
              || ' authorized sharing with ' || v_new.recipient_name || ', '
              || public.case_release_until(v_new.expires_on, v_new.expires_event),
            now());
  ELSE
    IF (v_old.signer_contact_id, v_old.signer_name, v_old.signer_relationship, v_old.client_signed,
        v_old.recipient_kind, v_old.recipient_partner_id, v_old.recipient_listing_id, v_old.recipient_org_id, v_old.recipient_name,
        v_old.share_attendance, v_old.share_progress, v_old.share_assessment, v_old.share_treatment_plan, v_old.share_discharge,
        v_old.share_other, v_old.program_use, v_old.purpose, v_old.signed_on, v_old.expires_on, v_old.expires_event, v_old.signed_how,
        v_old.document_id, v_old.note)
       IS NOT DISTINCT FROM
       (v_new.signer_contact_id, v_new.signer_name, v_new.signer_relationship, v_new.client_signed,
        v_new.recipient_kind, v_new.recipient_partner_id, v_new.recipient_listing_id, v_new.recipient_org_id, v_new.recipient_name,
        v_new.share_attendance, v_new.share_progress, v_new.share_assessment, v_new.share_treatment_plan, v_new.share_discharge,
        v_new.share_other, v_new.program_use, v_new.purpose, v_new.signed_on, v_new.expires_on, v_new.expires_event, v_new.signed_how,
        v_new.document_id, v_new.note) THEN
      RETURN v_id;
    END IF;
    UPDATE public.case_releases SET
      signer_contact_id = v_new.signer_contact_id, signer_name = v_new.signer_name,
      signer_relationship = v_new.signer_relationship, client_signed = v_new.client_signed,
      recipient_kind = v_new.recipient_kind, recipient_partner_id = v_new.recipient_partner_id,
      recipient_listing_id = v_new.recipient_listing_id, recipient_org_id = v_new.recipient_org_id,
      recipient_name = v_new.recipient_name, share_attendance = v_new.share_attendance,
      share_progress = v_new.share_progress, share_assessment = v_new.share_assessment,
      share_treatment_plan = v_new.share_treatment_plan, share_discharge = v_new.share_discharge,
      share_other = v_new.share_other, program_use = v_new.program_use, purpose = v_new.purpose, signed_on = v_new.signed_on,
      expires_on = v_new.expires_on, expires_event = v_new.expires_event, signed_how = v_new.signed_how,
      document_id = v_new.document_id, note = v_new.note, updated_at = now(), updated_by = v_user
    WHERE id = v_id;
    INSERT INTO public.case_events (owner_id, org_id, case_id, kind, body, occurred_at)
    VALUES (v_user, v_org, v_case.id, 'system',
            'Release for ' || v_new.recipient_name || ' updated'
              || CASE WHEN (v_old.expires_on, v_old.expires_event) IS DISTINCT FROM (v_new.expires_on, v_new.expires_event)
                      THEN ', now ' || public.case_release_until(v_new.expires_on, v_new.expires_event) ELSE '' END,
            now());
  END IF;

  PERFORM public.case_release_sync_reminder(v_id);
  RETURN v_id;
END
$$;
REVOKE ALL ON FUNCTION public.save_case_release(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_case_release(jsonb) TO authenticated;

create function public.list_case_releases_with_use(p_case_id uuid) returns setof jsonb
language sql stable security definer set search_path='' as $$
 select to_jsonb(l) || jsonb_build_object('program_use',r.program_use)
 from public.list_case_releases(p_case_id) l join public.case_releases r on r.id=l.id
 where r.org_id=public.current_org_id() and auth.uid() is not null
$$;
revoke all on function public.list_case_releases_with_use(uuid) from public,anon;
grant execute on function public.list_case_releases_with_use(uuid) to authenticated;

-- Delivery rules
create or replace view rf_exchange.eligible as
  select a.id assessment,c.org_id org,g.id listing,coalesce(nullif(btrim(g.organization),''),g.name) program,
         r.id release_id,r.updated_at release_updated,r.purpose,r.recipient_kind='other' as class_release,
         rf_exchange.insurance_identity_ready(a.answers) insurance_ready,
         r.expires_on,least(a.consent_at+interval '90 days',(r.expires_on+1)::timestamptz) consent_end, r.program_use
    from public.family_assessments a join public.cases c on c.id=a.case_id
    join public.case_releases r on r.case_id=c.id and r.org_id=c.org_id
    join public.global_partners g on g.id=r.recipient_listing_id or
      (r.recipient_kind='other' and r.recipient_listing_id is null and r.recipient_name='Treatment programs selected by this practice'
       and exists(select 1 from public.partners p where p.org_id=c.org_id and p.global_partner_id=g.id and not p.is_sample))
    where not c.is_sample and c.status not in ('lost','closed') and a.status='submitted'
      and a.program_permission_org=c.org_id and a.program_permission_practice=(select practice_name from public.family_assessment_practice(a.id))
      and a.program_permission and a.program_withdrawn_at is null and a.consent_at+interval '90 days'>now()
      and r.program_use is not null and r.client_signed and r.share_assessment and r.revoked_at is null and r.signed_on<=current_date
      and (r.expires_on is null or r.expires_on>=current_date) and g.status='active'
      and g.owner_org_id is distinct from c.org_id and exists(select 1 from public.center_staff_recipients(g.id,'clients'));
create or replace view rf_exchange.active as
 select d.* from rf_exchange.deliveries d join rf_exchange.eligible e
   on (d.assessment,d.org,d.listing,d.release_id,d.release_updated,d.program)=
      (e.assessment,e.org,e.listing,e.release_id,e.release_updated,e.program)
 where d.stopped is null and d.ends>now() and (d.purpose='clinical' or e.insurance_ready)
   and (e.program_use='both' or e.program_use=d.purpose);
create or replace function public.assessment_delivery(p_assessment uuid,p_action text,p_target uuid default null,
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
    perform 1 from public.case_releases where id=p_release and case_id=a.case_id and org_id=workspace for share;
    select * into strict e from rf_exchange.eligible where assessment=a.id and org=workspace
      and (program_use='both' or program_use=p_purpose) and release_id=p_release and listing=p_target and release_updated=p_revision and program=p_program;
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


-- Each revision belongs to one disclosure, never the whole program or case.
create table rf_exchange.replies (
  delivery uuid references rf_exchange.deliveries(id) on delete cascade,
  revision integer not null check (revision > 0),
  author uuid not null,
  submitted timestamptz not null default clock_timestamp(),
  clinical text check (clinical in ('reviewing','accepted','declined','info')),
  benefits text check (benefits in ('checking','in_network','out_network','not_covered','info')),
  availability text check (availability in ('open','waitlist','full','unknown')),
  estimate numeric(10,2) check (estimate >= 0 and estimate <= 99999999.99),
  request text check (length(request) between 1 and 500),
  primary key(delivery,revision)
);
alter table rf_exchange.replies enable row level security;
revoke all on rf_exchange.replies from public, anon, authenticated;

create function public.reply_to_assessment(p_delivery uuid, p_revision integer,
  p_clinical text default null, p_benefits text default null, p_availability text default null,
  p_estimate numeric default null, p_request text default null)
returns integer language plpgsql security definer set search_path='' as $$
declare
  dest uuid:=public.discharge_caller_listing(); actor uuid:=auth.uid();
  d rf_exchange.active; rev integer; question text:=nullif(btrim(p_request),'');
begin
  if actor is null or dest is null then raise exception 'Sign in required' using errcode='42501'; end if;
  -- Same order as withdrawal. Serialize concurrent replies against the delivery.
  perform 1 from public.family_assessments a
    join rf_exchange.deliveries x on x.assessment=a.id join public.cases k on k.id=a.case_id
    join public.case_releases r on r.id=x.release_id
    where x.id=p_delivery and x.listing=dest for share of a,k,r;
  perform 1 from rf_exchange.deliveries where id=p_delivery for update;
  select * into d from rf_exchange.active where id=p_delivery and listing=dest and ends>clock_timestamp();
  if not found then raise exception 'Delivery unavailable' using errcode='42501'; end if;
  select coalesce(max(revision),0) into rev from rf_exchange.replies where delivery=d.id;
  if p_revision is distinct from rev then raise exception 'Reopen the latest reply' using errcode='PT409'; end if;
  if (d.purpose='insurance' and (p_clinical is not null or p_availability is not null))
    or (d.purpose='clinical' and (p_benefits is not null or p_estimate is not null))
    or (d.purpose<>'insurance' and p_clinical is null)
    or (d.purpose<>'clinical' and p_benefits is null)
    or (p_estimate is not null and (coalesce(p_benefits,'') not in ('in_network','out_network','not_covered')
      or round(p_estimate,2)<>p_estimate))
    or ((coalesce(p_clinical,'')='info' or coalesce(p_benefits,'')='info') <> (question is not null))
    then raise exception 'Check reply fields and disclosure purpose' using errcode='22023';
  end if;
  insert into rf_exchange.replies(delivery,revision,author,clinical,benefits,availability,estimate,request)
    values(d.id,rev+1,actor,p_clinical,p_benefits,p_availability,p_estimate,question);
  -- Revisions are the program's audit trail. Only the referring practice
  -- may create entries on its own case timeline.
  return rev+1;
end $$;
revoke all on function public.reply_to_assessment(uuid,integer,text,text,text,numeric,text) from public,anon;
grant execute on function public.reply_to_assessment(uuid,integer,text,text,text,numeric,text) to authenticated;

-- Reuse the existing access check, projection and read audit. Return only this listing's latest reply.
create function public.program_inbox(p_delivery uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 begin
   result:=public.program_assessments(p_delivery);
 exception when no_data_found then
   raise exception 'Delivery unavailable' using errcode='42501';
 end;
 if p_delivery is null then
   return coalesce((select jsonb_agg(x || jsonb_build_object('replied',exists(
     select from rf_exchange.replies r where r.delivery=(x->>'id')::uuid)) order by x->>'sent' desc)
     from jsonb_array_elements(result) x),'[]');
 end if;
 return result || jsonb_build_object('id',p_delivery,'reply',
   (select to_jsonb(r)-'author'-'delivery' from rf_exchange.replies r where delivery=p_delivery order by revision desc limit 1));
end $$;
revoke all on function public.program_inbox(uuid) from public,anon;
grant execute on function public.program_inbox(uuid) to authenticated;

-- Keep ended deliveries as dated history, never present them as current offers.
create function public.placement_comparison(p_assessment uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare workspace uuid:=public.current_org_id();
begin
 if auth.uid() is null or workspace is null or not exists(
   select from public.family_assessments a join public.cases c on c.id=a.case_id
   where a.id=p_assessment and a.status='submitted' and c.org_id=workspace and not c.is_sample
 ) then raise exception 'Check case access' using errcode='42501'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object(
    'id',d.id,'listing',d.listing,'program',d.program,'purpose',d.purpose,
    'sent',d.granted_at,'ends',d.ends,'active',v.id is not null,
    'reply',(select to_jsonb(r)-'author'-'delivery' from rf_exchange.replies r where r.delivery=d.id order by revision desc limit 1))
    order by d.granted_at desc,d.id)
    from rf_exchange.deliveries d left join rf_exchange.active v on v.id=d.id
    where d.assessment=p_assessment and d.org=workspace),'[]');
end $$;
revoke all on function public.placement_comparison(uuid) from public,anon;
grant execute on function public.placement_comparison(uuid) to authenticated;
commit;
