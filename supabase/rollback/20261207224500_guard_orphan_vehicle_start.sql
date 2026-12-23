begin;
-- Restore only the prior timer guard condition; do not touch recorded work.
do $migration$
declare
 definition text := pg_get_functiondef('public.production_guard_closed_job_timer()'::regprocedure);
 old_anchor text := $anchor$if (nullif(job->>'vehicleId','') is not null and vehicle is null)
   or public.production_job_closure(job,vehicle,snapshot->'plannerSettings') is not null$anchor$;
 new_anchor text := $anchor$if public.production_job_closure(job,vehicle,snapshot->'plannerSettings') is not null$anchor$;
begin
 if position(new_anchor in definition)>0 then return; end if;
 if position(old_anchor in definition)=0 then
  raise exception 'Unexpected production_guard_closed_job_timer definition';
 end if;
 execute replace(definition,old_anchor,new_anchor);
end $migration$;
notify pgrst,'reload schema';
commit;
