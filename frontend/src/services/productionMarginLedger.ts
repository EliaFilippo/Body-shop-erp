import type { ErpData } from '../types'
import { calculateGoalProgress } from './goalProgress'
import { monthlyMarginLedger, type MonthlyMarginInput } from './monthlyMarginLedger'
import type { VehicleWork } from './productionPlanningState'

export interface MonthlyMarginBudget {
  monthKey: string
  /** Base margin target, excluding carry and costs already deducted from production. */
  baseGoal: number | null
  /** Explicit confirmation that the source records for this period are available.
   * In particular, historical operator rates, production and payroll must be reconstructible.
   * Missing history must not be interpreted as zero production. */
  coverageComplete: boolean
  /** Independent confirmation of production records. A missing overhead budget
   * must not hide margin already earned from verified production. */
  productionCoverageComplete?: boolean
}

/** Read-only bridge to the canonical production calculation, never invoice totals.
 * Historical callers must establish coverage before providing a budget; the
 * current operator settings alone do not prove historical rates or capacity.
 * vehicleWorkByMonth is supplied only for months with a complete tablet feed;
 * absent feeds leave the existing historical-hours fallback in effect.
 * The current month stops at today, not the end of the month.
 * No setting or history is changed, and the opening carry is explicit.
 */
export function productionMarginLedger(
  data: ErpData,
  budgets: readonly MonthlyMarginBudget[],
  today: string,
  openingCarry: number | null,
  vehicleWorkByMonth: Readonly<Record<string, readonly VehicleWork[] | undefined>> = {},
) {
  if (!/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(today) ||
      !Number.isFinite(Date.parse(today)) || new Date(today).toISOString().slice(0, 10) !== today) {
    throw new Error('Invalid production ledger date')
  }
  const currentMonth = today.slice(0, 7)
  const inputs: MonthlyMarginInput[] = budgets.map(budget => {
    const { monthKey, baseGoal, coverageComplete, productionCoverageComplete } = budget
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey) || monthKey > currentMonth) {
      throw new Error('Invalid or future production ledger month')
    }
    if (!(productionCoverageComplete ?? coverageComplete)) return { monthKey, baseGoal: coverageComplete ? baseGoal : null, marginProduced: null, incomplete: true }
    const [year, month] = monthKey.split('-').map(Number)
    const end = monthKey === currentMonth ? today :
      monthKey + '-' + String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, '0')
    const work = vehicleWorkByMonth[monthKey]?.filter(row => row.date.startsWith(monthKey) && row.date <= end)
    const progress = calculateGoalProgress(data, end, work)[2]
    return { monthKey, baseGoal: coverageComplete ? baseGoal : null, marginProduced: progress.hasMargin ? progress.done : null, incomplete: progress.incomplete || !coverageComplete, provisional: progress.provisional }
  })
  return monthlyMarginLedger(inputs, openingCarry)
}
