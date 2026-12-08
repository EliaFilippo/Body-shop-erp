\set ON_ERROR_STOP on
\ir ../migrations/20261110074500_finish_timers_on_vehicle_delivery.sql
\ir ../migrations/20261122090000_tablet_job_closure.sql
-- Retain exact definition, identity, security and trigger metadata before the patch.
create temp table original_orphan_timer_guard as
 select oid, pg_get_functiondef(oid) as definition, proowner, proacl,
        prosecdef, proconfig
 from pg_proc where oid='public.production_guard_closed_job_timer()'::regprocedure;
create temp table original_orphan_timer_triggers as
 select oid, tgenabled, pg_get_triggerdef(oid) as definition
 from pg_trigger where tgfoid='public.production_guard_closed_job_timer()'::regprocedure;
\ir ../migrations/20261207224500_guard_orphan_vehicle_start.sql
\ir ../migrations/20261207224500_guard_orphan_vehicle_start.sql

begin;
set request.jwt.claim.sub='00000000-0000-0000-0000-000000000001';
update erp_snapshots set payload=payload||'{
 "vehicles":[{"id":"cone-car","coneNumber":19},{"id":"waiting-car"}],
 "jobs":[
  {"id":"j1","vehicleId":"cone-car","number":"1","plate":"TEST1","status":"In lavorazione","coneNumber":7,"expectedDeliveryDate":"2000-01-01"},
  {"id":"j2","vehicleId":"waiting-car","number":"2","plate":"TEST2","status":"Chiusa"}
 ],
 "invoices":[{"id":"keep-invoice"}]
}'
where company_id='10000000-0000-0000-0000-000000000001';

do $$
declare
 tenant constant uuid := '10000000-0000-0000-0000-000000000001';
 feed jsonb;
 segment_id bigint;
 ended timestamptz;
 old_history jsonb;
begin
 feed:=production_live_feed(tenant);
 if not exists(select 1 from jsonb_array_elements(feed->'jobs') j
   where j->>'jobId'='j1' and j->>'coneNumber'='19') then raise exception 'Current cone missing or deadline hid active job'; end if;
 if exists(select 1 from jsonb_array_elements(feed->'jobs') j where j->>'jobId'='j2')
  or exists(select 1 from jsonb_array_elements(feed->'program') j where j->>'jobId'='j2') then
  raise exception 'Closed job visible';
 end if;
 if production_job_closure('{"status":"Pronta consegna"}',null,null) is distinct from 'closed'
  or production_job_closure('{"status":"Consegnata"}',null,null) is distinct from 'delivered'
  or production_job_closure('{"status":"Annullata"}',null,null) is distinct from 'cancelled'
  or production_job_closure('{"status":"Completata"}',null,null) is distinct from 'closed'
  or production_job_closure('{}','{"status":"custom-ready"}','{"vehicleStatuses":[{"id":"custom-ready","semantic":"ready"}]}') is distinct from 'closed'
 then raise exception 'Known closure states were not detected'; end if;
 if not production_job_work_completed(tenant,'{"id":"fixture","phases":[{"id":"p","name":"Lattoneria","status":"Completata"},{"id":"d","name":"Consegna","status":"Da fare"}]}')
  or production_job_work_completed(tenant,'{"id":"fixture","phases":[{"id":"p","name":"Lattoneria","status":"In lavorazione","estimatedMinutes":1,"actualMinutes":300}]}')
 then raise exception 'Completion confused with time or pending delivery'; end if;

 select jsonb_agg(to_jsonb(s) order by s.id) into old_history from production_live_segments s where company_id=tenant and ended_at is not null;
 update production_live_sessions set status='running' where company_id=tenant and job_id='j1' and operator_id='a';
 select id into segment_id from production_live_segments
 where company_id=tenant and job_id='j1' and operator_id='a' and ended_at is null;
 if segment_id is null then
  insert into production_live_segments(user_id,company_id,job_id,operator_id,ordinary_schedule,rate,started_at)
  values('00000000-0000-0000-0000-000000000002',tenant,'j1','a','{}',50,clock_timestamp()-interval '10 minutes') returning id into segment_id;
 end if;
 update erp_snapshots set revision=revision+1,payload=jsonb_set(payload,'{jobs,0,status}','"Pronta consegna"') where company_id=tenant;
 select ended_at into ended from production_live_segments where id=segment_id;
 if ended is null or exists (select 1 from production_live_sessions where company_id=tenant and job_id='j1' and status in ('running','paused'))
 then raise exception 'Office closure did not stop timer'; end if;
 update erp_snapshots set revision=revision+1,payload=jsonb_set(payload,'{jobs,0,status}','"Consegnata"') where company_id=tenant;
 if (select ended_at from production_live_segments where id=segment_id) is distinct from ended
  or (select jsonb_agg(to_jsonb(s) order by s.id) from production_live_segments s where company_id=tenant and id<>segment_id and ended_at is not null) is distinct from old_history
  or (select payload->'invoices' from erp_snapshots where company_id=tenant) is distinct from '[{"id":"keep-invoice"}]'::jsonb
 then raise exception 'Closure altered recorded history or accounting'; end if;
 begin
  insert into production_live_segments(user_id,company_id,job_id,operator_id,ordinary_schedule,rate,started_at)
  values('00000000-0000-0000-0000-000000000002',tenant,'j1','a','{}',50,clock_timestamp());
  raise exception 'Stale tablet restarted delivered job';
 exception when raise_exception then
  if sqlerrm<>'La commessa è chiusa o non disponibile.' then raise; end if;
 end;
 feed:=production_live_feed(tenant);
 if exists(select 1 from jsonb_array_elements(feed->'jobs') j where j->>'jobId'='j1')
  or exists(select 1 from jsonb_array_elements(feed->'program') j where j->>'jobId'='j1')
 then raise exception 'Delivered job reappeared after synchronization'; end if;
end $$;

-- A stale tablet must not restart a prepared job after the linked vehicle disappears.
-- This deliberately retains the job and its history, just as a deleted vehicle can.
update erp_snapshots set revision=revision+1,
 payload=jsonb_set(jsonb_set(payload,'{jobs,0,status}','"In lavorazione"'),'{jobs,0,vehicleId}','"missing-car"')
 where company_id='10000000-0000-0000-0000-000000000001';
-- The office feed must continue to hide the orphan and its automatic program.
do $orphan_feed$
declare feed jsonb;
begin
 feed:=production_live_feed('10000000-0000-0000-0000-000000000001');
 if exists(select 1 from jsonb_array_elements(feed->'jobs') j where j->>'jobId'='j1')
  or exists(select 1 from jsonb_array_elements(feed->'program') j where j->>'jobId'='j1')
 then raise exception 'Orphan job visible after synchronization'; end if;
end $orphan_feed$;
set request.jwt.claim.sub='00000000-0000-0000-0000-000000000002';
do $orphan_test$
declare tenant constant uuid := '10000000-0000-0000-0000-000000000001';
 was_manual boolean;
 previous_history jsonb;
begin
 select jsonb_agg(to_jsonb(s) order by s.id) into previous_history
 from production_live_segments s where company_id=tenant and job_id='j1';
 foreach was_manual in array array[false,true] loop
  begin
   insert into production_live_segments(user_id,company_id,job_id,operator_id,ordinary_schedule,rate,started_at,manual_start)
   values('00000000-0000-0000-0000-000000000002',tenant,'j1','a','{}',50,clock_timestamp(),was_manual);
   raise exception 'Orphan job accepted a timer (manual=%)',was_manual;
  exception when raise_exception then
   if sqlerrm<>'La commessa è chiusa o non disponibile.' then raise; end if;
  end;
 end loop;
 if (select jsonb_agg(to_jsonb(s) order by s.id) from production_live_segments s
     where company_id=tenant and job_id='j1') is distinct from previous_history
 then raise exception 'Rejected orphan Start changed history'; end if;
end $orphan_test$;
reset role;
rollback;
-- Verify migration rollback and reinstallation preserve the trigger and ownership.
\ir ../rollback/20261207224500_guard_orphan_vehicle_start.sql
do $orphan_test$begin
 if position('nullif(job->>''vehicleId'','''') is not null and vehicle is null' in
   pg_get_functiondef('public.production_guard_closed_job_timer()'::regprocedure))<>0 then
  raise exception 'Orphan guard rollback failed'; end if;
 if not exists (
  select 1 from original_orphan_timer_guard old join pg_proc p on p.oid=old.oid
  where pg_get_functiondef('public.production_guard_closed_job_timer()'::regprocedure)=old.definition
   and p.oid='public.production_guard_closed_job_timer()'::regprocedure
   and p.proowner=old.proowner and p.proacl is not distinct from old.proacl
   and p.prosecdef=old.prosecdef and p.proconfig is not distinct from old.proconfig
 ) then raise exception 'Rollback changed guard identity, definition or permissions'; end if;
end $orphan_test$;
\ir ../migrations/20261207224500_guard_orphan_vehicle_start.sql
do $orphan_test$begin
 if position('nullif(job->>''vehicleId'','''') is not null and vehicle is null' in
   pg_get_functiondef('public.production_guard_closed_job_timer()'::regprocedure))=0 then
  raise exception 'Orphan guard reinstallation failed'; end if;
 if not exists (
  select 1 from original_orphan_timer_guard old join pg_proc p on p.oid=old.oid
  where p.proowner=old.proowner and p.proacl is not distinct from old.proacl
   and p.prosecdef=old.prosecdef and p.proconfig is not distinct from old.proconfig
 ) then raise exception 'Reinstallation changed guard identity or permissions'; end if;
 if not exists(select 1 from original_orphan_timer_triggers)
  or exists (
   select oid,tgenabled,definition from original_orphan_timer_triggers
   except
   select oid,tgenabled,pg_get_triggerdef(oid) from pg_trigger
    where tgfoid='public.production_guard_closed_job_timer()'::regprocedure
  ) or (select count(*) from pg_trigger
    where tgfoid='public.production_guard_closed_job_timer()'::regprocedure)
      <> (select count(*) from original_orphan_timer_triggers)
 then raise exception 'Guard trigger changed during rollback/reinstallation'; end if;
end $orphan_test$;
