-- The Edge Function verifies workspace and user access on every read. No client reads tokens.
create table public.rf_progress_connections (
  case_id uuid not null references public.cases(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  org_id uuid not null references public.orgs(id) on delete cascade,
  paired_at timestamptz not null default now(),
  expires timestamptz not null,
  transfer_key text not null unique,
  primary key(case_id,owner_id,org_id)
);
alter table public.rf_progress_connections enable row level security;
revoke all on public.rf_progress_connections from public,anon,authenticated;
grant select,insert,delete on public.rf_progress_connections to service_role;
create function rf_exchange.end_progress() returns trigger language plpgsql security definer set search_path='' as $$
begin
 delete from public.rf_progress_connections where case_id=old.id;
 return new;
end $$;
revoke all on function rf_exchange.end_progress() from public,anon,authenticated;
create trigger rf_progress_retire after update on public.cases for each row
 when (new.org_id is distinct from old.org_id or new.status in ('closed','lost') or new.is_sample)
 execute function rf_exchange.end_progress();
