\set ON_ERROR_STOP on
begin;
\ir ../migrations/20261201065427_cap_ordinary_hours_at_shift.sql

do $$
declare
  snapshot jsonb := '{
    "plannerSettings": {
      "workingDays": [1,2,3,4,5],
      "weeklyWorkSchedule": [{"dayOfWeek":2,"active":true,"intervals":[{"startTime":"08:00","endTime":"18:00"}]}],
      "operators": [
        {"id":"shift","dailyHours":20,"weeklySchedule":[{"dayOfWeek":2,"active":true,
          "intervals":[{"startTime":"08:30","endTime":"12:30"},{"startTime":"13:30","endTime":"17:30"}]}]},
        {"id":"standard","dailyHours":8},
        {"id":"unknown"}
      ]
    }
  }';
  work_day date := (timestamptz '2026-11-30 23:30:00+00' at time zone 'Europe/Rome')::date;
  planned numeric;
  worked numeric := 20 * 3600;
begin
  planned := public.production_productive_day_seconds(snapshot, 'shift', work_day);
  if least(worked, planned) is distinct from 8 * 3600
     or greatest(0, worked - planned) is distinct from 12 * 3600 then
    raise exception 'Wrong ordinary/overtime split for 20 recorded hours and an 8-hour Rome shift: %', planned;
  end if;
  if public.production_productive_day_seconds(snapshot, 'standard', work_day) is distinct from 8 * 3600 then
    raise exception 'A lower productive-hours target must still apply';
  end if;
  if public.production_productive_day_seconds(snapshot, 'shift', work_day - 1) is distinct from 0 then
    raise exception 'An inactive shift must have zero ordinary time';
  end if;
  if public.production_productive_day_seconds(snapshot, 'unknown', work_day) is not null then
    raise exception 'Unconfigured productive hours must stay unknown';
  end if;
  snapshot := jsonb_set(snapshot, '{plannerSettings,companyClosures}',
    '[{"startDate":"2026-12-01","endDate":"2026-12-01","startTime":"13:30","endTime":"17:30"}]');
  if public.production_productive_day_seconds(snapshot, 'shift', work_day) is distinct from 4 * 3600 then
    raise exception 'The ordinary-time threshold must follow a shortened shift';
  end if;
end $$;

rollback;
