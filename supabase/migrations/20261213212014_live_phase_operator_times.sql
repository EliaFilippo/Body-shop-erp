begin;

-- Add person-time to phases that the existing feed has already authorized.
create function public.production_feed_phase_times(p_company_id uuid, p_feed jsonb)
returns jsonb language sql stable set search_path = '' as $$
  with visible_jobs as materialized (
    select item, ord, item->>'jobId' as job_id
    from jsonb_array_elements(p_feed->'jobs') with ordinality as jobs(item, ord)
  ), viewer as (
    select p_feed->>'role' in ('office', 'owner') as office,
      (select profile.operator_id from public.production_profiles profile
       where profile.company_id = p_company_id and profile.user_id = auth.uid()) as operator_id,
      coalesce((p_feed->>'serverNow')::timestamptz, statement_timestamp()) as sampled_at
  ), per_operator as (
    select segment.job_id, segment.phase_id, segment.operator_id, operator_session.operator_name,
      sum(extract(epoch from (least(coalesce(segment.ended_at, viewer.sampled_at), viewer.sampled_at) - segment.started_at))) as seconds,
      bool_or(segment.ended_at is null or segment.ended_at > viewer.sampled_at) as running
    from visible_jobs
    join public.production_live_segments segment
      on segment.company_id = p_company_id and segment.job_id = visible_jobs.job_id
    join public.production_live_sessions operator_session
      on operator_session.company_id = segment.company_id
      and operator_session.job_id = segment.job_id and operator_session.operator_id = segment.operator_id
    cross join viewer
    where segment.phase_id is not null and segment.started_at <= viewer.sampled_at
      and (viewer.office or segment.operator_id = viewer.operator_id)
    group by segment.job_id, segment.phase_id, segment.operator_id, operator_session.operator_name
  ), per_phase as (
    select job_id, phase_id, jsonb_agg(jsonb_build_object(
      'operatorId', operator_id, 'name', operator_name, 'seconds', seconds, 'running', running
    ) order by operator_name, operator_id) as times
    from per_operator
    group by job_id, phase_id
  )
  select coalesce(jsonb_agg(visible_jobs.item || jsonb_build_object('phases', details.phases)
    order by visible_jobs.ord), '[]'::jsonb)
  from visible_jobs
  left join public.production_live_jobs live_job
    on live_job.company_id = p_company_id and live_job.job_id = visible_jobs.job_id
  cross join lateral (
    select coalesce(jsonb_agg(phase || jsonb_build_object(
      'operatorTimes', coalesce(per_phase.times, '[]'::jsonb),
      'sharedAssignedTime', exists (
        select 1 from jsonb_each(live_job.phase_time_limits) as other(phase_id, allowance)
        where other.phase_id <> phase->>'id'
          and other.allowance->>'key' = live_job.phase_time_limits->(phase->>'id')->>'key'
      )
    ) order by source.ord), '[]'::jsonb) as phases
    from jsonb_array_elements(coalesce(visible_jobs.item->'phases', '[]')) with ordinality as source(phase, ord)
    left join per_phase on per_phase.job_id = visible_jobs.job_id and per_phase.phase_id = phase->>'id'
  ) details
$$;
revoke all on function public.production_feed_phase_times(uuid,jsonb) from public, anon, authenticated, service_role;

do $migration$
declare
  definition text := pg_get_functiondef('public.production_live_feed(uuid)'::regprocedure);
  original text := 'return result||jsonb_build_object(''deliveryForecasts'',(';
  replacement text := $patch$if jsonb_typeof(result->'jobs') = 'array' then
    result := jsonb_set(result, '{jobs}', public.production_feed_phase_times(p_company_id, result));
  end if;
  return result||jsonb_build_object('deliveryForecasts',($patch$;
begin
  if strpos(definition, original) = 0 then
    raise exception 'Missing authorized live feed return';
  end if;
  execute replace(definition, original, replacement);
end
$migration$;

notify pgrst, 'reload schema';
commit;
