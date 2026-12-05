import { describe, expect, it } from 'vitest'
import { emptyData } from './erp'
import { configuredMonthlyMarginLedger } from './configuredMonthlyMarginLedger'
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
