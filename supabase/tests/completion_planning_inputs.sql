\set ON_ERROR_STOP on
\ir ../migrations/20261030071151_completion_planning_inputs.sql
\ir ../migrations/20261201101500_confirmed_appointment_planning_input.sql
begin;
do $$declare base jsonb;progress jsonb;begin
 base:='{"plannerSettings":{},"vehicles":[{"id":"v","status":"Accettata","workedHours":0}],"jobs":[{"id":"j","status":"Pianificata","phases":[{"id":"p","name":"Lattoneria","estimatedMinutes":60,"status":"Da fare","operatorAssignments":[]}]}]}';
 progress:=jsonb_set(jsonb_set(jsonb_set(jsonb_set(base,'{vehicles,0,workedHours}','1'),'{vehicles,0,status}','"In lavorazione"'),'{jobs,0,status}','"In lavorazione"'),'{jobs,0,phases,0,operatorAssignments}','[{"id":"tablet:a","operatorName":"A","activityStatus":"Concluso","workedMinutes":50}]');
 if production_completion_input_hash(base)=production_completion_input_hash(jsonb_set(base,'{vehicles,0,appointmentConfirmed}','true')) then raise exception 'Appointment confirmation ignored';end if;
 if production_completion_input_hash(base)<>production_completion_input_hash(progress) then raise exception 'Timer polling would replan';end if;
 if production_completion_input_hash(base)=production_completion_input_hash(jsonb_set(base,'{jobs,0,phases,0,estimatedMinutes}','120')) then raise exception 'Changed allowance ignored';end if;
 if production_completion_input_hash(base)=production_completion_input_hash(jsonb_set(base,'{jobs,0,status}','"Consegnata"')) then raise exception 'Delivery ignored';end if;
end $$;
insert into companies(id,name) values('95000000-0000-0000-0000-000000000009','Input isolation fixture');
insert into erp_snapshots(company_id,revision,payload,updated_by) values('95000000-0000-0000-0000-000000000009',10,'{"customers":[],"jobs":[],"vehicles":[],"plannerSettings":{"operators":[]},"operatorPrograms":[]}','00000000-0000-0000-0000-000000000001');
insert into production_completion_worker(singleton,endpoint,secret_hash) values(true,'https://example.invalid',encode(sha256(convert_to(repeat('a',64),'UTF8')),'hex'));
select production_completion_enqueue('95000000-0000-0000-0000-000000000009');
do $$declare claim jsonb;plan jsonb;begin
 claim:=production_completion_claim('95000000-0000-0000-0000-000000000009',repeat('a',64));
 update erp_snapshots set revision=revision+1,payload=jsonb_set(payload,'{customers}','[{"id":"new-customer"}]') where company_id='95000000-0000-0000-0000-000000000009';
 plan:=jsonb_build_object('generation',(claim->>'generation')::bigint,'generatedAt',clock_timestamp(),'operatorPrograms','[]'::jsonb,'plannerAssignments','[]'::jsonb,'forecasts','[]'::jsonb);
 if not production_completion_commit('95000000-0000-0000-0000-000000000009',(claim->>'id')::uuid,(claim->>'generation')::bigint,10,plan) then raise exception 'Unrelated office save discarded plan';end if;
 if (select revision from erp_snapshots where company_id='95000000-0000-0000-0000-000000000009')<>11 then raise exception 'Office revision changed';end if;
 if (select payload->'customers' from erp_snapshots where company_id='95000000-0000-0000-0000-000000000009')<>'[{"id":"new-customer"}]'::jsonb then raise exception 'Office save lost';end if;
end $$;
-- Isolated fixture: the server preserves confirmed dates, permits forecasts,
-- and requires an authorized explicit unlock before changing dates.
insert into company_members(company_id,user_id,display_name,role)
 values('95000000-0000-0000-0000-000000000009','00000000-0000-0000-0000-000000000001','Appointment fixture','owner');
set local request.jwt.claim.sub='00000000-0000-0000-0000-000000000001';
update erp_snapshots set payload=jsonb_set(payload,'{vehicles}','[{"id":"appointment","appointmentConfirmed":true,"scheduledStartDate":"2026-12-02","requestedDeliveryDate":"2026-12-03","calculatedDeliveryDate":"2026-12-10"}]')
 where company_id='95000000-0000-0000-0000-000000000009';
do $$begin
 begin
  update erp_snapshots set payload=jsonb_set(payload,'{vehicles,0,requestedDeliveryDate}','"2026-12-11"') where company_id='95000000-0000-0000-0000-000000000009';
  raise exception 'Locked appointment moved';
 exception when check_violation then null;end;
 begin
  update erp_snapshots set payload=payload #- '{vehicles,0,appointmentConfirmed}' where company_id='95000000-0000-0000-0000-000000000009';
  raise exception 'Old client removed lock';
 exception when check_violation then null;end;
 update erp_snapshots set payload=jsonb_set(payload,'{vehicles,0,calculatedDeliveryDate}','"2026-12-12"') where company_id='95000000-0000-0000-0000-000000000009';
end $$;
set local request.jwt.claim.sub='00000000-0000-0000-0000-000000000002';
do $$begin
 begin
  update erp_snapshots set payload=jsonb_set(payload,'{vehicles,0,appointmentConfirmed}','false') where company_id='95000000-0000-0000-0000-000000000009';
  raise exception 'Unauthorized appointment unlock';
 exception when insufficient_privilege then null;end;
end $$;
set local request.jwt.claim.sub='00000000-0000-0000-0000-000000000001';
update erp_snapshots set payload=jsonb_set(payload,'{vehicles,0,appointmentConfirmed}','false') where company_id='95000000-0000-0000-0000-000000000009';
update erp_snapshots set payload=jsonb_set(payload,'{vehicles,0,requestedDeliveryDate}','"2026-12-11"') where company_id='95000000-0000-0000-0000-000000000009';
do $$begin
 if (select payload#>>'{vehicles,0,requestedDeliveryDate}' from erp_snapshots where company_id='95000000-0000-0000-0000-000000000009') is distinct from '2026-12-11' then raise exception 'Unlocked date did not save';end if;
end $$;
rollback;
