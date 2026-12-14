import { authenticatedCloudFetch, ensureCloudSession } from './cloudSession'
import { loadProductionArchive } from './productionArchive'
import type { ErpData, EstimateLine, RepairJob } from '../types'
import type { CloudAuthConfig, CloudAuthSession } from './cloudAuth'
import { quoteOperatorRate, quoteStructureRate } from './quoteHourBudget'

export interface LiveClock {
  jobId: string; coneNumber?: number | null; plate: string; number: string; remainingSeconds: number | null;
  remainingPercent: number; activeCount: number; ownStatus: 'running' | 'paused' | 'finished' | null;
  operators: { name: string; status: string }[];
  overrunSeconds?: number; ownRemainingSeconds?: number | null; ownBurnFactor?: number; ownPhaseId?: string | null;
  manualStartAllowed?: boolean; dutiesFiltered?: boolean; phases?: LivePhase[];
  tasks?: { id: string; description: string; panel?: string; quantity: number }[];
}
type PhaseClock = Pick<LiveClock, 'remainingSeconds' | 'remainingPercent' | 'activeCount' | 'overrunSeconds' | 'ownRemainingSeconds' | 'ownBurnFactor'>
export interface LivePhase {
  id: string; name: string; status: string; notRequired: boolean
  checkedBy: string | null; checkedAt: string | null; canComplete: boolean; blockedReason?: string
  manualWorkTracked?: boolean; manualExtra?: boolean; remainingTimeUnknown?: boolean; automaticAllowed?: boolean
  standardClock?: PhaseClock & { label: string | null; totalMinutes: number }
  clock?: PhaseClock
  sharedAssignedTime?: boolean
  operatorTimes?: { operatorId: string; name: string; seconds: number; running: boolean }[]
}
export interface HoursDay { date: string; workedSeconds: number; plannedSeconds: number | null; ordinarySeconds: number | null; extraSeconds: number | null; running: boolean; artisan?: boolean; overtimeGraceSeconds?: number }
export interface HoursReport {
  operatorId: string; name: string; serverNow: string; from: string; to: string; days: HoursDay[];
  workedSeconds: number; ordinarySeconds: number | null; extraSeconds: number | null; unconfigured: boolean;
}
export interface OperatorActivity { kind: 'cleaning' | 'coffee' | null; elapsedSeconds: number; cleaningSeconds: number; coffeeSeconds: number }
export interface DayContinuation { canContinue:boolean; ordinaryEndMinute:number|null; untilMinute:number|null; date:string }
export interface LiveFeed {
 deliveryForecasts?:Array<{vehicleId:string;jobId:string;date:string|null;endAt:string|null}>;planningUpdatedAt?:string|null;
  manualSelection?: boolean;
  dayContinuation?: DayContinuation | null;
  activity?: OperatorActivity | null;
  companyId: string; serverNow: string; role: 'owner' | 'office' | 'production';
  operatorName: string | null; jobs: LiveClock[];
  members: { userId: string; name: string; operatorId: string | null }[];
  today?: HoursReport | null;
  staff?: { operatorId: string; name: string; today: HoursReport }[];
  program?: { updatedFromManual?:boolean; id: string; jobId: string; coneNumber?: number | null; plate: string; phaseId: string; phaseName: string; startAt: string; endAt: string; ready: boolean; panels: string[] }[];
}

export async function refreshProductionSession(session: CloudAuthSession, config: CloudAuthConfig): Promise<CloudAuthSession> {
  return ensureCloudSession(session, config, fetch, true)
}

/** Fast manual phases and catalog services are internal labour, even in legacy category "altre". */
export function isProductionLabourLine(line:EstimateLine) {
 if(['carrozzeria','verniciatura','meccanica'].includes(line.category))return true
 if(line.category!=='altre')return false
 return Boolean(line.manualFastLine || line.manualPhaseTimes?.some(time=>time.minutes>0&&time.phase)
  || line.minorDamageTimes || line.standardWorkId?.startsWith('elias-listino:'))
}

/** A budget is approved once by the office and frozen when the first operator starts. */
export function prepareLiveJob(data: Pick<ErpData,'plannerSettings'>, job: RepairJob) {
  if (['Consegnata', 'Annullata'].includes(job.status)) throw new Error('La commessa è chiusa.')
  const structure = quoteStructureRate(data.plannerSettings)
  if (structure.error) throw new Error(structure.error)
  const operators = data.plannerSettings.operators.filter(o => o.active).map(o => {
    const cost = quoteOperatorRate(data.plannerSettings, o.id)
    if (cost.error) throw new Error(cost.error)
    return { id: o.id, name: o.name, rate: structure.rate + cost.rate }
  })
  if (!operators.length) throw new Error('Configura almeno un operatore attivo.')
  const percent = Math.min(100, Math.max(0, data.plannerSettings.internalCostSettings?.budgetMaterialsPercent ?? 20))
  const materials = job.lines.filter(isProductionLabourLine)
    .reduce((sum, l) => sum + Math.max(0, l.quantity * l.unitPrice - l.discount) * percent / 100, 0)
  // Materiali aggiunti manualmente hanno un costo conservato nella riga.
  // Le vecchie righe di consumo automatiche non rappresentano un acquisto extra.
  const direct = job.lines.filter(l => ['ricambi', 'servizi esterni'].includes(l.category) || (l.category === 'altre' && !isProductionLabourLine(l))
    || (l.category === 'materiali' && l.budgetDirectUnitCost !== undefined))
  // Never mistake a planned labour amount for a parts/external purchase cost.
  if (direct.some(l => l.quantity > 0 && l.unitPrice > 0 && l.budgetDirectUnitCost === undefined)) {
    throw new Error('La commessa contiene costi diretti non conservati nel preventivo. Completa il costo interno del ricambio o servizio esterno nella riga interessata.')
  }
  const directCosts = direct.reduce((sum, l) => sum + Math.max(0, l.quantity) * Math.max(0, l.budgetDirectUnitCost ?? 0), 0)
  const budget = Math.round((job.taxableAmount - materials - directCosts) * 100) / 100
  if (!Number.isFinite(budget) || budget <= 0) throw new Error('Il preventivo non lascia un budget positivo per il lavoro.')
  return { budget, materials, directCosts, revenue: job.taxableAmount, operators }
}

/** Interpolate only a recent authoritative sample; never trust the tablet's wall clock. */
export function liveCountdown(clock: LiveClock, elapsedSeconds: number) {
  const elapsed = Math.max(0, elapsedSeconds)
  const seconds = clock.remainingSeconds === null ? null : Math.max(0, clock.remainingSeconds - (clock.activeCount > 0 ? elapsed : 0))
  const percent = clock.activeCount > 0 && clock.remainingSeconds && clock.remainingSeconds > 0
    ? Math.max(0, clock.remainingPercent * (seconds ?? 0) / clock.remainingSeconds) : clock.remainingPercent
  const individualSeconds = clock.ownRemainingSeconds === undefined ? seconds : clock.ownRemainingSeconds === null ? null
    : Math.max(0, clock.ownRemainingSeconds - elapsed * (clock.ownBurnFactor ?? 0))
  // The server keeps productive segments running after zero. Extrapolate person-time only.
  const burn = clock.ownBurnFactor ?? (clock.activeCount > 0 ? 1 : 0)
  const base = clock.ownRemainingSeconds === undefined ? clock.remainingSeconds : clock.ownRemainingSeconds
  const overrunSeconds = base === null ? 0 : (clock.overrunSeconds ?? 0) + Math.max(0, elapsed * burn - base)
  return { seconds, individualSeconds, overrunSeconds, percent, warning: percent <= 20, exhausted: percent <= 0 }
}

/** Full-screen warnings belong to the logged-in employee's running technical phase. */
export function liveTimeAlert(feed: LiveFeed | null, elapsedSeconds: number, stale = false) {
 if (!feed || stale) return null
 const job = feed.jobs.find(item => item.ownStatus === 'running')
 if (!job) return null
 const phase = job.phases?.find(item => item.id === job.ownPhaseId)
 if (job.phases?.length && !phase) return null
 const source = phase?.standardClock ?? phase?.clock ?? job
 const countdown = liveCountdown({ ...job, ...source }, elapsedSeconds)
 if (countdown.individualSeconds === null || !countdown.warning) return null
 return { jobId: job.jobId, plate: job.plate, phase: phase?.standardClock?.label || phase?.name || 'Lavorazione',
  seconds: countdown.individualSeconds, overrunSeconds: countdown.overrunSeconds, exhausted: countdown.exhausted }
}

/** Productive time only: one running segment per operator, pauses excluded. */
export function interpolateHours(report: HoursReport, elapsedSeconds: number) {
  const elapsed = Math.max(0, elapsedSeconds)
  const days = report.days.map(day => {
    const workedSeconds = day.workedSeconds + (day.running ? elapsed : 0)
    if (day.artisan) return { ...day, workedSeconds, ordinarySeconds: workedSeconds, extraSeconds: 0 }
    if (day.plannedSeconds === null) return { ...day, workedSeconds, ordinarySeconds: null, extraSeconds: null }
    const threshold = day.overtimeGraceSeconds ?? 0
    const plannedSeconds = threshold > 0 ? Math.round(day.plannedSeconds) : day.plannedSeconds
    const overtime = workedSeconds - plannedSeconds
    return { ...day, workedSeconds, ordinarySeconds: Math.min(workedSeconds, day.plannedSeconds),
      extraSeconds: overtime >= threshold ? overtime : 0 }
  })
  const unconfigured = days.some(d => !d.artisan && d.plannedSeconds === null && d.workedSeconds > 0)
  return { ...report, days, workedSeconds: days.reduce((sum, d) => sum + d.workedSeconds, 0), unconfigured,
    ordinarySeconds: unconfigured ? null : days.reduce((sum, d) => sum + (d.ordinarySeconds ?? 0), 0),
    extraSeconds: unconfigured ? null : days.reduce((sum, d) => sum + (d.extraSeconds ?? 0), 0) }
}

export interface PhaseCheckUpdate { jobId: string; phaseId: string; checkedBy: string; checkedAt: string; workedSeconds: number }
/** Import canonical signatures without letting an old office snapshot erase them. */
export function applyLivePhaseChecks(data: ErpData, checks: PhaseCheckUpdate[]): ErpData {
  if (!checks.length) return data
  const checksByJob = new Map<string, Map<string, PhaseCheckUpdate>>()
  for (const check of checks) {
    const phases = checksByJob.get(check.jobId) ?? new Map<string, PhaseCheckUpdate>()
    if (!phases.has(check.phaseId)) phases.set(check.phaseId, check)
    checksByJob.set(check.jobId, phases)
  }
  let changed = false
  const jobs = (data.jobs ?? []).map(job => {
    const jobChecks = checksByJob.get(job.id)
    if (!jobChecks) return job
    let jobChanged = false
    const history = [...job.history]
    const phases = job.phases.map(phase => {
      const check = jobChecks.get(phase.id)
      if (!check || !check.checkedBy || !Number.isFinite(Date.parse(check.checkedAt))) return phase
      if (phase.status === 'Completata' && phase.completedByName === check.checkedBy && phase.completedAt === check.checkedAt && phase.tabletWorkedSeconds === check.workedSeconds) return phase
      changed = true; jobChanged = true
      const historyId = `tablet:${job.id}:${phase.id}:${check.checkedAt}`
      if (!history.some(h => h.id === historyId)) history.unshift({ id: historyId, at: check.checkedAt, actor: check.checkedBy, message: `Fase ${phase.name} completata.` })
      return { ...phase, status: 'Completata' as const, completedByName: check.checkedBy, completedAt: check.checkedAt,
        endedAt: check.checkedAt, tabletWorkedSeconds: check.workedSeconds }
    })
    return jobChanged ? { ...job, phases, history } : job
  })
  return changed ? { ...data, jobs } : data
}

export async function productionRpc<T>(name: string, body: Record<string, unknown>, session: CloudAuthSession,
  config: CloudAuthConfig, fetcher: typeof fetch = fetch, signal?: AbortSignal): Promise<T> {
  const response = await authenticatedCloudFetch(`${config.url}/rest/v1/rpc/${name}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', apikey: config.anonKey, Authorization: `Bearer ${session.accessToken}` },
    body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
  }, session, config, fetcher)
  if (response.status === 401) throw new Error('Accesso scaduto. Esci e accedi di nuovo; il tempo già avviato resta registrato.')
  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    if (payload?.code === 'PGRST202') throw new Error('La produzione condivisa deve essere attivata su Supabase prima di usare i tablet.')
    throw new Error(payload?.message || `Collegamento non riuscito (HTTP ${response.status}). Verifica lo stato prima di riprovare.`)
  }

  const bodyText = await response.text()
  // These mutation RPCs are declared RETURNS void in PostgreSQL. PostgREST
  // may return a successful empty body; don't treat a committed action as a
  // parse failure or retry it. Feed/read RPCs must still return valid JSON.
  if (!bodyText.trim() && ['production_prepare_job', 'production_complete_phase',
    'production_timer_action', 'production_manual_start', 'production_start_selected_job'].includes(name)) return undefined as T
  try {
    return JSON.parse(bodyText) as T
  } catch {
    throw new Error('Risposta del server incompleta. Verifica lo stato prima di riprovare.')
  }
}

const stalePublicationMessage = 'I dati sono cambiati: aggiorna prima di confermare il budget'

// Remember budgets the server has locked because work is already recorded.
const confirmedBudgets = new WeakMap<CloudAuthSession, Map<string, Set<string>>>()

/** Runs only after a successful cloud save; timers still require the employee's Start. */
async function publishProductionRevision(data: Pick<ErpData,'plannerSettings'|'jobs'>, companyId: string, revision: number, session: CloudAuthSession, config: CloudAuthConfig) {
  const warnings: string[] = []
  const state = await productionRpc<{ revision: number; preparedJobIds: string[] } | null>(
    'production_publication_state', { p_company_id: companyId }, session, config)
  if (!state) return { warnings }
  const published = new Set(state.preparedJobIds)
  const jobs = data.jobs ?? []
  const companies = confirmedBudgets.get(session) ?? new Map<string, Set<string>>()
  const confirmed = companies.get(companyId) ?? new Set<string>()
  const openJobs = new Set(jobs.filter(job => !['Consegnata', 'Annullata'].includes(job.status)).map(job => job.id))
  for (const jobId of confirmed) if (!openJobs.has(jobId)) confirmed.delete(jobId)
  companies.set(companyId, confirmed)
  confirmedBudgets.set(session, companies)
  for (const job of jobs) {
    if (published.has(job.id) || confirmed.has(job.id) || !openJobs.has(job.id)) continue
    try {
      if (!job.phases.some(phase => !phase.notRequired && phase.name !== 'Consegna' && phase.estimatedMinutes > 0)) throw new Error('Inserisci i tempi delle fasi prima di pubblicare il lavoro.')
      const budget = prepareLiveJob(data, job)
      if (state.revision !== revision) return { warnings, stale: `${job.number}: ${stalePublicationMessage}` }
      await productionRpc('production_prepare_job', { p_company_id: companyId, p_job_id: job.id, p_revision: revision, p_budget: budget.budget, p_rates: budget.operators }, session, config)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Pubblicazione sul tablet non riuscita.'
      if (message === stalePublicationMessage) {
        return { warnings, stale: `${job.number}: ${message}` }
      }
      if (message === 'Il budget è già in uso: conservato per evitare di modificare il lavoro registrato') {
        confirmed.add(job.id)
      } else {
        warnings.push(`${job.number}: ${message}`)
      }
    }
  }
  return { warnings }
}

async function publishLatestProductionJobs(data: Pick<ErpData, 'plannerSettings' | 'jobs'>, companyId: string, revision: number, session: CloudAuthSession, config: CloudAuthConfig) {
  const first = await publishProductionRevision(data, companyId, revision, session, config)
  if (!first.stale) return first.warnings
  const latest = await loadProductionArchive(companyId, session, config, true)
  if (!latest || latest.revision <= revision) return [...first.warnings, first.stale]
  const retry = await publishProductionRevision(latest.payload, companyId, latest.revision, session, config)
  return retry.stale ? [...retry.warnings, retry.stale] : retry.warnings
}

const pendingPublications = new WeakMap<CloudAuthSession, Map<string, Promise<string[]>>>()

export function publishProductionJobs(data: Pick<ErpData, 'plannerSettings' | 'jobs'>, companyId: string, revision: number, session: CloudAuthSession, config: CloudAuthConfig) {
  const pending = pendingPublications.get(session) ?? new Map<string, Promise<string[]>>()
  pendingPublications.set(session, pending)
  const key = JSON.stringify([config.url, companyId, revision])
  const existing = pending.get(key)
  if (existing) return existing

  const publication = publishLatestProductionJobs(data, companyId, revision, session, config)
    .finally(() => pending.delete(key))
  pending.set(key, publication)
  return publication
}

/** Retry saved, confirmed work on load/reconnect without another owner approval. */
export async function syncConfirmedProductionJobs(companyId:string,session:CloudAuthSession,config:CloudAuthConfig) {
 const snapshot=await loadProductionArchive(companyId,session,config)
 if(!snapshot)return {snapshot,warnings:[] as string[]}
 const warnings=await publishProductionJobs(snapshot.payload,companyId,snapshot.revision,session,config)
 return {snapshot,warnings}
}
