import { afterEach, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import type { ErpData, PlannerSettings, RepairJob, Vehicle } from '../types'
import {
  buildPlannerQueue,
  calculateDayCapacity,
  calculatePlanner,
  capacityWithAssignments,
  generateOperatorPrograms,
  nextTaskForOperator,
  isWorkingDay,
  moveVehiclePlanningDate,
  moveVehicleWork,
  recalculateOperatorPrograms,
  simulateEstimateProductionForecast,
  programTaskUsesVirtualStation,
  todayKey,
} from './planner'
import { addWorkingMinutes, getCompanyWorkingIntervals, nextWorkingInstant } from './workCalendar'
import { buildIntegritySnapshot, loadDatabase, saveDatabase } from './database'
import { changeVehicleStatus, emptyData } from './erp'
import { syncOperationalStateFromJobs } from './workflow'

const settings: PlannerSettings = {
  operators: [{ id: 'op-1', name: 'Giorgio', dailyHours: 8, active: true }],
  workingDays: [1, 2, 3, 4, 5],
  efficiencyPercent: 100,
  safetyMarginPercent: 20,
  holidays: [],
  closures: [],
  absences: [],
  monthlyRevenueGoal: 40000,
  ownerWithdrawalAmount: 3000,
  ownerWithdrawalPlannedDate: '2026-07-31',
  monthlyMarginGoal: 12000,
}

const vehicle = (id: string, hours: number, requestedDeliveryDate = '2026-07-27'): Vehicle => ({
  id, customerId: 'c1', plate: `AA00${id}AA`, make: 'Fiat', model: '500', color: '',
  year: '', vin: '', mileage: '', status: 'Accettata', coneNumber: null, priority: 'Normale',
  deliveryDate: requestedDeliveryDate, estimatedHours: hours, workedHours: 0,
  plannedEntryDate: '2026-07-27', requestedDeliveryDate, calculatedDeliveryDate: '',
  expectedRevenue: 1000, expectedMargin: 300, partsStatus: 'Disponibili', blockReason: '',
  manualPlanningDate: '', createdAt: `2026-07-20T00:00:0${id}.000Z`,
})

describe('capacità produttiva', () => {
  it('applica efficienza e margine di sicurezza', () => {
    expect(calculateDayCapacity('2026-07-27', settings)).toMatchObject({
      nominal: 8, normal: 8, protected: 6.4, remaining: 6.4,
    })
  })

  it('esclude weekend, festività e chiusure', () => {
    expect(isWorkingDay('2026-08-01', settings)).toBe(false)
    expect(calculateDayCapacity('2026-07-27', { ...settings, holidays: ['2026-07-27'] }).protected).toBe(0)
    expect(calculateDayCapacity('2026-07-27', { ...settings, closures: ['2026-07-27'] }).protected).toBe(0)
  })

  it('sottrae ferie e assenze, anche parziali', () => {
    const absent = { ...settings, absences: [{ id: 'a', operatorId: 'op-1', startDate: '2026-07-27', endDate: '2026-07-27', hoursPerDay: 3, reason: 'Visita' }] }
    expect(calculateDayCapacity('2026-07-27', absent).nominal).toBe(5)
  })

  it('non restituisce ore disponibili negative e segnala l’eccedenza', () => {
    const capacity = capacityWithAssignments('2026-07-27', settings, [{ vehicleId: 'v', date: '2026-07-27', protectedHours: 9, normalHours: 9 }])
    expect(capacity.remaining).toBe(0)
    expect(capacity.overload).toBe(2.6)
  })
})

describe('consegne e semafori', () => {
  it('classifica verde quando basta la capacità protetta', () => {
    expect(calculatePlanner([vehicle('1', 6)], settings, '2026-07-26').vehicles[0].status).toBe('green')
  })

  it('classifica giallo quando serve consumare il margine di sicurezza', () => {
    expect(calculatePlanner([vehicle('2', 7)], settings, '2026-07-26').vehicles[0].status).toBe('yellow')
  })

  it('classifica rosso e indica ore, ritardo e prima data consigliata', () => {
    const result = calculatePlanner([vehicle('3', 9)], settings, '2026-07-26').vehicles[0]
    expect(result.status).toBe('red')
    expect(result.missingHours).toBe(1)
    expect(result.delayWorkingDays).toBe(1)
    expect(result.suggestedDate).toBe('2026-07-28')
  })

  it('ricalcola la consegna dopo l’inserimento di una nuova vettura prioritaria', () => {
    const normal = vehicle('4', 6, '2026-07-28')
    const before = calculatePlanner([normal], settings, '2026-07-26').vehicles.find((item) => item.vehicleId === normal.id)
    const urgent = { ...vehicle('5', 6, '2026-07-27'), priority: 'Urgente' as const }
    const after = calculatePlanner([normal, urgent], settings, '2026-07-26').vehicles.find((item) => item.vehicleId === normal.id)
    expect(before?.calculatedDeliveryDate).toBe('2026-07-27')
    expect(after?.calculatedDeliveryDate).toBe('2026-07-28')
  })

  it('mantiene visibile una vettura bloccata senza assegnare ore', () => {
    const blocked = { ...vehicle('6', 4), partsStatus: 'Mancanti' as const }
    const result = calculatePlanner([blocked], settings, '2026-07-26').vehicles[0]
    expect(result.blocked).toBe(true)
    expect(result.assignments).toEqual([])
  })

  it('sposta il carico su una nuova data mantenendo le ore assegnate', () => {
    const result = moveVehiclePlanningDate([{ vehicleId: 'v', date: '2026-07-28', protectedHours: 8, normalHours: 0 }], 'v', '2026-07-29', settings)
    expect(result.assignments[0]).toMatchObject({ vehicleId: 'v', date: '2026-07-29', protectedHours: 8 })
  })

  it('richiede conferma quando uno spostamento supera la capacità', () => {
    const result = moveVehicleWork([{ vehicleId: 'v', date: '2026-07-28', protectedHours: 8, normalHours: 0 }], 'v', '2026-07-27', settings)
    expect(result.requiresConfirmation).toBe(true)
    expect(result.excessHours).toBe(1.6)
  })
})

const programSettings: PlannerSettings = {
  ...settings,
  operators: [
    { id: 'op-1', name: 'Filippo', dailyHours: 8, active: true, skills: ['lattoneria', 'smontaggio', 'rimontaggio'] },
    { id: 'op-2', name: 'Giorgio', dailyHours: 8, active: true, skills: ['lattoneria', 'preparazione'] },
  ],
}

const baseJob = (id: string, number: string, vehicleId: string, plate: string, priority: 'Normale' | 'Alta' | 'Urgente', expectedDeliveryDate: string): RepairJob => ({
  id,
  number,
  estimateId: null,
  customerId: 'c1',
  vehicleId,
  plate,
  coneNumber: 1,
  entryDate: '2026-07-27',
  expectedDeliveryDate,
  priority,
  responsible: 'Capo',
  status: 'In lavorazione',
  companyName: '',
  contactName: '',
  notes: '',
  blocks: [],
  lines: [],
  phases: [
    {
      id: `p-${id}-1`,
      name: 'Smontaggio',
      status: 'Completata',
      operatorAssignments: [],
      estimatedMinutes: 60,
      actualMinutes: 60,
      notes: '',
      blockedReason: '',
    },
    {
      id: `p-${id}-2`,
      name: 'Lattoneria',
      status: 'In lavorazione',
      operatorAssignments: [],
      estimatedMinutes: 120,
      actualMinutes: 0,
      notes: '',
      blockedReason: '',
    },
  ],
  qualityChecklist: [],
  taxableAmount: 0,
  vatAmount: 0,
  total: 0,
  progressPercent: 50,
  createdAt: '2026-07-27T07:00:00.000Z',
  updatedAt: '2026-07-27T07:00:00.000Z',
  history: [],
})

const makeProgramData = (): ErpData => {
  const data = structuredClone(emptyData)
  data.plannerSettings = programSettings
  data.customers = [{ id: 'c1', type: 'Privato', name: 'Cliente', phone: '1', email: '', taxId: '', address: '', createdAt: '2026-07-20T00:00:00.000Z' }]
  data.vehicles = [
    { ...vehicle('11', 8, '2026-07-27'), id: 'v1', plate: 'AB548CG', priority: 'Urgente' },
    { ...vehicle('12', 8, '2026-07-28'), id: 'v2', plate: 'CD111EF', priority: 'Normale' },
  ]
  data.jobs = [
    baseJob('j1', 'COMM-00001', 'v1', 'AB548CG', 'Urgente', '2026-07-27'),
    baseJob('j2', 'COMM-00004', 'v2', 'CD111EF', 'Normale', '2026-07-28'),
  ]
  return data
}

describe('programma operatori autonomo', () => {
  it('genera automaticamente il piano operatori giornaliero', () => {
    const result = generateOperatorPrograms(makeProgramData(), '2026-07-27', 'Test')
    expect(result.programs).toHaveLength(2)
    expect(result.programs.some((program) => program.tasks.length > 0)).toBe(true)
  })

  it('assegna vetture separate quando il programma è automatico', () => {
    const result = generateOperatorPrograms(makeProgramData(), '2026-07-27', 'Test')
    const filippoTask = result.programs.find((program) => program.operatorId === 'op-1')?.tasks[0]
    const giorgioTask = result.programs.find((program) => program.operatorId === 'op-2')?.tasks[0]
    expect(filippoTask?.jobNumber).toBe('COMM-00001')
    expect(giorgioTask?.jobNumber).toBe('COMM-00004')
    expect(filippoTask?.startAt).toBe(giorgioTask?.startAt)
  })

  it('ricalcola dopo completamento anticipato passando alla fase successiva', () => {
    const data = makeProgramData()
    const before = recalculateOperatorPrograms(data, '2026-07-27', 'Prima')
    const job = before.jobs?.find((item) => item.id === 'j1')
    if (!job) throw new Error('Job mancante')
    job.phases[1].status = 'Completata'
    job.phases.push({
      id: 'p-j1-3',
      name: 'Rimontaggio',
      status: 'Da fare',
      operatorAssignments: [],
      estimatedMinutes: 90,
      actualMinutes: 0,
      notes: '',
      blockedReason: '',
    })
    const after = recalculateOperatorPrograms(before, '2026-07-27', 'Completamento anticipato')
    const task = after.operatorPrograms?.find((program) => program.operatorId === 'op-1')?.tasks[0]
    expect(task?.phaseName).toBe('Rimontaggio')
  })

  it('ricalcola dopo ritardo aumentando la durata prevista', () => {
    const data = makeProgramData()
    const before = recalculateOperatorPrograms(data, '2026-07-27', 'Prima')
    const beforeEnd = before.operatorPrograms?.find((program) => program.operatorId === 'op-1')?.tasks[0]?.endAt ?? ''
    const delayed = structuredClone(before)
    const phase = delayed.jobs?.find((job) => job.id === 'j1')?.phases.find((item) => item.name === 'Lattoneria')
    if (!phase) throw new Error('Fase mancante')
    phase.estimatedMinutes = 240
    const after = recalculateOperatorPrograms(delayed, '2026-07-27', 'Ritardo')
    const afterEnd = after.operatorPrograms?.find((program) => program.operatorId === 'op-1')?.tasks[0]?.endAt ?? ''
    expect(afterEnd > beforeEnd).toBe(true)
  })

  it('ricalcola dopo blocco riassegnando operatori su altre attivita', () => {
    const data = makeProgramData()
    const blocked = structuredClone(data)
    const phase = blocked.jobs?.find((job) => job.id === 'j1')?.phases.find((item) => item.name === 'Lattoneria')
    if (!phase) throw new Error('Fase mancante')
    phase.status = 'Bloccata'
    phase.blockedReason = 'Ricambio mancante'
    const result = recalculateOperatorPrograms(blocked, '2026-07-27', 'Blocco')
    const filippoFirst = result.operatorPrograms?.find((program) => program.operatorId === 'op-1')?.tasks[0]
    expect(filippoFirst?.jobNumber).toBe('COMM-00004')
  })

  it('ricalcola su nuova urgenza senza perdere storico', () => {
    const data = recalculateOperatorPrograms(makeProgramData(), '2026-07-27', 'Prima')
    const urgentVehicle = { ...vehicle('13', 6, '2026-07-27'), id: 'v3', plate: 'ZZ999ZZ', priority: 'Urgente' as const }
    data.vehicles.push(urgentVehicle)
    data.jobs?.push(baseJob('j3', 'COMM-00007', 'v3', 'ZZ999ZZ', 'Urgente', '2026-07-27'))
    const recalculated = recalculateOperatorPrograms(data, '2026-07-27', 'Nuova urgenza')
    const firstTask = recalculated.operatorPrograms?.find((program) => program.operatorId === 'op-1')?.tasks[0]
    expect(firstTask?.priority).toBe('Urgente')
    expect((recalculated.operatorProgramHistory ?? []).length).toBeGreaterThan(0)
  })

  it('evita doppie assegnazioni incompatibili sullo stesso operatore', () => {
    const result = recalculateOperatorPrograms(makeProgramData(), '2026-07-27', 'Test')
    const tasks = result.operatorPrograms?.find((program) => program.operatorId === 'op-1')?.tasks ?? []
    for (let index = 1; index < tasks.length; index += 1) {
      expect(tasks[index - 1].endAt <= tasks[index].startAt).toBe(true)
    }
  })

  it('mantiene il piano dopo refresh tramite persistenza', async () => {
    const data = recalculateOperatorPrograms(makeProgramData(), '2026-07-27', 'Persistenza')
    await saveDatabase(data)
    const loaded = await loadDatabase()
    expect((loaded.operatorPrograms ?? []).some((program) => program.date === '2026-07-27')).toBe(true)
  })

  it('propaga pannelli e note pannello nel programma operatore', () => {
    const seeded = makeProgramData()
    const job = seeded.jobs?.find((item) => item.id === 'j1')
    if (!job) throw new Error('Job mancante')
    job.lines = [
      {
        id: 'line-1',
        description: 'Lattoneria porta sx',
        panelId: 'porta-ant-sx',
        panelName: 'Porta anteriore SX',
        panelSide: 'sx',
        repairExtent: 'mezzo',
        panelWorkNote: 'Ruggine su bordo inferiore',
        category: 'carrozzeria',
        standardWorkId: 'std-1',
        standardWorkName: 'Lattoneria',
        categoryOrPhase: 'Lattoneria',
        calculationType: 'per-panel',
        standardMinutes: 60,
        estimatedMinutes: 60,
        lineTotalMinutes: 60,
        manualTimeOverride: false,
        appliedRuleId: '',
        appliedRuleName: '',
        appliedRuleSummary: '',
        requiredSkill: 'lattoneria',
        cycleOrder: 20,
        quantity: 1,
        unitPrice: 100,
        discount: 0,
        taxableAmount: 100,
        vatRate: 22,
        vatAmount: 22,
        total: 122,
      },
    ]

    const result = generateOperatorPrograms(seeded, '2026-07-27', 'Test note pannello')
    const task = result.programs.find((program) => program.operatorId === 'op-1')?.tasks[0]
    expect(task?.panelNames).toContain('Porta anteriore SX')
    expect(task?.panelNotes).toContain('Ruggine su bordo inferiore')
  })
})

describe('visibilita commesse nel planner', () => {
  const queueSettings: PlannerSettings = {
    ...settings,
    operators: [{ id: 'op-a', name: 'Operatore A', dailyHours: 8, active: true, skills: ['smontaggio', 'lattoneria', 'preparazione', 'stuccatura', 'verniciatura', 'rimontaggio', 'lucidatura', 'lavaggio', 'controllo'] }],
  }

  const makeQueueData = () => {
    const data = structuredClone(emptyData)
    data.plannerSettings = structuredClone(queueSettings)
    data.customers = [{ id: 'c1', type: 'Privato', name: 'Cliente', phone: '1', email: '', taxId: '', address: '', createdAt: '2026-08-10T00:00:00.000Z' }]
    data.vehicles = [{
      ...vehicle('q1', 2, '2026-08-14'),
      id: 'vq1',
      plate: 'QW123ER',
      status: 'Confermata',
      workedHours: 9,
      estimatedHours: 1,
      plannedEntryDate: '2026-08-14',
      manualPlanningDate: '2026-08-14',
    }]
    data.jobs = [{
      id: 'jq1',
      number: 'COMM-01001',
      estimateId: 'est-1',
      customerId: 'c1',
      vehicleId: 'vq1',
      plate: 'QW123ER',
      coneNumber: null,
      entryDate: '2026-08-14',
      expectedDeliveryDate: '2026-08-15',
      priority: 'Normale',
      responsible: '',
      status: 'Da pianificare',
      companyName: '',
      contactName: '',
      notes: '',
      blocks: [],
      lines: [{
        id: 'line-q1',
        description: 'Smontaggio',
        panelId: '',
        panelName: '',
        panelSide: '',
        repairExtent: 'intero',
        panelWorkNote: '',
        vehicleSizeClass: '',
        colorFamily: '',
        paintCycle: '',
        standardWorkId: '',
        category: 'carrozzeria',
        standardWorkName: 'Smontaggio',
        categoryOrPhase: 'Smontaggio',
        calculationType: 'per-vehicle',
        standardMinutes: 120,
        estimatedMinutes: 120,
        lineTotalMinutes: 120,
        manualTimeOverride: false,
        appliedRuleId: '',
        appliedRuleName: '',
        appliedRuleSummary: '',
        requiredSkill: 'smontaggio',
        cycleOrder: 10,
        technicalWaitMinutes: 0,
        technicalWaitBlocksPhaseNames: [],
        quantity: 1,
        unitPrice: 100,
        discount: 0,
        taxableAmount: 100,
        vatRate: 22,
        vatAmount: 22,
        total: 122,
      }],
      phases: [{ id: 'phase-q1', name: 'Smontaggio', status: 'Da fare', operatorAssignments: [], estimatedMinutes: 120, actualMinutes: 0, notes: '', blockedReason: '', requiredSkill: 'smontaggio', cycleOrder: 10, notRequired: false, technicalWaitMinutes: 0, technicalWaitBlocksPhaseNames: [], timeAdjustments: [] }],
      qualityChecklist: [],
      taxableAmount: 100,
      vatAmount: 22,
      total: 122,
      progressPercent: 0,
      createdAt: '2026-08-14T08:00:00.000Z',
      updatedAt: '2026-08-14T08:00:00.000Z',
      history: [],
    }]
    return data
  }

  it('commessa confermata rimane visibile nel planner dopo sync', () => {
    const source = makeQueueData()
    const synced = syncOperationalStateFromJobs(source)
    const queue = buildPlannerQueue(synced, '2026-08-14')
    expect(queue.some((item) => item.jobId === 'jq1')).toBe(true)
    expect(synced.vehicles.find((item) => item.id === 'vq1')?.workedHours).toBe(0)
  })

  it('commessa schedulabile viene pianificata automaticamente', () => {
    const synced = syncOperationalStateFromJobs(makeQueueData())
    const plan = calculatePlanner(synced.vehicles, synced.plannerSettings, '2026-08-14')
    expect(plan.assignments.some((item) => item.vehicleId === 'vq1')).toBe(true)
    expect(buildPlannerQueue(synced, '2026-08-14').find((item) => item.jobId === 'jq1')?.schedulable).toBe(true)
  })

  it('commessa non schedulabile resta visibile con motivo esplicito', () => {
    const data = makeQueueData()
    data.plannerSettings.operators = []
    const queue = buildPlannerQueue(data, '2026-08-14')
    const item = queue.find((entry) => entry.jobId === 'jq1')
    expect(item).toBeTruthy()
    expect(item?.schedulable).toBe(false)
    expect(item?.reason).toMatch(/operatore compatibile|competenza/i)
  })

  it('operatore disponibile domani ma non oggi viene considerato su orizzonte planner', () => {
    const data = makeQueueData()
    data.plannerSettings.absences = [{ id: 'abs-1', operatorId: 'op-a', startDate: '2026-08-14', endDate: '2026-08-14', hoursPerDay: 8, reason: 'Assenza' }]
    const queue = buildPlannerQueue(data, '2026-08-14')
    const item = queue.find((entry) => entry.jobId === 'jq1')
    expect(item?.schedulable).toBe(false)
    expect(item?.reason).toMatch(/In attesa fino al|prima disponibilita/i)

    const recalculated = recalculateOperatorPrograms(data, '2026-08-14', 'Test orizzonte domani')
    const futureProgram = (recalculated.operatorPrograms ?? []).find((program) => program.date > '2026-08-14' && program.tasks.some((task) => task.jobId === 'jq1'))
    expect(futureProgram).toBeTruthy()
  })

  it('commessa con data futura resta in coda con attesa esplicita', () => {
    const data = makeQueueData()
    const job = data.jobs?.find((item) => item.id === 'jq1')
    if (!job) throw new Error('Commessa mancante')
    job.entryDate = '2026-08-16'
    const queue = buildPlannerQueue(data, '2026-08-14')
    expect(queue.find((item) => item.jobId === 'jq1')?.reason).toMatch(/In attesa fino al/i)
  })

  it('tempo tecnico blocca solo le fasi dipendenti dichiarate', () => {
    const data = makeQueueData()
    const job = data.jobs?.find((item) => item.id === 'jq1')
    if (!job) throw new Error('Commessa mancante')
    job.phases = [
      { id: 'p1', name: 'Verniciatura', status: 'Completata', operatorAssignments: [{ id: 'a1', operatorName: 'Operatore A', startedAt: '2026-08-14T08:00:00.000Z', endedAt: '2026-08-14T09:00:00.000Z', workedMinutes: 60, activityStatus: 'Concluso' }], estimatedMinutes: 60, actualMinutes: 60, notes: '', blockedReason: '', requiredSkill: 'verniciatura', cycleOrder: 10, notRequired: false, technicalWaitMinutes: 1440, technicalWaitBlocksPhaseNames: ['Rimontaggio'], timeAdjustments: [] },
      { id: 'p2', name: 'Rimontaggio', status: 'Da fare', operatorAssignments: [], estimatedMinutes: 60, actualMinutes: 0, notes: '', blockedReason: '', requiredSkill: 'rimontaggio', cycleOrder: 20, notRequired: false, technicalWaitMinutes: 0, technicalWaitBlocksPhaseNames: [], timeAdjustments: [] },
      { id: 'p3', name: 'Lavaggio', status: 'Da fare', operatorAssignments: [], estimatedMinutes: 30, actualMinutes: 0, notes: '', blockedReason: '', requiredSkill: 'lavaggio', cycleOrder: 30, notRequired: true, technicalWaitMinutes: 0, technicalWaitBlocksPhaseNames: [], timeAdjustments: [] },
    ]
    const queueBlocked = buildPlannerQueue(data, '2026-08-14')
    expect(queueBlocked.find((item) => item.jobId === 'jq1')?.reason).toMatch(/Tempo tecnico in corso|In attesa fino al/i)

    job.phases[0].technicalWaitBlocksPhaseNames = ['Lavaggio']
    const queueUnblocked = buildPlannerQueue(data, '2026-08-14')
    expect(queueUnblocked.find((item) => item.jobId === 'jq1')?.schedulable).toBe(true)
  })

  it('assenza di vehicleId e gestita senza sparizione silenziosa', () => {
    const data = makeQueueData()
    const job = data.jobs?.find((item) => item.id === 'jq1')
    if (!job) throw new Error('Commessa mancante')
    job.vehicleId = undefined
    const queue = buildPlannerQueue(data, '2026-08-14')
    const item = queue.find((entry) => entry.jobId === 'jq1')
    expect(item?.schedulable).toBe(false)
    expect(item?.reason).toMatch(/vehicleId/i)
  })

  it('aggiorna il programma operatori dopo pianificazione', () => {
    const data = syncOperationalStateFromJobs(makeQueueData())
    const recalculated = recalculateOperatorPrograms(data, '2026-08-14', 'Pianificazione post conferma')
    const hasTask = (recalculated.operatorPrograms ?? []).some((program) => program.tasks.some((task) => task.jobId === 'jq1'))
    expect(hasTask).toBe(true)
  })
})

describe('provenienza delle prenotazioni virtuali nel preventivo', () => {
  it('esclude solo le proiezioni manuali, preservando prenotazioni indipendenti e miste', () => {
    const manual = { manualOnlyStationWork: true }
    const mixed = { manualOnlyStationWork: false }
    expect(programTaskUsesVirtualStation({ id: 'generated', ...manual }, manual)).toBe(false)
    expect(programTaskUsesVirtualStation({ id: 'running:job:phase:operator' }, manual)).toBe(false)
    expect(programTaskUsesVirtualStation({ id: 'running:job:phase:operator' }, mixed)).toBe(true)
    expect(programTaskUsesVirtualStation({ id: 'generated', ...mixed }, manual)).toBe(true)
    expect(programTaskUsesVirtualStation({ id: 'automatic' }, manual)).toBe(true)
    expect(programTaskUsesVirtualStation({ id: 'office-manual:job', ...manual }, manual)).toBe(true)
    expect(programTaskUsesVirtualStation({ id: 'running:legacy' })).toBe(true)
  })
})

describe('simulazione previsione produzione preventivo', () => {
  const forecastLines = (phases: Array<{ name: string; minutes: number; skill?: string }>) => phases.map((phase, index) => ({
    id: `line-${index}`,
    description: phase.name,
    category: 'carrozzeria' as const,
    standardWorkName: phase.name,
    categoryOrPhase: phase.name,
    standardMinutes: phase.minutes,
    estimatedMinutes: phase.minutes,
    lineTotalMinutes: phase.minutes,
    calculationType: 'per-vehicle' as const,
    manualTimeOverride: false,
    appliedRuleSummary: '',
    requiredSkill: phase.skill ?? phase.name.toLowerCase(),
    cycleOrder: index * 10,
    quantity: 1,
    unitPrice: 100,
    discount: 0,
    taxableAmount: 100,
    vatRate: 22,
    vatAmount: 22,
    total: 122,
  }))

  const makeForecastData = () => {
    const data = structuredClone(emptyData)
    data.plannerSettings = {
      ...structuredClone(emptyData.plannerSettings),
      operators: [
        { id: 'op-1', name: 'Mario', dailyHours: 8, active: true, skills: ['smontaggio', 'lattoneria', 'preparazione', 'stuccatura', 'verniciatura', 'rimontaggio', 'lucidatura', 'lavaggio', 'controllo'] },
        { id: 'op-2', name: 'Luca', dailyHours: 8, active: true, skills: ['smontaggio', 'lattoneria', 'preparazione', 'stuccatura', 'verniciatura'] },
      ],
      workingDays: [1, 2, 3, 4, 5],
      efficiencyPercent: 100,
      safetyMarginPercent: 0,
      holidays: [],
      closures: [],
      absences: [],
      monthlyRevenueGoal: 0,
      ownerWithdrawalAmount: 0,
      ownerWithdrawalPlannedDate: '2026-07-31',
      monthlyMarginGoal: null,
      deliveryBufferMode: 'percent',
      deliveryBufferValue: 10,
    }
    data.vehicles = []
    data.jobs = []
    data.operatorPrograms = []
    return data
  }

  it('non propone una data quando una fase selezionata non ha tempario', () => {
    const data = makeForecastData()
    const result = simulateEstimateProductionForecast(data, { plate: 'AB123CD', referenceDate: '2026-07-27', selectedPhases: ['Incartatura'], lines: forecastLines([{ name: 'Verniciatura', minutes: 60 }]) })
    expect(result.advisedDeliveryDate).toBe('')
    expect(result.blockingReasons).toContain('Tempo da configurare: Incartatura.')
    expect(result.requestedDeliveryCompatible).toBeUndefined()
  })

  it('usa il ciclo selezionato e attende un’ora dopo la verniciatura anche se è l’ultima lavorazione', () => {
    const data = makeForecastData()
    const result = simulateEstimateProductionForecast(data, { plate: 'AB123CD', referenceDate: '2026-07-27', selectedPhases: [], lines: forecastLines([{ name: 'Verniciatura', minutes: 60 }]) })
    expect(result.blockingReasons).toEqual([])
    expect(result.phasePlans.map(phase => phase.phaseName)).toEqual(['Stuccatura','Verniciatura'])
    expect(new Date(result.technicalCompletionAt).getTime() - new Date(result.phasePlans.at(-1)!.endAt).getTime()).toBe(60 * 60_000)
    expect(result.advisedDeliveryDate).toBeTruthy()
  })

  it('calcola previsione in officina libera senza occupare capacita reale', () => {
    const data = makeForecastData()
    const simulation = simulateEstimateProductionForecast(data, {
      plate: 'AB123CD',
      priority: 'Normale',
      lines: forecastLines([{ name: 'Smontaggio', minutes: 120 }]),
      referenceDate: '2026-07-27',
    })

    expect(simulation.firstAvailabilityDate).toBe('2026-07-27')
    expect(simulation.estimatedStartAt).toBe('2026-07-27T08:00:00.000Z')
    expect(simulation.technicalCompletionAt).toBe('2026-07-27T10:00:00.000Z')
    expect(simulation.advisedDeliveryDate).toBe('2026-07-27')
    expect((data.operatorPrograms ?? []).length).toBe(0)
    expect(calculatePlanner(data.vehicles, data.plannerSettings, '2026-07-27').assignments).toEqual([])
  })

  it('considera il programma operatori esistente senza occupare operatori gia impegnati', () => {
    const data = makeForecastData()
    data.operatorPrograms = [{
      date: '2026-07-27',
      operatorId: 'op-1',
      operatorName: 'Mario',
      generatedAt: '2026-07-27T07:00:00.000Z',
      revision: 1,
      tasks: [{
        id: 'task-1',
        operatorId: 'op-1',
        operatorName: 'Mario',
        vehicleId: 'busy',
        plate: 'ZZ999ZZ',
        jobId: 'j-busy',
        jobNumber: 'COMM-00999',
        phaseId: 'p-busy',
        phaseName: 'Lattoneria',
        startAt: '2026-07-27T08:00:00.000Z',
        endAt: '2026-07-27T09:30:00.000Z',
        plannedMinutes: 90,
        priority: 'Normale',
        reason: 'Test',
        revision: 1,
      }],
    }]

    const simulation = simulateEstimateProductionForecast(data, {
      plate: 'AB123CD',
      priority: 'Normale',
      lines: forecastLines([{ name: 'Smontaggio', minutes: 60 }]),
      referenceDate: '2026-07-27',
    })

    expect(simulation.estimatedStartAt).toBe('2026-07-27T08:00:00.000Z')
    expect(simulation.phasePlans[0].operatorNames).toContain('Luca')
  })

  it('non rioccupa il lavaggio nel preventivo per una sessione manuale proiettata, ma conserva le ore operatore', () => {
    const data = makeForecastData()
    data.plannerSettings.operators.forEach(operator => { operator.skills = ['lavaggio'] })
    const task = {
      id: 'running:job:wash:op-1', operatorId: 'op-1', operatorName: 'Mario',
      vehicleId: 'busy', plate: 'ZZ999ZZ', jobId: 'j-busy', jobNumber: 'COMM-00999',
      phaseId: 'wash', phaseName: 'Lavaggio', startAt: '2026-07-27T08:00:00.000Z',
      endAt: '2026-07-27T09:30:00.000Z', plannedMinutes: 90, priority: 'Normale' as const,
      reason: 'Test', revision: 1, manualOnlyStationWork: true,
    }
    data.operatorPrograms = [{
      date: '2026-07-27', operatorId: 'op-1', operatorName: 'Mario',
      generatedAt: '2026-07-27T07:00:00.000Z', revision: 1, tasks: [task],
    }]
    const forecast = () => simulateEstimateProductionForecast(data, {
      plate: 'AB123CD', referenceDate: '2026-07-27', lines: forecastLines([{ name: 'Lavaggio', minutes: 60 }]),
    })
    const manual = forecast()
    expect(manual.phasePlans[0]).toMatchObject({
      phaseName: 'Lavaggio', startAt: '2026-07-27T08:00:00.000Z', operatorIds: ['op-2'],
    })
    task.manualOnlyStationWork = false
    const automatic = forecast()
    expect(automatic.phasePlans[0].startAt).toBe('2026-07-27T09:30:00.000Z')
  })

  it('non riserva il box né l’asciugatura per una verniciatura manuale proiettata (#240)', () => {
    const data = makeForecastData()
    const template = data.plannerSettings.operators[0]
    data.plannerSettings.operators = ['Mario', 'Luca', 'Anna', 'Paolo'].map((name, index) => ({
      ...template, id: `op-${index + 1}`, name, skills: ['verniciatura', 'smontaggio'],
    }))
    data.operatorPrograms = data.plannerSettings.operators.slice(0, 3).map((operator, index) => ({
      date: '2026-07-27', operatorId: operator.id, operatorName: operator.name,
      generatedAt: '2026-07-27T07:00:00.000Z', revision: 1,
      tasks: [{
        id: `running:job-${index}:paint:${operator.id}`,
        operatorId: operator.id, operatorName: operator.name,
        vehicleId: `busy-${index}`, plate: `ZZ99${index}ZZ`, jobId: `job-${index}`,
        jobNumber: `COMM-${index}`, phaseId: 'paint', phaseName: 'Verniciatura',
        startAt: '2026-07-27T08:00:00.000Z', endAt: '2026-07-27T09:00:00.000Z',
        plannedMinutes: 60, priority: 'Normale' as const, reason: 'Test', revision: 1,
        manualOnlyStationWork: index === 2,
      }],
    }))
    const forecast = () => simulateEstimateProductionForecast(data, {
      plate: 'AB123CD', referenceDate: '2026-07-27',
      lines: forecastLines([{ name: 'Smontaggio', minutes: 60 }]),
    })
    expect(forecast().phasePlans[0]).toMatchObject({
      startAt: '2026-07-27T08:00:00.000Z', operatorIds: ['op-4'],
    })
    // The same third slot, if automatic/mixed, remains reserved until drying ends.
    data.operatorPrograms[2].tasks[0].manualOnlyStationWork = false
    expect(forecast().phasePlans[0].startAt).toBe('2026-07-27T10:00:00.000Z')
  })

  it('mantiene la prima disponibilita sullo stesso giorno quando esiste ancora capacita residua', () => {
    const data = makeForecastData()
    data.vehicles = [{ ...vehicle('20', 8, '2026-07-27'), id: 'v-busy', plate: 'BUSY01', plannedEntryDate: '2026-07-27', manualPlanningDate: '2026-07-27' }]

    const simulation = simulateEstimateProductionForecast(data, {
      plate: 'AB123CD',
      priority: 'Normale',
      lines: forecastLines([{ name: 'Smontaggio', minutes: 120 }]),
      referenceDate: '2026-07-27',
    })

    expect(simulation.firstAvailabilityDate).toBe('2026-07-27')
    expect(simulation.estimatedStartAt.slice(0, 10)).toBe('2026-07-27')
  })

  it('prevede un solo operatore anche per le fasi urgenti', () => {
    const data = makeForecastData()
    const single = simulateEstimateProductionForecast(data, {
      plate: 'AB123CD',
      priority: 'Normale',
      lines: forecastLines([{ name: 'Smontaggio', minutes: 60 }]),
      referenceDate: '2026-07-27',
    })
    const multiple = simulateEstimateProductionForecast(data, {
      plate: 'AB123CD',
      priority: 'Urgente',
      lines: forecastLines([{ name: 'Smontaggio', minutes: 60 }]),
      referenceDate: '2026-07-27',
    })

    expect(single.phasePlans[0].operatorNames).toHaveLength(1)
    expect(multiple.phasePlans[0].operatorNames).toHaveLength(1)
  })

  it('rispetta le dipendenze tra fasi e puo attraversare piu giorni lavorativi', () => {
    const data = makeForecastData()
    const simulation = simulateEstimateProductionForecast(data, {
      plate: 'AB123CD',
      priority: 'Normale',
      lines: forecastLines([
        { name: 'Smontaggio', minutes: 300 },
        { name: 'Lattoneria', minutes: 300 },
      ]),
      referenceDate: '2026-07-25',
    })

    expect(simulation.phasePlans[1].startAt >= simulation.phasePlans[0].endAt).toBe(true)
    expect(simulation.technicalCompletionAt.slice(0, 10)).toBe('2026-07-28')
  })

  it('salta weekend e giorni non lavorativi nel completamento', () => {
    const data = makeForecastData()
    const simulation = simulateEstimateProductionForecast(data, {
      plate: 'AB123CD',
      priority: 'Normale',
      lines: forecastLines([{ name: 'Smontaggio', minutes: 600 }]),
      referenceDate: '2026-07-31',
    })

    expect(simulation.technicalCompletionAt.slice(0, 10)).toBe('2026-08-03')
  })

  it('valuta la compatibilita della data cliente e applica il buffer', () => {
    const data = makeForecastData()
    data.plannerSettings.deliveryBufferMode = 'hours'
    data.plannerSettings.deliveryBufferValue = 2
    const compatible = simulateEstimateProductionForecast(data, {
      plate: 'AB123CD',
      priority: 'Normale',
      requestedDeliveryDate: '2026-07-28',
      lines: forecastLines([{ name: 'Smontaggio', minutes: 120 }]),
      referenceDate: '2026-07-27',
    })
    const impossible = simulateEstimateProductionForecast(data, {
      plate: 'AB123CD',
      priority: 'Normale',
      requestedDeliveryDate: '2026-07-27',
      lines: forecastLines([{ name: 'Smontaggio', minutes: 600 }]),
      referenceDate: '2026-07-27',
    })

    expect(compatible.requestedDeliveryCompatible).toBe(true)
    expect(compatible.advisedDeliveryDate).toBe('2026-07-27')
    expect(impossible.requestedDeliveryCompatible).toBe(false)
  })
})

describe('12 scenari priorita planner', () => {
  const prioritySettings: PlannerSettings = {
    ...settings,
    operators: [
      { id: 'op-p1', name: 'Operatore 1', dailyHours: 8, active: true, skills: ['smontaggio', 'lattoneria', 'preparazione', 'stuccatura', 'verniciatura', 'rimontaggio', 'lucidatura', 'lavaggio', 'controllo'] },
      { id: 'op-p2', name: 'Operatore 2', dailyHours: 8, active: true, skills: ['smontaggio', 'lattoneria', 'preparazione', 'stuccatura', 'verniciatura', 'rimontaggio', 'lucidatura', 'lavaggio', 'controllo'] },
    ],
    safetyMarginPercent: 0,
    plannerPriorityWeights: {
      urgency: 150,
      promisedDate: 140,
      daysToDelivery: 120,
      accumulatedDelay: 110,
      startedWork: 100,
      marginPerHour: 40,
      totalMargin: 30,
      operatorAvailability: 20,
      technicalReady: 20,
      capacityOptimization: 10,
      fifo: 5,
      blockedPenalty: 200,
    },
  }

  const estimateLine = (description: string, minutes: number, taxableAmount: number) => ({
    id: `line-${description}`,
    description,
    category: 'carrozzeria' as const,
    standardWorkName: description,
    categoryOrPhase: description,
    standardMinutes: minutes,
    estimatedMinutes: minutes,
    lineTotalMinutes: minutes,
    calculationType: 'per-vehicle' as const,
    manualTimeOverride: false,
    appliedRuleSummary: '',
    requiredSkill: description.toLowerCase(),
    cycleOrder: 10,
    quantity: 1,
    unitPrice: taxableAmount,
    discount: 0,
    taxableAmount,
    vatRate: 22,
    vatAmount: Math.round(taxableAmount * 0.22 * 100) / 100,
    total: Math.round(taxableAmount * 1.22 * 100) / 100,
  })

  const priorityVehicle = (id: string, plate: string, priority: 'Normale' | 'Alta' | 'Urgente', requestedDeliveryDate = ''): Vehicle => ({
    ...vehicle(id, 6, requestedDeliveryDate || '2026-08-20'),
    id,
    plate,
    priority,
    requestedDeliveryDate,
    plannedEntryDate: '2026-08-14',
    manualPlanningDate: '2026-08-14',
    status: 'in-lavorazione',
  })

  const priorityJob = (input: {
    id: string
    number: string
    vehicleId: string
    plate: string
    priority: 'Normale' | 'Alta' | 'Urgente'
    expectedDeliveryDate?: string
    phaseStatus?: 'Da fare' | 'In lavorazione'
    minutes: number
    taxableAmount: number
  }): RepairJob => ({
    id: input.id,
    number: input.number,
    estimateId: null,
    customerId: 'c1',
    vehicleId: input.vehicleId,
    plate: input.plate,
    coneNumber: null,
    entryDate: '2026-08-14',
    expectedDeliveryDate: input.expectedDeliveryDate ?? '',
    priority: input.priority,
    responsible: '',
    status: 'In lavorazione',
    companyName: '',
    contactName: '',
    notes: '',
    blocks: [],
    lines: [estimateLine('Lattoneria', input.minutes, input.taxableAmount)],
    phases: [{
      id: `phase-${input.id}`,
      name: 'Lattoneria',
      status: input.phaseStatus ?? 'Da fare',
      operatorAssignments: [],
      estimatedMinutes: input.minutes,
      actualMinutes: 0,
      notes: '',
      blockedReason: '',
      requiredSkill: 'lattoneria',
      cycleOrder: 20,
      notRequired: false,
      technicalWaitMinutes: 0,
      technicalWaitBlocksPhaseNames: [],
      timeAdjustments: [],
    }],
    qualityChecklist: [],
    taxableAmount: input.taxableAmount,
    vatAmount: Math.round(input.taxableAmount * 0.22 * 100) / 100,
    total: Math.round(input.taxableAmount * 1.22 * 100) / 100,
    progressPercent: 0,
    createdAt: `2026-08-14T08:00:0${input.id.slice(-1)}.000Z`,
    updatedAt: `2026-08-14T08:00:0${input.id.slice(-1)}.000Z`,
    history: [],
  })

  const makePriorityData = () => {
    const data = structuredClone(emptyData)
    data.plannerSettings = structuredClone(prioritySettings)
    data.customers = [{ id: 'c1', type: 'Privato', name: 'Cliente', phone: '1', email: '', taxId: '', address: '', createdAt: '2026-08-14T00:00:00.000Z' }]
    return data
  }

  it('dà precedenza alla nuova commessa sulle attività in coda senza spostare quella in corso', () => {
    const data = makePriorityData()
    data.plannerSettings.operators = data.plannerSettings.operators.slice(0, 1)
    const existing = [
      { id: 'j1', number: 'COMM-1', vehicleId: 'v1', plate: 'OLD001', priority: 'Urgente' as const, expectedDeliveryDate: '2026-08-14', minutes: 60, taxableAmount: 700 },
      { id: 'j2', number: 'COMM-2', vehicleId: 'v2', plate: 'NEW002', priority: 'Normale' as const, expectedDeliveryDate: '2026-08-17', minutes: 60, taxableAmount: 100 },
      { id: 'j3', number: 'COMM-3', vehicleId: 'v3', plate: 'RUN003', priority: 'Normale' as const, minutes: 60, taxableAmount: 100, phaseStatus: 'In lavorazione' as const },
    ]
    data.vehicles = existing.map(item => priorityVehicle(item.vehicleId, item.plate, item.priority, item.expectedDeliveryDate))
    data.jobs = existing.map(item => ({...priorityJob(item), planningPrecedence: item.id === 'j2'}))
    const result = generateOperatorPrograms(data, '2026-08-14')
    expect(result.programs.flatMap(program => program.tasks).map(task => task.plate)).toEqual(['RUN003', 'NEW002', 'OLD001'])
  })

  it('scarta una vettura consegnata anche se commessa e programma precedente sono ancora aperti', () => {
    const data = makePriorityData()
    const work = {id:'j1', number:'COMM-1', vehicleId:'v1', plate:'OLD001', priority:'Normale' as const, minutes:60, taxableAmount:100}
    data.vehicles = [priorityVehicle(work.vehicleId, work.plate, work.priority)]
    data.jobs = [priorityJob(work)]
    const day = '2026-08-14'
    data.operatorPrograms = generateOperatorPrograms(data, day).programs
    const program = data.operatorPrograms.find(item => item.tasks.length)!
    expect(nextTaskForOperator(data, program.operatorId, program.tasks[0].startAt)?.plate).toBe(work.plate)

    data.vehicles[0].status = 'consegnata'
    expect(data.jobs[0].status).toBe('In lavorazione')
    expect(buildPlannerQueue(data, day)).toEqual([])
    expect(nextTaskForOperator(data, program.operatorId, program.tasks[0].startAt)).toBeNull()
    expect(generateOperatorPrograms(data, day).programs.flatMap(item => item.tasks)).toEqual([])
  })

  it('toglie dal programma una vettura in attesa ricambi e la ripianifica quando sono disponibili', () => {
    let data = makePriorityData()
    const work = {id:'j1', number:'COMM-1', vehicleId:'v1', plate:'PART01', priority:'Normale' as const, minutes:60, taxableAmount:100}
    const day = '2026-08-14'
    data.vehicles = [priorityVehicle(work.vehicleId, work.plate, work.priority)]
    data.jobs = [priorityJob(work)]
    data.operatorPrograms = generateOperatorPrograms(data, day).programs
    const program = data.operatorPrograms.find(item => item.tasks.length)!
    data.vehicles[0].status = 'in-attesa-ricambi'
    expect(data.vehicles[0].partsStatus).toBe('Disponibili')
    expect(buildPlannerQueue(data, day)[0]).toMatchObject({schedulable:false, reason:'Attesa ricambi'})
    expect(nextTaskForOperator(data, program.operatorId, program.tasks[0].startAt)).toBeNull()
    expect(generateOperatorPrograms(data, day).programs.flatMap(item => item.tasks)).toEqual([])

    data = changeVehicleStatus(data, work.vehicleId, 'in-attesa-ricambi')
    expect(data.vehicles[0].partsStatus).toBe('Mancanti')
    data = changeVehicleStatus(data, work.vehicleId, 'da-pianificare')
    expect(data.vehicles[0].partsStatus).toBe('Disponibili')
    expect(generateOperatorPrograms(data, day).programs.flatMap(item => item.tasks)).toHaveLength(1)
  })

  it('1) preventivo senza data -> data automatica', () => {
    const data = makePriorityData()
    const simulation = simulateEstimateProductionForecast(data, {
      plate: 'AA111AA',
      priority: 'Normale',
      lines: [estimateLine('Smontaggio', 120, 300)],
      referenceDate: '2026-08-14',
    })
    expect(simulation.advisedDeliveryDate).toBeTruthy()
    expect(simulation.requestedDeliveryDate).toBeUndefined()
  })

  it('2) data manuale -> vincolo di consegna', () => {
    const data = makePriorityData()
    const simulation = simulateEstimateProductionForecast(data, {
      plate: 'AA222AA',
      priority: 'Normale',
      requestedDeliveryDate: '2026-08-14',
      lines: [estimateLine('Smontaggio', 600, 300)],
      referenceDate: '2026-08-14',
    })
    expect(simulation.requestedDeliveryCompatible).toBe(false)
  })

  it('3) urgente con data', () => {
    const data = makePriorityData()
    const urgentVehicle = priorityVehicle('v-u', 'URG001', 'Urgente', '2026-08-14')
    const normalVehicle = priorityVehicle('v-n', 'NOR001', 'Normale', '2026-08-16')
    data.vehicles = [urgentVehicle, normalVehicle]
    data.jobs = [
      priorityJob({ id: 'j-u', number: 'COMM-U', vehicleId: 'v-u', plate: 'URG001', priority: 'Urgente', expectedDeliveryDate: '2026-08-14', minutes: 120, taxableAmount: 500 }),
      priorityJob({ id: 'j-n', number: 'COMM-N', vehicleId: 'v-n', plate: 'NOR001', priority: 'Normale', expectedDeliveryDate: '2026-08-16', minutes: 120, taxableAmount: 500 }),
    ]
    const generated = generateOperatorPrograms(data, '2026-08-14', 'Scenario 3')
    const firstTask = generated.programs.find((program) => program.operatorId === 'op-p1')?.tasks[0]
    expect(firstTask?.jobNumber).toBe('COMM-U')
  })

  it('4) urgente senza data', () => {
    const data = makePriorityData()
    data.vehicles = [priorityVehicle('v-u', 'URG002', 'Urgente', ''), priorityVehicle('v-n', 'NOR002', 'Normale', '')]
    data.jobs = [
      priorityJob({ id: 'j-u', number: 'COMM-U2', vehicleId: 'v-u', plate: 'URG002', priority: 'Urgente', minutes: 120, taxableAmount: 500 }),
      priorityJob({ id: 'j-n', number: 'COMM-N2', vehicleId: 'v-n', plate: 'NOR002', priority: 'Normale', minutes: 120, taxableAmount: 500 }),
    ]
    const generated = generateOperatorPrograms(data, '2026-08-14', 'Scenario 4')
    const firstTask = generated.programs.find((program) => program.operatorId === 'op-p1')?.tasks[0]
    expect(firstTask?.jobNumber).toBe('COMM-U2')
  })

  it('5) vettura normale ripianificata per fare spazio a urgente', () => {
    const constrainedSettings: PlannerSettings = {
      ...prioritySettings,
      operators: [{ id: 'op-only', name: 'Solo', dailyHours: 8, active: true, skills: ['lattoneria'] }],
    }
    const normal = { ...priorityVehicle('v-norm', 'NOR003', 'Normale', '2026-08-15'), estimatedHours: 10 }
    const urgent = { ...priorityVehicle('v-urg', 'URG003', 'Urgente', '2026-08-14'), estimatedHours: 10 }
    const before = calculatePlanner([normal], constrainedSettings, '2026-08-14').vehicles.find((item) => item.vehicleId === 'v-norm')
    const after = calculatePlanner([normal, urgent], constrainedSettings, '2026-08-14').vehicles.find((item) => item.vehicleId === 'v-norm')
    if (!before || !after) throw new Error('Pianificazione mancante per scenario 5')
    expect(before.calculatedDeliveryDate < after.calculatedDeliveryDate).toBe(true)
  })

  it('6) vettura con lavorazione gia iniziata non spostata', () => {
    const data = makePriorityData()
    const startedVehicle = priorityVehicle('v-start', 'STA001', 'Normale', '2026-08-14')
    const urgentNoDateVehicle = priorityVehicle('v-urg', 'URG004', 'Urgente', '')
    data.vehicles = [startedVehicle, urgentNoDateVehicle]
    const startedJob = priorityJob({ id: 'j-start', number: 'COMM-START', vehicleId: 'v-start', plate: 'STA001', priority: 'Normale', expectedDeliveryDate: '2026-08-14', phaseStatus: 'In lavorazione', minutes: 180, taxableAmount: 600 })
    startedJob.phases[0].operatorAssignments = [{ id: 'as-1', operatorName: 'Operatore 1', startedAt: '2026-08-14T08:00:00.000Z', workedMinutes: 30, activityStatus: 'Attivo' }]
    const urgentJob = priorityJob({ id: 'j-urg', number: 'COMM-URG4', vehicleId: 'v-urg', plate: 'URG004', priority: 'Urgente', minutes: 120, taxableAmount: 700 })
    data.jobs = [startedJob, urgentJob]
    const generated = generateOperatorPrograms(data, '2026-08-14', 'Scenario 6')
    const firstTask = generated.programs.find((program) => program.operatorId === 'op-p1')?.tasks[0]
    expect(firstTask?.jobNumber).toBe('COMM-START')
  })

  it('7) data promessa prevale sul margine', () => {
    const data = makePriorityData()
    data.vehicles = [priorityVehicle('v-low', 'LOW001', 'Normale', '2026-08-14'), priorityVehicle('v-high', 'HIG001', 'Normale', '')]
    data.jobs = [
      priorityJob({ id: 'j-low', number: 'COMM-LOW', vehicleId: 'v-low', plate: 'LOW001', priority: 'Normale', expectedDeliveryDate: '2026-08-14', minutes: 120, taxableAmount: 400 }),
      priorityJob({ id: 'j-high', number: 'COMM-HIGH', vehicleId: 'v-high', plate: 'HIG001', priority: 'Normale', minutes: 120, taxableAmount: 5000 }),
    ]
    const generated = generateOperatorPrograms(data, '2026-08-14', 'Scenario 7')
    const firstTask = generated.programs.find((program) => program.operatorId === 'op-p1')?.tasks[0]
    expect(firstTask?.jobNumber).toBe('COMM-LOW')
  })

  it('8) margine/ora maggiore usato solo a parita di vincoli superiori', () => {
    const data = makePriorityData()
    data.vehicles = [priorityVehicle('v-mh1', 'MH1001', 'Normale', ''), priorityVehicle('v-mh2', 'MH2001', 'Normale', '')]
    data.jobs = [
      priorityJob({ id: 'j-mh1', number: 'COMM-MH1', vehicleId: 'v-mh1', plate: 'MH1001', priority: 'Normale', minutes: 240, taxableAmount: 800 }),
      priorityJob({ id: 'j-mh2', number: 'COMM-MH2', vehicleId: 'v-mh2', plate: 'MH2001', priority: 'Normale', minutes: 120, taxableAmount: 900 }),
    ]
    const generated = generateOperatorPrograms(data, '2026-08-14', 'Scenario 8')
    const firstTask = generated.programs.find((program) => program.operatorId === 'op-p1')?.tasks[0]
    expect(firstTask?.jobNumber).toBe('COMM-MH2')
  })

  it('a parità di consegna e margine privilegia la commessa confermata da oltre quattro giorni', () => {
    const data=makePriorityData()
    data.vehicles=[{...priorityVehicle('v-new','NEW004','Normale',''),createdAt:'2026-08-13T08:00:00Z'}, {...priorityVehicle('v-old','OLD004','Normale',''),createdAt:'2026-08-09T08:00:00Z'}]
    data.jobs=[priorityJob({id:'j-new',number:'COMM-NEW4',vehicleId:'v-new',plate:'NEW004',priority:'Urgente',minutes:120,taxableAmount:500}),priorityJob({id:'j-old',number:'COMM-OLD4',vehicleId:'v-old',plate:'OLD004',priority:'Normale',minutes:120,taxableAmount:500})]
    data.jobs[0].createdAt='2026-08-13T08:00:00Z'
    data.jobs[1].createdAt='2026-08-09T08:00:00Z'
    expect(generateOperatorPrograms(data,'2026-08-14').programs.find(p=>p.operatorId==='op-p1')?.tasks[0]?.jobNumber).toBe('COMM-OLD4')
  })

  it('non scambia la consegna stimata per una promessa e non usa IVA come margine', () => {
    const data=makePriorityData()
    data.vehicles=[priorityVehicle('v-low','LOWVAT','Normale',''),priorityVehicle('v-high','HIGHNET','Normale','')]
    const low=priorityJob({id:'j-low',number:'COMM-LOWVAT',vehicleId:'v-low',plate:'LOWVAT',priority:'Normale',expectedDeliveryDate:'2026-08-14',minutes:120,taxableAmount:800})
    low.agreedDeliveryDate='';low.total=1600;low.vatAmount=800
    const high=priorityJob({id:'j-high',number:'COMM-HIGHNET',vehicleId:'v-high',plate:'HIGHNET',priority:'Normale',minutes:120,taxableAmount:900});high.agreedDeliveryDate=''
    data.jobs=[low,high]
    expect(generateOperatorPrograms(data,'2026-08-14').programs.find(p=>p.operatorId==='op-p1')?.tasks[0]?.jobNumber).toBe('COMM-HIGHNET')
  })

  it('9) anticipo lavorazione -> ricalcolo', () => {
    const data = makeProgramData()
    const before = recalculateOperatorPrograms(data, '2026-07-27', 'Prima')
    const job = before.jobs?.find((item) => item.id === 'j1')
    if (!job) throw new Error('Job mancante')
    job.phases[1].status = 'Completata'
    job.phases.push({
      id: 'p-j1-next',
      name: 'Rimontaggio',
      status: 'Da fare',
      operatorAssignments: [],
      estimatedMinutes: 60,
      actualMinutes: 0,
      notes: '',
      blockedReason: '',
      requiredSkill: 'rimontaggio',
      cycleOrder: 40,
      notRequired: false,
      technicalWaitMinutes: 0,
      technicalWaitBlocksPhaseNames: [],
      timeAdjustments: [],
    })
    const after = recalculateOperatorPrograms(before, '2026-07-27', 'Anticipo')
    expect(after.operatorPrograms?.find((program) => program.operatorId === 'op-1')?.tasks[0]?.phaseName).toBe('Rimontaggio')
  })

  it('10) ritardo lavorazione -> ricalcolo', () => {
    const data = makeProgramData()
    const before = recalculateOperatorPrograms(data, '2026-07-27', 'Prima')
    const beforeEnd = before.operatorPrograms?.find((program) => program.operatorId === 'op-1')?.tasks[0]?.endAt ?? ''
    const delayed = structuredClone(before)
    const phase = delayed.jobs?.find((job) => job.id === 'j1')?.phases.find((item) => item.name === 'Lattoneria')
    if (!phase) throw new Error('Fase mancante')
    phase.estimatedMinutes = 300
    const after = recalculateOperatorPrograms(delayed, '2026-07-27', 'Ritardo')
    const afterEnd = after.operatorPrograms?.find((program) => program.operatorId === 'op-1')?.tasks[0]?.endAt ?? ''
    expect(afterEnd > beforeEnd).toBe(true)
  })

  it('11) storico degli spostamenti con motivazione', () => {
    const data = recalculateOperatorPrograms(makeProgramData(), '2026-07-27', 'Prima')
    const urgentVehicle = { ...vehicle('90', 8, '2026-07-27'), id: 'v90', plate: 'AA990AA', priority: 'Urgente' as const }
    data.vehicles.push(urgentVehicle)
    data.jobs?.push(baseJob('j90', 'COMM-00990', 'v90', 'AA990AA', 'Urgente', '2026-07-27'))
    const after = recalculateOperatorPrograms(data, '2026-07-27', 'Inserimento vettura urgente')
    expect((after.operatorProgramHistory ?? [])[0]?.reason).toMatch(/Inserimento vettura urgente/)
    expect((after.operatorProgramHistory ?? [])[0]?.reason).toMatch(/ripianificate/i)
  })

  it('12) simulazione impatto prima della conferma', () => {
    const data = makePriorityData()
    data.vehicles = [{ ...priorityVehicle('v-base', 'BAS001', 'Normale', '2026-08-14'), estimatedHours: 10 }]
    const simulation = simulateEstimateProductionForecast(data, {
      plate: 'NEW001',
      priority: 'Urgente',
      requestedDeliveryDate: '2026-08-14',
      lines: [estimateLine('Lattoneria', 240, 1200)],
      referenceDate: '2026-08-14',
    })
    expect(simulation.plannerImpact).toBeTruthy()
    expect(typeof simulation.plannerImpact?.summary).toBe('string')
  })
})

describe('calendario orari di lavoro', () => {
  const calendarSettings: PlannerSettings = {
    ...settings,
    weeklyWorkSchedule: [
      { dayOfWeek: 1, active: true, intervals: [{ startTime: '08:00', endTime: '12:30' }, { startTime: '13:30', endTime: '18:00' }] },
      { dayOfWeek: 2, active: true, intervals: [{ startTime: '08:00', endTime: '12:30' }, { startTime: '13:30', endTime: '18:00' }] },
      { dayOfWeek: 3, active: true, intervals: [{ startTime: '08:00', endTime: '12:30' }, { startTime: '13:30', endTime: '18:00' }] },
      { dayOfWeek: 4, active: true, intervals: [{ startTime: '08:00', endTime: '12:30' }, { startTime: '13:30', endTime: '18:00' }] },
      { dayOfWeek: 5, active: true, intervals: [{ startTime: '08:00', endTime: '12:30' }, { startTime: '13:30', endTime: '18:00' }] },
      { dayOfWeek: 6, active: false, intervals: [] },
      { dayOfWeek: 0, active: false, intervals: [] },
    ],
    companyClosures: [],
  }

  it('gestisce lavoro interamente al mattino', () => {
    expect(addWorkingMinutes('2026-07-27T08:00:00.000Z', 120, calendarSettings)).toBe('2026-07-27T10:00:00.000Z')
  })

  it('gestisce attraversamento pausa pranzo', () => {
    expect(addWorkingMinutes('2026-07-27T11:30:00.000Z', 180, calendarSettings)).toBe('2026-07-27T15:30:00.000Z')
  })

  it('prosegue il giorno successivo oltre orario di chiusura', () => {
    expect(addWorkingMinutes('2026-07-27T17:00:00.000Z', 120, calendarSettings)).toBe('2026-07-28T10:00:00.000Z')
  })

  it('salta il weekend da venerdi a lunedi', () => {
    expect(addWorkingMinutes('2026-07-31T17:00:00.000Z', 120, calendarSettings)).toBe('2026-08-03T10:00:00.000Z')
  })

  it('salta festivita e chiusure aziendali', () => {
    const closed = { ...calendarSettings, holidays: ['2026-07-28'], companyClosures: [{ id: 'c1', type: 'chiusura-straordinaria' as const, startDate: '2026-07-29', endDate: '2026-07-29', note: 'Chiuso' }] }
    expect(nextWorkingInstant('2026-07-28T08:00:00.000Z', closed)).toBe('2026-07-30T08:00:00.000Z')
  })

  it('supporta mezze giornate aziendali', () => {
    const halfDay = { ...calendarSettings, companyClosures: [{ id: 'c2', type: 'mezza-giornata' as const, startDate: '2026-07-27', endDate: '2026-07-27', startTime: '13:30', endTime: '18:00', note: 'Pomeriggio chiuso' }] }
    expect(getCompanyWorkingIntervals('2026-07-27', halfDay)).toHaveLength(1)
    expect(addWorkingMinutes('2026-07-27T11:30:00.000Z', 180, halfDay)).toBe('2026-07-28T10:00:00.000Z')
  })
})

describe('no past scheduling', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  const makeNoPastData = () => {
    const data = structuredClone(emptyData)
    data.plannerSettings = {
      ...structuredClone(emptyData.plannerSettings),
      operators: [{ id: 'op-np', name: 'Operatore NP', dailyHours: 8, active: true, skills: ['lattoneria', 'smontaggio', 'preparazione'] }],
      workingDays: [1, 2, 3, 4, 5],
      efficiencyPercent: 100,
      safetyMarginPercent: 0,
      holidays: [],
      closures: [],
      absences: [],
      monthlyRevenueGoal: 0,
      ownerWithdrawalAmount: 0,
      ownerWithdrawalPlannedDate: '2026-08-31',
      monthlyMarginGoal: null,
    }
    data.customers = [{ id: 'c-np', type: 'Privato', name: 'Cliente', phone: '1', email: '', taxId: '', address: '', createdAt: '2026-08-10T00:00:00.000Z' }]
    data.vehicles = [{ ...vehicle('np1', 8, '2026-08-14'), id: 'v-np1', plate: 'NP001AA', priority: 'Normale', status: 'in-lavorazione', plannedEntryDate: '2026-08-13', manualPlanningDate: '2026-08-13' }]
    data.jobs = [{
      ...baseJob('j-np1', 'COMM-NP1', 'v-np1', 'NP001AA', 'Normale', '2026-08-14'),
      phases: [{ ...baseJob('j-np1', 'COMM-NP1', 'v-np1', 'NP001AA', 'Normale', '2026-08-14').phases[1], status: 'Da fare' }],
    }]
    return data
  }

  it('oggi 14/08 -> mai pianificare 13/08', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-14T10:30:00.000Z'))
    const data = makeNoPastData()
    const generated = generateOperatorPrograms(data, '2026-08-13', 'No past day test', '2026-08-14T10:30:00.000Z')
    const starts = generated.programs.flatMap((program) => program.tasks.map((task) => task.startAt.slice(0, 10)))
    expect(starts.every((date) => date >= '2026-08-14')).toBe(true)
  })

  it('oggi ore 10:30 -> mai pianificare prima delle 10:30', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-14T10:30:00.000Z'))
    const data = makeNoPastData()
    const generated = generateOperatorPrograms(data, '2026-08-14', 'No past time test', '2026-08-14T10:30:00.000Z')
    const first = generated.programs.find((program) => program.tasks.length)?.tasks[0]
    expect(first && first.startAt >= '2026-08-14T10:30:00.000Z').toBe(true)
  })

  it('dopo chiusura -> prossimo intervallo lavorativo', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-13T19:30:00.000Z'))
    const data = makeNoPastData()
    const generated = generateOperatorPrograms(data, '2026-08-13', 'After close test', '2026-08-13T19:30:00.000Z')
    const first = generated.programs.find((program) => program.tasks.length)?.tasks[0]
    expect(first?.startAt.slice(0, 10)).toBe('2026-08-14')
  })

  it('weekend chiuso -> lunedi', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-15T10:00:00.000Z'))
    const data = makeNoPastData()
    const generated = generateOperatorPrograms(data, '2026-08-15', 'Weekend test', '2026-08-15T10:00:00.000Z')
    const first = generated.programs.find((program) => program.tasks.length)?.tasks[0]
    expect(first?.startAt.slice(0, 10)).toBe('2026-08-17')
  })

  it('data promessa scaduta -> prima data realistica futura e motivo esplicito', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-14T10:30:00.000Z'))
    const data = makeNoPastData()
    const job = data.jobs?.find((item) => item.id === 'j-np1')
    if (!job) throw new Error('Job mancante')
    job.expectedDeliveryDate = '2026-08-13'
    const queue = buildPlannerQueue(data, '2026-08-13', 30, '2026-08-14T10:30:00.000Z')
    const item = queue.find((entry) => entry.jobId === 'j-np1')
    expect(item?.reason).toBe('Data richiesta scaduta')
    const plan = calculatePlanner(data.vehicles, data.plannerSettings, '2026-08-13', '2026-08-14T10:30:00.000Z').vehicles.find((entry) => entry.vehicleId === 'v-np1')
    expect((plan?.suggestedDate ?? '') >= '2026-08-14').toBe(true)
  })

  it('urgente -> mai nel passato', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-14T10:30:00.000Z'))
    const data = makeNoPastData()
    const job = data.jobs?.find((item) => item.id === 'j-np1')
    const vehicleData = data.vehicles.find((item) => item.id === 'v-np1')
    if (!job || !vehicleData) throw new Error('Dati mancanti')
    job.priority = 'Urgente'
    vehicleData.priority = 'Urgente'
    const generated = generateOperatorPrograms(data, '2026-08-13', 'Urgent floor test', '2026-08-14T10:30:00.000Z')
    const first = generated.programs.find((program) => program.tasks.length)?.tasks[0]
    expect(first && first.startAt >= '2026-08-14T10:30:00.000Z').toBe(true)
  })

  it('ripianificazione -> solo da now in avanti', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-14T10:30:00.000Z'))
    const data = makeNoPastData()
    const seeded = recalculateOperatorPrograms(data, '2026-08-13', 'Before now replan', '2026-08-14T10:30:00.000Z')
    const starts = (seeded.operatorPrograms ?? []).flatMap((program) => program.tasks.map((task) => task.startAt))
    expect(starts.every((start) => start >= '2026-08-14T10:30:00.000Z')).toBe(true)
  })

  it('attivita storiche passate rimangono inalterate e visibili', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-15T10:30:00.000Z'))
    const data = makeNoPastData()
    data.jobs = [{
      ...baseJob('j-old-active', 'COMM-OLD-ACTIVE', 'v-np1', 'NP001AA', 'Normale', '2026-08-16'),
      status: 'In lavorazione',
      phases: [{
        id: 'phase-old-active',
        name: 'Lattoneria',
        status: 'Da fare',
        operatorAssignments: [],
        estimatedMinutes: 60,
        actualMinutes: 0,
        notes: '',
        blockedReason: '',
      }],
    }]
    data.operatorPrograms = [{
      date: '2026-08-13',
      operatorId: 'op-np',
      operatorName: 'Operatore NP',
      generatedAt: '2026-08-13T12:00:00.000Z',
      revision: 1,
      tasks: [{
        id: 'hist-task',
        operatorId: 'op-np',
        operatorName: 'Operatore NP',
        vehicleId: 'v-np1',
        plate: 'NP001AA',
        jobId: 'j-old-active',
        jobNumber: 'COMM-OLD-ACTIVE',
        phaseId: 'phase-old-active',
        phaseName: 'Lattoneria',
        startAt: '2026-08-13T09:00:00.000Z',
        endAt: '2026-08-13T10:00:00.000Z',
        plannedMinutes: 60,
        priority: 'Normale',
        reason: 'Storico reale',
        revision: 1,
      }],
    }]
    const next = recalculateOperatorPrograms(data, '2026-08-15', 'Preserve history', '2026-08-15T10:30:00.000Z')
    const activeTasks = (next.operatorPrograms ?? []).flatMap((program) => program.tasks.filter((task) => task.jobId === 'j-old-active').map((task) => ({ date: program.date, startAt: task.startAt })))
    expect(activeTasks.every((task) => task.date >= '2026-08-15' && task.startAt >= '2026-08-15T10:30:00.000Z')).toBe(true)
    expect(activeTasks.some((task) => task.date === '2026-08-17')).toBe(true)
    const hasPastInCurrent = (next.operatorPrograms ?? []).some((program) => program.date < '2026-08-15' && program.tasks.some((task) => task.jobId === 'j-old-active'))
    expect(hasPastInCurrent).toBe(false)
    const hasPastInHistory = (next.operatorProgramHistory ?? []).some((entry) => (entry.previousPrograms ?? []).some((program) => program.tasks.some((task) => task.id === 'hist-task')))
    expect(hasPastInHistory).toBe(true)
  })

  it('timezone locale -> nessuno slittamento di giornata', () => {
    vi.useFakeTimers()
    const now = new Date('2026-08-13T22:30:00.000Z')
    vi.setSystemTime(now)
    const expected = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    expect(todayKey()).toBe(expected)
  })

  it('attivita ieri non completata -> ripianificata al primo slot utile', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-15T10:30:00.000Z'))
    const data = makeNoPastData()
    const recalculated = recalculateOperatorPrograms(data, '2026-08-15', 'Arretrato da ieri', '2026-08-15T10:30:00.000Z')
    const task = (recalculated.operatorPrograms ?? []).flatMap((program) => program.tasks).find((item) => item.jobId === 'j-np1')
    expect(task).toBeTruthy()
    expect(task && task.startAt >= '2026-08-15T10:30:00.000Z').toBe(true)
    expect(task?.startAt.slice(0, 10)).toBe('2026-08-17')
  })
})

describe('commesse attive restano operative fino a consegna', () => {
  const buildActiveData = () => {
    const data = makeProgramData()
    data.vehicles = [{ ...vehicle('41', 6, '2026-08-16'), id: 'v-active', plate: 'CD123SN', status: 'Pronta', coneNumber: 5, priority: 'Normale', plannedEntryDate: '2026-08-13', manualPlanningDate: '2026-08-13' }]
    data.jobs = [{
      ...baseJob('j-active', 'COMM-ACTIVE', 'v-active', 'CD123SN', 'Normale', '2026-08-16'),
      status: 'Pronta consegna',
      phases: [{
        id: 'phase-active-1',
        name: 'Controllo qualità',
        status: 'Da fare',
        operatorAssignments: [],
        estimatedMinutes: 60,
        actualMinutes: 0,
        notes: '',
        blockedReason: '',
      }],
    }]
    return data
  }

  it('commessa attiva -> sempre presente nel Planner', () => {
    const data = buildActiveData()
    const queue = buildPlannerQueue(data, '2026-08-15', 30, '2026-08-15T10:00:00.000Z')
    expect(queue.some((item) => item.jobId === 'j-active')).toBe(true)
  })

  it('Pronta -> rimane nel Planner/presente', () => {
    const data = buildActiveData()
    data.vehicles[0].status = 'Pronta'
    const queue = buildPlannerQueue(data, '2026-08-15', 30, '2026-08-15T10:00:00.000Z')
    expect(queue.some((item) => item.jobId === 'j-active')).toBe(true)
  })

  it('In attesa ricambi -> rimane presente', () => {
    const data = buildActiveData()
    data.vehicles[0].partsStatus = 'Mancanti'
    data.vehicles[0].blockReason = 'Attesa ricambi paraurti'
    const queue = buildPlannerQueue(data, '2026-08-15', 30, '2026-08-15T10:00:00.000Z')
    const item = queue.find((entry) => entry.jobId === 'j-active')
    expect(item).toBeTruthy()
    expect(item?.schedulable).toBe(false)
    expect(item?.reason).toMatch(/Attesa ricambi/i)
  })

  it('Bloccata -> rimane presente', () => {
    const data = buildActiveData()
    if (!data.jobs?.[0]) throw new Error('Job mancante')
    data.jobs[0].status = 'In attesa'
    const queue = buildPlannerQueue(data, '2026-08-15', 30, '2026-08-15T10:00:00.000Z')
    const item = queue.find((entry) => entry.jobId === 'j-active')
    expect(item).toBeTruthy()
    expect(item?.schedulable).toBe(false)
    expect(item?.reason).toMatch(/Bloccata/i)
  })

  it('nessuno slot -> Da pianificare, non scompare', () => {
    const data = buildActiveData()
    data.plannerSettings.operators = []
    const queue = buildPlannerQueue(data, '2026-08-15', 30, '2026-08-15T10:00:00.000Z')
    const item = queue.find((entry) => entry.jobId === 'j-active')
    expect(item).toBeTruthy()
    expect(item?.schedulable).toBe(false)
  })

  it('Consegnata -> esce dal Planner futuro', () => {
    const data = buildActiveData()
    const seeded = recalculateOperatorPrograms(data, '2026-08-15', 'Piano iniziale', '2026-08-15T10:00:00.000Z')
    if (!seeded.jobs || !seeded.vehicles.length) throw new Error('Dati mancanti')
    seeded.jobs[0].status = 'Consegnata'
    seeded.vehicles[0].status = 'Consegnata'
    const afterDelivery = recalculateOperatorPrograms(seeded, '2026-08-16', 'Consegna', '2026-08-16T10:00:00.000Z')
    const stillPlanned = (afterDelivery.operatorPrograms ?? []).some((program) => program.date >= '2026-08-16' && program.tasks.some((task) => task.jobId === 'j-active'))
    expect(stillPlanned).toBe(false)
  })

  it('Consegnata -> storico conservato', () => {
    const seeded = buildActiveData()
    seeded.operatorPrograms = [{
      date: '2026-08-16',
      operatorId: 'op-1',
      operatorName: 'Filippo',
      generatedAt: '2026-08-15T12:00:00.000Z',
      revision: 1,
      tasks: [{
        id: 'task-active-history',
        operatorId: 'op-1',
        operatorName: 'Filippo',
        vehicleId: 'v-active',
        plate: 'CD123SN',
        jobId: 'j-active',
        jobNumber: 'COMM-ACTIVE',
        phaseId: 'phase-active-1',
        phaseName: 'Controllo qualità',
        startAt: '2026-08-16T08:00:00.000Z',
        endAt: '2026-08-16T09:00:00.000Z',
        plannedMinutes: 60,
        priority: 'Normale',
        reason: 'Pianificazione iniziale',
        revision: 1,
      }],
      summary: {
        plannedMinutes: 60,
        actualMinutes: 0,
        differenceMinutes: -60,
        overtimeMinutes: 0,
        advancedMinutes: 0,
        completedPlannedMinutes: 0,
        efficiencyPercent: 0,
      },
    }]
    if (!seeded.jobs || !seeded.vehicles.length) throw new Error('Dati mancanti')
    seeded.jobs[0].status = 'Consegnata'
    seeded.vehicles[0].status = 'consegnata'
    const afterDelivery = recalculateOperatorPrograms(seeded, '2026-08-16', 'Consegna', '2026-08-16T10:00:00.000Z')
    const preservedInHistory = (afterDelivery.operatorProgramHistory ?? []).some((entry) => (entry.previousPrograms ?? []).some((program) => program.tasks.some((task) => task.jobId === 'j-active')))
    expect(preservedInHistory).toBe(true)
  })

  it('Consegnata -> cono liberato', () => {
    const data = buildActiveData()
    if (!data.jobs?.[0]) throw new Error('Job mancante')
    data.jobs[0].status = 'Consegnata'
    data.vehicles[0].status = 'consegnata'
    const synced = syncOperationalStateFromJobs(data)
    expect(synced.vehicles.find((item) => item.id === 'v-active')?.coneNumber).toBe(null)
  })

  it('ricalcolo ripetuto -> nessuna commessa attiva persa', () => {
    let data = buildActiveData()
    for (let index = 0; index < 5; index += 1) {
      const date = `2026-08-${String(15 + index).padStart(2, '0')}`
      data = recalculateOperatorPrograms(data, date, `Loop ${index + 1}`, `${date}T10:00:00.000Z`)
      const activeJobIds = new Set((data.jobs ?? []).filter((job) => job.status !== 'Consegnata' && job.status !== 'Annullata').map((job) => job.id))
      const queueIds = new Set(buildPlannerQueue(data, date, 30, `${date}T10:00:00.000Z`).map((item) => item.jobId))
      const plannedIds = new Set((data.operatorPrograms ?? []).flatMap((program) => program.tasks.map((task) => task.jobId)))
      for (const jobId of activeJobIds) {
        expect(queueIds.has(jobId) || plannedIds.has(jobId)).toBe(true)
      }
    }
  })
})

describe('invarianti anagrafiche su ricalcolo planner', () => {
  it('Planner recalculation -> conteggi anagrafici invariati', () => {
    const base = structuredClone(emptyData)
    base.customers = [{ id: 'c1', type: 'Privato', name: 'Cliente test', phone: '123', email: '', taxId: '', address: '', createdAt: '2026-08-15T08:00:00.000Z' }]
    base.vehicles = [{ ...vehicle('51', 6, '2026-08-20'), id: 'v1', customerId: 'c1', plate: 'PLN123', status: 'in-lavorazione', plannedEntryDate: '2026-08-15', manualPlanningDate: '2026-08-15' }]
    base.estimates = [{
      id: 'est-1',
      number: 'PREV-001',
      date: '2026-08-15',
      customerId: 'c1',
      vehicleId: 'v1',
      plate: 'PLN123',
      companyName: '',
      contactName: '',
      notes: '',
      status: 'Bozza',
      lines: [],
      taxableAmount: 0,
      vatAmount: 0,
      total: 0,
      convertedJobId: null,
      history: [],
      createdAt: '2026-08-15T08:00:00.000Z',
      updatedAt: '2026-08-15T08:00:00.000Z',
    }]
    base.jobs = [{
      ...baseJob('j1', 'COMM-001', 'v1', 'PLN123', 'Normale', '2026-08-20'),
      status: 'In lavorazione',
    }]

    const before = buildIntegritySnapshot(base)
    const recalculated = recalculateOperatorPrograms(base, '2026-08-15', 'Test integrazione conteggi')
    const after = buildIntegritySnapshot(recalculated)

    expect(after).toEqual(before)
  })
})

describe('assegnazione manuale e automatica per margine', () => {
  const setup = () => {
    const data = makeProgramData()
    data.jobs = [data.jobs![0]]
    const job = data.jobs[0]
    job.priority = 'Normale'; job.expectedDeliveryDate = '2026-08-10'; job.taxableAmount = 300
    job.phases = [job.phases[1]]
    job.phases[0].status = 'Da fare'
    data.plannerSettings = structuredClone(data.plannerSettings)
    data.plannerSettings.operators = [{ id: 'op-1', name: 'Filippo', dailyHours: 8, active: true, hourlyCost: 20, skills: ['lattoneria'] }, { id: 'op-2', name: 'Giorgio', dailyHours: 8, active: true, hourlyCost: 40, skills: ['lattoneria'] }]
    data.plannerSettings.workingDays = [1, 2, 3, 4, 5]; data.plannerSettings.absences = []; data.plannerSettings.closures = []; data.plannerSettings.holidays = []
    data.plannerSettings.internalCostSettings = { internalHourlyRate: 10, ...data.plannerSettings.internalCostSettings, budgetUseManualStructureRate: true, budgetManualStructureRate: 10, minimumMarginPercent: 0 }
    return data
  }
  const assigned = (data: ErpData) => generateOperatorPrograms(data, '2026-07-27', 'Test').programs.filter(p => p.tasks.length).map(p => p.operatorId)
  it('assegna il lavoro sostenibile al più costoso senza modificare il preventivo', () => {
    const data = setup(); const before = JSON.stringify(data.jobs)
    expect(assigned(data)).toEqual(['op-2'])
    expect(JSON.stringify(data.jobs)).toBe(before)
  })
  it('con meno margine sceglie il meno costoso sostenibile', () => {
    const data = setup(); data.jobs![0].taxableAmount = 70
    expect(assigned(data)).toEqual(['op-1'])
  })
  it('rispetta la scelta manuale anche se l’altro operatore costa di più', () => {
    const data = setup(); data.jobs![0].phases[0].preferredOperatorId = 'op-1'
    expect(assigned(data)).toEqual(['op-1'])
    expect(assigned(recalculateOperatorPrograms(data, '2026-07-27', 'Ricalcolo'))).toEqual(['op-1'])
  })
  it('assegna le fasi del pomeriggio all’operatore scelto e rispetta l’ordine quando sono pronte', () => {
    const data = setup()
    const first = data.jobs![0]
    const vehicle = data.vehicles.find(item => item.id === first.vehicleId)!
    const second = { ...structuredClone(first), id: 'manual-job-2', vehicleId: 'manual-vehicle-2' }
    data.jobs!.push(second)
    data.vehicles.push({ ...vehicle, id: 'manual-vehicle-2', plate: 'MANUAL2' })
    data.plannerSettings.manualOperatorDays = [{ date: '2026-07-27', period: 'afternoon',
      assignments: [second, first].map(job => ({ operatorId: 'op-1', jobId: job.id, phaseId: job.phases[0].id })),
    }]
    const tasks = generateOperatorPrograms(data, '2026-07-27').programs
      .filter(program => program.operatorId === 'op-1').flatMap(program => program.tasks)
    expect(tasks.map(task => task.jobId)).toEqual([second.id, first.id])
    expect(tasks[0].startAt >= '2026-07-27T13:00:00.000Z').toBe(true)
    expect(tasks[1].startAt >= tasks[0].endAt).toBe(true)
    expect(first.phases[0].preferredOperatorId).toBeUndefined()
  })
  it('rispetta il giorno manuale prima dell’ingresso pianificato senza cambiare l’accettazione', () => {
    const data = setup()
    const job = data.jobs![0]
    const vehicle = data.vehicles.find(item => item.id === job.vehicleId)!
    vehicle.presentInShop = false
    job.entryDate = '2026-07-30'
    data.plannerSettings.manualOperatorDays = [{ date: '2026-07-27', period: 'day',
      assignments: [{ operatorId: 'op-1', jobId: job.id, phaseId: job.phases[0].id }],
    }]
    const next = recalculateOperatorPrograms(data, '2026-07-27')
    const program = next.operatorPrograms?.find(item => item.date === '2026-07-27' && item.operatorId === 'op-1')
    expect(program?.tasks[0]).toMatchObject({ jobId: job.id, phaseId: job.phases[0].id, reason: expect.stringContaining('Programma manuale') })
    expect(next.jobs?.[0].entryDate).toBe('2026-07-30')
    expect(next.vehicles.find(item => item.id === vehicle.id)?.presentInShop).toBe(false)
  })
  it.each(['day', 'afternoon'] as const)('completa il turno con una vettura del giorno successivo attorno al piano manuale (%s)', period => {
    const date = '2026-07-27'
    const data = setup()
    data.plannerSettings.operators = [{ ...data.plannerSettings.operators[0], dailyHours: 9 }]
    const first = data.jobs![0]
    first.phases[0].estimatedMinutes = 240
    first.phases[0].actualMinutes = 0
    const vehicle = data.vehicles.find(item => item.id === first.vehicleId)!
    const next = { ...structuredClone(first), id: 'next-day-job', vehicleId: 'next-day-car', entryDate: '2026-07-28', expectedDeliveryDate: '2026-07-28', workflowCycle: 'elias-v1' as const }
    next.phases[0].estimatedMinutes = 360
    data.jobs!.push(next)
    data.vehicles.push({ ...vehicle, id: 'next-day-car', plate: 'NEXTDAY', presentInShop: true })
    data.plannerSettings.manualOperatorDays = [{ date, period, assignments: [{ operatorId: 'op-1', jobId: first.id, phaseId: first.phases[0].id }] }]

    const result = generateOperatorPrograms(data, date, 'Test', `${date}T07:00:00.000Z`)
    const tasks = result.programs.find(program => program.operatorId === 'op-1' && program.date === date)!.tasks
    expect(tasks.filter(task => task.jobId === first.id).map(task => task.plannedMinutes)).toEqual([240])
    expect(tasks.filter(task => task.jobId === next.id).reduce((sum, task) => sum + task.plannedMinutes, 0)).toBe(300)
    expect(tasks.every((task, index) => !index || task.startAt >= tasks[index - 1].endAt)).toBe(true)
    expect(result.programs.find(program => program.operatorId === 'op-1' && program.date === '2026-07-28')?.tasks[0].plannedMinutes).toBe(60)
  })
  it.each([false, true])('rispetta l’ordine manuale salvo assenza nella fascia (assenza: %s)', absent => {
    const data = setup()
    const job = data.jobs![0]
    const first = job.phases[0]
    first.status = 'Bloccata'
    const second = { ...first, id: 'manual-second', name: 'Verniciatura', status: 'Da fare' as const }
    job.phases.push(second)
    if (absent) data.plannerSettings.absences = [{
      id: 'absent', operatorId: 'op-1', startDate: '2026-07-27', endDate: '2026-07-27',
      hoursPerDay: null, startTime: '08:00', endTime: '18:00', reason: 'Assente',
    }]
    data.plannerSettings.manualOperatorDays = [{
      date: '2026-07-27', period: 'day',
      assignments: [second, first].map(phase => ({ operatorId: 'op-1', jobId: job.id, phaseId: phase.id })),
    }]
    const result = generateOperatorPrograms(data, '2026-07-27')
    const forced = result.programs.find(program => program.date === '2026-07-27' && program.operatorId === 'op-1')
    expect(forced?.tasks.map(task => task.phaseId)).toEqual(absent ? [] : [second.id, first.id])
    expect(forced?.tasks.every(task => task.id.startsWith('office-manual:'))).toBe(true)
    expect(result.programs.flatMap(program => program.tasks).filter(task => task.jobId === job.id)).toHaveLength(absent ? 0 : 2)
    expect(job.phases[0].status).toBe('Bloccata')
  })
  it('non sostituisce silenziosamente un operatore manuale inattivo', () => {
    const data = setup(); data.jobs![0].phases[0].preferredOperatorId = 'op-1'; data.plannerSettings.operators[0].active = false
    expect(assigned(data)).toEqual([])
  })
  it('non assegna il lavoro a chi non possiede la mansione', () => {
    const data = setup(); data.plannerSettings.operators[1].skills = ['verniciatura']
    expect(assigned(data)).toEqual(['op-1'])
  })
  it('se il budget non sostiene nessuno segnala il problema senza alterare il prezzo', () => {
    const data = setup(); data.jobs![0].taxableAmount = 1
    const plan = generateOperatorPrograms(data, '2026-07-27', 'Test')
    expect(plan.programs.find(p => p.operatorId === 'op-1')?.tasks[0].reason).toContain('Margine insufficiente')
    expect(data.jobs![0].taxableAmount).toBe(1)
  })
  it('preferisce la consegna a un operatore più costoso disponibile troppo tardi', () => {
    const data = setup(); data.jobs![0].expectedDeliveryDate = '2026-07-28'
    data.plannerSettings.absences = [{ id: 'absence-costly', operatorId: 'op-2', startDate: '2026-07-27', endDate: '2026-08-03', hoursPerDay: 8, reason: 'Assente' }]
    expect(assigned(data)).toEqual(['op-1'])
  })
  it('non usa come gratuito un operatore con costo mancante', () => {
    const data = setup(); data.plannerSettings.operators[1].hourlyCost = 0
    expect(assigned(data)).toEqual(['op-1'])
  })

  it('consente la riassegnazione manuale durante la lavorazione conservando lo storico e i timer', () => {
    const data = setup(); const phase = data.jobs![0].phases[0]
    phase.status = 'In lavorazione'
    phase.operatorAssignments = [{ id: 'working', operatorName: 'Filippo', startedAt: '2026-07-27T08:00:00.000Z', workedMinutes: 30, activityStatus: 'Attivo' }]
    phase.preferredOperatorId = 'op-2'
    const history = JSON.stringify(phase.operatorAssignments)
    expect(assigned(data)).toEqual(['op-2'])
    expect(JSON.stringify(phase.operatorAssignments)).toBe(history)
  })

  it('affianca due operatori sulla stessa fase senza riscrivere le ore precedenti', () => {
    const data = setup(); const phase = data.jobs![0].phases[0]
    phase.preferredOperatorId = 'op-1'; phase.supportOperatorId = 'op-2'
    const before = JSON.stringify(data.jobs)
    expect(assigned(data)).toEqual(['op-1','op-2'])
    expect(JSON.stringify(data.jobs)).toBe(before)
  })
  it('pianifica il rimontaggio usando solo il residuo condiviso dopo lo smontaggio', () => {
    const data=setup(); const job=data.jobs![0]; job.workflowCycle='elias-v1'
    const phase=job.phases[0]
    job.phases=[{...phase,id:'smont',name:'Smontaggio',status:'Completata',endedAt:'2026-07-27T07:00:00.000Z',estimatedMinutes:60,tabletWorkedSeconds:2400,sharedTimeKey:'sr',sharedTimeMinutes:60},
      {...phase,id:'rimont',name:'Rimontaggio',status:'Da fare',requiredSkill:'Rimontaggio',estimatedMinutes:0,sharedTimeKey:'sr',sharedTimeMinutes:60}]
    data.plannerSettings.operators.forEach(o=>o.skills=['Rimontaggio'])
    const plan=generateOperatorPrograms(data,'2026-07-27','Test','2026-07-27T07:00:00.000Z')
    const tasks=plan.programs.flatMap(p=>p.tasks)
    expect(tasks).toHaveLength(1);expect(tasks[0].phaseName).toBe('Rimontaggio');expect(tasks[0].plannedMinutes).toBe(20)
  })

})

it('programma al massimo tre vetture in verniciatura e riserva l’ora di asciugatura',()=>{
 const data=structuredClone(emptyData)
 data.plannerSettings={...settings,operators:[1,2,3,4].map(n=>({id:`paint-op-${n}`,name:`Paint ${n}`,dailyHours:8,active:true,skills:['verniciatura']}))}
 data.vehicles=[1,2,3,4].map(n=>({...vehicle(String(n),1,'2026-07-28'),id:`paint-car-${n}`}))
 data.jobs=data.vehicles.map((car,index)=>{
  const job=baseJob(`paint-job-${index}`,`COMM-${index}`,car.id,car.plate,'Normale','2026-07-28')
  return {...job,workflowCycle:'elias-v1',phases:[{...job.phases[0],id:`paint-${index}`,name:'Verniciatura',status:'Da fare',notRequired:false,estimatedMinutes:30,actualMinutes:0,technicalWaitMinutes:60,preferredOperatorId:`paint-op-${index+1}`}]}
 })
 const result=generateOperatorPrograms(data,'2026-07-27','Test','2026-07-27T05:00:00.000Z')
 const tasks=result.programs.flatMap(program=>program.tasks).sort((a,b)=>a.startAt.localeCompare(b.startAt))
 expect(tasks).toHaveLength(4)
 expect(tasks[0].startAt).toBe(tasks[2].startAt)
 expect(Date.parse(tasks[3].startAt)).toBeGreaterThanOrEqual(Date.parse(tasks[0].endAt)+60*60000)
})

it('segna Pianificata solo una commessa con attività assegnate e non la considera lavorata',()=>{
 const data=structuredClone(emptyData)
 data.plannerSettings={...settings,operators:[{id:'plan-test-op',name:'Plan test',dailyHours:8,active:true,skills:['verniciatura']}]}
 data.vehicles=[{...vehicle('1',1,'2026-07-28'),id:'plan-test-car'}]
 const fixture=baseJob('plan-test-job','COMM-PLAN','plan-test-car',data.vehicles[0].plate,'Normale','2026-07-28')
 data.jobs=[{...fixture,status:'Da pianificare',workflowCycle:'elias-v1',phases:[{...fixture.phases[0],id:'plan-test-paint',name:'Verniciatura',status:'Da fare',notRequired:false,estimatedMinutes:30,actualMinutes:0,technicalWaitMinutes:60}]}]
 const planned=recalculateOperatorPrograms(data,'2026-07-27','Test','2026-07-27T05:00:00.000Z')
 const assignedIds=new Set(planned.operatorPrograms!.flatMap(program=>program.tasks.map(task=>task.jobId)))
 expect(assignedIds.size).toBeGreaterThan(0)
 for(const job of planned.jobs!){
  expect(job.status).toBe(assignedIds.has(job.id)?'Pianificata':'Da pianificare')
 }
 const unchanged=recalculateOperatorPrograms(planned,'2026-07-27','Test','2026-07-27T05:00:00.000Z')
 expect(unchanged).toBe(planned)
 const blocked=structuredClone(data)
 blocked.vehicles=blocked.vehicles.map(car=>({...car,blockReason:'Ricambi mancanti'}))
 const waiting=recalculateOperatorPrograms(blocked,'2026-07-27','Test','2026-07-27T05:00:00.000Z')
 expect(waiting.jobs!.every(job=>job.status==='Da pianificare')).toBe(true)
})

it('replans the remaining day around a real out-of-program timer despite a different manually preferred worker',()=>{
 const data=makeProgramData(),now='2026-07-27T09:00:00.000Z'
 data.plannerSettings={...settings,operators:[{id:'op-1',name:'Filippo',dailyHours:8,active:true,skills:['lattoneria']},{id:'op-2',name:'Giorgio',dailyHours:8,active:true,skills:['lattoneria']}]}
 const phase=data.jobs![1].phases[1]
 phase.preferredOperatorId='op-2'
 phase.operatorAssignments=[{id:'tablet:op-1',operatorName:'Filippo',startedAt:'2026-07-27T08:50:00.000Z',workedMinutes:10,activityStatus:'Attivo'}]
 phase.status='In lavorazione'
 const before=JSON.stringify(data)
 const result=generateOperatorPrograms(data,'2026-07-27','Vettura scelta dal tablet',now)
 const tasks=result.programs.find(p=>p.operatorId==='op-1')!.tasks
 expect(tasks[0].jobId).toBe('j2')
 expect(tasks[0].startAt>=now).toBe(true)
 for(let i=1;i<tasks.length;i++)expect(tasks[i].startAt>=tasks[i-1].endAt).toBe(true)
 expect(JSON.stringify(data)).toBe(before)
 expect(phase.status).toBe('In lavorazione')
})

it('anticipa una vettura presente e propone la scartatura solo dopo la verniciatura asciutta', () => {
  const data = structuredClone(emptyData)
  data.plannerSettings = { ...settings, operators: [
    { id: 'f', name: 'Federica', dailyHours: 4, active: true, skills: ['scartatura'], hourlyCost: 17 },
  ] }
  data.vehicles = [{ ...vehicle('1', 1, '2026-07-31'), id: 'present', presentInShop: true }]
  const job = baseJob('p', 'COMM-P', 'present', data.vehicles[0].plate, 'Normale', '2026-07-31')
  const phase = job.phases[0]
  job.entryDate = '2026-07-31'
  job.workflowCycle = 'elias-v1'
  job.phases = [
    { ...phase, id: 'wash', name: 'Lavaggio esterno', requiredSkill: 'lavaggio esterno', estimatedMinutes: 20, status: 'Da fare' },
    { ...phase, id: 'paint', name: 'Verniciatura', requiredSkill: 'verniciatura', status: 'Completata',
      completedAt: '2026-07-27T08:15:00.000Z', technicalWaitMinutes: 60 },
    { ...phase, id: 'unmask', name: 'Scartatura', requiredSkill: 'scartatura', estimatedMinutes: 30, status: 'Da fare' },
  ]
  data.jobs = [job]
  const run = (now = '2026-07-27T08:30:00.000Z') =>
    generateOperatorPrograms(data, now.slice(0, 10), 'Test presenza', now).programs.flatMap(program => program.tasks)
  const [unmask] = run()
  expect(unmask.phaseId).toBe('unmask')
  expect(unmask.startAt).toBe('2026-07-27T09:15:00.000Z')
  expect(unmask.id).toMatch(/^early-phase:/)
  expect(job.phases[0].status).toBe('Da fare')
  // A Sunday run can use a ready phase to fill Monday's working hours.
  job.phases[1].completedAt = '2026-07-24T08:15:00.000Z'
  expect(run('2026-07-26T09:00:00.000Z')[0]?.startAt).toBe('2026-07-27T08:00:00.000Z')
  job.phases[1].status = 'In lavorazione'
  expect(run()).toEqual([])
  job.phases[1].status = 'Completata'
  data.vehicles[0].presentInShop = false
  expect(run()).toEqual([])
})

describe('date esplicite dalla gestione coni', () => {
  it('mantiene la data di inizio anche per una vettura già in carrozzeria', () => {
    const data = makeProgramData()
    data.plannerSettings = { ...structuredClone(emptyData.plannerSettings), workingDays:[1,2,3,4,5], weeklyWorkSchedule: [], efficiencyPercent:100, safetyMarginPercent:0, absences:[], holidays:[], closures:[], manualOperatorDays:[], operators:[{id:'op-1',name:'Filippo',active:true,dailyHours:8,skills:['smontaggio','lattoneria','rimontaggio']}] }
    data.jobs = [data.jobs![0]]
    data.vehicles = [data.vehicles[0]]
    data.vehicles[0].presentInShop = true
    data.vehicles[0].scheduledStartDate = '2026-07-29'
    for (const phase of data.jobs[0].phases) phase.status = 'Da fare'
    const result = generateOperatorPrograms(data, '2026-07-27', 'Test date', '2026-07-27T08:00:00.000Z')
    const tasks = result.programs.flatMap(program => program.tasks)
    expect(tasks.length).toBeGreaterThan(0)
    expect(tasks.every(task => task.startAt.slice(0,10) >= '2026-07-29')).toBe(true)
  })
  it('riserva gli operatori alla vettura programmata prima delle vetture senza date', () => {
    const data = makeProgramData()
    data.plannerSettings = { ...structuredClone(emptyData.plannerSettings), workingDays:[1,2,3,4,5], weeklyWorkSchedule: [], efficiencyPercent:100, safetyMarginPercent:0, absences:[], holidays:[], closures:[], manualOperatorDays:[], operators:[{id:'op-1',name:'Filippo',active:true,dailyHours:8,skills:['smontaggio','lattoneria','rimontaggio']}] }
    for (const job of data.jobs!) for (const phase of job.phases) phase.status = 'Da fare'
    data.vehicles[1].scheduledStartDate = '2026-07-28'
    const result = generateOperatorPrograms(data, '2026-07-27', 'Test priorità', '2026-07-27T08:00:00.000Z')
    const tasks = result.programs.flatMap(program => program.tasks).sort((a,b) => a.startAt.localeCompare(b.startAt))
    expect(tasks[0].vehicleId).toBe('v2')
  })
})

it('dà precedenza all’appuntamento confermato senza anticiparlo o cambiare le date', () => {
  const data = makeProgramData()
  data.plannerSettings = { ...structuredClone(emptyData.plannerSettings), workingDays:[1,2,3,4,5], weeklyWorkSchedule: [], efficiencyPercent:100, safetyMarginPercent:0, absences:[], holidays:[], closures:[], manualOperatorDays:[], operators:[{id:'op-1',name:'Filippo',active:true,dailyHours:8,skills:['smontaggio','lattoneria','rimontaggio']}] }
  for (const job of data.jobs!) for (const phase of job.phases) phase.status = 'Da fare'
  data.vehicles[0].scheduledStartDate = '2026-07-28'
  Object.assign(data.vehicles[1], {scheduledStartDate:'2026-07-28',requestedDeliveryDate:'2026-07-28',appointmentConfirmed:true})
  const before = JSON.stringify(data.vehicles)
  const result = generateOperatorPrograms(data, '2026-07-27', 'Appuntamento', '2026-07-27T08:00:00.000Z')
  const tasks = result.programs.flatMap(program => program.tasks).sort((a,b) => a.startAt.localeCompare(b.startAt))
  expect(tasks[0]?.vehicleId).toBe('v2')
  expect(tasks.filter(task => task.vehicleId==='v2').every(task => task.startAt.slice(0,10)>='2026-07-28')).toBe(true)
  expect(JSON.stringify(data.vehicles)).toBe(before)
})
