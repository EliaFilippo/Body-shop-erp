import { clearProductionArchiveCache } from './productionArchive'
import { describe, expect, it, vi } from 'vitest'
import { syncConfirmedProductionJobs, publishProductionJobs, applyLivePhaseChecks, interpolateHours, liveCountdown, prepareLiveJob, productionRpc, type LiveClock, type HoursReport } from './liveProduction'
import { emptyData } from './erp'
import type { RepairJob } from '../types'
import { createDefaultQuote } from './acceptance'
import { acceptanceEstimateLines } from './damageQuote'
import { calculateQuoteHourBudget } from './quoteHourBudget'

const clock: LiveClock = { jobId: 'j', plate: 'TEST', number: '1', remainingSeconds: 7200,
  remainingPercent: 100, activeCount: 2, ownStatus: 'running', operators: [] }
describe('tablet budget clock', () => {
  it('keeps the quote and tablet budget aligned after adding manual materials without changing prices', () => {
    const data = structuredClone(emptyData)
    data.plannerSettings.internalCostSettings = { internalHourlyRate: 0, minimumMarginPercent: 0, budgetMaterialsPercent: 20, budgetUseManualStructureRate: true, budgetManualStructureRate: 30 }
    data.plannerSettings.operators = [{ id: 'a', name: 'A', active: true, dailyHours: 8, hourlyCost: 20 }]
    const quote = createDefaultQuote(data.plannerSettings, '2026-10')
    quote.lines = [
      { id: 'labor', kind: 'labor', description: 'Lavorazione pannello', quantity: 1, unitPrice: 150, unitCost: 0, source: 'manual' },
      { id: 'materials', kind: 'consumption', description: 'Materiali aggiuntivi', quantity: 1, unitPrice: 30, unitCost: 30, source: 'manual' },
    ]
    quote.budgetOperatorId = 'a'
    const expected = calculateQuoteHourBudget(quote, data.plannerSettings)
    const job = { status: 'In lavorazione', taxableAmount: expected.revenue, lines: acceptanceEstimateLines(quote, data.plannerSettings) } as RepairJob
    const original = structuredClone(job)
    expect(prepareLiveJob(data, job)).toMatchObject({ budget: expected.available, materials: 30, directCosts: 30, revenue: 180 })
    expect(expected.available).toBe(120)
    expect(job).toEqual(original)
    job.lines.push({ ...job.lines[1], budgetDirectUnitCost: undefined, unitPrice: 0 })
    expect(prepareLiveJob(data, job).directCosts).toBe(30)
  })
  it('imports a signed phase into the office workflow once and restores it after a stale overwrite', () => {
    const data = structuredClone(emptyData)
    data.jobs = [{ id: 'j', history: [], phases: [{ id: 'p', name: 'Preparazione', status: 'Da fare' }] } as unknown as RepairJob]
    const check = { jobId: 'j', phaseId: 'p', checkedBy: 'Mario', checkedAt: '2026-10-03T10:00:00Z', workedSeconds: 7200 }
    const next = applyLivePhaseChecks(data, [check])
    expect(next.jobs![0].phases[0]).toMatchObject({ status: 'Completata', completedByName: 'Mario', tabletWorkedSeconds: 7200 })
    expect(next.jobs![0].history[0].actor).toBe('Mario')
    expect(data.jobs[0].phases[0].status).toBe('Da fare')
    expect(applyLivePhaseChecks(next, [check])).toBe(next)
    next.jobs![0].phases[0].status = 'Da fare'
    expect(applyLivePhaseChecks(next, [check]).jobs![0].history).toHaveLength(1)
  })
  it('shows different individual capacity on one shared budget and consumes both with the whole team', () => {
    const a = { ...clock, remainingSeconds: 3600, ownRemainingSeconds: 8640, ownBurnFactor: 120 / 50 }
    const b = { ...clock, remainingSeconds: 3600, ownRemainingSeconds: 120 / 70 * 3600, ownBurnFactor: 120 / 70 }
    expect(liveCountdown(a, 60).individualSeconds).toBe(8496)
    expect(liveCountdown(b, 60).individualSeconds).toBeCloseTo(120 / 70 * 3540)
    expect(liveCountdown(a, 60).seconds).toBe(liveCountdown(b, 60).seconds)
    expect(liveCountdown(a, 2880).warning).toBe(true)
    expect(liveCountdown(b, 2880).warning).toBe(true)
  })
  it('updates daily productive hours and overtime across the configured threshold, preserving pauses', () => {
    const report: HoursReport = { operatorId: 'a', name: 'A', serverNow: '', from: '2026-10-03', to: '2026-10-03', workedSeconds: 28770,
      ordinarySeconds: 28770, extraSeconds: 0, unconfigured: false,
      days: [{ date: '2026-10-03', workedSeconds: 28770, plannedSeconds: 28800, ordinarySeconds: 28770, extraSeconds: 0, running: true }] }
    expect(interpolateHours(report, 90)).toMatchObject({ workedSeconds: 28860, ordinarySeconds: 28800, extraSeconds: 60 })
    report.days[0].running = false
    expect(interpolateHours(report, 90).workedSeconds).toBe(28770)
    report.days[0].plannedSeconds = null
    expect(interpolateHours(report, 90)).toMatchObject({ ordinarySeconds: null, extraSeconds: null, unconfigured: true })
  })
  it('keeps elapsed time worked by an artisan out of the extra total', () => {
    const report: HoursReport = {
      operatorId: 'a', name: 'A', serverNow: '', from: '2026-10-03', to: '2026-10-04',
      workedSeconds: 58000, ordinarySeconds: 57600, extraSeconds: 400, unconfigured: false,
      days: [
        { date: '2026-10-03', workedSeconds: 29200, plannedSeconds: 28800, ordinarySeconds: 28800, extraSeconds: 400, running: false },
        { date: '2026-10-04', workedSeconds: 28800, plannedSeconds: 28800, ordinarySeconds: 28800, extraSeconds: 0, running: true, artisan: true },
      ],
    }
    const updated = interpolateHours(report, 90)
    expect(updated).toMatchObject({ workedSeconds: 58090, extraSeconds: 400 })
    expect(updated.days[1]).toMatchObject({ workedSeconds: 28890, ordinarySeconds: 28890, extraSeconds: 0 })
  })
  it('credits all overtime when a day reaches the minimum threshold', () => {
    const report: HoursReport = {
      operatorId: 'a', name: 'A', serverNow: '', from: '2026-12-13', to: '2026-12-14',
      workedSeconds: 0, ordinarySeconds: 0, extraSeconds: 0, unconfigured: false,
      days: [
        { date: '2026-12-13', workedSeconds: 29700, plannedSeconds: 28800, ordinarySeconds: 28800, extraSeconds: 0, running: false, overtimeGraceSeconds: 1200 },
        { date: '2026-12-14', workedSeconds: 30240, plannedSeconds: 28800, ordinarySeconds: 28800, extraSeconds: 0, running: true, overtimeGraceSeconds: 1200 },
      ],
    }
    const updated = interpolateHours(report, 60)
    expect(updated.days.map(day => day.extraSeconds)).toEqual([0, 1500])
    expect(updated.extraSeconds).toBe(1500)
    report.days[1].workedSeconds = 29999
    expect(interpolateHours(report, 0).extraSeconds).toBe(0)
    expect(interpolateHours(report, 1).extraSeconds).toBe(1200)
  })
  it('counts the full weekend shift and qualifies overtime by weekday when totaling the tablet report', () => {
    const report: HoursReport = {
      operatorId: 'a', name: 'A', serverNow: '', from: '2026-12-14', to: '2026-12-20',
      workedSeconds: 0, ordinarySeconds: 0, extraSeconds: 0, unconfigured: false,
      days: [
        { date: '2026-12-14', workedSeconds: 29700, plannedSeconds: 28800, ordinarySeconds: 28800, extraSeconds: 0, running: false, overtimeGraceSeconds: 1200 },
        { date: '2026-12-15', workedSeconds: 30000, plannedSeconds: 28800, ordinarySeconds: 28800, extraSeconds: 1200, running: false, overtimeGraceSeconds: 1200 },
        { date: '2026-12-19', workedSeconds: 7200, plannedSeconds: 0, ordinarySeconds: 0, extraSeconds: 7200, running: false, overtimeGraceSeconds: 0 },
        { date: '2026-12-20', workedSeconds: 600, plannedSeconds: 0, ordinarySeconds: 0, extraSeconds: 600, running: false, overtimeGraceSeconds: 0 },
      ],
    }
    const updated = interpolateHours(report, 0)
    expect(updated.days.map(day => day.extraSeconds)).toEqual([0, 1200, 7200, 600])
    expect(updated.extraSeconds).toBe(9000)
  })
  it('uses authoritative shared team time and crosses the warning threshold precisely', () => {
    expect(liveCountdown(clock, 5760)).toMatchObject({ seconds: 1440, percent: 20, warning: true })
    expect(liveCountdown(clock, 5759).warning).toBe(false)
    expect(liveCountdown(clock, 8000)).toMatchObject({ seconds: 0, percent: 0, exhausted: true })
    expect(liveCountdown({ ...clock, activeCount: 0 }, 8000)).toMatchObject({ seconds: 7200, percent: 100 })
  })
  it('prepares a vehicle budget net of VAT, materials, parts and external costs, with individual operator rates', () => {
    const data = structuredClone(emptyData)
    data.plannerSettings.internalCostSettings = { internalHourlyRate: 0, minimumMarginPercent: 0, budgetMaterialsPercent: 20, budgetUseManualStructureRate: true, budgetManualStructureRate: 30 }
    data.plannerSettings.operators = [{ id: 'a', name: 'A', active: true, dailyHours: 8, hourlyCost: 20 }, { id: 'b', name: 'B', active: true, dailyHours: 8, hourlyCost: 30 }]
    const job = { status: 'In lavorazione', taxableAmount: 200, lines: [
      { category: 'carrozzeria', quantity: 1, unitPrice: 150, discount: 0 },
      { category: 'ricambi', quantity: 1, unitPrice: 50, discount: 0, budgetDirectUnitCost: 40 },
    ] } as RepairJob
    expect(prepareLiveJob(data, job)).toMatchObject({ budget: 130, materials: 30, directCosts: 40, operators: [{ id: 'a', rate: 50 }, { id: 'b', rate: 60 }] })
    job.lines[1].quantity = 2
    expect(prepareLiveJob(data, job).directCosts).toBe(80)
    delete job.lines[1].budgetDirectUnitCost
    expect(() => prepareLiveJob(data, job)).toThrow('costi diretti')
    data.plannerSettings.operators[0].hourlyCost = 0
    expect(() => prepareLiveJob(data, job)).toThrow('costo orario')
  })
  it('accetta la conferma vuota di una fase e mantiene il rifiuto mentre un collega lavora', async () => {
    const message = 'Un collega sta ancora lavorando su questa fase: deve prima premere Fine o Pausa'
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message }), { status: 400 }))
    const session = { accessToken: 'token' } as never
    const config = { url: 'https://example.test', anonKey: 'public' }
    await expect(productionRpc('production_complete_phase', {}, session, config, fetcher)).resolves.toBeUndefined()
    await expect(productionRpc('production_complete_phase', {}, session, config, fetcher)).rejects.toThrow(message)
  })
  it('does not fabricate an offline success and reports a missing backend clearly', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ code: 'PGRST202' }), { status: 404 }))
    await expect(productionRpc('production_live_feed', {}, { accessToken: 'token' } as never, { url: 'https://example.test', anonKey: 'public' }, fetcher)).rejects.toThrow('attivata su Supabase')
  })
})


describe('pubblicazione automatica dopo conferma', () => {
  const dataForPublish = () => {
    const data = structuredClone(emptyData)
    data.plannerSettings.internalCostSettings = { internalHourlyRate: 0, minimumMarginPercent: 0, budgetUseManualStructureRate: true, budgetManualStructureRate: 30 }
    data.plannerSettings.operators = [{ id: 'a', name: 'A', active: true, dailyHours: 8, hourlyCost: 20 }]
    data.jobs = [{ id: 'auto-job', number: 'AUTO', status: 'Da pianificare', taxableAmount: 150, lines: [], phases: [{ name: 'Verniciatura', estimatedMinutes: 60 }] } as unknown as RepairJob]
    return data
  }
  const session = { email: 'owner@example.invalid', userId: 'owner', accessToken: 'test', refreshToken: 'test', expiresIn: 3600 }
  const config = { url: 'https://example.invalid', anonKey: 'test' }
  it('pubblica una nuova commessa senza avviare timer e senza cambiare i prezzi', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ revision: 12, preparedJobIds: [] }))).mockResolvedValueOnce(new Response(null, { status: 204 }))
    try {
      const data = dataForPublish(); const before = JSON.stringify(data)
      const first = publishProductionJobs(data, 'company', 12, session, config)
      const second = publishProductionJobs(data, 'company', 12, session, config)
      expect(await Promise.all([first, second])).toEqual([[], []])
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(String(fetchMock.mock.calls[0][0])).toContain('production_publication_state')
      expect(String(fetchMock.mock.calls[1][0])).toContain('production_prepare_job')
      expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toMatchObject({ p_job_id: 'auto-job', p_revision: 12, p_budget: 150 })
      expect(JSON.stringify(data)).toBe(before)
    } finally { fetchMock.mockRestore() }
  })
  it('salta il budget già in uso anche se la commessa manca dal feed', async () => {
    const state = () => new Response(JSON.stringify({ revision: 12, preparedJobIds: [] }))
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(state())
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Il budget è già in uso: conservato per evitare di modificare il lavoro registrato' }), { status: 400 }))
      .mockResolvedValueOnce(state())
    try {
      const data = dataForPublish()
      const connection = { ...session }
      expect(await publishProductionJobs(data, 'company', 12, connection, config)).toEqual([])
      expect(await publishProductionJobs(data, 'company', 13, connection, config)).toEqual([])
      expect(fetchMock).toHaveBeenCalledTimes(3)
    } finally { fetchMock.mockRestore() }
  })
  it('salta i budget registrati anche quando mancano dal feed e segnala dati mancanti', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ revision: 12, preparedJobIds: ['auto-job'] }))).mockResolvedValueOnce(new Response(JSON.stringify({ revision: 12, preparedJobIds: [] })))
    try {
      const data = dataForPublish()
      expect(await publishProductionJobs(data, 'company', 12, session, config)).toEqual([])
      data.plannerSettings.operators[0].hourlyCost = 0
      expect((await publishProductionJobs(data, 'company', 12, session, config))[0]).toContain('costo orario')
      expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally { fetchMock.mockRestore() }
  })
})

describe('righe manuali e ripresa automatica delle commesse confermate',()=>{
 const setup=()=>{
  const data=structuredClone(emptyData)
  data.plannerSettings.internalCostSettings={internalHourlyRate:0,minimumMarginPercent:0,budgetMaterialsPercent:20,budgetUseManualStructureRate:true,budgetManualStructureRate:30}
  data.plannerSettings.operators=[{id:'a',name:'A',active:true,dailyHours:8,hourlyCost:20}]
  data.jobs=[{id:'manual-job',number:'COMM-MANUAL',status:'Pianificata',taxableAmount:200,phases:[{name:'Lattoneria',estimatedMinutes:60}],lines:[
   {category:'altre',manualFastLine:true,manualPhaseTimes:[{phase:'Lattoneria',minutes:60}],description:'Riparazione manuale',quantity:1,unitPrice:200,discount:0}
  ]} as unknown as RepairJob]
  return data
 }
 it('riconosce anche sulle commesse già caricate la manodopera manuale e applica i materiali una volta sola',()=>{
  const data=setup(),before=JSON.stringify(data)
  expect(prepareLiveJob(data,data.jobs![0])).toMatchObject({budget:160,materials:40,directCosts:0})
  expect(JSON.stringify(data)).toBe(before)
  data.jobs![0].lines.push({category:'servizi esterni',description:'Lavoro esterno',quantity:1,unitPrice:50,discount:0} as never)
  expect(()=>prepareLiveJob(data,data.jobs![0])).toThrow('costi diretti')
 })
 it('rilegge la revisione dopo un conflitto e riprova una sola volta', async () => {
  const data = setup()
  const archive = (revision: number) => new Response(JSON.stringify([{ company_id: 'company', revision, jobs: data.jobs, planner_settings: data.plannerSettings }]))
  const state = (revision: number) => new Response(JSON.stringify({ revision, preparedJobIds: [] }))
  const stale = () => new Response(JSON.stringify({ message: 'I dati sono cambiati: aggiorna prima di confermare il budget' }), { status: 400 })
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(archive(42))
    .mockResolvedValueOnce(state(42)).mockResolvedValueOnce(stale()).mockResolvedValueOnce(archive(43))
    .mockResolvedValueOnce(state(43)).mockResolvedValueOnce(stale())
  try {
   const result = await syncConfirmedProductionJobs('company', { accessToken: 'token' } as never, { url: 'https://example.invalid', anonKey: 'public' })
   const attempts = fetchMock.mock.calls.filter(call => String(call[0]).includes('production_prepare_job'))
   expect(attempts.map(call => JSON.parse(String(call[1]?.body)).p_revision)).toEqual([42, 43])
   expect(result.warnings[0]).toContain('I dati sono cambiati')
  } finally { fetchMock.mockRestore(); clearProductionArchiveCache() }
 })
 it('rilegge un archivio superato prima di inviare un budget', async () => {
  const data = setup()
  const state = () => new Response(JSON.stringify({ revision: 43, preparedJobIds: [] }))
  const archive = new Response(JSON.stringify([{ company_id: 'company', revision: 43, jobs: data.jobs, planner_settings: data.plannerSettings }]))
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(state())
    .mockResolvedValueOnce(archive).mockResolvedValueOnce(state()).mockResolvedValueOnce(new Response(null, { status: 204 }))
  try {
   const session = { accessToken: 'token' } as never
   const config = { url: 'https://example.invalid', anonKey: 'public' }
   expect(await publishProductionJobs(data, 'company', 42, session, config)).toEqual([])
   const attempts = fetchMock.mock.calls.filter(call => String(call[0]).includes('production_prepare_job'))
   expect(attempts.map(call => JSON.parse(String(call[1]?.body)).p_revision)).toEqual([43])
  } finally { fetchMock.mockRestore(); clearProductionArchiveCache() }
 })
 it('all’apertura pubblica le commesse salvate senza chiedere altre conferme o avviare timer',async()=>{
  const data=setup(),before=JSON.stringify(data)
  const fetchMock=vi.spyOn(globalThis,'fetch')
   .mockResolvedValueOnce(new Response(JSON.stringify([{company_id:'company',revision:42,jobs:data.jobs,planner_settings:data.plannerSettings}])))
   .mockResolvedValueOnce(new Response(JSON.stringify({revision:42,preparedJobIds:[]})))
   .mockResolvedValueOnce(new Response('null'))
  try{
   const result=await syncConfirmedProductionJobs('company',{accessToken:'token'} as never,{url:'https://example.invalid',anonKey:'public'})
   expect(result.warnings).toEqual([])
   expect(String(fetchMock.mock.calls[2][0])).toContain('production_prepare_job')
   expect(JSON.parse(String(fetchMock.mock.calls[2][1]?.body))).toMatchObject({p_job_id:'manual-job',p_revision:42,p_budget:160})
   expect(fetchMock.mock.calls.some(call=>String(call[0]).includes('timer_action'))).toBe(false)
   expect(JSON.stringify(data)).toBe(before)
  }finally{fetchMock.mockRestore()}
 })
})

describe('void timer RPC acknowledgements',()=>{
 const session={email:'operator@example.invalid',userId:'operator',accessToken:'test',refreshToken:'test',expiresIn:3600}
 const config={url:'https://example.invalid',anonKey:'test'}
 it.each(['production_timer_action','production_manual_start','production_start_selected_job'])('accepts empty successful response from %s without sending the mutation twice',async name=>{
  const fetcher=vi.fn<typeof fetch>().mockResolvedValue(new Response(null,{status:204}))
  await expect(productionRpc<void>(name,{p_company_id:'c',p_job_id:'j'},session,config,fetcher)).resolves.toBeUndefined()
  expect(fetcher).toHaveBeenCalledTimes(1)
 })
 it('still rejects an empty read or invalid JSON response',async()=>{
  const empty=vi.fn<typeof fetch>().mockResolvedValue(new Response(null,{status:204}))
  await expect(productionRpc('production_live_feed',{},session,config,empty)).rejects.toThrow('Risposta del server incompleta')
  const invalid=vi.fn<typeof fetch>().mockResolvedValue(new Response('invalid',{status:200}))
  await expect(productionRpc('production_timer_action',{},session,config,invalid)).rejects.toThrow('Risposta del server incompleta')
 })
})
