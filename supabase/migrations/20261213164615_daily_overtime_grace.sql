begin;

-- Keep previously accrued overtime and compensations on their original basis.
create function public.production_overtime_grace_seconds(p_day date)
returns integer language sql immutable set search_path = '' as $$
  select case when p_day >= date '2026-12-13' then 1200 else 0 end
$$;
revoke all on function public.production_overtime_grace_seconds(date) from public, anon, authenticated;

do $migration$
declare patch record; definition text; updated text; signature text;
begin
  for patch in select * from (values
    ('production_daily_hours(uuid,date)',
     'greatest(0,total-planned)',
     'greatest(0,total-planned-public.production_overtime_grace_seconds(p_day))'),
    ('production_hours_report_before_password(uuid,text,date,date)',
     'greatest(0,seconds-planned)',
     'greatest(0,seconds-planned-public.production_overtime_grace_seconds(work_day))'),
    ('production_hours_report_before_password(uuid,text,date,date)',
     $old$'artisan',artisan)$old$,
     $new$'artisan',artisan,'overtimeGraceSeconds',public.production_overtime_grace_seconds(work_day))$new$),
    ('production_monthly_hours_totals(uuid,text,date,jsonb)',
     'greatest(0, seconds - planned)',
     'greatest(0, seconds - planned - public.production_overtime_grace_seconds(work_day))')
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
