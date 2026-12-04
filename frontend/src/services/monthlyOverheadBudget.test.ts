import { describe, expect, it } from 'vitest'
import type { InternalMonthlyCostItem } from '../types'
import { monthlyOverheadBudget, type MonthlyOverheadInput } from './monthlyOverheadBudget'
import { productionMarginLedger } from './productionMarginLedger'
import { emptyData } from './erp'

const cost = (id: string, category: InternalMonthlyCostItem['category'], monthlyAmount: number,
  extra: Partial<InternalMonthlyCostItem> = {}): InternalMonthlyCostItem =>
  ({ id, category, description: id, monthlyAmount, active: true, ...extra })
const month = (overrides: Partial<MonthlyOverheadInput> = {}): MonthlyOverheadInput =>
  ({ monthKey: '2026-12', costs: [], desiredProfit: 0, coverageComplete: true, ...overrides })

describe('monthly overhead base target (#254)', () => {
  it('counts general expenses and desired profit, not already deducted payroll or labor', () => {
    const input = month({ desiredProfit: 1000, costs: [
      cost('rent', 'affitto', 2200), cost('energy', 'energia', 400),
      cost('payroll', 'personale', 6500),
      cost('labor', 'altri-costi-generali', 500, { coveredByOperatorRates: true }),
      cost('inactive', 'software', 100, { active: false }),
    ] })
    const before = JSON.stringify(input)
    expect(monthlyOverheadBudget(input)).toEqual({ monthKey: '2026-12', baseGoal: 3600, coverageComplete: true })
    expect(JSON.stringify(input)).toBe(before)
  })
  it('distinguishes confirmed zero costs from missing inputs or an unknown profit', () => {
    expect(monthlyOverheadBudget(month()).baseGoal).toBe(0)
    for (const input of [month({ costs: null }), month({ coverageComplete: false }), month({ desiredProfit: null })]) {
      expect(monthlyOverheadBudget(input)).toMatchObject({ baseGoal: null, coverageComplete: false })
    }
  })
  it('rejects duplicate or invalid overhead instead of silently understating the target', () => {
    const rent = cost('rent', 'affitto', 100)
    for (const costs of [[rent, rent], [cost('bad', 'energia', -10)], [cost('bad', 'energia', NaN)]]) {
      expect(monthlyOverheadBudget(month({ costs })).baseGoal).toBeNull()
    }
  })
  it('recomputes a late cost and only carries the previous residual', () => {
    const data = structuredClone(emptyData)
    data.plannerSettings.operators = []
    const november = month({ monthKey: '2026-11', costs: [cost('rent', 'affitto', 100.15)] })
    const december = month({ costs: [cost('rent', 'affitto', 50.12)] })
    const calculate = (input: MonthlyOverheadInput) => productionMarginLedger(data,
      [november, input].map(monthlyOverheadBudget), '2026-12-04', 0)
    expect(calculate(december)[1]).toMatchObject({ carryIn: 100.15, baseGoal: 50.12, remaining: 150.27 })
    expect(calculate({ ...december, costs: [...december.costs!, cost('energy', 'energia', 25.11)] })[1])
      .toMatchObject({ carryIn: 100.15, baseGoal: 75.23, remaining: 175.38 })
  })
})
