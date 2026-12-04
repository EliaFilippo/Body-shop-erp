import type { InternalMonthlyCostItem } from '../types'
import type { MonthlyMarginBudget } from './productionMarginLedger'

/** One month's confirmed overhead budget. Do not copy today's recurring
 * settings to historical months: retain the effective amounts for each period.
 * Use net amounts, and include each cost once, not its payment installments.
 */
export interface MonthlyOverheadInput {
  monthKey: string
  costs: readonly InternalMonthlyCostItem[] | null
  desiredProfit: number | null
  coverageComplete: boolean
  /** Optional independent confirmation of the production sources for this month. */
  productionCoverageComplete?: boolean
}

const cents = (value: number | null) =>
  value !== null && Number.isFinite(value) && value >= 0 &&
  Number.isSafeInteger(Math.round(value * 100)) ? Math.round(value * 100) : null

/** Margin production already subtracts direct parts, materials and labor
 * (including the actual internal payroll adjustment where available).
 * Never add those same costs to the margin target. The input must contain
 * overhead items only; cash flow and invoice totals are not margin costs.
 * The desired result is separate from overhead, not a second total goal.
 */
export function monthlyOverheadBudget(input: MonthlyOverheadInput): MonthlyMarginBudget {
  const productionCoverage = input.productionCoverageComplete === undefined ? {} :
    { productionCoverageComplete: input.productionCoverageComplete }
  const unknown = { monthKey: input.monthKey, baseGoal: null, coverageComplete: false, ...productionCoverage }
  if (!input.coverageComplete || input.costs === null) return unknown
  const profit = cents(input.desiredProfit)
  if (profit === null) return unknown
  let total = profit
  const seen = new Set<string>()
  for (const item of input.costs) {
    if (!item.active) continue
    if (!item.id || seen.has(item.id)) return unknown
    seen.add(item.id)
    if (item.category === 'personale' || item.coveredByOperatorRates === true) continue
    const amount = cents(item.monthlyAmount)
    if (amount === null) return unknown
    total += amount
    if (!Number.isSafeInteger(total)) return unknown
  }
  return { monthKey: input.monthKey, baseGoal: total / 100, coverageComplete: true, ...productionCoverage }
}
