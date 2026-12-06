-- Emergency rollback ONLY for 20261205210000_margin_planning_claim_vehicle_work.
-- Restore previous compatible planner bundles before running this script.
-- Verify recoverable full backup, stop planner dispatch and inspect later migrations.
-- Not an automatic migration. Does not delete or update ERP data or migration history.
begin;
do $$
begin
 if to_regprocedure('public.production_nightly_claim_before_margin_feed(uuid,text)') is null
 or to_regprocedure('public.production_completion_claim_before_margin_feed(uuid,text,bigint)') is null
 or to_regprocedure('public.production_margin_claim_vehicle_work(uuid,jsonb)') is null
 or to_regprocedure('public.production_nightly_claim(uuid,text)') is null
 or to_regprocedure('public.production_completion_claim(uuid,text,bigint)') is null then
  raise exception 'Expected margin-feed migration objects absent; abort rollback';
 end if;
 if position('production_nightly_claim_before_margin_feed' in
  pg_get_functiondef('public.production_nightly_claim(uuid,text)'::regprocedure))=0
 or position('production_completion_claim_before_margin_feed' in
  pg_get_functiondef('public.production_completion_claim(uuid,text,bigint)'::regprocedure))=0 then
  raise exception 'Claim functions no longer match margin-feed wrapper; abort rollback';
 end if;
end $$;
-- RESTRICT is intentional: if later code depends on a wrapper, abort atomically.
drop function public.production_nightly_claim(uuid,text);
drop function public.production_completion_claim(uuid,text,bigint);
alter function public.production_nightly_claim_before_margin_feed(uuid,text) rename to production_nightly_claim;
alter function public.production_completion_claim_before_margin_feed(uuid,text,bigint) rename to production_completion_claim;
revoke all on function public.production_nightly_claim(uuid,text) from public,anon,authenticated;
revoke all on function public.production_completion_claim(uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.production_nightly_claim(uuid,text) to service_role;
grant execute on function public.production_completion_claim(uuid,text,bigint) to service_role;
drop function public.production_margin_claim_vehicle_work(uuid,jsonb);
notify pgrst,'reload schema';
commit;
