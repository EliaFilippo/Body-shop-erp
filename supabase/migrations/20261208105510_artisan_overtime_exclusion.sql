begin;

create function public.production_artisan_on_day(p_snapshot jsonb, p_operator_id text, p_day date)
returns boolean language sql stable set search_path = '' as $$
  select coalesce((
    select (change->>'artisan')::boolean
    from jsonb_array_elements(coalesce(p_snapshot->'plannerSettings'->'operators', '[]')) op
    cross join lateral jsonb_array_elements(coalesce(op->'artisanHistory', '[]')) change
    where op->>'id' = p_operator_id and change->>'from' <= p_day::text
    order by change->>'from' desc
    limit 1
  ), false)
$$;
revoke all on function public.production_artisan_on_day(jsonb,text,date) from public, anon, authenticated;

-- Patch only the overtime calculations in the installed reports, preserving
-- permissions, report population, work logs and the capacity used for absences.
do $migration$
declare patch record; definition text; updated text; signature text;
begin
  for patch in select * from (values
    ('production_daily_hours(uuid,date)',
     'planned:=production_productive_day_seconds(snapshot,person.id,p_day);',
     'planned:=case when public.production_artisan_on_day(snapshot,person.id,p_day) then greatest(0,total) else production_productive_day_seconds(snapshot,person.id,p_day) end;'),
    ('production_hours_report_before_password(uuid,text,date,date)',
     'production_productive_day_seconds(snapshot,p_operator_id,d::date) planned,',
     'production_productive_day_seconds(snapshot,p_operator_id,d::date) planned, public.production_artisan_on_day(snapshot,p_operator_id,d::date) artisan,'),
    ('production_hours_report_before_password(uuid,text,date,date)',
     $old$'ordinarySeconds',case when planned is not null then least(seconds,planned) end,$old$,
     $new$'ordinarySeconds',case when artisan then seconds when planned is not null then least(seconds,planned) end,$new$),
    ('production_hours_report_before_password(uuid,text,date,date)',
     $old$'extraSeconds',case when planned is not null then greatest(0,seconds-planned) end,'running',running$old$,
     $new$'extraSeconds',case when artisan then 0 when planned is not null then greatest(0,seconds-planned) end,'running',running,'artisan',artisan$new$),
    ('production_hours_report_before_password(uuid,text,date,date)',
     'sum(seconds),sum(least(seconds,planned)) filter(where planned is not null),sum(greatest(0,seconds-planned)) filter(where planned is not null),',
     'sum(seconds),sum(case when artisan then seconds else least(seconds,planned) end) filter(where artisan or planned is not null),sum(greatest(0,seconds-planned)) filter(where not artisan and planned is not null),'),
    ('production_hours_report_before_password(uuid,text,date,date)',
     'bool_or(planned is null and seconds>0)',
     'bool_or(not artisan and planned is null and seconds>0)'),
    ('production_monthly_hours_totals(uuid,text,date,jsonb)',
     'case when bool_or(seconds > 0 and planned is null) then null',
     'case when bool_or(seconds > 0 and planned is null and not public.production_artisan_on_day(p_snapshot,p_operator_id,work_day)) then null'),
    ('production_monthly_hours_totals(uuid,text,date,jsonb)',
     'sum(greatest(0, seconds - planned)) filter (where planned is not null)',
     'sum(greatest(0, seconds - planned)) filter (where planned is not null and not public.production_artisan_on_day(p_snapshot,p_operator_id,work_day))')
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
