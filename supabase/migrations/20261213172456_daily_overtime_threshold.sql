begin;

create function public.production_extra_seconds(p_worked numeric, p_planned numeric, p_day date)
returns numeric language sql immutable strict set search_path = '' as $$
  select case
    when threshold = 0 then greatest(0, p_worked - p_planned)
    when p_worked - round(p_planned) >= threshold then p_worked - round(p_planned)
    else 0
  end
  from (select public.production_overtime_grace_seconds(p_day) as threshold) policy
$$;
revoke all on function public.production_extra_seconds(numeric,numeric,date) from public, anon, authenticated;

do $migration$
declare patch record; definition text; updated text; signature text;
begin
  for patch in select * from (values
    ('production_daily_hours(uuid,date)',
     'greatest(0,total-planned-public.production_overtime_grace_seconds(p_day))',
     'public.production_extra_seconds(total,planned,p_day)'),
    ('production_hours_report_before_password(uuid,text,date,date)',
     'greatest(0,seconds-planned-public.production_overtime_grace_seconds(work_day))',
     'public.production_extra_seconds(seconds,planned,work_day)'),
    ('production_monthly_hours_totals(uuid,text,date,jsonb)',
     'greatest(0, seconds - planned - public.production_overtime_grace_seconds(work_day))',
     'public.production_extra_seconds(seconds,planned,work_day)')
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
