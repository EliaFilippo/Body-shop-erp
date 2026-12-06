import { describe, expect, it } from 'vitest'
import type { InternalMonthlyCostItem, JobPhase, RepairJob } from '../types'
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
  it('shows verified margin earned before a budget is entered and recalculates when costs arrive', () => {
    const data = structuredClone(emptyData)
    data.plannerSettings.operators = [{ id: 'external', name: 'External', costMode: 'external-extra',
      externalHourlyCost: 40, dailyHours: 8, active: true }]
    const phase: JobPhase = {
      id: 'body', name: 'Stuccatura', estimatedMinutes: 60, actualMinutes: 60,
      status: 'Completata', notes: '', blockedReason: '', completedAt: '2026-12-02T09:00:00Z',
      tabletWorkedSeconds: 3600,
      operatorAssignments: [{ id: 'tablet:external', operatorName: 'External', workedMinutes: 60,
        activityStatus: 'Concluso', startedAt: '2026-12-02T08:00:00Z', endedAt: '2026-12-02T09:00:00Z' }],
    }
    data.jobs = [{ id: 'fixture', status: 'In lavorazione', entryDate: '2026-12-01',
      taxableAmount: 500, lines: [], phases: [phase], materialActualCost: { amount: 100, at: '', note: '' } } as unknown as RepairJob]
    const input = month({ costs: null, coverageComplete: false, productionCoverageComplete: true })
    const calculate = (budget: MonthlyOverheadInput) =>
      productionMarginLedger(data, [monthlyOverheadBudget(budget)], '2026-12-04', 0)[0]
    expect(calculate(input)).toMatchObject({ baseGoal: null, marginProduced: 360, remaining: null, incomplete: true })
    expect(calculate({ ...input, costs: [cost('rent', 'affitto', 500)], coverageComplete: true }))
      .toMatchObject({ baseGoal: 500, marginProduced: 360, remaining: 140 })
    expect(calculate({ ...input, costs: [], coverageComplete: true, productionCoverageComplete: false }))
      .toMatchObject({ baseGoal: 0, marginProduced: null, remaining: null, incomplete: true })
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
