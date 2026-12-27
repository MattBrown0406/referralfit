-- Independent proof for practices where Auth auto-confirms new sign-ups.
begin;
create table rf_exchange.provider_mailbox (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  address_hash bytea not null,
  code_tag text,
  sent_at timestamptz,
  failed_attempts integer not null default 0,
  window_start timestamptz not null default now(),
  requests integer not null default 0,
  verified_at timestamptz
);
alter table rf_exchange.provider_mailbox enable row level security;
revoke all on rf_exchange.provider_mailbox from public,anon,authenticated,service_role;

create function public.rf_provider_mailbox(p_user uuid,p_email text,p_action text,p_tag text)
returns text language plpgsql security definer set search_path='' as $$
declare address bytea; rowdata rf_exchange.provider_mailbox;
begin
  select sha256(convert_to(lower(btrim(email)),'UTF8')) into address from auth.users
   where id=p_user and email_confirmed_at is not null and deleted_at is null
     and (banned_until is null or banned_until<=now()) and is_anonymous is not true
     and nullif(lower(btrim(email)),'')=p_email;
  if not found then return 'invalid'; end if;
  if p_action='request' then
    insert into rf_exchange.provider_mailbox(owner_id,address_hash) values(p_user,address)
    on conflict do nothing;
  end if;
  select * into rowdata from rf_exchange.provider_mailbox where owner_id=p_user for update;
  if not found then return 'required'; end if;
  if rowdata.address_hash=address and rowdata.verified_at is not null then return 'verified'; end if;
  if p_action='status' then return 'required'; end if;
  if p_tag is null or p_tag !~ '^[a-f0-9]{64}$' then return 'invalid'; end if;
  if p_action='request' then
    if rowdata.sent_at>now()-interval '60 seconds' or
       (rowdata.window_start>now()-interval '1 hour' and rowdata.requests>=3) then return 'limited'; end if;
    update rf_exchange.provider_mailbox set address_hash=address,code_tag=p_tag,
      sent_at=now(),verified_at=null,failed_attempts=0,
      requests=case when window_start<=now()-interval '1 hour' then 1 else requests+1 end,
      window_start=case when window_start<=now()-interval '1 hour' then now() else window_start end
      where owner_id=p_user;
    return 'send';
  end if;
  if p_action='verify' and rowdata.address_hash=address and rowdata.failed_attempts<5
      and rowdata.sent_at>now()-interval '10 minutes' and rowdata.code_tag is not null then
    if rowdata.code_tag=p_tag then
      update rf_exchange.provider_mailbox set verified_at=now(),code_tag=null where owner_id=p_user;
      return 'verified';
    end if;
    update rf_exchange.provider_mailbox set failed_attempts=failed_attempts+1 where owner_id=p_user;
  end if;
  return 'invalid';
end $$;
revoke all on function public.rf_provider_mailbox(uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.rf_provider_mailbox(uuid,text,text,text) to service_role;
commit;
