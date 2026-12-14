import {describe,it,expect} from 'vitest'
import {completeJobDelivery,emptyData} from './erp'
import {applyProductionPlanningState,type ProductionPlanningState} from './productionPlanningState'
import type {ErpData,RepairJob} from '../types'
import {syncOperationalStateFromJobs} from './workflow'
import {closedJobMargin} from './closedJobMargin'
import {applyLivePhaseChecks} from './liveProduction'
import {syncProductionJobsFromVehicles,syncVehicleWorkedHoursFromProduction} from '../features/production/production'
const fixture=()=>({...structuredClone(emptyData),jobs:[{id:'j',number:'COMM-1',customerId:'c',plate:'AA111AA',coneNumber:1,entryDate:'2026-10-27',expectedDeliveryDate:'2026-10-28',priority:'Normale',responsible:'',status:'Pianificata',companyName:'',contactName:'',notes:'',blocks:[],lines:[],qualityChecklist:[],taxableAmount:100,vatAmount:22,total:122,progressPercent:0,createdAt:'',updatedAt:'',history:[],phases:[{id:'p',name:'Lattoneria',status:'Da fare',operatorAssignments:[],estimatedMinutes:60,actualMinutes:0,notes:'',blockedReason:''}]} as RepairJob]})
const state:ProductionPlanningState={serverNow:'2026-10-27T08:15:00Z',entries:[{jobId:'j',phaseId:'p',operatorId:'a',operatorName:'Mario',closedSeconds:600,runningSince:'2026-10-27T08:10:00Z',firstStartedAt:'2026-10-27T07:00:00Z',lastEndedAt:'2026-10-27T07:10:00Z'}]}
describe('canonical operational replanning',()=>{
 it('imports actual running work without completing, signing or changing the technical allowance',()=>{
  const data=fixture(),before=JSON.stringify(data),next=applyProductionPlanningState(data,state),phase=next.jobs![0].phases[0]
  expect(phase.status).toBe('In lavorazione')
  expect(phase.estimatedMinutes).toBe(60)
  expect(phase.completedAt).toBeUndefined()
  expect(phase.operatorAssignments[0]).toMatchObject({id:'tablet:a',startedAt:state.entries[0].runningSince,workedMinutes:10,activityStatus:'Attivo'})
  expect(JSON.stringify(data)).toBe(before)
  expect(applyProductionPlanningState(next,state)).toBe(next)
 })
 it('imports a pause as concluded timer, never as completed phase, and preserves manual history',()=>{
  const data=fixture()
  data.jobs[0].phases[0].operatorAssignments=[{id:'manual',operatorName:'Altro',startedAt:'2026-10-26T08:00:00Z',endedAt:'2026-10-26T08:05:00Z',workedMinutes:5,activityStatus:'Concluso'}]
  const paused={...state,entries:[{...state.entries[0],runningSince:null,closedSeconds:900,lastEndedAt:state.serverNow}]}
  const next=applyProductionPlanningState(data,paused),phase=next.jobs![0].phases[0]
  expect(phase.status).not.toBe('Completata')
  expect(phase.operatorAssignments).toHaveLength(2)
  expect(phase.operatorAssignments[1]).toMatchObject({workedMinutes:15,endedAt:state.serverNow,activityStatus:'Concluso'})
 })
 it('backfills per-operator tablet time for a delivered job while preserving its signature',()=>{
  const data=fixture()
  data.jobs[0].status='Consegnata'
  const phase=data.jobs[0].phases[0]
  Object.assign(phase,{status:'Completata',tabletWorkedSeconds:900,completedByName:'Firmato'})
  const recorded={...state,entries:[{...state.entries[0],runningSince:null,closedSeconds:900,lastEndedAt:state.serverNow}]}
  const updated=applyProductionPlanningState(data,recorded)
  expect(updated.jobs![0].status).toBe('Consegnata')
  expect(updated.jobs![0].phases[0]).toMatchObject({status:'Completata',tabletWorkedSeconds:900,completedByName:'Firmato',
   operatorAssignments:[{id:'tablet:a',workedMinutes:15,activityStatus:'Concluso'}]})
  expect(applyProductionPlanningState(updated,recorded)).toBe(updated)
 })
 it.each(['missing','not required'])('includes an unquoted phase (%s) first received after delivery in the actual margin',shape=>{
  const data=fixture(),job=data.jobs[0]
  job.status='Consegnata'
  job.materialActualCost={amount:10,at:'',note:''}
  Object.assign(job.phases[0],{status:'Completata',tabletWorkedSeconds:600})
  const extraId=shape==='missing'?'manual-phase:polishing':'legacy-polish'
  if(shape==='not required') job.phases.push({...job.phases[0],id:extraId,name:'Lucidatura',
   notRequired:true,estimatedMinutes:0,tabletWorkedSeconds:undefined})
  const recorded={...state,entries:[
   {...state.entries[0],runningSince:null,lastEndedAt:state.serverNow},
   {...state.entries[0],phaseId:extraId,operatorId:'martin',operatorName:'Martin',
    runningSince:null,closedSeconds:1800,lastEndedAt:state.serverNow},
  ]}
  const updated=applyProductionPlanningState(data,recorded)
  const closed=updated.jobs![0]
  expect(closed).toMatchObject({status:'Consegnata',total:122,taxableAmount:100})
  expect(closed.phases[1]).toMatchObject({name:'Lucidatura',status:'Completata',manualExtra:true,estimatedMinutes:0,
   operatorAssignments:[{id:'tablet:martin',workedMinutes:30,activityStatus:'Concluso'}]})
  expect(closedJobMargin(closed,[
   {id:'a',name:'Mario',active:true,dailyHours:8,hourlyCost:30},
   {id:'martin',name:'Martin',active:true,dailyHours:8,costMode:'external-extra',externalHourlyCost:40},
  ])).toMatchObject({workedSeconds:2400,laborCents:2500,marginCents:6500})
  expect(applyProductionPlanningState(updated,recorded)).toBe(updated)
 })
 it('waits for the cloud to stop a tablet timer before counting its final operator time',()=>{
  const data=applyProductionPlanningState(fixture(),state)
  const deliveryAt='2026-10-27T08:20:00Z'
  const closedJob = completeJobDelivery(data.jobs![0], deliveryAt)
  expect(completeJobDelivery(closedJob, '2026-10-27T09:00:00Z')).toBe(closedJob)
  const delivered=syncOperationalStateFromJobs({...data,jobs:[closedJob]})
  expect(delivered.jobs![0].phases[0].operatorAssignments[0]).toMatchObject({activityStatus:'Attivo',workedMinutes:10})
  const closed=applyProductionPlanningState(delivered,{...state,serverNow:deliveryAt,entries:[
   {...state.entries[0],runningSince:null,lastEndedAt:deliveryAt,closedSeconds:1200},
  ]})
  expect(closed.jobs![0].phases[0]).toMatchObject({
   status:'Completata',actualMinutes:20,operatorAssignments:[{workedMinutes:20,activityStatus:'Concluso'}],
  })
  const lateRunning={...state,serverNow:'2026-10-27T08:21:00Z'}
  expect(applyProductionPlanningState(closed,lateRunning).jobs).toEqual(closed.jobs)
 })
 it('never overwrites the signed phase',()=>{
  const data=fixture();data.jobs[0].phases[0].status='Completata';data.jobs[0].phases[0].completedByName='Firmato'
  expect(applyProductionPlanningState(data,state).jobs![0].phases[0]).toBe(data.jobs[0].phases[0])
 })
})

it('activates an extra manual phase and imports a real signature without changing quote prices or allowance',()=>{
 const data=fixture(),before=JSON.stringify(data)
 const extra={id:'manual-phase:painting',name:'Verniciatura',status:'Completata' as const,notRequired:false,serverWorkTracked:true,manualWorkTracked:true,manualExtra:true,remainingTimeUnknown:false,
  estimatedMinutes:0,actualMinutes:5,notes:'',blockedReason:'',operatorAssignments:[],technicalWaitMinutes:60,technicalWaitBlocksPhaseNames:['Rimontaggio'],
  completedAt:'2026-10-27T08:12:00Z',completedByName:'Mario',tabletWorkedSeconds:300}
 const next=applyProductionPlanningState(data,{...state,entries:[],phaseStates:[{jobId:'j',phase:extra}]})
 const imported=next.jobs![0].phases.find(p=>p.id===extra.id)!
 expect(imported).toMatchObject({status:'Completata',notRequired:false,estimatedMinutes:0,manualExtra:true,technicalWaitMinutes:60})
 expect(next.jobs![0].history).toHaveLength(1)
 expect(next.jobs![0].total).toBe(122)
 expect(JSON.stringify(data)).toBe(before)
 expect(applyProductionPlanningState(next,{...state,entries:[],phaseStates:[{jobId:'j',phase:extra}]})).toBe(next)
})
it('reopens only a phase with authoritative manual work, retains history and rejects an older sample',()=>{
 const data=fixture();const original=data.jobs[0].phases[0]
 original.status='Completata';original.completedAt='2026-10-27T07:00:00Z';original.completedByName='Mario'
 const reopened={...original,status:'In lavorazione' as const,completedAt:undefined,completedByName:undefined,serverWorkTracked:true,manualWorkTracked:true}
 const next=applyProductionPlanningState(data,{...state,phaseStates:[{jobId:'j',phase:reopened}]})
 expect(next.jobs![0].phases[0].status).toBe('In lavorazione')
 expect(next.jobs![0].phases[0].completedAt).toBeUndefined()
 expect(original.completedAt).toBe('2026-10-27T07:00:00Z')
 expect(applyProductionPlanningState(next,{...state,serverNow:'2026-10-27T07:59:00Z'})).toBe(next)
})

describe('stable office persistence after tablet polling',()=>{
 const office=(data:ErpData)=>syncVehicleWorkedHoursFromProduction(syncProductionJobsFromVehicles(syncOperationalStateFromJobs(data)))
 it.each(['running','paused','completed'] as const)('does not resave unchanged %s work after canonical polling and office normalization',mode=>{
  const data=fixture()
  data.nightlyPlanning={enabled:true,hour:3,plannedFor:'2026-10-27',generatedAt:'2026-10-27T02:00:00Z'}
  const seconds=mode==='completed'?1200.123456789:1200
  const phase={...data.jobs[0].phases[0],serverWorkTracked:true,manualWorkTracked:true,startedAt:'2026-10-27T07:00:00Z',actualMinutes:seconds/60+(mode==='completed'?1e-12:0),
   status:mode==='completed'?'Completata' as const:'In lavorazione' as const,
   ...(mode==='completed'?{completedAt:state.serverNow,endedAt:state.serverNow,completedByName:'Mario',tabletWorkedSeconds:seconds}:{})}
  // Twenty minutes worked across a 75 minute interval: pauses must stay excluded.
  const entry={...state.entries[0],closedSeconds:seconds,runningSince:mode==='running'?state.entries[0].runningSince:null,lastEndedAt:state.serverNow}
  const checks=mode==='completed'?[{jobId:'j',phaseId:'p',checkedBy:'Mario',checkedAt:state.serverNow,workedSeconds:seconds}]:[]
  const read=(current:ErpData,offset:number)=>applyLivePhaseChecks(applyProductionPlanningState(applyLivePhaseChecks(current,checks),{
   ...state,serverNow:new Date(Date.parse(state.serverNow)+offset).toISOString(),entries:[entry],
   phaseStates:[{jobId:'j',phase:mode==='running' ? {...phase,actualMinutes:phase.actualMinutes+offset/60000} : phase}],checks,
  }),checks)
  data.jobs[0].phases[0].actualMinutes=999 // An old local wall-clock total must not win over canonical work.
  const stabilized=office(read(data,0))
  const saved=JSON.stringify(stabilized)
  for(const offset of [5000,10000,65000]){
   expect(read(stabilized,offset)).toBe(stabilized)
   expect(JSON.stringify(office(read(stabilized,offset)))).toBe(saved)
  }
  expect(stabilized.jobs![0].phases[0]).toMatchObject({actualMinutes:seconds/60,startedAt:phase.startedAt,estimatedMinutes:60})
  expect(stabilized.jobs![0].phases[0].operatorAssignments[0].workedMinutes).toBe(seconds/60)
  expect(stabilized.jobs![0].total).toBe(122)
  // A genuine stop is still imported immediately, without completing the phase.
  if(mode==='running'){
   const stopped=applyProductionPlanningState(stabilized,{...state,serverNow:'2026-10-27T08:16:00Z',phaseStates:[{jobId:'j',phase:{...phase,actualMinutes:25}}],entries:[{...entry,runningSince:null,closedSeconds:1500,lastEndedAt:'2026-10-27T08:16:00Z'}]})
   expect(stopped).not.toBe(stabilized)
   expect(stopped.jobs![0].phases[0]).toMatchObject({status:'In lavorazione',actualMinutes:25,operatorAssignments:[expect.objectContaining({workedMinutes:25,activityStatus:'Concluso'})]})
  }
 })
})


it('imports the final tablet time for an office closure once, even when a stale running phase arrives', () => {
 const data=fixture(), job=data.jobs[0]
 job.status='Pronta consegna'
 job.updatedAt=state.serverNow
 const phase=job.phases[0]
 Object.assign(phase,{status:'Completata',completedAt:state.serverNow,completedByName:'Ufficio · Chiusura',tabletWorkedSeconds:600})
 const stale={...state,phaseStates:[{jobId:'j',phase:{...phase,status:'In lavorazione' as const,serverWorkTracked:true}}]}
 expect(applyProductionPlanningState(data,stale).jobs![0].phases[0]).toBe(phase)
 const ended={...stale,entries:[{...state.entries[0],runningSince:null,lastEndedAt:state.serverNow,closedSeconds:900}]}
 const updated=applyProductionPlanningState(data,ended)
 expect(updated.jobs![0].phases[0]).toMatchObject({
  status:'Completata',completedByName:'Ufficio · Chiusura',actualMinutes:15,tabletWorkedSeconds:600,
  operatorAssignments:[{id:'tablet:a',workedMinutes:15,activityStatus:'Concluso'}],
 })
 expect(syncOperationalStateFromJobs(updated).jobs![0].phases[0].actualMinutes).toBe(15)
 expect(applyProductionPlanningState(updated,ended)).toBe(updated)
})
