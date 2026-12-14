set local lock_timeout = '2s';
set local statement_timeout = '8s';

-- The live feed repeatedly reads segments by company, job and phase.
-- Rollback: drop index public.production_segments_company_job_phase_idx.
create index if not exists production_segments_company_job_phase_idx
  on public.production_live_segments (company_id, job_id, phase_id);
