import { historicalRevenues, historicalCosts, withHistoricalHours, isRealizedInvoice } from './historicalActuals'
import { monthlyPayrollActual } from './monthlyPayrollActual'
import {serverMarginSnapshot} from './serverMarginSnapshot'
import type {ErpData,NightlyEconomicSnapshot} from '../types'
import type {ProductionPlanningState} from './productionPlanningState'
import {addDays,isWorkingDate,workingMinutesForDate} from './workCalendar'
const safe=(v:unknown)=>Number.isFinite(Number(v))?Math.max(0,Number(v)):0
const round=(v:number)=>Math.round(v*100)/100
const ceil=(v:number)=>Math.ceil(v*100-1e-8)/100
/** Financial indicators, never a rewrite of quoted prices or frozen timer budgets. */
export function calculateNightlyEconomics(data:ErpData,state:ProductionPlanningState,plannedFor:string):NightlyEconomicSnapshot {
 const settings=data.plannerSettings,monthKey=plannedFor.slice(0,7),start=monthKey+'-01'
 const [year,month]=monthKey.split('-').map(Number)
 const end=new Date(Date.UTC(year,month,0)).toISOString().slice(0,10)
 const parts=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Rome',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(state.serverNow))
 const asOfDay=parts.slice(0,10),fraction=(Number(parts.slice(11,13))*60+Number(parts.slice(14,16)))/1440
 const daysInMonth=Number(end.slice(-2))
 const work=withHistoricalHours(data,state.dailyWork??[]).filter(e=>e.date>=start&&e.date<=end&&e.date<=asOfDay)
 const observationStart=work.filter(e=>safe(e.paidSeconds)>0||safe(e.productiveSeconds)>0).map(e=>e.date).sort()[0]??null
 const observedDays=observationStart?Math.max(0,(Date.parse((asOfDay>end?addDays(end,1):asOfDay)+'T00:00:00Z')-Date.parse(observationStart+'T00:00:00Z'))/86400000+(asOfDay>end?0:fraction)):0
 const elapsedFraction=observedDays/daysInMonth
 const productiveHours=work.reduce((sum,e)=>sum+safe(e.productiveSeconds)/3600,0)
 const paidHours=work.reduce((sum,e)=>sum+safe(e.paidSeconds)/3600,0)
 const items=(settings.internalCostSettings?.monthlyCostItems??[]).filter(i=>i.active)
 const monthlyFixedCosts=items.reduce((sum,i)=>sum+safe(i.monthlyAmount),0)
 const payrollInMonthlyCosts=items.some(i=>(i.category==='personale'||i.coveredByOperatorRates===true)&&safe(i.monthlyAmount)>0)
 const payroll=monthlyPayrollActual(settings,monthKey)
 let laborCosts=0,missingLaborCost=false
 for(const entry of work){
  const op=settings.operators.find(o=>o.id===entry.operatorId)
  if((payrollInMonthlyCosts||payroll)&&op&&op.costMode!=='external-extra'&&!op.isOwner)continue
  const rate=op?.costMode==='external-extra'?safe(op.externalHourlyCost??op.hourlyCost):safe(op?.hourlyCost)
  if(safe(entry.paidSeconds)>0&&rate<=0)missingLaborCost=true
  laborCosts+=safe(entry.paidSeconds)/3600*rate
 }
 const historicalOperatingCosts=observationStart ? historicalCosts(data).filter(row=>row.date>=observationStart&&row.date<=end&&row.date<=asOfDay).reduce((sum,row)=>sum+row.amount,0) : 0
 const configuredPayroll=items.filter(i=>i.category==='personale'||i.coveredByOperatorRates===true).reduce((sum,i)=>sum+safe(i.monthlyAmount),0)*elapsedFraction
 const accruedCosts=monthlyFixedCosts*elapsedFraction+laborCosts+historicalOperatingCosts+(payroll?payroll.amount-configuredPayroll:0)
 const operators=settings.operators.filter(o=>o.active)
 const manual=settings.internalCostSettings?.productiveCapacity
 const attendance=state.attendance
 const attendanceHours=new Map(attendance?.hours.map(row=>[`${row.date}/${row.operatorId}`,row.seconds]))
 const historicalHours=new Map<string,number>((data.historicalActuals??[]).flatMap(row=>row.kind==='hours'
  ? [[`${row.date}/${row.operatorId}`,row.paidSeconds] as const] : []))
 const shortfalls:NonNullable<NightlyEconomicSnapshot['attendance']>['shortfalls']=[]
 const ordinarySettings={...settings,operatorDayExtensions:[]}
 const fullSchedule={...ordinarySettings,absences:[],holidays:[],closures:[],companyClosures:[]}
 const plannedMinutes=(date:string,op:typeof operators[number])=>{
  if(!attendance||date<attendance.from)return workingMinutesForDate(date,settings,op)
  const available=workingMinutesForDate(date,ordinarySettings,op)
  if(!available)return 0
  const scheduled=workingMinutesForDate(date,fullSchedule,op)
  const reduction=Math.max(0,scheduled-available)
  return Math.max(0,Math.round(safe(op.dailyHours)*60)-reduction)
 }
 let checkedMonthlyHours=0,missingMonthlyHours=0
 if(attendance){
  for(let date=attendance.from;date<=attendance.through&&date<asOfDay;date=addDays(date,1)){
   for(const op of operators){
    const plannedSeconds=plannedMinutes(date,op)*60
    const key=`${date}/${op.id}`
    const workedSeconds=Math.round(safe(attendanceHours.get(key)??historicalHours.get(key)))
    if(plannedSeconds<=0)continue
    if(date>=start&&date<=end){
     checkedMonthlyHours+=plannedSeconds/3600
     missingMonthlyHours+=Math.max(0,plannedSeconds-workedSeconds)/3600
    }
    if(workedSeconds<plannedSeconds)shortfalls.push({date,operatorId:op.id,plannedSeconds,workedSeconds})
   }
  }
 }
 const calendarDates:string[]=[]
 for(let d=start;d<=end;d=addDays(d,1))if(isWorkingDate(d,settings))calendarDates.push(d)
 const theoretical=(date:string)=>operators.length?operators.reduce((sum,op)=>{
  const extension=attendance&&date>=attendance.from
   ? Math.max(0,workingMinutesForDate(date,settings,op)-workingMinutesForDate(date,ordinarySettings,op)) : 0
  return sum+(plannedMinutes(date,op)+extension)/60
 },0):
  isWorkingDate(date,settings)&&calendarDates.length?safe(manual?.productiveOperators)*safe(manual?.hoursPerOperatorPerDay)*safe(manual?.workingDaysPerMonth)/calendarDates.length:0
 const dates:Array<{date:string;hours:number}>=[]
 const firstByOperator=new Map(operators.map(op=>[op.id,work.filter(e=>e.operatorId===op.id&&(safe(e.paidSeconds)>0||safe(e.productiveSeconds)>0)).map(e=>e.date).sort()[0]]))
 const completedObservedDates=new Set(work.filter(e=>e.date<plannedFor&&e.date<asOfDay&&(safe(e.paidSeconds)>0||safe(e.productiveSeconds)>0)).map(e=>e.date))
 let elapsedScheduledHours=0,elapsedProductiveHours=0
 for(let d=start;d<=end;d=addDays(d,1)){
  const hours=theoretical(d)
  if(d<plannedFor&&d<asOfDay)elapsedScheduledHours+=operators.reduce((sum,op)=>sum+(
   (attendance&&d>=attendance.from&&d<=attendance.through)|| (firstByOperator.get(op.id)&&d>=firstByOperator.get(op.id)!)
    ? plannedMinutes(d,op)/60 : 0),0)
  if(d>=plannedFor&&hours>0)dates.push({date:d,hours})
 }
 for(const e of work)if(e.date<plannedFor&&e.date<asOfDay)elapsedProductiveHours+=safe(e.productiveSeconds)/3600
 const measured=completedObservedDates.size>=5&&operators.length>0&&operators.every(op=>Boolean(firstByOperator.get(op.id)))&&elapsedScheduledHours>0&&elapsedProductiveHours>0
 // Observed productivity already reflects unattended time. Until there is enough
 // history, fold the observed shortfall into configured capacity over the known and remaining shifts.
 const weightedHours=checkedMonthlyHours+dates.reduce((sum,date)=>sum+date.hours,0)
 const attendanceFactor=weightedHours>0?Math.max(0,1-missingMonthlyHours/weightedHours):1
 const utilization=measured?Math.min(1,elapsedProductiveHours/elapsedScheduledHours)
  :Math.min(1,safe(manual?.efficiencyPercent??settings.efficiencyPercent)/100)*attendanceFactor
 const forecast=dates.map(d=>({date:d.date,hours:Math.max(0,d.hours*utilization-work.filter(e=>e.date===d.date).reduce((sum,e)=>sum+safe(e.productiveSeconds)/3600,0))}))
 const remainingProductiveHours=forecast.reduce((sum,d)=>sum+d.hours,0)
 const monthlyGoal=safe(settings.monthlyRevenueGoalMode==='custom'?settings.monthlyRevenueGoalManual??settings.monthlyRevenueGoal:settings.monthlyRevenueGoal)
 const realizedNetRevenue=round((data.invoices??[]).filter(i=>i.issueDate>=start&&i.issueDate<=end&&i.issueDate<=asOfDay&&isRealizedInvoice(i))
  .reduce((sum,i)=>sum+(Number.isFinite(i.taxableAmount)?i.taxableAmount:0),0)
  + historicalRevenues(data).filter(row=>row.date>=start&&row.date<=end&&row.date<=asOfDay).reduce((sum,row)=>sum+row.amount,0))
 const residualRevenue=Math.max(0,monthlyGoal-realizedNetRevenue)
 const targetHourlyRate=monthlyGoal<=0?null:residualRevenue===0?0:remainingProductiveHours>0?ceil(residualRevenue/remainingProductiveHours):null
 let allocatedCents=0,cumulativeHours=0
 const dailyGoals=forecast.map(d=>{
  cumulativeHours+=d.hours
  const cumulativeCents=remainingProductiveHours>0?Math.round(residualRevenue*100*cumulativeHours/remainingProductiveHours):0
  const revenueGoal=targetHourlyRate===null?null:(cumulativeCents-allocatedCents)/100
  allocatedCents=cumulativeCents
  return {date:d.date,productiveHours:round(d.hours),revenueGoal}
 })
 const warnings:string[]=[]
 if(!state.dailyWork)warnings.push('Ore giornaliere dal server non ancora disponibili.')
 if(productiveHours<=0)warnings.push('Nessuna ora produttiva registrata nel mese: costo orario consuntivo non disponibile.')
 if(monthlyFixedCosts<=0)warnings.push('Configura i costi mensili aziendali per il costo orario consuntivo.')
 if(missingLaborCost)warnings.push('Manca il costo del personale per alcune ore registrate.')
 if(observationStart&&observedDays<5)warnings.push('Costo orario provvisorio: meno di cinque giorni di registrazioni. I costi precedenti all’inizio delle registrazioni sono esclusi.')
 if(!measured)warnings.push('Capacità residua stimata con l’efficienza configurata: storico produttivo insufficiente.')
 if(observationStart&&observationStart>start)warnings.push('Verifica che fatture e ricavi storici coprano tutto il fatturato del mese.')
 if(monthlyGoal<=0)warnings.push('Imposta l’obiettivo di fatturato mensile.')
 if(monthlyGoal>0&&monthlyFixedCosts>monthlyGoal)warnings.push('L’obiettivo mensile è inferiore ai costi mensili configurati.')
 if(remainingProductiveHours<=0&&residualRevenue>0)warnings.push('Nessuna capacità produttiva residua nel mese: obiettivo da ripianificare.')
 const margin=serverMarginSnapshot(data,state)
 return {...(margin?{margin}:{}),...(attendance?{attendance:{from:attendance.from,through:attendance.through,shortfalls}}:{}),
  monthKey,plannedFor,asOf:state.serverNow,monthlyGoal,realizedNetRevenue,residualRevenue:round(residualRevenue),
  observationStart,observationDays:round(observedDays),productiveHours:round(productiveHours),paidHours:round(paidHours),accruedOperatingCosts:round(accruedCosts),payrollInMonthlyCosts,
  realHourlyCost:productiveHours>0&&monthlyFixedCosts>0&&!missingLaborCost?round(accruedCosts/productiveHours):null,
  targetHourlyRate,remainingProductiveHours:round(remainingProductiveHours),utilizationPercent:round(utilization*100),capacitySource:measured?'observed':'configured',
  dailyGoal:targetHourlyRate===null?null:dailyGoals.find(d=>d.date===plannedFor)?.revenueGoal??0,dailyGoals,warnings}
}
