/**
 * Derive a monthly margin ledger from base targets and actual production,
 * never from a previously rolled-up target. Values are in euros.
 * A missing/incomplete month makes subsequent carry unknown, not zero.
 * The caller supplies contiguous months, including the current month.
 */
export interface MonthlyMarginInput {
  monthKey: string
  baseGoal: number | null
  marginProduced: number | null
  incomplete?: boolean
  /** Known estimate, not a confirmed final margin. */
  provisional?: boolean
}

const cents = (value: number | null) =>
  value !== null && Number.isFinite(value) ? Math.round(value * 100) : null

function nextMonth(key: string) {
  const [year, month] = key.split('-').map(Number)
  return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`
}

export function monthlyMarginLedger(months: readonly MonthlyMarginInput[], openingCarry: number | null = 0) {
  let carry = cents(openingCarry)
  if (carry !== null) carry = Math.max(0, carry)
  let carryProvisional = false
  let previous: string | undefined
  return [...months].sort((a, b) => a.monthKey.localeCompare(b.monthKey)).map(month => {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month.monthKey)) throw new Error('Invalid margin ledger month')
    if (previous === month.monthKey) throw new Error('Duplicate margin ledger month')
    if (previous && nextMonth(previous) !== month.monthKey) {
      carry = null
      carryProvisional = false
    }
    previous = month.monthKey
    const base = cents(month.baseGoal)
    const actual = cents(month.marginProduced)
    const target = base === null || carry === null ? null : Math.max(0, base) + carry
    const remaining = target === null || actual === null || month.incomplete ? null : Math.max(0, target - actual)
    const result = {
      monthKey: month.monthKey,
      baseGoal: base === null ? null : Math.max(0, base) / 100,
      carryIn: carry === null ? null : carry / 100,
      target: target === null ? null : target / 100,
      marginProduced: actual === null ? null : actual / 100,
      remaining: remaining === null ? null : remaining / 100,
      incomplete: remaining === null,
      carryProvisional: carry !== null && carryProvisional,
      provisional: carryProvisional || month.provisional === true,
    }
    carryProvisional = remaining !== null && result.provisional
    carry = remaining
    return result
  })
}
