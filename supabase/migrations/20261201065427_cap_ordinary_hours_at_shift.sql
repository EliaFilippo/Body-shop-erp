-- Keep productive hours within the planned shift, including shorter working days.
create or replace function public.production_productive_day_seconds(snapshot jsonb, operator_id text, work_day date)
returns numeric language sql stable set search_path = '' as $$
  select case
    when shift.seconds = 0 then 0
    when shift.seconds is not null and (op->>'dailyHours')::numeric > 0
      then least(shift.seconds, (op->>'dailyHours')::numeric * 3600)
  end
  from jsonb_array_elements(coalesce(snapshot->'plannerSettings'->'operators', '[]')) op
  cross join lateral (
    select public.production_day_capacity(public.production_operator_schedule(snapshot, operator_id), work_day) as seconds
  ) shift
  where op->>'id' = operator_id
$$;

revoke all on function public.production_productive_day_seconds(jsonb,text,date) from public, anon, authenticated;
