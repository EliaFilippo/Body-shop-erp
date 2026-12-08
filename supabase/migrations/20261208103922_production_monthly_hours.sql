begin;

create table public.production_extra_leave_transfers (
  id uuid primary key,
  company_id uuid not null references public.companies(id),
  operator_id text not null,
  work_month date not null check (extract(day from work_month) = 1),
  minutes integer not null check (minutes > 0),
  actor_id uuid not null references auth.users(id),
  created_at timestamptz not null default clock_timestamp()
);
create index on public.production_extra_leave_transfers (company_id, work_month, operator_id);
alter table public.production_extra_leave_transfers enable row level security;
revoke all on public.production_extra_leave_transfers from public, anon, authenticated;

create function public.production_monthly_hours_totals(
  p_company_id uuid, p_operator_id text, p_month date, p_snapshot jsonb
) returns jsonb language sql stable set search_path = '' as $$
  with days as (
    select d::date as work_day, round(public.production_productive_day_seconds(p_snapshot, p_operator_id, d::date)) as planned
    from generate_series(p_month::timestamp, p_month + interval '1 month - 1 day', interval '1 day') d
  ), work as (
    select work_day, planned, coalesce(sum(worked.seconds), 0) as seconds
    from days
    left join lateral (
      select e.seconds from public.production_daily_hour_entries(p_company_id, days.work_day) e
      where e.operator_id = p_operator_id and e.kind <> 'coffee'
      union all
      select a.delta_seconds from public.production_hour_adjustments a
      where a.company_id = p_company_id and a.operator_id = p_operator_id
        and a.work_day = days.work_day and a.kind <> 'coffee'
    ) worked on true
    where work_day <= (statement_timestamp() at time zone 'Europe/Rome')::date
    group by work_day, planned
  ), time_totals as (
    select coalesce(sum(seconds), 0) as worked,
      case when bool_or(seconds > 0 and planned is null) then null
           else coalesce(sum(greatest(0, seconds - planned)) filter (where planned is not null), 0) end as extra
    from work
  ), absence_days as (
    select work_day, planned,
      coalesce(sum(duration.seconds) filter (where (a->>'reason') ~* '\mmalatti[ae]\M'), 0) as illness,
      coalesce(sum(duration.seconds) filter (where (a->>'reason') ~* '\mferie\M'), 0) as vacation
    from days
    left join lateral jsonb_array_elements(coalesce(p_snapshot->'plannerSettings'->'absences', '[]')) a
      on a->>'operatorId' = p_operator_id
      and work_day::text between a->>'startDate' and a->>'endDate'
    cross join lateral (
      select case when a is null then 0
        when public.production_clock_seconds(a->>'endTime') > public.production_clock_seconds(a->>'startTime')
          then public.production_clock_seconds(a->>'endTime') - public.production_clock_seconds(a->>'startTime')
        else coalesce((a->>'hoursPerDay')::numeric * 3600, planned) end as seconds
    ) duration
    group by work_day, planned
  ), absence_totals as (
    select coalesce(sum(least(coalesce(planned, 0), illness)), 0) as sick,
      coalesce(sum(least(greatest(0, coalesce(planned, 0) - illness), vacation)), 0) as leave
    from absence_days
  ), transfers as (
    select coalesce(sum(minutes::bigint) * 60, 0) as used
    from public.production_extra_leave_transfers
    where company_id = p_company_id and operator_id = p_operator_id and work_month = p_month
  )
  select jsonb_build_object('workedSeconds', worked, 'earnedExtraSeconds', extra,
    'extraSeconds', extra - used, 'usedExtraSeconds', used,
    'vacationSeconds', leave, 'sickSeconds', sick)
  from time_totals cross join absence_totals cross join transfers
$$;
revoke all on function public.production_monthly_hours_totals(uuid,text,date,jsonb) from public, anon, authenticated;

create function public.production_monthly_hours(p_company_id uuid, p_month date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare member_role text; own_operator text; snapshot jsonb; people jsonb;
begin
  select role into member_role from public.company_members
  where company_id = p_company_id and user_id = auth.uid() and active;
  if member_role is null or member_role not in ('owner', 'office', 'production') then
    raise exception 'Accesso aziendale richiesto.' using errcode = '42501';
  end if;
  if p_month is null or extract(day from p_month) <> 1
    or p_month > date_trunc('month', statement_timestamp() at time zone 'Europe/Rome')::date then
    raise exception 'Seleziona un mese fino a quello corrente.';
  end if;
  if member_role = 'production' then
    select operator_id into own_operator from public.production_profiles
    where company_id = p_company_id and user_id = auth.uid();
    if own_operator is null then raise exception 'Profilo operatore richiesto.' using errcode = '42501'; end if;
  end if;

  select payload into snapshot from public.erp_snapshots where company_id = p_company_id;
  select coalesce(jsonb_agg(
    jsonb_build_object('operatorId', o->>'id', 'name', o->>'name')
      || public.production_monthly_hours_totals(p_company_id, o->>'id', p_month, snapshot)
    order by o->>'name'), '[]') into people
  from jsonb_array_elements(coalesce(snapshot->'plannerSettings'->'operators', '[]')) o
  where case when member_role = 'production' then o->>'id' = own_operator
    else coalesce((o->>'active')::boolean, false) or exists (
      select 1 from public.production_extra_leave_transfers t
      where t.company_id = p_company_id and t.operator_id = o->>'id' and t.work_month = p_month
    ) end;
  return jsonb_build_object('month', to_char(p_month, 'YYYY-MM'), 'operators', people,
    'canTransfer', member_role in ('owner', 'office'));
end
$$;

create function public.production_transfer_extra_to_leave(
  p_company_id uuid, p_operator_id text, p_month date, p_minutes integer, p_request_id uuid
) returns boolean language plpgsql security definer set search_path = '' as $$
declare snapshot jsonb; balance numeric; prior public.production_extra_leave_transfers%rowtype;
begin
  if auth.uid() is null or not public.is_office_company_member(p_company_id) then
    raise exception 'Accesso ufficio richiesto.' using errcode = '42501';
  end if;
  if p_month is null or extract(day from p_month) <> 1
    or p_month > date_trunc('month', statement_timestamp() at time zone 'Europe/Rome')::date
    or p_minutes is null or p_minutes <= 0 or p_request_id is null or nullif(p_operator_id, '') is null then
    raise exception 'Indica mese, operatore e durata del permesso.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(concat_ws('|', p_company_id, p_operator_id, p_month), 0));
  select * into prior from public.production_extra_leave_transfers where id = p_request_id;
  if found then
    if (prior.company_id, prior.operator_id, prior.work_month, prior.minutes, prior.actor_id)
      is distinct from (p_company_id, p_operator_id, p_month, p_minutes, auth.uid()) then
      raise exception 'Riferimento della richiesta già utilizzato.';
    end if;
    return true;
  end if;
  select payload into snapshot from public.erp_snapshots where company_id = p_company_id;
  if not exists (
    select 1 from jsonb_array_elements(coalesce(snapshot->'plannerSettings'->'operators', '[]')) o
    where o->>'id' = p_operator_id
  ) then raise exception 'Operatore non trovato.'; end if;
  balance := (public.production_monthly_hours_totals(p_company_id, p_operator_id, p_month, snapshot)->>'extraSeconds')::numeric;
  if balance is null or balance < p_minutes::bigint * 60 then
    raise exception 'Ore extra disponibili insufficienti per il permesso.';
  end if;
  insert into public.production_extra_leave_transfers (id, company_id, operator_id, work_month, minutes, actor_id)
  values (p_request_id, p_company_id, p_operator_id, p_month, p_minutes, auth.uid());
  return true;
end
$$;

revoke all on function public.production_monthly_hours(uuid,date),
  public.production_transfer_extra_to_leave(uuid,text,date,integer,uuid) from public, anon, authenticated;
grant execute on function public.production_monthly_hours(uuid,date),
  public.production_transfer_extra_to_leave(uuid,text,date,integer,uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
