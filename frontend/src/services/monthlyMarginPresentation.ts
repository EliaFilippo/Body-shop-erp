import type { ErpData } from '../types'
import { calculateGoalProgress, goalWeekStart, remainingWeeklyMarginGoals } from './goalProgress'
import { marginTargetRate } from './marginTargetRate'
import type { monthlyMarginLedger } from './monthlyMarginLedger'
import type { VehicleWork } from './productionPlanningState'

type LedgerRow = ReturnType<typeof monthlyMarginLedger>[number]
type PeriodSelection = Parameters<typeof calculateGoalProgress>[3]

/**
 * Shared read-only adapter for the current dashboard and planner displays.
 * The ledger is the source of the effective target; never write the carried
 * amount into the stored base goal or monthly history. If the budget, carry
 * or production coverage is incomplete, preserve the known ledger values
 * but do not publish a misleading residual, hourly rate or weekly allocation.
 * The caller must pass the same production snapshot used to build the ledger.
 */
export function currentMonthlyMarginPresentation(
  data: ErpData,
  row: LedgerRow,
  today: string,
  vehicleWork?: readonly VehicleWork[],
  selection?: PeriodSelection,
) {
  if (row.monthKey !== today.slice(0, 7)) throw new Error('Ledger row is not the current month')
  const unavailable = { row, periods: null, weekly: null, rate: null }
  if (row.incomplete || row.target === null || row.remaining === null || row.marginProduced === null) return unavailable
  const projectedData: ErpData = {
    ...data,
    plannerSettings: { ...data.plannerSettings, monthlyMarginGoal: row.target },
  }
  const rawPeriods = calculateGoalProgress(projectedData, today, vehicleWork, selection)
  const periods = rawPeriods.map(period => {
    // Historical comparisons retain their own production quality. Current
    // targets inherit uncertainty from the carried balance as well.
    const currentPeriod = period.label === 'Mese' ||
      (period.label === 'Oggi' && (!selection?.day || selection.day === today)) ||
      (period.label === 'Settimana' && (!selection?.week || goalWeekStart(selection.week) === goalWeekStart(today)))
    return currentPeriod && row.provisional ? { ...period, provisional: true } : period
  })
  const monthly = periods[2]
  // Do not mix a stale ledger with a newer production feed (e.g. after a
  // completed phase or a cost correction). Rebuild the ledger first.
  if (monthly.incomplete || !monthly.hasMargin ||
      (monthly.provisional && !row.provisional) ||
      Math.round(monthly.done * 100) !== Math.round(row.marginProduced * 100) ||
      Math.round(monthly.gap * 100) !== Math.round(row.remaining * 100)) return unavailable
  return {
    row,
    periods,
    weekly: remainingWeeklyMarginGoals(projectedData, today, row.remaining),
    rate: marginTargetRate(projectedData, row.monthKey, today, monthly, vehicleWork),
  }
}
