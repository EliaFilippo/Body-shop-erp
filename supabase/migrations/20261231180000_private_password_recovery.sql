begin;

create table public.production_private_recovery (
  company_id uuid primary key references public.companies(id),
  owner_id uuid not null references auth.users(id),
  verified_email text not null,
  request_id uuid,
  code_verifier text,
  requested_at timestamptz
);

alter table public.production_private_recovery enable row level security;
revoke all on public.production_private_recovery from public, anon, authenticated, service_role;
grant select on public.production_private_recovery to service_role;

create function public.production_private_recovery_start(
  p_company_id uuid, p_owner_id uuid, p_request_id uuid, p_code_verifier text
) returns text language plpgsql security definer set search_path = '' as $$
declare
  recovery public.production_private_recovery%rowtype;
begin
  select * into recovery from public.production_private_recovery
  where company_id = p_company_id and owner_id = p_owner_id for update;

  if not found or not exists (
    select 1 from public.company_members m join auth.users u on u.id = m.user_id
    where m.company_id = p_company_id and m.user_id = p_owner_id and m.active and m.role = 'owner'
      and u.email_confirmed_at is not null and lower(u.email) = recovery.verified_email
  ) or not exists (
    select 1 from public.production_private_passwords where company_id = p_company_id
  ) then
    raise exception 'Il recupero non è attivo per questo profilo.' using errcode = '42501';
  end if;

  if recovery.requested_at > clock_timestamp() - interval '1 minute' then
    return null;
  end if;

  update public.production_private_recovery
  set request_id = p_request_id, code_verifier = p_code_verifier, requested_at = clock_timestamp()
  where company_id = p_company_id;
  return recovery.verified_email;
end;
$$;

create function public.production_private_recovery_finish(
  p_company_id uuid, p_owner_id uuid, p_request_id uuid, p_email text, p_new_password text
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  recovery public.production_private_recovery%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_company_id::text, 0));
  select * into recovery from public.production_private_recovery
  where company_id = p_company_id and owner_id = p_owner_id and request_id = p_request_id
    and code_verifier is not null and requested_at >= clock_timestamp() - interval '15 minutes'
  for update;

  if not found or recovery.verified_email is distinct from p_email or not exists (
    select 1 from public.company_members m join auth.users u on u.id = m.user_id
    where m.company_id = p_company_id and m.user_id = p_owner_id and m.active and m.role = 'owner'
      and u.email_confirmed_at is not null and lower(u.email) = recovery.verified_email
  ) then
    return false;
  end if;

  if p_new_password is null or char_length(p_new_password) < 8 or octet_length(p_new_password) > 72 then
    raise exception 'Scegli una password di almeno 8 caratteri e massimo 72 byte.';
  end if;

  update public.production_private_passwords
  set password_hash = public.production_private_hash(p_new_password),
      failures = 0, locked_until = null, updated_at = clock_timestamp()
  where company_id = p_company_id;

  if not found then return false; end if;
  delete from public.production_private_grants where company_id = p_company_id;
  update public.production_private_recovery
  set request_id = null, code_verifier = null
  where company_id = p_company_id;
  return true;
end;
$$;

revoke all on function public.production_private_recovery_start(uuid,uuid,uuid,text) from public, anon, authenticated;
revoke all on function public.production_private_recovery_finish(uuid,uuid,uuid,text,text) from public, anon, authenticated;
grant execute on function public.production_private_recovery_start(uuid,uuid,uuid,text) to service_role;
grant execute on function public.production_private_recovery_finish(uuid,uuid,uuid,text,text) to service_role;

commit;
