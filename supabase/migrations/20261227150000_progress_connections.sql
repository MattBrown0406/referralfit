-- The Edge Function verifies workspace and user access on every read. No client reads tokens.
create table public.rf_progress_connections (
  case_id uuid not null references public.cases(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  org_id uuid not null references public.orgs(id) on delete cascade,
  paired_at timestamptz not null default now(),
  expires timestamptz not null,
  stopping boolean not null default false,
  transfer_key text not null unique,
  primary key(case_id,owner_id,org_id)
);
alter table public.rf_progress_connections enable row level security;
revoke all on public.rf_progress_connections from public,anon,authenticated;
grant select,insert,delete,update(stopping) on public.rf_progress_connections to service_role;
-- A remote pairing can finish after the local case closes or the professional
-- leaves. Lock and recheck both at insertion, and retire links on either change.
create function rf_exchange.check_pairing() returns trigger language plpgsql security definer set search_path='' as $$
begin
 perform 1 from public.cases c join public.org_members m on m.org_id=c.org_id
 where c.id=new.case_id and c.org_id=new.org_id and m.user_id=new.owner_id
   and not c.is_sample and c.status not in ('closed','lost') for share of c,m;
 if not found then raise exception 'Case access changed' using errcode='42501'; end if;
 return new;
end $$;
revoke all on function rf_exchange.check_pairing() from public,anon,authenticated;
create trigger rf_check_pairing before insert on public.rf_progress_connections
 for each row execute function rf_exchange.check_pairing();

create function rf_exchange.retire_member() returns trigger language plpgsql security definer set search_path='' as $$
begin
 delete from public.rf_progress_connections where owner_id=old.user_id and org_id=old.org_id;
 return null;
end $$;
revoke all on function rf_exchange.retire_member() from public,anon,authenticated;
create trigger rf_member_retire after delete or update of user_id,org_id on public.org_members
 for each row execute function rf_exchange.retire_member();

create function rf_exchange.end_progress() returns trigger language plpgsql security definer set search_path='' as $$
begin
 delete from public.rf_progress_connections where case_id=old.id;
 return new;
end $$;
revoke all on function rf_exchange.end_progress() from public,anon,authenticated;
create trigger rf_progress_retire after update on public.cases for each row
 when (new.org_id is distinct from old.org_id or new.status in ('closed','lost') or new.is_sample)
 execute function rf_exchange.end_progress();
