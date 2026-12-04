\set ON_ERROR_STOP on
\ir ../migrations/20261028083902_manual_phase_progress.sql
\ir ../migrations/20261028083902_manual_phase_progress.sql
\ir ../migrations/20261115153000_preserve_office_manual_program.sql
-- Retain the exact pre-release definition and permissions in isolated CI.
create temp table station_provenance_rollback_fixture as
 select pg_get_functiondef(oid) as original_definition, proowner, proacl
 from pg_proc where oid='public.production_effective_phases(uuid,jsonb)'::regprocedure;
\ir ../migrations/20261126075500_manual_station_provenance.sql
begin;
insert into companies(id,name) values('90000000-0000-0000-0000-000000000009','Manual/automatic progress fixture');
insert into company_members(company_id,user_id,display_name,role) values
('90000000-0000-0000-0000-000000000009','00000000-0000-0000-0000-000000000001','Owner','owner'),
('90000000-0000-0000-0000-000000000009','00000000-0000-0000-0000-000000000002','A','production'),
('90000000-0000-0000-0000-000000000009','00000000-0000-0000-0000-000000000003','B','production');
insert into erp_snapshots(company_id,revision,payload,updated_by) values('90000000-0000-0000-0000-000000000009',10,
'{"estimates":[{"id":"quote","status":"Approvato","total":122}],"plannerSettings":{"operators":[{"id":"a","name":"A","active":true,"skillsConfigured":true,"skills":["Lavaggio esterno"]},{"id":"b","name":"B","active":true,"skillsConfigured":true,"skills":["Lucidatura","Lattoneria","Lavaggio esterno"]}]},"jobs":[
{"id":"progress","plate":"PROGRESS","number":"COMM-P","status":"Pianificata","workflowCycle":"elias-v1","phases":[{"id":"body","name":"Lattoneria","estimatedMinutes":60,"status":"Da fare","cycleOrder":4},{"id":"wash","name":"Lavaggio esterno","estimatedMinutes":0,"status":"Completata","notRequired":true,"cycleOrder":5},{"id":"polish","name":"Lucidatura","estimatedMinutes":30,"status":"Da fare","cycleOrder":11}]},
{"id":"legacy-extra","plate":"LEGACY","number":"COMM-E","status":"Pianificata","phases":[]}],
"operatorPrograms":[{"operatorId":"b","date":"2026-10-28","tasks":[{"id":"task","jobId":"progress","plate":"PROGRESS","phaseId":"body","phaseName":"Lattoneria","startAt":"2026-10-28T08:00:00Z","endAt":"2026-10-28T09:00:00Z","operatorId":"b","plannedMinutes":60}]}]}',
'00000000-0000-0000-0000-000000000001');
set request.jwt.claim.sub='00000000-0000-0000-0000-000000000001';
select production_bind_profile('90000000-0000-0000-0000-000000000009','00000000-0000-0000-0000-000000000002','a');
select production_bind_profile('90000000-0000-0000-0000-000000000009','00000000-0000-0000-0000-000000000003','b');
insert into production_live_jobs(company_id,job_id,plate,number,initial_budget,operator_rates,source_revision,approved_by)
select '90000000-0000-0000-0000-000000000009',id,id,id,120,'[{"id":"a","name":"A","rate":20},{"id":"b","name":"B","rate":20}]',10,
'00000000-0000-0000-0000-000000000001'::uuid from unnest(array['progress','legacy-extra']) id;
set request.jwt.claim.sub='00000000-0000-0000-0000-000000000002';
set local role authenticated;
select production_manual_start('90000000-0000-0000-0000-000000000009','progress','body');
select production_timer_action('90000000-0000-0000-0000-000000000009','progress','finish');
reset role;
do $$begin
 if exists(select 1 from production_phase_checks where company_id='90000000-0000-0000-0000-000000000009') then raise exception 'Timer finish fabricated completion';end if;
end $$;
set local role authenticated;
select production_complete_phase('90000000-0000-0000-0000-000000000009','progress','body');
select production_complete_phase('90000000-0000-0000-0000-000000000009','progress','body');
set request.jwt.claim.sub='00000000-0000-0000-0000-000000000003';
do $$declare feed jsonb;begin
 feed:=production_live_feed('90000000-0000-0000-0000-000000000009');
 if feed->'program'->0->>'phaseId' is distinct from 'polish' or feed->'program'->0->>'updatedFromManual'<>'true' then raise exception 'Automatic proposal replayed completed manual phase: %',feed->'program';end if;
end $$;
set request.jwt.claim.sub='00000000-0000-0000-0000-000000000002';
select production_manual_start('90000000-0000-0000-0000-000000000009','progress','wash');
reset role;
do $$begin
 if not exists(select 1 from jsonb_array_elements(production_effective_phases('90000000-0000-0000-0000-000000000009',(select j from erp_snapshots s,jsonb_array_elements(s.payload->'jobs')j where s.company_id='90000000-0000-0000-0000-000000000009' and j->>'id'='progress'))) ph where ph->>'id'='wash' and ph->>'notRequired'='false' and ph->>'remainingTimeUnknown'='true') then raise exception 'Manual extra still skipped';end if;
end $$;
-- A running manual phase and a completed manual phase must carry the
-- exemption into the canonical projection, not just the timer response.
do $$declare phases jsonb;begin
 phases:=production_effective_phases('90000000-0000-0000-0000-000000000009',
 (select j from erp_snapshots s,jsonb_array_elements(s.payload->'jobs') j
 where s.company_id='90000000-0000-0000-0000-000000000009' and j->>'id'='progress'));
 if not exists(select 1 from jsonb_array_elements(phases) ph where ph->>'id'='wash'
  and ph->>'status'='In lavorazione' and ph->'manualOnlyStationWork'='true'::jsonb) then
  raise exception 'Running manual wash lacks station exemption';end if;
 if not exists(select 1 from jsonb_array_elements(phases) ph where ph->>'id'='body'
  and ph->>'status'='Completata' and ph->'manualOnlyStationWork'='true'::jsonb) then
  raise exception 'Completed manual phase lacks station exemption';end if;
end $$;
-- Pause and timer finish (without signing the phase) must also retain
-- manual-only provenance, otherwise virtual capacity may be reserved again.
savepoint manual_station_timer_states;
set local role authenticated;
select production_timer_action('90000000-0000-0000-0000-000000000009','progress','pause','wash');
reset role;
do $$declare phases jsonb;begin
 phases:=production_effective_phases('90000000-0000-0000-0000-000000000009',
 (select j from erp_snapshots s,jsonb_array_elements(s.payload->'jobs') j
 where s.company_id='90000000-0000-0000-0000-000000000009' and j->>'id'='progress'));
 if not exists(select 1 from jsonb_array_elements(phases) ph where ph->>'id'='wash'
  and ph->'manualOnlyStationWork'='true'::jsonb) then
  raise exception 'Paused manual wash lost station exemption';end if;
 if exists(select 1 from production_live_segments where company_id='90000000-0000-0000-0000-000000000009'
  and job_id='progress' and phase_id='wash' and ended_at is null) then
  raise exception 'Pause left a running segment';end if;
end $$;
set local role authenticated;
select production_timer_action('90000000-0000-0000-0000-000000000009','progress','finish','wash');
reset role;
do $$declare phases jsonb;begin
 phases:=production_effective_phases('90000000-0000-0000-0000-000000000009',
 (select j from erp_snapshots s,jsonb_array_elements(s.payload->'jobs') j
 where s.company_id='90000000-0000-0000-0000-000000000009' and j->>'id'='progress'));
 if not exists(select 1 from jsonb_array_elements(phases) ph where ph->>'id'='wash'
  and ph->'manualOnlyStationWork'='true'::jsonb) then
  raise exception 'Finished unsigned manual wash lost station exemption';end if;
 if exists(select 1 from production_phase_checks where company_id='90000000-0000-0000-0000-000000000009'
  and job_id='progress' and phase_id='wash') then raise exception 'Timer finish signed the phase';end if;
end $$;
rollback to savepoint manual_station_timer_states;
release savepoint manual_station_timer_states;
set request.jwt.claim.sub='00000000-0000-0000-0000-000000000003';
set local role authenticated;
do $$declare feed jsonb;begin
 feed:=production_live_feed('90000000-0000-0000-0000-000000000009');
 if jsonb_array_length(feed->'program')<>0 then raise exception 'Automatic work skipped an unfinished extra or invented its duration';end if;
 begin
  perform production_timer_action('90000000-0000-0000-0000-000000000009','progress','start','polish');raise exception 'Unfinished manual predecessor bypass';
 exception when raise_exception then if sqlerrm<>'Completa le fasi precedenti prima di iniziare questa fase' then raise;end if;end;
end $$;
set request.jwt.claim.sub='00000000-0000-0000-0000-000000000002';
select production_complete_phase('90000000-0000-0000-0000-000000000009','progress','wash');
set request.jwt.claim.sub='00000000-0000-0000-0000-000000000003';
select production_timer_action('90000000-0000-0000-0000-000000000009','progress','start','polish');
select production_complete_phase('90000000-0000-0000-0000-000000000009','progress','polish');
reset role;
do $$begin
 if (select count(*) from production_phase_checks where company_id='90000000-0000-0000-0000-000000000009')<>3 then raise exception 'Signatures missing';end if;
 if exists(select 1 from production_live_segments where company_id='90000000-0000-0000-0000-000000000009' and ended_at is null) then raise exception 'Completion left a running timer';end if;
end $$;
-- A purely automatic phase is not exempt. Reopening it manually must
-- retain its automatic provenance, without changing the existing fixture.
savepoint mixed_station_provenance;
do $$declare phases jsonb;begin
 phases:=production_effective_phases('90000000-0000-0000-0000-000000000009',
 (select j from erp_snapshots s,jsonb_array_elements(s.payload->'jobs') j
 where s.company_id='90000000-0000-0000-0000-000000000009' and j->>'id'='progress'));
 if not exists(select 1 from jsonb_array_elements(phases) ph where ph->>'id'='polish'
  and ph->'manualOnlyStationWork'='false'::jsonb) then
  raise exception 'Automatic phase lost station provenance';end if;
end $$;
set request.jwt.claim.sub='00000000-0000-0000-0000-000000000002';
set local role authenticated;
select production_manual_start('90000000-0000-0000-0000-000000000009','progress','polish');
reset role;
do $$declare phases jsonb;begin
 phases:=production_effective_phases('90000000-0000-0000-0000-000000000009',
 (select j from erp_snapshots s,jsonb_array_elements(s.payload->'jobs') j
 where s.company_id='90000000-0000-0000-0000-000000000009' and j->>'id'='progress'));
 if not exists(select 1 from jsonb_array_elements(phases) ph where ph->>'id'='polish'
  and ph->'manualWorkTracked'='true'::jsonb and ph->'manualOnlyStationWork'='false'::jsonb) then
  raise exception 'Mixed work incorrectly exempted from station reservation';end if;
end $$;
rollback to savepoint mixed_station_provenance;
release savepoint mixed_station_provenance;
-- Reopening preserves the old signature and blocks obsolete automatic successors.
set request.jwt.claim.sub='00000000-0000-0000-0000-000000000002';
set local role authenticated;
select production_manual_start('90000000-0000-0000-0000-000000000009','progress','body');
select production_manual_start('90000000-0000-0000-0000-000000000009','progress','body');
reset role;
do $$begin
 if (select count(*) from production_phase_check_history where company_id='90000000-0000-0000-0000-000000000009')<>1 then raise exception 'Previous signature lost or duplicated';end if;
 if exists(select 1 from production_phase_checks where company_id='90000000-0000-0000-0000-000000000009' and phase_id='body') then raise exception 'Obsolete signature still current';end if;
end $$;
set local role authenticated;
select production_complete_phase('90000000-0000-0000-0000-000000000009','progress','body');
-- Synthetic phases absent from a legacy quote can be explicitly signed and imported by the planner.
select production_manual_start('90000000-0000-0000-0000-000000000009','legacy-extra','manual-phase:polishing');
select production_complete_phase('90000000-0000-0000-0000-000000000009','legacy-extra','manual-phase:polishing');
set request.jwt.claim.sub='00000000-0000-0000-0000-000000000001';
do $$declare state jsonb;begin
 state:=production_planning_state('90000000-0000-0000-0000-000000000009');
 if not exists(select 1 from jsonb_array_elements(state->'phaseStates') e where e->>'jobId'='legacy-extra' and e->'phase'->>'id'='manual-phase:polishing' and e->'phase'->>'status'='Completata' and e->'phase'->>'notRequired'='false' and e->'phase'->'manualOnlyStationWork'='true'::jsonb) then raise exception 'Nightly/office state omitted signed extra or manual station provenance';end if;
 if jsonb_array_length(state->'checks')<>4 then raise exception 'Canonical checks missing';end if;
end $$;
reset role;
do $$begin
 if (select payload->'estimates'->0->>'total' from erp_snapshots where company_id='90000000-0000-0000-0000-000000000009')<>'122' then raise exception 'Estimate changed';end if;
 if exists(select 1 from production_live_jobs where company_id='90000000-0000-0000-0000-000000000009' and initial_budget<>120) then raise exception 'Frozen budget changed';end if;
 if has_table_privilege('authenticated','production_phase_check_history','select') or has_function_privilege('authenticated','production_phase_definitions(uuid)','execute') then raise exception 'Internal state exposed';end if;
end $$;
-- A manual row remains visible to its operator even when automatic Start is unavailable.
update erp_snapshots set payload=jsonb_set(jsonb_set(jsonb_set(
 payload,'{jobs,0,phases}', payload->'jobs'->0->'phases'||
 '[{"id":"manual-only","name":"Verniciatura","estimatedMinutes":30,"status":"Da fare","cycleOrder":12}]'::jsonb),
 '{operatorPrograms,0,operatorId}','"a"'),
 '{operatorPrograms,0,tasks}','[
 {"id":"office-manual:test","jobId":"progress","plate":"PROGRESS","phaseId":"manual-only","phaseName":"Verniciatura","startAt":"2026-10-28T08:00:00Z","endAt":"2026-10-28T09:00:00Z"}
 ]') where company_id='90000000-0000-0000-0000-000000000009';
set request.jwt.claim.sub='00000000-0000-0000-0000-000000000002';
set local role authenticated;
do $$declare feed jsonb;begin
 feed:=production_live_feed('90000000-0000-0000-0000-000000000009');
 if feed->'program'->0->>'id' is distinct from 'office-manual:test'
    or feed->'program'->0->>'phaseId' is distinct from 'manual-only'
    or feed->'program'->0->>'ready' is distinct from 'false' then
   raise exception 'Manual program was hidden or incorrectly made startable: %',feed->'program';
 end if;
end $$;
reset role;
set request.jwt.claim.sub='00000000-0000-0000-0000-000000000004';
set local role authenticated;
do $$begin
 begin
  perform production_complete_phase('90000000-0000-0000-0000-000000000009','progress','body');raise exception 'Foreign signature allowed';
 exception when insufficient_privilege then null;end;
end $$;
reset role;
rollback;
-- Exercise the targeted rollback after all synthetic vehicle writes rolled back.
-- This is not a production backup; it verifies restoration of the changed function.
begin;
do $restore$
declare saved record;
begin
 select * into strict saved from station_provenance_rollback_fixture;
 execute saved.original_definition;
 if not exists (
  select 1 from pg_proc
  where oid='public.production_effective_phases(uuid,jsonb)'::regprocedure
    and pg_get_functiondef(oid)=saved.original_definition
    and proowner=saved.proowner and proacl is not distinct from saved.proacl
 ) then raise exception 'Station provenance rollback did not restore original definition and permissions'; end if;
 if position('manualOnlyStationWork' in saved.original_definition)>0 then
  raise exception 'Rollback fixture was already patched'; end if;
end $restore$;
rollback;
-- Rolling back the rollback exercise leaves the migrated function in place
-- for later CI suites, with no change to the original fixture data.
do $$begin
 if position('manualOnlyStationWork' in pg_get_functiondef('public.production_effective_phases(uuid,jsonb)'::regprocedure))=0 then
  raise exception 'Rollback exercise did not preserve the migrated CI state';end if;
end $$;
drop table station_provenance_rollback_fixture;
