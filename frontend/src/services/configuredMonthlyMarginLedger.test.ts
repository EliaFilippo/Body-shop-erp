import { describe, expect, it } from 'vitest'
import { emptyData } from './erp'
import { configuredMonthlyMarginLedger, effectiveMarginTargetRate, snapshotCurrentMarginBudget } from './configuredMonthlyMarginLedger'
import type { MonthlyMarginCarryMonth } from '../types'

const month = (monthKey: string, overrides: Partial<MonthlyMarginCarryMonth> = {}): MonthlyMarginCarryMonth => ({
  monthKey, desiredProfit: 50, budgetConfirmed: true, historicalBaseGoal: 100,
  productionCoverageComplete: true, historicalProductionCoverageComplete: true, ...overrides,
})
function fixture() {
  const data = structuredClone(emptyData)
  data.plannerSettings.monthlyMarginGoal = 9999
  data.plannerSettings.internalCostSettings!.monthlyCostItems = [
    { id: 'rent', category: 'affitto', description: 'Rent', monthlyAmount: 200, active: true },
    { id: 'labor', category: 'personale', description: 'Labor', monthlyAmount: 1000, active: true },
  ]
  data.plannerSettings.monthlyMarginCarry = {
    startMonth: '2026-11', openingCarry: 20,
    months: [month('2026-11'), month('2026-12')],
  }
  return data
}
describe('configured monthly margin ledger (#254)', () => {
  it('uses the verified historic base, dynamic current overhead and explicit opening balance without changing settings', () => {
    const data = fixture()
    const before = JSON.stringify(data)
    const result = configuredMonthlyMarginLedger(data, '2026-12-05')!
    expect(result[0]).toMatchObject({ baseGoal: 100, carryIn: 20, remaining: 120 })
    expect(result[1]).toMatchObject({ baseGoal: 250, carryIn: 120, remaining: 370 })
    expect(JSON.stringify(data)).toBe(before)
    data.plannerSettings.internalCostSettings!.monthlyCostItems![0].monthlyAmount = 300
    expect(configuredMonthlyMarginLedger(data, '2026-12-05')![1]).toMatchObject({ baseGoal: 350, carryIn: 120, remaining: 470 })
  })
  it('never assumes an opening balance or missing first month', () => {
    const data = fixture()
    data.plannerSettings.monthlyMarginCarry!.openingCarry = null
    expect(configuredMonthlyMarginLedger(data, '2026-12-05')!.at(-1)?.remaining).toBeNull()
    data.plannerSettings.monthlyMarginCarry!.openingCarry = 0
    data.plannerSettings.monthlyMarginCarry!.months.shift()
    expect(configuredMonthlyMarginLedger(data, '2026-12-05')!.at(-1)?.carryIn).toBeNull()
  })
  it('does not treat a current-month confirmation as verification of historical production', () => {
    const data = fixture()
    data.plannerSettings.monthlyMarginCarry!.months[0].historicalProductionCoverageComplete = false
    expect(configuredMonthlyMarginLedger(data, '2026-12-05')!.at(-1)?.remaining).toBeNull()
  })
  it('distinguishes missing overhead from recorded production and ignores duplicate records', () => {
    const data = fixture()
    data.plannerSettings.monthlyMarginCarry!.months[1].budgetConfirmed = false
    expect(configuredMonthlyMarginLedger(data, '2026-12-05')!.at(-1)).toMatchObject({ baseGoal: null, marginProduced: 0, remaining: null })
    data.plannerSettings.monthlyMarginCarry!.months.push(month('2026-12'))
    expect(configuredMonthlyMarginLedger(data, '2026-12-05')!.at(-1)).toMatchObject({ baseGoal: null, marginProduced: null, remaining: null })
  })
  it('keeps existing users in legacy mode until configured', () => {
    expect(configuredMonthlyMarginLedger(structuredClone(emptyData), '2026-12-05')).toBeUndefined()
  })
})

describe('configured rate and base snapshot (#254)', () => {
  it('snapshots only the current base and preserves historical settings', () => {
    const data = fixture()
    const previous = data.plannerSettings.monthlyMarginCarry!.months[0]
    const next = snapshotCurrentMarginBudget(data.plannerSettings, '2026-12-05')
    expect(next.monthlyMarginCarry!.months[0]).toEqual(previous)
    expect(next.monthlyMarginCarry!.months[1].historicalBaseGoal).toBe(250)
    expect(data.plannerSettings.monthlyMarginCarry!.months[1].historicalBaseGoal).toBe(100)
    expect(next.monthlyMarginGoal).toBe(9999)
    expect(snapshotCurrentMarginBudget(next, '2026-12-05')).toBe(next)
  })
  it('never falls back to the legacy margin rate for incomplete configured carry', () => {
    const data = fixture()
    data.plannerSettings.monthlyMarginCarry!.openingCarry = null
    expect(effectiveMarginTargetRate(data, '2026-12', '2026-12-05')).toBeNull()
  })
})
