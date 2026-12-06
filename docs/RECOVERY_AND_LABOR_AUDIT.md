# Release gates: consuntivi (#260) and recovery (#254/#238/#240/#259)

## Distinguish the three different quantities

- `production_live_segments.rate` is the recorded **budget burn rate** at timer start. The deployed `prepareLiveJob` builds it as `quoteStructureRate + quoteOperatorRate`; the server copies it into each segment. It is not a dated payroll rate. Do not feed it into a direct labour margin ledger that already budgets overhead.
- `production_live_jobs.operator_rates` is a preparation snapshot; an equality with the segment rate today is a useful consistency check, not independent historical cost evidence.
- `closedJobMargin` can estimate a direct labour amount using current operator settings where attribution and time are known. Until a dated cost source is available, retain the provisional flag and never replace missing rates or time by zero. A signed phase's aggregated tablet seconds must not be added again to the underlying segments.

### Owner decision — 2026-12-06

Use the operator's configured direct hourly cost (external-extra cost where applicable) when dated historical costs are absent. The resulting labour and margin remain explicitly estimated; this does not block release, and no external payroll statement is required. Do not invent rates, substitute the all-in timer rate, overwrite past records, or silently price unattributed time. The existing closedJobMargin, delivery summary, planner vehicle margins and monthly ledger implement this fallback. Read-only audit on 2026-12-06: 5 configured operators, all 5 with positive direct costs, and all 5 distinct operator identities in closed segments match exactly one configured positive-cost operator in their company. This verifies availability, not historical accuracy or completeness of all archived work. The separate real backup/isolated restore gate remains mandatory.

### Repeatable read-only database audit (aggregate counts only)

Run on the source with a read-only role/transaction. No row identifiers, names, plates, salaries or actual costs are exported. Do not join across tenants. Non-positive/non-finite rates, invalid intervals, missing or ambiguous rate mappings, overlaps and mismatched time coverage require separate investigation; none justifies rewriting history.

```sql
BEGIN READ ONLY;
WITH s AS (
  SELECT * FROM public.production_live_segments WHERE ended_at IS NOT NULL
), matched AS (
  SELECT s.*, j.approved_at, j.job_id AS prepared_job,
    (SELECT count(*) FROM jsonb_array_elements(j.operator_rates) r
      WHERE r->>'id'=s.operator_id) AS n_rates,
    (SELECT max((r->>'rate')::numeric) FROM jsonb_array_elements(j.operator_rates) r
      WHERE r->>'id'=s.operator_id) AS current_rate
  FROM s LEFT JOIN public.production_live_jobs j
    ON j.company_id=s.company_id AND j.job_id=s.job_id
)
SELECT count(*) AS closed_segments,
       count(DISTINCT (company_id,job_id)) AS covered_jobs,
       count(*) FILTER (WHERE rate>0 AND rate NOT IN ('NaN'::numeric,'Infinity'::numeric)) AS positive_finite_rate,
       count(*) FILTER (WHERE ended_at<=started_at) AS invalid_duration,
       count(*) FILTER (WHERE prepared_job IS NULL) AS no_preparation,
       count(*) FILTER (WHERE n_rates<>1) AS missing_or_ambiguous_operator_rate,
       count(*) FILTER (WHERE current_rate=rate) AS equal_current_budget_rate,
       count(*) FILTER (WHERE current_rate<>rate) AS changed_budget_rate,
       count(*) FILTER (WHERE approved_at>started_at) AS latest_approval_after_start,
       (SELECT count(*) FROM s a JOIN s b
        ON a.company_id=b.company_id AND a.operator_id=b.operator_id AND a.id<b.id
       AND a.started_at<b.ended_at AND b.started_at<a.ended_at) AS overlapping_pairs
FROM matched;

WITH s AS (
  SELECT company_id,job_id,phase_id,count(*) AS segments,
         sum(extract(epoch FROM ended_at-started_at)) AS seconds
  FROM public.production_live_segments WHERE ended_at IS NOT NULL
  GROUP BY 1,2,3
), c AS (
  SELECT company_id,job_id,phase_id,worked_seconds,checked_at
  FROM public.production_phase_checks
), pairs AS (
  SELECT s.*,c.worked_seconds,c.checked_at
  FROM s LEFT JOIN c USING(company_id,job_id,phase_id)
)
SELECT count(*) AS segment_groups,
       count(*) FILTER (WHERE phase_id IS NULL) AS no_phase,
       count(*) FILTER (WHERE checked_at IS NULL) AS no_current_check,
       count(*) FILTER (WHERE checked_at IS NOT NULL AND abs(seconds-worked_seconds)<=1) AS match_seconds,
       count(*) FILTER (WHERE checked_at IS NOT NULL AND abs(seconds-worked_seconds)>1) AS mismatch_seconds,
       (SELECT count(*) FROM c LEFT JOIN s USING(company_id,job_id,phase_id)
        WHERE s.segments IS NULL) AS checks_without_segments
FROM pairs;
-- Compare the tablet assignment projection in the office snapshot with raw closed segments.
-- Matching pairs are two representations of the same work, not two expenses.
WITH phases AS (
  SELECT e.company_id, j->>'id' AS job_id, p->>'id' AS phase_id, p
  FROM public.erp_snapshots e
  CROSS JOIN LATERAL jsonb_array_elements(coalesce(e.payload->'jobs','[]')) j
  CROSS JOIN LATERAL jsonb_array_elements(coalesce(j->'phases','[]')) p
), s AS (
  SELECT company_id,job_id,phase_id,operator_id,
         sum(extract(epoch FROM ended_at-started_at)) AS seconds
  FROM public.production_live_segments
  WHERE ended_at IS NOT NULL GROUP BY 1,2,3,4
), t AS (
  SELECT p.company_id,p.job_id,p.phase_id,substring(a->>'id' FROM 8) AS operator_id,
         count(*) AS assignment_count,
         sum(CASE WHEN jsonb_typeof(a->'workedMinutes')='number'
             THEN (a->>'workedMinutes')::numeric*60 END) AS seconds
  FROM phases p
  CROSS JOIN LATERAL jsonb_array_elements(coalesce(p.p->'operatorAssignments','[]')) a
  WHERE a->>'id' LIKE 'tablet:%' AND a->>'activityStatus'='Concluso'
  GROUP BY 1,2,3,4
), pairs AS (
  SELECT s.seconds AS segment_seconds,t.seconds AS mirror_seconds,t.assignment_count
  FROM s FULL JOIN t USING(company_id,job_id,phase_id,operator_id)
)
SELECT count(*) AS operator_phase_groups,
       count(*) FILTER (WHERE segment_seconds IS NOT NULL AND mirror_seconds IS NOT NULL
                         AND abs(segment_seconds-mirror_seconds)<=1) AS matched_mirror,
       count(*) FILTER (WHERE segment_seconds IS NOT NULL AND mirror_seconds IS NOT NULL
                         AND abs(segment_seconds-mirror_seconds)>1) AS differing_mirror,
       count(*) FILTER (WHERE segment_seconds IS NOT NULL AND mirror_seconds IS NULL) AS no_closed_office_mirror,
       count(*) FILTER (WHERE segment_seconds IS NULL AND mirror_seconds IS NOT NULL) AS mirror_without_segment,
       count(*) FILTER (WHERE assignment_count>1) AS repeated_mirror_identity
FROM pairs;
ROLLBACK;
```

A missing check can indicate work still in progress or reopened; a check without segments can be legacy or office work. Inspect recorded provenance, not assumptions. These checks cover closed server segments and current signatures, not all office work, archived jobs or documentary employee costs. Reconcile those independently by stable operator identity, date and cost basis. Do not certify a historical margin merely because the above queries find no overlaps.

## Isolated logical recovery procedure (release gate, not evidence of completion)

Use an authorized local workstation or dedicated private offline machine, not a GitHub runner or a physical Supabase clone. No paid project is required. References: [Supabase backups](https://supabase.com/docs/guides/platform/backups), [CLI backup/restore](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore), [pg_dump](https://www.postgresql.org/docs/current/app-pgdump.html).

1. Identify PostgreSQL version, enabled extensions, roles, schemas, table counts, storage dependencies and scheduled jobs with read-only metadata queries. Coordinate a consistent snapshot; the export itself reads production, but the subsequent restore must not contact it. Never reset a working password just for a test.
2. On the authorized machine, use a protected local connection configuration or password prompt to obtain a logical dump with a compatible pg_dump client. Prefer a single consistent custom-format database dump where permissions allow; separately capture required role definitions and external Storage objects. Encrypt the files, checksum them, restrict access. Never put the dump, password, URL with credentials, auth rows, storage objects, or real vehicle records in GitHub or chat. Supabase CLI exports have managed-schema exclusions; explicitly inventory those exclusions and any inaccessible roles/objects. Do not call a partial export a full backup.
3. Before restoring, provision a disposable local Supabase-compatible PostgreSQL environment with matching major version and necessary extensions. Preload images before disconnecting. Deny all outbound networking at the machine/container level (including DNS and production API/database); do not attach production credentials. Keep cron workers and HTTP dispatch workers disabled, and do not start an application, Edge Functions, or queue consumers with production configuration. Inspect the archive table of contents with `pg_restore --list`. Preserve the original archive unchanged; if scheduled jobs or HTTP queues must be excluded from a safe restore attempt, track the exact exclusions and keep them recoverable offline. Do not mark the full gate passed if excluded objects are not separately validated.
4. Restore to a new disposable database only, with strict error handling (`pg_restore --exit-on-error` for custom archives, `psql -v ON_ERROR_STOP=1` for reviewed SQL). Resolve extension/role compatibility locally; do not silently discard errors, ACLs or RLS. Check row counts, constraints, sequences, ownership, grants, RLS, functions, migrations, auth dependencies, and representative ERP integrity against a consistent source inventory. Validate storage separately where used. Record version, timestamp, archive hash, restore result, exact exclusions, and local smoke-test results without personal data.
5. Exercise the release migration and rollback on a **separate synthetic fixture** with no production connection. Test the tablet START/manual-station flows, both planners, finance and navigation as part of CI. A synthetic restore/rollback test is useful but does not prove that the real logical backup is restorable. The current connector cannot export a complete logical archive or restore it in a local PostgreSQL instance; this step requires the authorized local environment and a verified archive.
6. Only after recoverability, compatibility and CI are confirmed: review stacked PR ancestry, deploy coordinated SQL + both planner functions + Pages; verify deployed commit, migration/function versions and safe read-only operational indicators. Do not insert synthetic records into production or modify real vehicles for testing. If verification fails, use the reviewed rollback procedure and do not claim completion.
