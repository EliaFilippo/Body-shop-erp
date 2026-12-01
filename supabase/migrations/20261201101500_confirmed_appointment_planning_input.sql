begin;
-- The appointment confirmation is an independent scheduling input.
do $migration$
declare body text;
begin
 body := pg_get_functiondef('public.production_completion_input_hash(jsonb)'::regprocedure);
 if position('''appointmentConfirmed''' in body) = 0 then
  if position('''requestedDeliveryDate'',v->''requestedDeliveryDate''' in body) = 0 then
   raise exception 'Expected planner input signature not found';
  end if;
  body := replace(body, '''requestedDeliveryDate'',v->''requestedDeliveryDate''', '''requestedDeliveryDate'',v->''requestedDeliveryDate'',''appointmentConfirmed'',v->''appointmentConfirmed''');
  execute body;
 end if;
end $migration$;
-- Preserve confirmed dates even if an old browser or a planner writes the snapshot.
create or replace function public.guard_confirmed_vehicle_appointments()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare previous jsonb; revised jsonb;
begin
 if new.payload->'vehicles' is not distinct from old.payload->'vehicles' then return new; end if;
 for previous in select value from jsonb_array_elements(coalesce(old.payload->'vehicles','[]'::jsonb))
  where value->'appointmentConfirmed'='true'::jsonb
 loop
  select value into revised from jsonb_array_elements(coalesce(new.payload->'vehicles','[]'::jsonb))
   where value->>'id'=previous->>'id';
  -- Vehicle deletion remains subject to existing archive policies.
  if revised is null then continue; end if;
  if revised->'scheduledStartDate' is distinct from previous->'scheduledStartDate'
     or revised->'requestedDeliveryDate' is distinct from previous->'requestedDeliveryDate'
     or (revised->'appointmentConfirmed' is distinct from 'true'::jsonb
         and revised->'appointmentConfirmed' is distinct from 'false'::jsonb) then
   raise exception 'Sblocca prima l’appuntamento confermato.' using errcode='23514';
  end if;
  if revised->'appointmentConfirmed'='false'::jsonb and not public.is_office_company_member(old.company_id) then
   raise exception 'Solo l’ufficio può sbloccare un appuntamento.' using errcode='42501';
  end if;
 end loop;
 return new;
end $$;
revoke all on function public.guard_confirmed_vehicle_appointments() from public;
drop trigger if exists protect_confirmed_vehicle_appointments on public.erp_snapshots;
create trigger protect_confirmed_vehicle_appointments before update on public.erp_snapshots
 for each row execute function public.guard_confirmed_vehicle_appointments();
commit;
