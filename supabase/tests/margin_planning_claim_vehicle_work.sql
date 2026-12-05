\set ON_ERROR_STOP on
\ir ../migrations/20261111184500_federica_vehicle_work.sql
\ir ../migrations/20261205210000_margin_planning_claim_vehicle_work.sql
\ir ../migrations/20261205210000_margin_planning_claim_vehicle_work.sql
begin;
insert into companies(id,name) values('9b000000-0000-0000-0000-000000000001','Margin claim fixture');
insert into erp_snapshots(company_id,revision,payload,updated_by)
values('9b000000-0000-0000-0000-000000000001',1,
'{"jobs":[],"vehicles":[],"plannerSettings":{"operators":[{"id":"f","name":"Federica","active":true}],"monthlyMarginCarry":{"startMonth":"2026-12","openingCarry":0,"months":[]}},"operatorPrograms":[]}',
'00000000-0000-0000-0000-000000000001');
do $$declare company uuid:='9b000000-0000-0000-0000-000000000001';claim jsonb;legacy jsonb:='{"state":{"serverNow":"2026-12-04T10:00:00Z"}}';begin
 claim:=production_margin_claim_vehicle_work(company,'{"id":"fixture","payload":{"plannerSettings":{"monthlyMarginCarry":{}}},"state":{"serverNow":"2026-12-04T10:00:00Z","entries":[]}}');
 if claim->'state'->'vehicleWork' is distinct from '[]'::jsonb or claim->>'id' is distinct from 'fixture' then
  raise exception 'Missing or destructive vehicle-work enrichment';
 end if;
 if production_margin_claim_vehicle_work(company,legacy) is distinct from legacy then raise exception 'Legacy claim unexpectedly changed';end if;
 if production_margin_claim_vehicle_work(company,null) is not null then raise exception 'Null claim converted to work';end if;
 if has_function_privilege('authenticated','production_margin_claim_vehicle_work(uuid,jsonb)','execute')
 or has_function_privilege('service_role','production_margin_claim_vehicle_work(uuid,jsonb)','execute')
 or has_function_privilege('service_role','production_nightly_claim_before_margin_feed(uuid,text)','execute')
 or has_function_privilege('service_role','production_completion_claim_before_margin_feed(uuid,text,bigint)','execute')
 or has_function_privilege('authenticated','production_nightly_claim(uuid,text)','execute')
 or has_function_privilege('authenticated','production_completion_claim(uuid,text,bigint)','execute')
 then raise exception 'Private feed or raw claim exposed';end if;
end $$;
insert into production_nightly_settings(company_id,run_hour,secret_hash)
values('9b000000-0000-0000-0000-000000000001',least(20,extract(hour from clock_timestamp() at time zone 'Europe/Rome')::int),encode(sha256(convert_to(repeat('c',64),'UTF8')),'hex'));
set local role service_role;
do $$declare company uuid:='9b000000-0000-0000-0000-000000000001';claim jsonb;begin
 if production_nightly_claim(company,'wrong') is not null then raise exception 'Invalid nightly secret accepted';end if;
 if production_completion_claim(company,repeat('a',64),1) is not null then raise exception 'Expired completion secret accepted';end if;
 claim:=production_nightly_claim(company,repeat('c',64));
 if jsonb_typeof(claim->'state'->'vehicleWork') is distinct from 'array' then raise exception 'Authorized nightly claim did not include vehicle work';end if;
 if production_nightly_claim(company,repeat('c',64)) is not null then raise exception 'Nightly claim bypassed lease';end if;
end $$;
reset role;
rollback;
