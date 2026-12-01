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
commit;
