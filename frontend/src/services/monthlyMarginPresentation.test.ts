import { describe, expect, it } from 'vitest'
import type { NightlyEconomicSnapshot } from '../types'
import { emptyData } from './erp'
import { monthlyMarginLedger } from './monthlyMarginLedger'
import { currentMonthlyMarginPresentation } from './monthlyMarginPresentation'

function fixture() {
  const data = structuredClone(emptyData)
  data.plannerSettings.monthlyMarginGoal = 100
  data.plannerSettings.operators = [
    { id: 'external', name: 'External', dailyHours: 8, active: true,
      costMode: 'external-extra', externalHourlyCost: 40 },
  ]
  data.nightlyPlanning = {
    ...data.nightlyPlanning!,
    economics: { monthKey: '2026-12', plannedFor: '2026-12-04', remainingProductiveHours: 100 } as NightlyEconomicSnapshot,
  }
  return data
}

describe('current monthly margin presentation (#254)', () => {
  it('uses the same carried target for monthly, weekly and hourly views without persisting it', () => {
    const data = fixture()
    const before = JSON.stringify(data)
    const row = monthlyMarginLedger([
      { monthKey: '2026-11', baseGoal: 500, marginProduced: 200 },
      { monthKey: '2026-12', baseGoal: 100, marginProduced: 0 },
    ])[1]
    const result = currentMonthlyMarginPresentation(data, row, '2026-12-04')
    expect(result.periods?.[2]).toMatchObject({ goal: 400, gap: 400, done: 0 })
    expect(result.rate).toMatchObject({ monthGoal: 400, remainingMargin: 400, hours: 100, marginHourlyRate: 4 })
    expect(result.weekly).not.toBeNull()
    const weeklyTotal = result.weekly!.weeks.reduce((sum, week) => sum + week.amount, 0) + result.weekly!.unallocated
    expect(weeklyTotal).toBeCloseTo(400, 2)
    expect(JSON.stringify(data)).toBe(before)
  })

  it('keeps already produced margin visible when the opening carry is not verified', () => {
    const row = monthlyMarginLedger([{ monthKey: '2026-12', baseGoal: 100, marginProduced: 30 }], null)[0]
    expect(currentMonthlyMarginPresentation(fixture(), row, '2026-12-04')).toEqual({
      row, periods: null, weekly: null, rate: null,
    })
    expect(row.marginProduced).toBe(30)
  })

  it('rejects a stale ledger rather than computing a tariff with a different actual margin', () => {
    const row = monthlyMarginLedger([{ monthKey: '2026-12', baseGoal: 100, marginProduced: 30 }])[0]
    expect(currentMonthlyMarginPresentation(fixture(), row, '2026-12-04')).toEqual({
      row, periods: null, weekly: null, rate: null,
    })
    expect(() => currentMonthlyMarginPresentation(fixture(), row, '2027-01-01')).toThrow('current month')
  })
})

  it('marks current periods and hourly rate provisional when the previous margin was estimated', () => {
    const row = monthlyMarginLedger([
      { monthKey: '2026-11', baseGoal: 500, marginProduced: 200, provisional: true },
      { monthKey: '2026-12', baseGoal: 100, marginProduced: 0 },
    ])[1]
    const result = currentMonthlyMarginPresentation(fixture(), row, '2026-12-04')
    expect(result.periods?.[2]).toMatchObject({ goal: 400, gap: 400, provisional: true })
    expect(result.rate).toMatchObject({ remainingMargin: 400, partial: true })
    expect(currentMonthlyMarginPresentation(fixture(), row, '2026-12-04', undefined, { day: '2026-11-30' }).periods?.[0].provisional).toBe(false)
  })

  it('rejects a stale confirmed ledger when live production is now provisional at the same amount', () => {
    const data = fixture()
    data.jobs = [{ id: 'open', status: 'In lavorazione', entryDate: '2026-12-01', taxableAmount: 40, lines: [],
      materialActualCost: { amount: 0, at: '', note: '' }, phases: [{ id: 'p', name: 'Stuccatura', estimatedMinutes: 60, actualMinutes: 60,
        status: 'Completata', notes: '', blockedReason: '', completedAt: '2026-12-04T09:00:00Z', tabletWorkedSeconds: 3600,
        operatorAssignments: [{ id: 'tablet:external', operatorName: 'External', workedMinutes: 60, activityStatus: 'Concluso', startedAt: '2026-12-04T08:00:00Z', endedAt: '2026-12-04T09:00:00Z' }] }] }] as unknown as typeof data.jobs
    const row = monthlyMarginLedger([{ monthKey: '2026-12', baseGoal: 100, marginProduced: 0 }])[0]
    expect(currentMonthlyMarginPresentation(data, row, '2026-12-04')).toEqual({ row, periods: null, weekly: null, rate: null })
  })
