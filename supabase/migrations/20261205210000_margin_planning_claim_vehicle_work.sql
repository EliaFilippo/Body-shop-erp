begin;
-- Supply the same read-only vehicle-hours feed as the office state RPC.
-- The old claims still perform all secret, company, lease and revision checks.
-- Only service_role can invoke the public claims; the feed remains private.
create or replace function public.production_margin_claim_vehicle_work(p_company_id uuid,p_claim jsonb)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
 if p_claim is null then return null;end if;
 if jsonb_typeof(p_claim->'payload'->'plannerSettings'->'monthlyMarginCarry') is distinct from 'object'
  or jsonb_typeof(p_claim->'state') is distinct from 'object'
  or nullif(p_claim->'state'->>'serverNow','') is null then
  return p_claim;
 end if;
 return jsonb_set(p_claim,'{state,vehicleWork}',production_federica_vehicle_work(p_company_id,(p_claim->'state'->>'serverNow')::timestamptz));
end $$;
revoke all on function public.production_margin_claim_vehicle_work(uuid,jsonb) from public,anon,authenticated,service_role;

do $$begin
 if to_regprocedure('public.production_nightly_claim_before_margin_feed(uuid,text)') is null then
  alter function public.production_nightly_claim(uuid,text) rename to production_nightly_claim_before_margin_feed;
 end if;
 if to_regprocedure('public.production_completion_claim_before_margin_feed(uuid,text,bigint)') is null then
  alter function public.production_completion_claim(uuid,text,bigint) rename to production_completion_claim_before_margin_feed;
 end if;
end $$;
revoke all on function public.production_nightly_claim_before_margin_feed(uuid,text) from public,anon,authenticated,service_role;
revoke all on function public.production_completion_claim_before_margin_feed(uuid,text,bigint) from public,anon,authenticated,service_role;

create or replace function public.production_nightly_claim(p_company_id uuid,p_secret text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
 return production_margin_claim_vehicle_work(p_company_id,production_nightly_claim_before_margin_feed(p_company_id,p_secret));
end $$;
revoke all on function public.production_nightly_claim(uuid,text) from public,anon,authenticated;
grant execute on function public.production_nightly_claim(uuid,text) to service_role;

create or replace function public.production_completion_claim(p_company_id uuid,p_secret text,p_expires bigint)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
 return production_margin_claim_vehicle_work(p_company_id,production_completion_claim_before_margin_feed(p_company_id,p_secret,p_expires));
end $$;
revoke all on function public.production_completion_claim(uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.production_completion_claim(uuid,text,bigint) to service_role;
notify pgrst,'reload schema';
commit;
