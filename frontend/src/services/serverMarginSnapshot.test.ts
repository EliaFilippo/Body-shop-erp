import { describe, expect, it } from 'vitest'
import { emptyData } from './erp'
import { buildNightlyPlan } from './nightlyPlanning'
import { buildCompletionPlan } from './completionPlanning'
import { calculateNightlyEconomics } from './nightlyEconomics'
import { configuredMonthlyMarginLedger } from './configuredMonthlyMarginLedger'
import { serverMarginSnapshot } from './serverMarginSnapshot'
import type { JobPhase, RepairJob } from '../types'

const state = { serverNow: '2026-12-04T10:00:00Z', entries: [], vehicleWork: [] }
function fixture() {
  const data = structuredClone(emptyData)
  data.plannerSettings.monthlyRevenueGoal = 10000
  data.plannerSettings.monthlyMarginGoal = 9000
  data.plannerSettings.internalCostSettings!.monthlyCostItems = [
    { id: 'rent', category: 'affitto', description: 'Rent', monthlyAmount: 200, active: true },
  ]
  data.plannerSettings.operators = [{ id: 'a', name: 'A', active: true, dailyHours: 8, hourlyCost: 20 }]
  data.plannerSettings.monthlyMarginCarry = {
    startMonth: '2026-11', openingCarry: 20,
    months: [
      { monthKey: '2026-11', desiredProfit: null, budgetConfirmed: true, historicalBaseGoal: 100,
        productionCoverageComplete: false, historicalProductionCoverageComplete: true },
      { monthKey: '2026-12', desiredProfit: 50, budgetConfirmed: true, historicalBaseGoal: null,
        productionCoverageComplete: true, historicalProductionCoverageComplete: false },
    ],
  }
  return data
}
describe('server margin parity (#254)', () => {
  it('uses the same carried target in both planners, without rewriting revenue goals', () => {
    const data = fixture(), before = JSON.stringify(data)
    const expected = configuredMonthlyMarginLedger(data, '2026-12-04', [])!.at(-1)
    const nightly = buildNightlyPlan(data, state, [], '2026-12-04').nightlyPlanning.economics
    const completion = buildCompletionPlan(data, state, 1)
    expect(nightly.margin).toEqual({ ...expected, asOf: state.serverNow })
    expect(completion.margin).toEqual(nightly.margin)
    expect(nightly.margin).toMatchObject({ baseGoal: 250, carryIn: 120, target: 370, marginProduced: 0, remaining: 370 })
    expect(nightly.monthlyGoal).toBe(10000)
    expect(nightly.residualRevenue).toBe(10000)
    expect(JSON.stringify(data)).toBe(before)
  })
  it('counts completed production independently of revenue and not work after the real date', () => {
    const data = fixture()
    const phase: JobPhase = { id: 'body', name: 'Stuccatura', estimatedMinutes: 60, actualMinutes: 60,
      status: 'Completata', notes: '', blockedReason: '', completedAt: '2026-12-02T09:00:00Z', tabletWorkedSeconds: 3600,
      operatorAssignments: [{ id: 'tablet:a', operatorName: 'A', workedMinutes: 60, activityStatus: 'Concluso',
        startedAt: '2026-12-02T08:00:00Z', endedAt: '2026-12-02T09:00:00Z' }] }
    data.jobs = [{ id: 'fixture', status: 'In lavorazione', plate: 'SYNTH', number: 'SYNTH', entryDate: '2026-12-01',
      taxableAmount: 100, lines: [], phases: [phase], materialActualCost: { amount: 0, at: '', note: '' } }] as unknown as RepairJob[]
    expect(serverMarginSnapshot(data, state)).toMatchObject({ marginProduced: 80, remaining: 290, provisional: true })
    phase.completedAt = '2026-12-05T09:00:00Z'
    expect(serverMarginSnapshot(data, state)).toMatchObject({ marginProduced: 0, remaining: 370 })
  })
  it('does not use a planned future month to recognize production', () => {
    const data = fixture()
    const result = calculateNightlyEconomics(data, { ...state, serverNow: '2026-12-31T22:00:00Z' }, '2027-01-04')
    expect(result.monthKey).toBe('2027-01')
    expect(result.margin?.monthKey).toBe('2026-12')
  })
  it('does not substitute zero for an unavailable vehicle-hours feed or opening balance', () => {
    const data = fixture()
    data.plannerSettings.operators[0].name = 'Federica'
    data.plannerSettings.monthlyMarginCarry!.openingCarry = null
    const missing = { serverNow: state.serverNow, entries: [] }
    expect(buildNightlyPlan(data, missing, [], '2026-12-04').nightlyPlanning.economics.margin).toMatchObject({ remaining: null, incomplete: true })
    expect(buildCompletionPlan(data, missing, 1).margin).toMatchObject({ remaining: null, incomplete: true })
  })
})
