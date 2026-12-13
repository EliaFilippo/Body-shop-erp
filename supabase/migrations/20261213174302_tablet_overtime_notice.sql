begin;

do $migration$
declare definition text; updated text;
begin
  definition := pg_get_functiondef('public.production_monthly_hours_totals(uuid,text,date,jsonb)'::regprocedure);
  updated := replace(definition,
    $old$'vacationSeconds', leave, 'sickSeconds', sick)$old$,
    $new$'vacationSeconds', leave, 'sickSeconds', sick,
    'todayUncreditedOvertimeSeconds', (
      select greatest(0, work.seconds - round(work.planned))
      from work
      where work.work_day = (statement_timestamp() at time zone 'Europe/Rome')::date
        and public.production_overtime_grace_seconds(work.work_day) > 0
        and work.planned is not null
        and not public.production_weekend_overtime(p_snapshot,p_operator_id,work.work_day)
        and not public.production_artisan_on_day(p_snapshot,p_operator_id,work.work_day)
        and exists (
          select 1 from jsonb_array_elements(coalesce(p_snapshot->'plannerSettings'->'operators','[]')) op
          where op->>'id'=p_operator_id and not coalesce((op->>'isOwner')::boolean,false)
        )
        and work.seconds - round(work.planned) < public.production_overtime_grace_seconds(work.work_day)
    ))$new$);
  if updated = definition then raise exception 'Missing monthly report response'; end if;
  execute updated;
end
$migration$;

notify pgrst, 'reload schema';
commit;
