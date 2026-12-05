import { describe, expect, it } from 'vitest'
import type { RepairJob, JobPhase, Invoice } from '../types'
import { emptyData } from './erp'
import { productionMarginLedger } from './productionMarginLedger'

const budgets = [
  { monthKey: '2026-11', baseGoal: 500, coverageComplete: true },
  { monthKey: '2026-12', baseGoal: 100, coverageComplete: true },
]

function fixture() {
  const data = structuredClone(emptyData)
  data.plannerSettings.operators = [{
    id: 'martin', name: 'Martin', costMode: 'external-extra',
    externalHourlyCost: 40, dailyHours: 8, active: true,
  }]
  const phase: JobPhase = {
    id: 'body', name: 'Stuccatura', estimatedMinutes: 60, actualMinutes: 60,
    status: 'Completata', notes: '', blockedReason: '', completedAt: '2026-11-09T09:00:00Z',
    tabletWorkedSeconds: 3600,
    operatorAssignments: [{ id: 'tablet:martin', operatorName: 'Martin', workedMinutes: 60,
      activityStatus: 'Concluso', startedAt: '2026-11-09T08:00:00Z', endedAt: '2026-11-09T09:00:00Z' }],
  }
  const job = { id: 'j1', status: 'In lavorazione', entryDate: '2026-11-01',
    taxableAmount: 500, lines: [], phases: [phase], materialActualCost: { amount: 100, at: '', note: '' } } as unknown as RepairJob
  data.jobs = [job]
  data.invoices = [{ id: 'i1', number: '1', issueDate: '2026-12-01', taxableAmount: 9000, total: 10980 }] as Invoice[]
  return data
}

describe('production margin ledger bridge (#254)', () => {
  it('carries completed production before billing; does not count invoiced revenue again', () => {
    const data = fixture()
    const before = JSON.stringify(data)
    const result = productionMarginLedger(data, budgets, '2026-12-04', 0)
    expect(result[0]).toMatchObject({ marginProduced: 360, remaining: 140 })
    expect(result[1]).toMatchObject({ carryIn: 140, marginProduced: 0, remaining: 240, carryProvisional: true, provisional: true })
    expect(JSON.stringify(data)).toBe(before)
    expect(productionMarginLedger(data, budgets, '2026-12-04', 0)).toEqual(result)
  })

  it('recomputes the carry after historical direct-cost correction', () => {
    const data = fixture()
    data.jobs![0].materialActualCost = { amount: 150, at: '', note: '' }
    expect(productionMarginLedger(data, budgets, '2026-12-04', 0)[1]).toMatchObject({ carryIn: 190, remaining: 290 })
  })

  it('does not silently invent opening balances or coverage', () => {
    const data = fixture()
    const incomplete = [{ ...budgets[0], coverageComplete: false }, budgets[1]]
    expect(productionMarginLedger(data, incomplete, '2026-12-04', 0)[1].remaining).toBeNull()
    expect(productionMarginLedger(data, budgets, '2026-12-04', null)[1].remaining).toBeNull()
  })

  it('does not recognize work after today and rejects future months', () => {
    const data = fixture()
    data.jobs![0].phases[0].completedAt = '2026-12-05T09:00:00Z'
    const result = productionMarginLedger(data, budgets, '2026-12-04', 0)
    expect(result[0].marginProduced).toBe(0)
    expect(result[1].marginProduced).toBe(0)
    expect(() => productionMarginLedger(data, [{ ...budgets[0], monthKey: '2027-01' }], '2026-12-04', 0)).toThrow('future')
  })
})

  it('does not carry a false historical surplus when a stable tablet operator identity is missing', () => {
    const data = fixture()
    data.jobs![0].phases[0].operatorAssignments![0].id = 'tablet:removed-martin'
    const result = productionMarginLedger(data, budgets, '2026-12-04', 0)
    expect(result[0]).toMatchObject({ marginProduced: null, incomplete: true, remaining: null })
    expect(result[1]).toMatchObject({ carryIn: null, remaining: null, incomplete: true })
  })
