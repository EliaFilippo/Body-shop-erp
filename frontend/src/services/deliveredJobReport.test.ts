import 'fake-indexeddb/auto'
import { loadDatabase, saveDatabase } from './database'
import { describe,expect,it } from 'vitest'
import { deliveredJobReport } from './deliveredJobReport'
import { closedJobMargin } from './closedJobMargin'
import { prepareLiveJob } from './liveProduction'
import { emptyData } from './erp'
import { createEstimate,approveEstimateAndCreateJob } from './workflow'
import type { JobPhase, PlannerOperator } from '../types'
const phase=(id:string,overrides:Partial<JobPhase>={}):JobPhase=>({id,name:id,status:'Completata',estimatedMinutes:30,actualMinutes:999,notes:'',blockedReason:'',operatorAssignments:[],...overrides})
export const makeReportJob=()=>{
 let data=createEstimate(structuredClone(emptyData),{customerId:'c',plate:'TEST123',companyName:'',contactName:'',date:'2026-10-26',notes:'',selectedPhases:[],lines:[{description:'Riparazione',category:'carrozzeria',quantity:1,unitPrice:500,discount:0,vatRate:22,estimatedMinutes:120,internalHourlyRateUsed:30,budgetMaterialsCost:100}]})
 data=approveEstimateAndCreateJob(data,data.estimates![0].id)
 return {...data.jobs![0],status:'Consegnata' as const}
}
describe('delivered report',()=>{
 it('counts shared allowances once and sums person-time without multiplying tablet totals',()=>{
  const job=makeReportJob()
  job.phases=[phase('s',{sharedTimeKey:'sr',sharedTimeMinutes:60,estimatedMinutes:60,tabletWorkedSeconds:2400}),
   phase('r',{sharedTimeKey:'sr',sharedTimeMinutes:60,estimatedMinutes:60,tabletWorkedSeconds:1800}),
   phase('optional',{notRequired:true}),phase('Consegna',{name:'Consegna'})]
  const before=JSON.stringify(job)
  const r=deliveredJobReport(job)
  expect(r).toMatchObject({plannedSeconds:3600,workedSeconds:4200,complete:true,differenceSeconds:-600,missing:0})
  expect(r.rows).toHaveLength(1)
  expect(JSON.stringify(job)).toBe(before)
 })
 it('keeps unknown actual times partial instead of treating them as zero or elapsed wall time',()=>{
  const job=makeReportJob();job.phases=[phase('a',{tabletWorkedSeconds:0}),phase('b')]
  expect(deliveredJobReport(job)).toMatchObject({workedSeconds:0,complete:false,missing:1,differenceSeconds:null})
  job.phases[1].tabletWorkedSeconds=600
  expect(deliveredJobReport(job)).toMatchObject({workedSeconds:600,complete:true})
 })
 it('uses tablet values over office assignments and preserves earlier recorded work on retired phases',()=>{
  const job=makeReportJob()
  const assignments=[{id:'a',operatorName:'A',startedAt:'2026-10-26T08:00:00Z',endedAt:'2026-10-26T09:00:00Z',workedMinutes:60,activityStatus:'Concluso' as const}]
  job.phases=[phase('a',{tabletWorkedSeconds:300,operatorAssignments:assignments}),phase('b',{operatorAssignments:[...assignments,{...assignments[0],id:'b',operatorName:'B'}]}),phase('old',{notRequired:true,tabletWorkedSeconds:600})]
  expect(deliveredJobReport(job)).toMatchObject({workedSeconds:8100,complete:true,manual:true})
 })
 it('distinguishes actual zero materials from missing and recognizes legacy Fast manual labour',()=>{
  const job=makeReportJob();job.lines=job.lines.map(l=>({...l,category:'altre' as const,manualFastLine:true,budgetMaterialsCost:undefined,internalHourlyRateUsed:undefined}))
  expect(deliveredJobReport(job).materials).toMatchObject({estimatedMaterials:100,actualMaterials:null,materialsSaving:null})
  job.materialActualCost={amount:0,at:'',note:''}
  expect(deliveredJobReport(job).materials).toMatchObject({actualMaterials:0,materialsSaving:100})
 })
})

const internal = (hourlyCost: number): PlannerOperator => ({ id: 'a', name: 'A', active: true, dailyHours: 8, hourlyCost })
const tabletWork = (id: string, operatorName: string, workedMinutes: number) => ({
 id: 'tablet:' + id, operatorName, workedMinutes, activityStatus: 'Concluso' as const,
 startedAt: '2026-10-26T08:00:00Z', endedAt: '2026-10-26T10:00:00Z',
})
const paidPhase = (seconds: number) => phase('a', { tabletWorkedSeconds: seconds, operatorAssignments: [tabletWork('a', 'A', seconds / 60)] })

describe('closed job margin', () => {
 it('never reuses the all-in tablet budget rate as a historical direct labor cost (#260)', () => {
  const data = structuredClone(emptyData)
  data.plannerSettings.internalCostSettings = { internalHourlyRate: 0, minimumMarginPercent: 0, budgetMaterialsPercent: 20, budgetUseManualStructureRate: true, budgetManualStructureRate: 30 }
  data.plannerSettings.operators = [internal(20)]
  const job = makeReportJob()
  job.materialActualCost = { amount: 0, at: '', note: '' }
  job.phases = [paidPhase(3600)]
  const prepared = prepareLiveJob(data, { ...job, status: 'In lavorazione' })
  // The persisted segment rate is the all-in budget burn rate, not payroll.
  expect(prepared.operators).toEqual([{ id: 'a', name: 'A', rate: 50 }])
  expect(closedJobMargin(job, data.plannerSettings.operators, undefined, undefined, true)).toMatchObject({
   workedSeconds: 3600, laborCents: 2000, marginCents: 48000, laborRateEstimated: true,
  })
  // A later configuration change must not certify a historical direct cost.
  data.plannerSettings.operators[0].hourlyCost = 25
  expect(closedJobMargin(job, data.plannerSettings.operators, undefined, undefined, true)).toMatchObject({
   laborCents: 2500, marginCents: 47500, laborRateEstimated: true,
  })
  expect(prepared.operators[0].rate).toBe(50)
 })
 it('uses the configured direct cost for historical work by an inactive operator, without inventing a missing rate (#260)', () => {
  const job = makeReportJob()
  job.materialActualCost = { amount: 0, at: '', note: '' }
  job.phases = [paidPhase(3600)]
  const before = JSON.stringify(job)
  const retired = { ...internal(25), active: false }
  expect(closedJobMargin(job, [retired], undefined, undefined, true)).toMatchObject({
   laborComplete: true, laborCents: 2500, marginCents: 47500, laborRateEstimated: true,
  })
  for (const invalid of [0, -1, NaN, Infinity]) {
   expect(closedJobMargin(job, [{ ...retired, hourlyCost: invalid }], undefined, undefined, true)).toMatchObject({
    laborComplete: false, laborCents: null, marginCents: null,
   })
  }
  expect(JSON.stringify(job)).toBe(before)
 })
 it('values recorded seconds at the operator’s hourly cost and returns integer cents', () => {
  const job = makeReportJob()
  job.taxableAmount = 500.09
  job.materialActualCost = { amount: 100.02, at: '', note: '' }
  job.phases = [paidPhase(3661)]
  const result = closedJobMargin(job, [internal(28.36)])
  expect(result).toMatchObject({ revenueCents: 50009, workedSeconds: 3661, marginCents: 37123, laborRateEstimated: true })
  expect(result.hourlyRevenue).toBeCloseTo(491.76, 2)
 })

 it('charges the employee and Martin at their own rates without adding a flat rate', () => {
  const job = makeReportJob()
  const martin: PlannerOperator = { id: 'martin', name: 'Martin', dailyHours: 8, active: true, costMode: 'external-extra', externalHourlyCost: 40 }
  const martinWork = tabletWork('martin', 'MARTIN', 90)
  job.materialActualCost = { amount: 0, at: '', note: '' }
  job.phases = [phase('a', { tabletWorkedSeconds: 7200, operatorAssignments: [
   martinWork, tabletWork('a', 'A', 30), { ...martinWork, id: 'office-duplicate' },
  ] })]
  expect(closedJobMargin(job, [internal(30), martin])).toMatchObject({
   workedSeconds: 7200, marginCents: 42500, laborCents: 7500, laborComplete: true,
   operatorLabor: [{ name: 'Martin', seconds: 5400, costCents: 6000 }, { name: 'A', seconds: 1800, costCents: 1500 }],
  })
  expect(closedJobMargin(job, [martin])).toMatchObject({ marginCents: null, laborComplete: false })
  job.phases[0].operatorAssignments = []
  expect(closedJobMargin(job, [internal(30), martin])).toMatchObject({
   workedSeconds: 7200, marginCents: null, laborComplete: false,
  })
 })

 it('counts added tablet work after signing once, including its labor cost', () => {
  const job = makeReportJob()
  job.materialActualCost = { amount: 0, at: '', note: '' }
  job.phases = [phase('a', { tabletWorkedSeconds: 1800, operatorAssignments: [tabletWork('a', 'A', 45)] })]
  expect(closedJobMargin(job, [internal(30)])).toMatchObject({
   workedSeconds: 2700, laborCents: 2250, marginCents: 47750, laborComplete: true,
  })
  expect(job.phases[0].tabletWorkedSeconds).toBe(1800)
 })
 it('preserves independent office and extra work through persistence without charging a duplicate tablet entry',async()=>{
  const job=makeReportJob()
  job.materialActualCost={amount:0,at:'',note:''}
  const a=tabletWork('a','A',30)
  const priorOffice={...a,id:'office-prior',startedAt:'2026-10-26T07:30:00Z',endedAt:'2026-10-26T08:00:00Z'}
  const colleague={...a,id:'office-colleague',operatorName:'B',startedAt:'2026-10-26T08:00:00Z',endedAt:'2026-10-26T08:30:00Z'}
  job.phases=[
   phase('a',{tabletWorkedSeconds:1800,operatorAssignments:[a,priorOffice,{...a,id:'office-duplicate'},colleague]}),
   phase('extra',{notRequired:true,manualExtra:true,tabletWorkedSeconds:0,operatorAssignments:[{...priorOffice,id:'office-extra',startedAt:'2026-10-26T07:00:00Z',endedAt:'2026-10-26T07:30:00Z'}]}),
  ]
  await saveDatabase({...structuredClone(emptyData),jobs:[job]})
  const restored=(await loadDatabase()).jobs![0]
  expect(deliveredJobReport(restored)).toMatchObject({workedSeconds:7200,complete:true,manual:true})
  expect(closedJobMargin(restored,[internal(30),{...internal(40),id:'b',name:'B'}])).toMatchObject({
   workedSeconds:7200,laborCents:6500,marginCents:43500,laborComplete:true,
  })
 })
 it('subtracts recorded parts once and labels the quoted purchase cost as estimated when no receipt is recorded', () => {
  const job = makeReportJob()
  job.phases = [paidPhase(3600)]
  job.materialActualCost = { amount: 20, at: '', note: '' }
  job.lines.push({ ...job.lines[0], id: 'parts', category: 'ricambi', budgetDirectUnitCost: 90 })
  expect(closedJobMargin(job, [internal(30)], undefined, 60)).toMatchObject({
   materialCents: 2000, partsCents: 6000, laborCents: 3000, marginCents: 39000, partsEstimated: false,
  })
  expect(closedJobMargin(job, [internal(30)])).toMatchObject({ partsCents: 9000, marginCents: 36000, partsEstimated: true })
 })

 it('uses estimated materials until confirmed and never guesses missing hours', () => {
  const job = makeReportJob()
  job.phases = [paidPhase(3600), phase('b')]
  expect(closedJobMargin(job, [internal(30)])).toMatchObject({
   marginCents: null, hourlyRevenue: null, availableLaborCents: 3000, availableMarginCents: 37000,
   phasesWithoutTime: ['b'],
  })
  job.phases.pop()
  expect(closedJobMargin(job, [internal(30)])).toMatchObject({ marginCents: 37000, hourlyRevenue: 500, materialsToConfirm: true })
  job.materialActualCost = { amount: 0, at: '', note: '' }
  expect(closedJobMargin(job, [internal(30)]).marginCents).toBe(47000)
 })
})

describe('closed labor integrity (#260)', () => {
 it('does not silently omit an unfinished assignment from a retired optional phase', () => {
  const job = makeReportJob()
  job.materialActualCost = { amount: 0, at: '', note: '' }
  const active = { ...tabletWork('a', 'A', 0), endedAt: undefined, activityStatus: 'Attivo' as const }
  job.phases = [paidPhase(3600), phase('retired', { notRequired: true, operatorAssignments: [active] })]
  const before = JSON.stringify(job)
  expect(deliveredJobReport(job)).toMatchObject({ complete: false, missing: 1, workedSeconds: 3600 })
  expect(closedJobMargin(job, [internal(30)])).toMatchObject({ laborCents: null, availableLaborCents: 3000, phasesWithoutTime: ['retired'] })
  expect(JSON.stringify(job)).toBe(before)
 })
 it('keeps time incomplete when unattributed signed time coexists with an unfinished independent office assignment', () => {
  const job = makeReportJob()
  const activeOffice = { ...tabletWork('b', 'B', 0), id: 'office-b', endedAt: undefined, activityStatus: 'Attivo' as const }
  job.phases = [phase('a', { tabletWorkedSeconds: 3600, operatorAssignments: [activeOffice] })]
  expect(deliveredJobReport(job)).toMatchObject({ complete: false, workedSeconds: 3600 })
  expect(closedJobMargin(job, [internal(30)])).toMatchObject({ laborComplete: false, laborCents: null })
 })
 it('never prices a missing historical tablet identity with a different operator of the same name', () => {
  const job = makeReportJob()
  job.materialActualCost = { amount: 0, at: '', note: '' }
  job.phases = [phase('a', { tabletWorkedSeconds: 3600, operatorAssignments: [tabletWork('former', 'A', 60)] })]
  const result = closedJobMargin(job, [internal(30)])
  expect(result).toMatchObject({ laborCents: null, laborComplete: false, marginCents: null, operatorLabor: [{ id: 'unmatched:tablet:former', name: 'A', seconds: 3600, costCents: null }] })
  expect(closedJobMargin(job, [{ ...internal(25), id: 'former', name: 'Renamed' }, internal(30)]).laborCents).toBe(2500)
 })
 it('keeps a retired phase with inconsistent closed history visible instead of assuming zero cost', () => {
  const job = makeReportJob()
  job.materialActualCost = { amount: 0, at: '', note: '' }
  const broken = { ...tabletWork('a', 'A', 0), workedMinutes: -1 }
  const removed = { ...tabletWork('a', 'A', 0), endedAt: undefined, activityStatus: 'Rimosso' as const }
  job.phases = [paidPhase(3600), phase('retired-broken', { notRequired: true, operatorAssignments: [broken] }), phase('retired-unused', { notRequired: true, operatorAssignments: [removed] })]
  expect(deliveredJobReport(job)).toMatchObject({ complete: false, missing: 1, workedSeconds: 3600 })
  expect(closedJobMargin(job, [internal(30)])).toMatchObject({ laborCents: null, availableLaborCents: 3000, phasesWithoutTime: ['retired-broken'] })
 })
 it('does not certify signed time while an independent office record has an invalid duration or missing closure', () => {
  const job = makeReportJob()
  const office = { ...tabletWork('b', 'B', 0), id: 'office-b' }
  for (const broken of [{ ...office, workedMinutes: -1 }, { ...office, endedAt: undefined }]) {
   job.phases = [phase('a', { tabletWorkedSeconds: 3600, operatorAssignments: [broken] })]
   expect(deliveredJobReport(job)).toMatchObject({ complete: false, missing: 1, workedSeconds: 3600 })
   expect(closedJobMargin(job, [internal(30)])).toMatchObject({ laborComplete: false, laborCents: null })
  }
 })
})

describe('removed assignment history (#260)', () => {
 it('does not make a completed phase incomplete merely because an unused office assignment was removed', () => {
  const job = makeReportJob()
  job.materialActualCost = { amount: 0, at: '', note: '' }
  const removed = { ...tabletWork('b', 'B', 0), id: 'office-removed', endedAt: undefined, activityStatus: 'Rimosso' as const }
  job.phases = [paidPhase(3600)]
  job.phases[0].operatorAssignments.push(removed)
  expect(deliveredJobReport(job)).toMatchObject({ complete: true, workedSeconds: 3600, missing: 0 })
  expect(closedJobMargin(job, [internal(30)])).toMatchObject({ laborComplete: true, laborCents: 3000 })
 })
 it('keeps removed assignments with invalid or positive unclosed time unresolved', () => {
  const job = makeReportJob()
  const removed = { ...tabletWork('b', 'B', 0), id: 'office-removed', endedAt: undefined, activityStatus: 'Rimosso' as const }
  for (const workedMinutes of [-1, Number.NaN, 15]) {
   job.phases = [paidPhase(3600), phase('retired', { notRequired: true, operatorAssignments: [{ ...removed, workedMinutes }] })]
   expect(deliveredJobReport(job)).toMatchObject({ complete: false, workedSeconds: 3600, missing: 1 })
   expect(closedJobMargin(job, [internal(30)])).toMatchObject({ laborComplete: false, laborCents: null })
  }
 })
})

describe('ambiguous overlapping office history (#260)', () => {
 it('does not silently certify partially overlapping or unfinished work as an exact tablet duplicate', () => {
  const job = makeReportJob()
  job.materialActualCost = { amount: 0, at: '', note: '' }
  const tablet = tabletWork('a', 'A', 60)
  const office = { ...tablet, id: 'office-a' }
  for (const ambiguous of [
   { ...office, startedAt: '2026-10-26T07:30:00Z', workedMinutes: 90 },
   { ...office, endedAt: undefined, activityStatus: 'Attivo' as const },
   { ...office, workedMinutes: 45 },
  ]) {
   job.phases = [phase('a', { tabletWorkedSeconds: 3600, operatorAssignments: [tablet, ambiguous] })]
   const before = JSON.stringify(job)
   expect(deliveredJobReport(job)).toMatchObject({ complete: false, workedSeconds: 3600, missing: 1 })
   expect(closedJobMargin(job, [internal(30)])).toMatchObject({ laborComplete: false, laborCents: null, availableLaborCents: 3000, marginCents: null })
   expect(JSON.stringify(job)).toBe(before)
  }
 })
 it('still counts an exact closed office mirror only once', () => {
  const job = makeReportJob()
  job.materialActualCost = { amount: 0, at: '', note: '' }
  const tablet = tabletWork('a', 'A', 60)
  job.phases = [phase('a', { tabletWorkedSeconds: 3600, operatorAssignments: [tablet, { ...tablet, id: 'office-mirror' }] })]
  expect(deliveredJobReport(job)).toMatchObject({ complete: true, workedSeconds: 3600, missing: 0 })
  expect(closedJobMargin(job, [internal(30)])).toMatchObject({ laborComplete: true, laborCents: 3000, marginCents: 47000 })
 })
})

describe('duplicate tablet aggregates (#260)', () => {
 it('counts exact repeated stable tablet aggregates only once', () => {
  const job = makeReportJob()
  job.materialActualCost = { amount: 0, at: '', note: '' }
  const tablet = tabletWork('a', 'A', 60)
  job.phases = [phase('a', { tabletWorkedSeconds: 3600, operatorAssignments: [tablet, { ...tablet }] })]
  expect(deliveredJobReport(job)).toMatchObject({ complete: true, workedSeconds: 3600 })
  expect(closedJobMargin(job, [internal(30)])).toMatchObject({ laborComplete: true, laborCents: 3000, marginCents: 47000 })
 })
 it('keeps signed time but does not price conflicting copies of the same stable aggregate', () => {
  const job = makeReportJob()
  job.materialActualCost = { amount: 0, at: '', note: '' }
  const tablet = tabletWork('a', 'A', 60)
  job.phases = [phase('a', { tabletWorkedSeconds: 3600, operatorAssignments: [tablet, { ...tablet, workedMinutes: 45 }] })]
  const before = JSON.stringify(job)
  expect(deliveredJobReport(job)).toMatchObject({ complete: false, workedSeconds: 3600, missing: 1 })
  expect(closedJobMargin(job, [internal(30)])).toMatchObject({ laborComplete: false, laborCents: null, marginCents: null, availableLaborCents: 0 })
  expect(JSON.stringify(job)).toBe(before)
 })
})

describe('duplicate office assignment IDs (#260)', () => {
 it('counts exact repeated office records with the same stable ID once', () => {
  const job = makeReportJob()
  job.materialActualCost = { amount: 0, at: '', note: '' }
  const office = { ...tabletWork('a', 'A', 60), id: 'office-a' }
  job.phases = [phase('a', { operatorAssignments: [office, { ...office }] })]
  expect(deliveredJobReport(job)).toMatchObject({ complete: true, workedSeconds: 3600 })
  expect(closedJobMargin(job, [internal(30)])).toMatchObject({ laborComplete: true, laborCents: 3000, marginCents: 47000 })
 })
 it('does not certify conflicting copies of an office assignment even when tablet time is valid', () => {
  const job = makeReportJob()
  job.materialActualCost = { amount: 0, at: '', note: '' }
  const office = { ...tabletWork('b', 'B', 30), id: 'office-b' }
  job.phases = [phase('a', { tabletWorkedSeconds: 3600, operatorAssignments: [
   tabletWork('a', 'A', 60), office, { ...office, workedMinutes: 45 },
  ] })]
  const before = JSON.stringify(job)
  expect(deliveredJobReport(job)).toMatchObject({ complete: false, workedSeconds: 3600, missing: 1 })
  expect(closedJobMargin(job, [internal(30), { ...internal(40), id: 'b', name: 'B' }])).toMatchObject({
   laborComplete: false, laborCents: null, marginCents: null, availableLaborCents: 3000,
  })
  expect(JSON.stringify(job)).toBe(before)
 })
})

describe('overlapping office records with distinct IDs (#260)', () => {
 it('does not certify or charge two disputed records for the same operator', () => {
  const job = makeReportJob()
  job.materialActualCost = { amount: 0, at: '', note: '' }
  const first = { ...tabletWork('a', 'A', 60), id: 'office-first' }
  const colleague = { ...first, id: 'office-colleague', operatorName: 'B', workedMinutes: 30 }
  for (const second of [
   { ...first, id: 'office-second' },
   { ...first, id: 'office-second', operatorName: ' a ', startedAt: '2026-10-26T09:00:00Z', endedAt: '2026-10-26T11:00:00Z' },
  ]) {
   job.phases = [phase('a', { operatorAssignments: [first, second, colleague] })]
   const before = JSON.stringify(job)
   expect(deliveredJobReport(job)).toMatchObject({ complete: false, workedSeconds: 1800, missing: 1 })
   expect(closedJobMargin(job, [internal(30), { ...internal(40), id: 'b', name: 'B' }])).toMatchObject({
    laborComplete: false, laborCents: null, marginCents: null, availableLaborCents: 2000,
   })
   expect(JSON.stringify(job)).toBe(before)
  }
 })
 it('preserves consecutive work and simultaneous work by distinct operators', () => {
  const job = makeReportJob()
  job.materialActualCost = { amount: 0, at: '', note: '' }
  const first = { ...tabletWork('a', 'A', 60), id: 'office-first', endedAt: '2026-10-26T09:00:00Z' }
  const second = { ...first, id: 'office-second', startedAt: '2026-10-26T09:00:00Z', endedAt: '2026-10-26T10:00:00Z' }
  const colleague = { ...first, id: 'office-colleague', operatorName: 'B' }
  job.phases = [phase('a', { operatorAssignments: [first, second, colleague] })]
  expect(deliveredJobReport(job)).toMatchObject({ complete: true, workedSeconds: 10800, missing: 0 })
  expect(closedJobMargin(job, [internal(30), { ...internal(40), id: 'b', name: 'B' }])).toMatchObject({
   laborComplete: true, laborCents: 10000, marginCents: 40000,
  })
 })
})

describe('unverifiable office intervals (#260)', () => {
 it('does not price closed office records with malformed or reversed time boundaries', () => {
  const job = makeReportJob()
  job.materialActualCost = { amount: 0, at: '', note: '' }
  const office = { ...tabletWork('a', 'A', 30), id: 'office-a' }
  const colleague = { ...office, id: 'office-b', operatorName: 'B' }
  for (const broken of [
   { ...office, startedAt: 'invalid' },
   { ...office, endedAt: 'invalid' },
   { ...office, endedAt: '2026-10-26T07:00:00Z' },
   { ...office, endedAt: office.startedAt },
  ]) {
   job.phases = [phase('a', { operatorAssignments: [broken, colleague] })]
   const before = JSON.stringify(job)
   expect(deliveredJobReport(job)).toMatchObject({ complete: false, workedSeconds: 1800, missing: 1 })
   expect(closedJobMargin(job, [internal(30), { ...internal(40), id: 'b', name: 'B' }])).toMatchObject({
    laborComplete: false, laborCents: null, marginCents: null, availableLaborCents: 2000,
   })
   expect(JSON.stringify(job)).toBe(before)
  }
 })
 it('withholds independent records when conflicting office copies contaminate their time interval', () => {
  const job = makeReportJob()
  job.materialActualCost = { amount: 0, at: '', note: '' }
  const office = { ...tabletWork('a', 'A', 30), id: 'office-a' }
  const overlap = { ...office, id: 'office-overlap' }
  const separate = { ...office, id: 'office-separate', startedAt: '2026-10-26T10:00:00Z', endedAt: '2026-10-26T11:00:00Z' }
  job.phases = [phase('a', { operatorAssignments: [office, { ...office, workedMinutes: 45 }, overlap, separate] })]
  expect(deliveredJobReport(job)).toMatchObject({ complete: false, workedSeconds: 1800, missing: 1 })
  expect(closedJobMargin(job, [internal(30)])).toMatchObject({ laborComplete: false, laborCents: null, availableLaborCents: 1500 })
 })
})

describe('office records intersecting ambiguous tablet mirrors (#260)', () => {
 it('does not charge a second office record that intersects a partial tablet mirror beyond the tablet interval', () => {
  const job = makeReportJob()
  job.materialActualCost = { amount: 0, at: '', note: '' }
  const tablet = tabletWork('a', 'A', 60)
  const mirror = { ...tablet, id: 'office-partial', endedAt: '2026-10-26T11:00:00Z', workedMinutes: 90 }
  const disputed = { ...tablet, id: 'office-disputed', startedAt: '2026-10-26T10:00:00Z', endedAt: '2026-10-26T11:00:00Z', workedMinutes: 60 }
  const separate = { ...disputed, id: 'office-separate', startedAt: '2026-10-26T11:00:00Z', endedAt: '2026-10-26T12:00:00Z' }
  const colleague = { ...disputed, id: 'office-colleague', operatorName: 'B' }
  job.phases = [phase('a', { tabletWorkedSeconds: 3600, operatorAssignments: [tablet, mirror, disputed, separate, colleague] })]
  const before = JSON.stringify(job)
  expect(deliveredJobReport(job)).toMatchObject({ complete: false, workedSeconds: 10800, missing: 1 })
  expect(closedJobMargin(job, [internal(30), { ...internal(40), id: 'b', name: 'B' }])).toMatchObject({
   laborComplete: false, laborCents: null, marginCents: null, availableLaborCents: 10000,
  })
  expect(JSON.stringify(job)).toBe(before)
 })
})

describe('cross-phase office history (#260)', () => {
 it('withholds overlapping office person-time across phases without discarding independent colleagues or signed tablet time', () => {
  const job = makeReportJob()
  job.materialActualCost = { amount: 0, at: '', note: '' }
  const a = { ...tabletWork('a', 'A', 30), id: 'office-first', startedAt: '2026-10-26T08:00:00Z', endedAt: '2026-10-26T08:30:00Z' }
  const b = { ...a, id: 'office-second', operatorName: ' a ', startedAt: '2026-10-26T08:15:00Z', endedAt: '2026-10-26T08:45:00Z' }
  const colleague = { ...a, id: 'office-colleague', operatorName: 'B' }
  const separate = { ...a, id: 'office-separate', startedAt: '2026-10-26T08:45:00Z', endedAt: '2026-10-26T09:15:00Z' }
  job.phases = [phase('first', { operatorAssignments: [a, colleague] }), phase('second', { operatorAssignments: [b, separate] }), paidPhase(3600)]
  const before = JSON.stringify(job)
  expect(deliveredJobReport(job)).toMatchObject({ complete: false, missing: 2, workedSeconds: 7200 })
  expect(closedJobMargin(job, [internal(30), { ...internal(40), id: 'b', name: 'B' }])).toMatchObject({
   laborComplete: false, laborCents: null, marginCents: null, availableLaborCents: 6500, phasesWithoutTime: ['first', 'second'],
  })
  expect(JSON.stringify(job)).toBe(before)
 })
 it('keeps touching intervals across phases valid', () => {
  const job = makeReportJob()
  const a = { ...tabletWork('a', 'A', 30), id: 'office-first', startedAt: '2026-10-26T08:00:00Z', endedAt: '2026-10-26T08:30:00Z' }
  const b = { ...a, id: 'office-second', startedAt: '2026-10-26T08:30:00Z', endedAt: '2026-10-26T09:00:00Z' }
  job.phases = [phase('first', { operatorAssignments: [a] }), phase('second', { operatorAssignments: [b] })]
  expect(deliveredJobReport(job)).toMatchObject({ complete: true, workedSeconds: 3600 })
  expect(closedJobMargin(job, [internal(30)])).toMatchObject({ laborComplete: true, laborCents: 3000 })
 })
})

describe('cross-phase unresolved office records (#260)', () => {
 it('withholds otherwise valid office time overlapping an already disputed record in another phase', () => {
  const job = makeReportJob()
  job.materialActualCost = { amount: 0, at: '', note: '' }
  const first = { ...tabletWork('a', 'A', 30), id: 'office-first', startedAt: '2026-10-26T08:00:00Z', endedAt: '2026-10-26T09:00:00Z' }
  const overlap = { ...first, id: 'office-overlap', startedAt: '2026-10-26T08:30:00Z', endedAt: '2026-10-26T09:30:00Z' }
  const independent = { ...first, id: 'office-independent', startedAt: '2026-10-26T09:00:00Z', endedAt: '2026-10-26T10:00:00Z' }
  const separate = { ...first, id: 'office-separate', startedAt: '2026-10-26T10:00:00Z', endedAt: '2026-10-26T11:00:00Z' }
  const colleague = { ...independent, id: 'office-colleague', operatorName: 'B' }
  job.phases = [phase('first', { operatorAssignments: [first, overlap] }), phase('second', { operatorAssignments: [independent, separate, colleague] })]
  const before = JSON.stringify(job)
  expect(deliveredJobReport(job)).toMatchObject({ complete: false, missing: 2, workedSeconds: 3600 })
  expect(closedJobMargin(job, [internal(30), { ...internal(40), id: 'b', name: 'B' }])).toMatchObject({
   laborComplete: false, laborCents: null, marginCents: null, availableLaborCents: 3500,
  })
  expect(JSON.stringify(job)).toBe(before)
 })
})
