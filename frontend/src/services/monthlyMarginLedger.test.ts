import { describe, expect, it } from 'vitest'
import { monthlyMarginLedger, type MonthlyMarginInput } from './monthlyMarginLedger'

const month = (monthKey: string, baseGoal: number | null, marginProduced: number | null, incomplete = false): MonthlyMarginInput =>
  ({ monthKey, baseGoal, marginProduced, incomplete })

describe('monthly margin carry (#254)', () => {
  it('carries only the previous residual across a year boundary', () => {
    const rows = monthlyMarginLedger([month('2026-12', 12000, 10000), month('2027-01', 9000, 1000)])
    expect(rows[1]).toMatchObject({ carryIn: 2000, baseGoal: 9000, target: 11000, marginProduced: 1000, remaining: 10000 })
  })

  it('does not carry a surplus as a negative target', () => {
    const rows = monthlyMarginLedger([month('2026-11', 100, 150), month('2026-12', 200, 30)])
    expect(rows[1]).toMatchObject({ carryIn: 0, target: 200, remaining: 170 })
  })

  it('credits production from day one, even with no expenses entered yet', () => {
    const initial = [month('2026-11', 100, 40), month('2026-12', 0, 25)]
    expect(monthlyMarginLedger(initial)[1].remaining).toBe(35)
    const updated = [initial[0], month('2026-12', 200, 25)]
    expect(monthlyMarginLedger(updated)[1].remaining).toBe(235)
  })

  it('recomputes multiple months deterministically after a historical correction', () => {
    const input = [month('2026-10', 100, 50), month('2026-11', 100, 30), month('2026-12', 100, 10)]
    const before = monthlyMarginLedger(input)
    expect(before.map(row => row.remaining)).toEqual([50, 120, 210])
    expect(monthlyMarginLedger(input)).toEqual(before)
    expect(monthlyMarginLedger([month('2026-10', 100, 80), ...input.slice(1)]).map(row => row.remaining)).toEqual([20, 90, 180])
    expect(input[0].marginProduced).toBe(50)
  })

  it('increases remaining margin when production is negative and rounds to cents', () => {
    const rows = monthlyMarginLedger([month('2026-12', 10.11, -2.35)], 0.21)
    expect(rows[0]).toMatchObject({ target: 10.32, remaining: 12.67 })
  })

  it('does not silently treat incomplete costs, unknown opening balance, or missing months as zero', () => {
    expect(monthlyMarginLedger([month('2026-11', 100, 40, true), month('2026-12', 100, 20)])[1]).toMatchObject({ carryIn: null, target: null, remaining: null, incomplete: true })
    expect(monthlyMarginLedger([month('2026-12', 100, 20)], null)[0].remaining).toBeNull()
    expect(monthlyMarginLedger([month('2026-10', 100, 40), month('2026-12', 100, 20)])[1].remaining).toBeNull()
    expect(monthlyMarginLedger([month('2026-12', null, 20)])[0].remaining).toBeNull()
  })

  it('rejects duplicate periods rather than adding them twice', () => {
    expect(() => monthlyMarginLedger([month('2026-12', 100, 20), month('2026-12', 100, 20)])).toThrow('Duplicate')
  })
})

  it('propagates uncertainty even when an estimated surplus yields zero carry', () => {
    const first = { ...month('2026-10', 100, 120), provisional: true }
    const later = [month('2026-11', 100, 20), month('2026-12', 100, 30)]
    const rows = monthlyMarginLedger([first, ...later])
    expect(rows[1]).toMatchObject({ carryIn: 0, carryProvisional: true, provisional: true, remaining: 80 })
    expect(rows[2]).toMatchObject({ carryIn: 80, carryProvisional: true, provisional: true, remaining: 150 })
    expect(monthlyMarginLedger([{ ...first, provisional: false }, ...later])[2]).toMatchObject({ carryProvisional: false, provisional: false })
  })
