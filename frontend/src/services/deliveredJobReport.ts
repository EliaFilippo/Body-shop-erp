import type { JobPhase, RepairJob } from '../types'
import { phaseDisplayName } from './workCycle'
import { calculateJobMaterialMargin } from './jobMaterialCosts'
const valid=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>=0
// A retired phase can still contain inconsistent historical work. A removal
// without recorded work is not evidence that an operator actually worked.
const unusedRemoval=(a: JobPhase['operatorAssignments'][number])=>
 a.activityStatus==='Rimosso'&&!a.endedAt&&a.workedMinutes===0
const unresolvedAssignment=(a: JobPhase['operatorAssignments'][number])=>
 (!a.endedAt&&!unusedRemoval(a))||!!(a.endedAt&&!valid(a.workedMinutes))
export function deliveredWorkPhases(job:RepairJob){
 return job.phases.filter(p=>p.name!=='Consegna'&&(!p.notRequired||(p.tabletWorkedSeconds??0)>0||p.operatorAssignments?.some(a=>a.workedMinutes>0||unresolvedAssignment(a))))
}
function assignmentOverlaps(a: JobPhase['operatorAssignments'][number], b: JobPhase['operatorAssignments'][number]) {
 const startA=Date.parse(a.startedAt),startB=Date.parse(b.startedAt)
 const endA=a.endedAt?Date.parse(a.endedAt):Infinity
 const endB=b.endedAt?Date.parse(b.endedAt):Infinity
 if([startA,startB,endA,endB].some(Number.isNaN))return true
 return startA<endB&&startB<endA
}

/** Reconcile the signed tablet total with closed tablet timers and independent office work. */
export function deliveredPhaseTime(phase: JobPhase) {
 const signedSeconds=phase.tabletWorkedSeconds
 const signed=valid(signedSeconds)
 const assignments=(phase.operatorAssignments??[]).filter(a=>!unusedRemoval(a))
 // Server tablet entries are aggregates per operator and phase, not individual
 // sessions. Duplicate stable IDs must not inflate person-time or labor costs.
 const tabletRows=assignments.filter(a=>a.id.startsWith('tablet:'))
 const byTabletId=new Map<string,typeof tabletRows>()
 for(const row of tabletRows) {
  const group=byTabletId.get(row.id)??[]
  group.push(row)
  byTabletId.set(row.id,group)
 }
 let conflictingTablet=false
 const tablet=[...byTabletId.values()].flatMap(group=>{
  const first=group[0]
  if(group.every(row=>row.operatorName===first.operatorName&&row.startedAt===first.startedAt&&
   row.endedAt===first.endedAt&&row.workedMinutes===first.workedMinutes&&row.activityStatus===first.activityStatus)) return [first]
  // Conflicting aggregate copies need reconciliation. Keep the signed phase
  // total (if present), but don't choose or add disputed operator durations.
  conflictingTablet=true
  return []
 })
 const closedTablet=tablet.filter(a=>a.endedAt&&valid(a.workedMinutes))
 const tabletSeconds=closedTablet.reduce((sum,a)=>sum+a.workedMinutes*60,0)
 const tabletTotal=signed?Math.max(signedSeconds,tabletSeconds):tabletSeconds
 // Without attribution for the signed time an office entry could represent those same minutes.
 const attributed=Math.abs(tabletTotal-tabletSeconds)<=0.5
 // Office assignment IDs also identify individual records. A repeated sync
 // copy is not additional work; conflicting copies cannot establish a cost.
 const officeRows=assignments.filter(a=>!a.id.startsWith('tablet:'))
 const byOfficeId=new Map<string,typeof officeRows>()
 for(const row of officeRows) {
  const group=byOfficeId.get(row.id)??[]
  group.push(row)
  byOfficeId.set(row.id,group)
 }
 let conflictingOffice=false
 const disputedOfficeRows: typeof officeRows=[]
 const officeAssignments=[...byOfficeId.values()].flatMap(group=>{
  const first=group[0]
  if(group.every(row=>row.operatorName===first.operatorName&&row.startedAt===first.startedAt&&
   row.endedAt===first.endedAt&&row.workedMinutes===first.workedMinutes&&row.activityStatus===first.activityStatus)) return [first]
  conflictingOffice=true
  disputedOfficeRows.push(...group)
  return []
 })
 const sameName=(a: JobPhase['operatorAssignments'][number], b: JobPhase['operatorAssignments'][number])=>
  a.operatorName.trim().toLowerCase()===b.operatorName.trim().toLowerCase()
 const overlapsTablet=(a: JobPhase['operatorAssignments'][number])=>(conflictingTablet?tabletRows:tablet).filter(b=>sameName(a,b)&&assignmentOverlaps(a,b))
 // An exact closed mirror can be excluded. Partial overlaps, ambiguous identities
 // or unfinished records must not silently disappear from the historical totals.
 const exactMirror=(a: JobPhase['operatorAssignments'][number], b: JobPhase['operatorAssignments'][number])=>
  !!a.endedAt&&!!b.endedAt&&valid(a.workedMinutes)&&valid(b.workedMinutes)&&
  a.workedMinutes===b.workedMinutes&&Date.parse(a.startedAt)===Date.parse(b.startedAt)&&
  Date.parse(a.endedAt)===Date.parse(b.endedAt)
 const ambiguousOfficeRows=officeAssignments.filter(a=>{
  const overlaps=overlapsTablet(a)
  return overlaps.length>0&&(overlaps.length!==1||!exactMirror(a,overlaps[0]))
 })
 const ambiguousOffice=ambiguousOfficeRows.length>0
 const independentOffice=officeAssignments.filter(a=>overlapsTablet(a).length===0)
 // Different office IDs do not prove independent person-time. Two records
 // for the same normalized name that overlap may be duplicated or disputed.
 // Exclude both from the calculable subtotal until an office reconciliation
 // establishes which minutes belong to each record. Concurrent different
 // operators and touching (non-overlapping) intervals remain valid.
 const disputedOfficeIds=new Set<string>()
 // A conflicting copy cannot establish independent time for another
 // overlapping office record, including a partial tablet mirror. Also reject malformed closed intervals rather
 // than treating a duration alone as verified person-time.
 for(const row of independentOffice){
  const start=Date.parse(row.startedAt)
  const end=row.endedAt?Date.parse(row.endedAt):Infinity
  if(!Number.isFinite(start)||(row.endedAt&&(!Number.isFinite(end)||end<start||
    (end===start&&row.workedMinutes>0)))||
    [...disputedOfficeRows,...ambiguousOfficeRows].some(other=>sameName(row,other)&&assignmentOverlaps(row,other))){
   disputedOfficeIds.add(row.id)
  }
 }
 for(let i=0;i<independentOffice.length;i++){
  const a=independentOffice[i]
  for(let j=i+1;j<independentOffice.length;j++){
   const b=independentOffice[j]
   if(sameName(a,b)&&assignmentOverlaps(a,b)){
    disputedOfficeIds.add(a.id)
    disputedOfficeIds.add(b.id)
   }
  }
 }
 const office=attributed?independentOffice.filter(a=>!disputedOfficeIds.has(a.id)):[]
 const closedOffice=office.filter(a=>a.endedAt&&valid(a.workedMinutes))
 const closed=[...closedTablet,...closedOffice]
 const workedSeconds=tabletTotal+closedOffice.reduce((sum,a)=>sum+a.workedMinutes*60,0)
 const allClosed=!conflictingTablet&&!conflictingOffice&&closed.length===tablet.length+office.length && !independentOffice.some(unresolvedAssignment) && !ambiguousOffice && disputedOfficeIds.size===0
 const unresolvedOffice=[...disputedOfficeRows,...ambiguousOfficeRows,...independentOffice.filter(a=>disputedOfficeIds.has(a.id)||unresolvedAssignment(a))]
 return {closed,workedSeconds,manual:office.length>0,unresolvedOffice,
  timeComplete:allClosed&&(signed||closed.length>0),
  assignmentsComplete:allClosed&&attributed&&(signed||closed.length>0)}
}
/** Reconcile closed office records across phases of the same vehicle.
 * Tablet rows aggregate potentially interrupted sessions; their timestamp
 * envelope alone cannot establish cross-phase overlap. Keep those signed
 * totals intact. Office conflicts are withheld, not reassigned or deleted. */
export function deliveredJobPhaseTimes(job: RepairJob) {
 const phases=deliveredWorkPhases(job)
 const times=new Map(phases.map(p=>[p,deliveredPhaseTime(p)]))
 const office=phases.flatMap(p=>times.get(p)!.closed
  .filter(a=>!a.id.startsWith('tablet:')&&a.workedMinutes>0)
  .map(a=>({phase:p,assignment:a})))
 const unresolved=phases.flatMap(p=>times.get(p)!.unresolvedOffice.map(assignment=>({phase:p,assignment})))
 const disputed=new Set<JobPhase['operatorAssignments'][number]>()
 // A record already excluded in a different phase can still cast doubt on
 // otherwise valid office time. Never resurrect disputed minutes indirectly.
 for(const a of office){
  if(unresolved.some(b=>a.phase!==b.phase&&a.assignment.operatorName.trim().toLowerCase()===b.assignment.operatorName.trim().toLowerCase()
   &&assignmentOverlaps(a.assignment,b.assignment)))disputed.add(a.assignment)
 }
 for(let i=0;i<office.length;i++){
  const a=office[i]
  for(let j=i+1;j<office.length;j++){
   const b=office[j]
   if(a.phase!==b.phase&&a.assignment.operatorName.trim().toLowerCase()===b.assignment.operatorName.trim().toLowerCase()
     &&assignmentOverlaps(a.assignment,b.assignment)){
    disputed.add(a.assignment)
    disputed.add(b.assignment)
   }
  }
 }
 for(const [phase,time] of times){
  const excluded=time.closed.filter(a=>disputed.has(a))
  if(excluded.length)times.set(phase,{...time,
   closed:time.closed.filter(a=>!disputed.has(a)),
   workedSeconds:Math.max(0,time.workedSeconds-excluded.reduce((sum,a)=>sum+a.workedMinutes*60,0)),
   timeComplete:false,assignmentsComplete:false})
 }
 return times
}
/** Productive person-time: a tablet signature already sums all staff on that phase. */
export function deliveredJobReport(job:RepairJob){
 const phases=deliveredWorkPhases(job)
 const times=deliveredJobPhaseTimes(job)
 const groups=new Map<string,{label:string;plannedMinutes:number;allowance:number;workedSeconds:number;missing:number;manual:boolean}>()
 for(const phase of phases){
  const key=phase.sharedTimeKey||phase.id
  const item=groups.get(key)??{label:'',plannedMinutes:0,allowance:0,workedSeconds:0,missing:0,manual:false}
  item.label=[item.label,phaseDisplayName(phase.name)].filter(Boolean).join(' / ')
  item.plannedMinutes+=valid(phase.estimatedMinutes)?phase.estimatedMinutes:0
  if(phase.sharedTimeKey&&valid(phase.sharedTimeMinutes))item.allowance=Math.max(item.allowance,phase.sharedTimeMinutes)
  const time=times.get(phase)!
  item.workedSeconds+=time.workedSeconds
  item.manual||=time.manual
  if(!time.timeComplete)item.missing++
  groups.set(key,item)
 }
 const rows=[...groups.values()].map(g=>({...g,plannedMinutes:g.allowance>0?g.allowance:g.plannedMinutes}))
 const missing=rows.reduce((sum,r)=>sum+r.missing,0)
 const workedSeconds=rows.reduce((sum,r)=>sum+r.workedSeconds,0)
 const plannedSeconds=rows.reduce((sum,r)=>sum+r.plannedMinutes*60,0)
 const complete=phases.length>0&&missing===0
 return {rows,missing,workedSeconds,plannedSeconds,complete,manual:rows.some(r=>r.manual),
  differenceSeconds:complete&&rows.every(r=>r.plannedMinutes>0)?plannedSeconds-workedSeconds:null,
  materials:calculateJobMaterialMargin(job)}
}
export function reportDuration(seconds:number){
 const minutes=Math.round(seconds/60)
 return `${Math.floor(minutes/60)} h ${String(minutes%60).padStart(2,'0')} min`
}
