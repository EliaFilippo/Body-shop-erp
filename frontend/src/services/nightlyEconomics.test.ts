import {describe,it,expect} from 'vitest'
import {emptyData} from './erp'
import {calculateNightlyEconomics} from './nightlyEconomics'
import type {Invoice} from '../types'
import type {ProductionPlanningState} from './productionPlanningState'
const setup=()=>{
 const data=structuredClone(emptyData)
 data.plannerSettings.monthlyRevenueGoal=10000
 data.plannerSettings.efficiencyPercent=100
 data.plannerSettings.operators=[{id:'a',name:'A',active:true,dailyHours:8,hourlyCost:999}]
 data.plannerSettings.internalCostSettings={...data.plannerSettings.internalCostSettings!,monthlyCostItems:[
  {id:'rent',category:'affitto',description:'Struttura',active:true,monthlyAmount:2000},
  {id:'pay',category:'personale',description:'Personale',active:true,monthlyAmount:1000}],productiveCapacity:undefined}
 data.invoices=[{id:'i',issueDate:'2026-09-10',taxableAmount:4000,total:4880,documentStatus:'emessa',status:'Da incassare'} as Invoice,
 {id:'draft',issueDate:'2026-09-10',taxableAmount:5000,documentStatus:'bozza'} as Invoice,
 {id:'future',issueDate:'2026-09-30',taxableAmount:5000} as Invoice]
 const dates=['01','02','03','04','07','08','09','10','11','14']
 const state:ProductionPlanningState={serverNow:'2026-09-15T01:00:00Z',entries:[],dailyWork:dates.map(day=>({date:'2026-09-'+day,operatorId:'a',productiveSeconds:4*3600,paidSeconds:4.8*3600}))}
 return {data,state}
}
describe('nightly rates from actual work',()=>{
 it('separates accrued operating cost from the remaining revenue target, excludes VAT and does not duplicate payroll',()=>{
  const {data,state}=setup(),before=JSON.stringify(data)
  const result=calculateNightlyEconomics(data,state,'2026-09-15')
  expect(result).toMatchObject({productiveHours:40,paidHours:48,accruedOperatingCosts:1412.5,realHourlyCost:35.31,
   monthlyGoal:10000,realizedNetRevenue:4000,residualRevenue:6000,capacitySource:'observed',utilizationPercent:50,
   remainingProductiveHours:48,targetHourlyRate:125,dailyGoal:500,payrollInMonthlyCosts:true})
  expect(JSON.stringify(data)).toBe(before)
 })
 it('reacts to fewer productive hours and absences while allocating the exact remaining revenue',()=>{
  const {data,state}=setup()
  const baseline=calculateNightlyEconomics(data,state,'2026-09-15')
  const slow=calculateNightlyEconomics(data,{...state,dailyWork:state.dailyWork!.map(e=>({...e,productiveSeconds:e.productiveSeconds/2}))},'2026-09-15')
  expect(slow.targetHourlyRate).toBe(250)
  expect(slow.realHourlyCost).toBeGreaterThan(baseline.realHourlyCost!)
  data.plannerSettings.absences=[{id:'abs',operatorId:'a',startDate:'2026-09-16',endDate:'2026-09-16',hoursPerDay:null,reason:'Ferie'}]
  const absent=calculateNightlyEconomics(data,state,'2026-09-15')
  expect(absent.remainingProductiveHours).toBe(44)
  expect(absent.dailyGoals.some(d=>d.date==='2026-09-16')).toBe(false)
  expect(absent.targetHourlyRate).toBe(136.37)
  expect(Math.round(absent.dailyGoals.reduce((sum,d)=>sum+(d.revenueGoal??0),0)*100)).toBe(600000)
 })
 it('uses registered paid time for labor only when monthly payroll is absent',()=>{
  const {data,state}=setup()
  data.plannerSettings.internalCostSettings!.monthlyCostItems!.pop()
  data.plannerSettings.operators[0].hourlyCost=20
  const result=calculateNightlyEconomics(data,state,'2026-09-15')
  expect(result.accruedOperatingCosts).toBeCloseTo(2000*14.125/30+48*20,2)
  expect(result.payrollInMonthlyCosts).toBe(false)
 })
 it('never invents a cost or infinite rate with missing hours or zero remaining capacity',()=>{
  const {data,state}=setup()
  const empty=calculateNightlyEconomics(data,{...state,dailyWork:[]},'2026-09-15')
  expect(empty.realHourlyCost).toBeNull()
  expect(empty.capacitySource).toBe('configured')
  data.plannerSettings.operators[0].active=false
  const noCapacity=calculateNightlyEconomics(data,state,'2026-09-15')
  expect(noCapacity.targetHourlyRate).toBeNull()
  expect(noCapacity.dailyGoal).toBeNull()
  data.plannerSettings.monthlyRevenueGoal=3000
  expect(calculateNightlyEconomics(data,state,'2026-09-15').targetHourlyRate).toBe(0)
 })
 it('starts a new month without attributing last month’s hours or invoices to it',()=>{
  const {data,state}=setup()
  const next=calculateNightlyEconomics(data,state,'2026-10-01')
  expect(next.productiveHours).toBe(0)
  expect(next.realizedNetRevenue).toBe(0)
  expect(next.accruedOperatingCosts).toBe(0)
  expect(next.realHourlyCost).toBeNull()
  expect(next.capacitySource).toBe('configured')
 })
})

it('keeps an owner goal below configured costs and makes the shortfall visible',()=>{
 const {data,state}=setup()
 data.plannerSettings.internalCostSettings!.monthlyCostItems![0].monthlyAmount=15000
 const result=calculateNightlyEconomics(data,state,'2026-09-15')
 expect(result.monthlyGoal).toBe(10000)
 expect(result.warnings).toContain('L’obiettivo mensile è inferiore ai costi mensili configurati.')
})

it('does not charge costs or zero productivity before recording began',()=>{
 const {data,state}=setup()
 state.serverNow='2026-09-29T01:00:00Z'
 state.dailyWork=['24','25','28'].map(day=>({date:'2026-09-'+day,operatorId:'a',productiveSeconds:4*3600,paidSeconds:8*3600}))
 const result=calculateNightlyEconomics(data,state,'2026-09-29')
 expect(result.observationStart).toBe('2026-09-24')
 expect(result.accruedOperatingCosts).toBe(512.5)
 expect(result.realHourlyCost).toBe(42.71)
 expect(result.capacitySource).toBe('configured')
 expect(result.utilizationPercent).toBe(100)
})
it('uses each operator’s recording start for the observed denominator',()=>{
 const {data,state}=setup()
 data.plannerSettings.operators.push({id:'b',name:'B',active:true,dailyHours:8})
 state.dailyWork!.push({date:'2026-09-14',operatorId:'b',productiveSeconds:4*3600,paidSeconds:8*3600})
 expect(calculateNightlyEconomics(data,state,'2026-09-15').utilizationPercent).toBe(50)
 state.dailyWork=state.dailyWork!.filter(e=>e.operatorId!=='b')
 expect(calculateNightlyEconomics(data,state,'2026-09-15').capacitySource).toBe('configured')
})

it('include i consuntivi storici una sola volta nelle tariffe e nell’obiettivo notturno',()=>{
 const {data,state}=setup()
 data.invoices[0].number='F/1'
 data.historicalActuals=[
  {id:'old',kind:'hours',date:'2026-09-01',operatorId:'a',paidSeconds:28800,productiveSeconds:21600},
  {id:'new',kind:'hours',date:'2026-09-12',operatorId:'a',paidSeconds:14400,productiveSeconds:7200},
  {id:'cost',kind:'cost',date:'2026-09-10',reference:'extra',category:'Ricambi',amount:120},
  {id:'duplicate',kind:'revenue',date:'2026-09-10',reference:'f/1',category:'Fattura cliente',amount:4000},
  {id:'revenue',kind:'revenue',date:'2026-09-10',reference:'F/2',category:'Fattura cliente',amount:500},
 ]
 const result=calculateNightlyEconomics(data,state,'2026-09-15')
 expect(result).toMatchObject({productiveHours:42,paidHours:52,accruedOperatingCosts:1532.5,realHourlyCost:36.49,realizedNetRevenue:4500,residualRevenue:5500})
})

it('uses the latest monthly payroll total once and keeps owner and contractor hourly costs',()=>{
 const {data,state}=setup()
 data.plannerSettings.monthlyPayrollActuals=[
  {id:'old',monthKey:'2026-09',amount:900,note:'',updatedAt:'2026-10-01T08:00:00Z'},
  {id:'new',monthKey:'2026-09',amount:1200,note:'',updatedAt:'2026-10-02T08:00:00Z'},
  {id:'other',monthKey:'2026-08',amount:9999,note:'',updatedAt:'2026-10-03T08:00:00Z'},
 ]
 data.plannerSettings.operators.push(
  {id:'owner',name:'Titolare',active:true,dailyHours:8,hourlyCost:30,isOwner:true},
  {id:'external',name:'Esterno',active:true,dailyHours:8,hourlyCost:40,costMode:'external-extra'},
 )
 state.dailyWork!.push(
  {date:'2026-09-14',operatorId:'owner',productiveSeconds:3600,paidSeconds:3600},
  {date:'2026-09-14',operatorId:'external',productiveSeconds:3600,paidSeconds:3600},
 )
 const before=JSON.stringify(data)
 expect(calculateNightlyEconomics(data,state,'2026-09-15').accruedOperatingCosts).toBe(2211.67)
 expect(JSON.stringify(data)).toBe(before)
 data.plannerSettings.monthlyPayrollActuals.push({id:'zero',monthKey:'2026-09',amount:0,note:'',updatedAt:'2026-10-04T08:00:00Z'})
 expect(calculateNightlyEconomics(data,state,'2026-09-15').accruedOperatingCosts).toBe(1011.67)
 data.plannerSettings.internalCostSettings!.monthlyCostItems!.pop()
 expect(calculateNightlyEconomics(data,state,'2026-09-15').accruedOperatingCosts).toBe(1011.67)
})

// Regression: the saved custom goal is authoritative even when the legacy field differs.
it('uses the saved custom goal instead of a stale legacy revenue goal',()=>{
 const {data,state}=setup()
 data.plannerSettings.monthlyRevenueGoal=1
 data.plannerSettings.monthlyRevenueGoalMode='custom'
 data.plannerSettings.monthlyRevenueGoalManual=14615.64
 const before=JSON.stringify(data)
 const result=calculateNightlyEconomics(data,state,'2026-09-15')
 expect(result).toMatchObject({monthlyGoal:14615.64,residualRevenue:10615.64,targetHourlyRate:221.16})
 expect(Math.round(result.dailyGoals.reduce((sum,d)=>sum+(d.revenueGoal??0),0)*100)).toBe(1061564)
 expect(JSON.stringify(data)).toBe(before)
 data.plannerSettings.monthlyRevenueGoalMode='automatic'
 expect(calculateNightlyEconomics(data,state,'2026-09-15').monthlyGoal).toBe(1)
 data.plannerSettings.monthlyRevenueGoalMode='custom'
 data.plannerSettings.monthlyRevenueGoalManual=null
 expect(calculateNightlyEconomics(data,state,'2026-09-15').monthlyGoal).toBe(1)
 data.plannerSettings.monthlyRevenueGoalManual=0
 expect(calculateNightlyEconomics(data,state,'2026-09-15').monthlyGoal).toBe(0)
})

it('checks closed days against the daily quota, including artisans and partial shifts',()=>{
 const {data,state}=setup()
 const net=data.plannerSettings
 net.operators[0].dailyHours=6+40/60
 net.operators[0].weeklySchedule=structuredClone(net.weeklyWorkSchedule)
 net.operators.push({id:'b',name:'B',active:true,dailyHours:8,
  artisanHistory:[{from:'2026-09-01',artisan:true}]})
 net.operators.push({id:'c',name:'C',active:true,dailyHours:5})
 net.absences=[{id:'confirmed',operatorId:'c',startDate:'2026-09-14',endDate:'2026-09-14',hoursPerDay:null,reason:'Assenza confermata'}]
 state.attendance={from:'2026-09-14',through:'2026-09-15',hours:[
  {date:'2026-09-14',operatorId:'a',seconds:24000},
  {date:'2026-09-15',operatorId:'b',seconds:60},
 ]}
 state.dailyWork=[]
 const full=calculateNightlyEconomics(data,state,'2026-09-15')
 expect(full.attendance?.shortfalls).toEqual([
  {date:'2026-09-14',operatorId:'b',plannedSeconds:28800,workedSeconds:0},
 ])
 const registered={...state,attendance:{...state.attendance,hours:[
  ...state.attendance.hours,{date:'2026-09-14',operatorId:'b',seconds:28800},
 ]}}
 const corrected=calculateNightlyEconomics(data,registered,'2026-09-15')
 expect(corrected.attendance?.shortfalls).toEqual([])
 expect(full.remainingProductiveHours).toBeLessThan(corrected.remainingProductiveHours)
 expect(full.targetHourlyRate).toBeGreaterThan(corrected.targetHourlyRate!)
 expect(full.monthlyGoal).toBe(corrected.monthlyGoal)
 state.attendance.hours[0].seconds=21600
 const partial=calculateNightlyEconomics(data,state,'2026-09-15')
 expect(partial.attendance?.shortfalls[0]).toEqual({
  date:'2026-09-14',operatorId:'a',plannedSeconds:24000,workedSeconds:21600,
 })
})
