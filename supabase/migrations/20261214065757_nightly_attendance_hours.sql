begin;

-- Keep attendance separate from payroll and from the existing productive-hour totals.
create function public.production_nightly_attendance(p_company_id uuid, p_as_of timestamptz)
returns jsonb language sql stable set search_path = '' as $$
  with bounds as (
    select (p_as_of at time zone 'Europe/Rome')::date as today
  ), period as (
    select greatest(date '2026-12-14', least(date_trunc('month', today::timestamp)::date, today - 7)) as first_day,
      today - 1 as last_day
    from bounds
  ), entries as (
    select day::date as date, e.operator_id, e.seconds
    from period
    cross join generate_series(first_day::timestamp, last_day::timestamp, interval '1 day') day
    cross join lateral public.production_daily_hour_entries(p_company_id, day::date) e
    where e.kind <> 'coffee'
    union all
    select adjustment.work_day, adjustment.operator_id, adjustment.delta_seconds
    from public.production_hour_adjustments adjustment cross join period
    where adjustment.company_id = p_company_id and adjustment.kind <> 'coffee'
      and adjustment.work_day between first_day and last_day
  ), totals as (
    select date, operator_id, greatest(0, sum(seconds)) as seconds
    from entries
    group by date, operator_id
  )
  select jsonb_build_object(
    'from', (select first_day from period),
    'through', (select last_day from period),
    'hours', coalesce(jsonb_agg(jsonb_build_object(
      'date', totals.date, 'operatorId', totals.operator_id, 'seconds', totals.seconds
    ) order by totals.date, totals.operator_id), '[]'::jsonb)
  )
  from totals
$$;
revoke all on function public.production_nightly_attendance(uuid,timestamptz) from public, anon, authenticated, service_role;

do $migration$
declare
  definition text := pg_get_functiondef('public.production_nightly_claim(uuid,text)'::regprocedure);
  original text := 'return production_margin_claim_vehicle_work(p_company_id,production_nightly_claim_before_margin_feed(p_company_id,p_secret));';
  replacement text := $patch$
 declare
  claim jsonb := production_margin_claim_vehicle_work(p_company_id,production_nightly_claim_before_margin_feed(p_company_id,p_secret));
 begin
  if claim is null then return null; end if;
  return jsonb_set(claim, '{state,attendance}', public.production_nightly_attendance(
    p_company_id, (claim->'state'->>'serverNow')::timestamptz
  ));
 end;
 $patch$;
begin
  if strpos(definition, original) = 0 then raise exception 'Missing authorized nightly claim'; end if;
  execute replace(definition, original, replacement);
end
$migration$;

notify pgrst, 'reload schema';
commit;
