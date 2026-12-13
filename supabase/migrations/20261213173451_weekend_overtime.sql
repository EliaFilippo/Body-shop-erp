begin;

create function public.production_weekend_overtime(p_snapshot jsonb, p_operator_id text, p_day date)
returns boolean language sql stable set search_path = '' as $$
  select public.production_overtime_grace_seconds(p_day) > 0
    and extract(isodow from p_day) in (6, 7)
    and exists (
      select 1 from jsonb_array_elements(coalesce(p_snapshot->'plannerSettings'->'operators', '[]')) op
      where op->>'id' = p_operator_id and not coalesce((op->>'isOwner')::boolean, false)
    )
$$;
revoke all on function public.production_weekend_overtime(jsonb,text,date) from public, anon, authenticated;

do $migration$
declare patch record; definition text; updated text; signature text;
begin
  for patch in select * from (values
    ('production_daily_hours(uuid,date)',
     'then greatest(0,total) else production_productive_day_seconds(snapshot,person.id,p_day) end;',
     'then greatest(0,total) when public.production_weekend_overtime(snapshot,person.id,p_day) then 0 else production_productive_day_seconds(snapshot,person.id,p_day) end;'),
    ('production_daily_hours(uuid,date)',
     'case when planned is not null then public.production_extra_seconds(total,planned,p_day) end',
     'case when public.production_artisan_on_day(snapshot,person.id,p_day) then 0 when public.production_weekend_overtime(snapshot,person.id,p_day) then greatest(0,total) else public.production_extra_seconds(total,planned,p_day) end'),
    ('production_hours_report_before_password(uuid,text,date,date)',
     'production_productive_day_seconds(snapshot,p_operator_id,d::date) planned,',
     'case when public.production_weekend_overtime(snapshot,p_operator_id,d::date) then 0 else production_productive_day_seconds(snapshot,p_operator_id,d::date) end planned, public.production_weekend_overtime(snapshot,p_operator_id,d::date) weekend,'),
    ('production_hours_report_before_password(uuid,text,date,date)',
     'public.production_extra_seconds(seconds,planned,work_day)',
     '(case when weekend then greatest(0,seconds) else public.production_extra_seconds(seconds,planned,work_day) end)'),
    ('production_hours_report_before_password(uuid,text,date,date)',
     $old$'overtimeGraceSeconds',public.production_overtime_grace_seconds(work_day)$old$,
     $new$'overtimeGraceSeconds',case when weekend then 0 else public.production_overtime_grace_seconds(work_day) end$new$),
    ('production_monthly_hours_totals(uuid,text,date,jsonb)',
     'select work_day, planned, coalesce(sum(worked.seconds), 0) as seconds',
     'select work_day, case when public.production_weekend_overtime(p_snapshot,p_operator_id,work_day) then 0 else planned end as planned, coalesce(sum(worked.seconds), 0) as seconds'),
    ('production_monthly_hours_totals(uuid,text,date,jsonb)',
     'public.production_extra_seconds(seconds,planned,work_day)',
     '(case when public.production_weekend_overtime(p_snapshot,p_operator_id,work_day) then greatest(0,seconds) else public.production_extra_seconds(seconds,planned,work_day) end)')
  ) as patches(fn, old_fragment, new_fragment)
  loop
    signature := 'public.' || patch.fn;
    definition := pg_get_functiondef(signature::regprocedure);
    updated := replace(definition, patch.old_fragment, patch.new_fragment);
    if updated = definition then raise exception 'Missing overtime calculation in %', signature; end if;
    execute updated;
  end loop;
end
$migration$;

notify pgrst, 'reload schema';
commit;
