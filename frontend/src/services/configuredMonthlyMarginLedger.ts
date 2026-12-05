import type { ErpData, MonthlyMarginCarrySettings } from '../types'
import { monthlyOverheadBudget } from './monthlyOverheadBudget'
import { productionMarginLedger, type MonthlyMarginBudget } from './productionMarginLedger'
import type { VehicleWork } from './productionPlanningState'

const validMonth = (month: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(month)
const validAmount = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && Number.isSafeInteger(Math.round(value * 100))

/** Rebuild the live base from overhead and desired profit; never read the
 * historical invoice margin or write a rolled-up target to planner settings.
 * Unknown/duplicate months and unverified historical coverage stop the carry.
 * No configuration means legacy mode, not a confirmed zero opening balance. */
export function configuredMonthlyMarginLedger(
  data: ErpData, today: string, vehicleWork?: readonly VehicleWork[],
) {
  const config = data.plannerSettings.monthlyMarginCarry
  if (!config) return undefined
  const current = today.slice(0, 7)
  const unknown = (): MonthlyMarginBudget => ({ monthKey: current, baseGoal: null, coverageComplete: false, productionCoverageComplete: false })
  if (!validMonth(config.startMonth) || config.startMonth > current || !Array.isArray(config.months)) {
    return productionMarginLedger(data, [unknown()], today, null)
  }
  const records = new Map<string, MonthlyMarginCarrySettings['months'][number]>()
  const duplicates = new Set<string>()
  for (const record of config.months) {
    if (!validMonth(record.monthKey) || record.monthKey < config.startMonth || record.monthKey > current) continue
    if (records.has(record.monthKey)) duplicates.add(record.monthKey)
    records.set(record.monthKey, record)
  }
  // Missing first or intermediate month must break the chain, even if the
  // only populated record is the current one.
  const months = [...new Set([config.startMonth, current, ...records.keys()])].sort()
  const budgets = months.map((monthKey): MonthlyMarginBudget => {
    const record = duplicates.has(monthKey) ? undefined : records.get(monthKey)
    if (monthKey === current) return monthlyOverheadBudget({
      monthKey,
      costs: data.plannerSettings.internalCostSettings?.monthlyCostItems ?? null,
      desiredProfit: record && validAmount(record.desiredProfit) ? record.desiredProfit : null,
      coverageComplete: record?.budgetConfirmed === true,
      productionCoverageComplete: record?.productionCoverageComplete === true,
    })
    return {
      monthKey,
      baseGoal: record?.budgetConfirmed === true && validAmount(record.historicalBaseGoal) ? record.historicalBaseGoal : null,
      coverageComplete: record?.budgetConfirmed === true && validAmount(record.historicalBaseGoal),
      productionCoverageComplete: record?.historicalProductionCoverageComplete === true,
    }
  })
  // Only the current live feed can be passed as a complete month feed; past
  // months use the historical hours fallback and explicit source coverage.
  return productionMarginLedger(data, budgets, today,
    validAmount(config.openingCarry) ? config.openingCarry : null,
    { [current]: vehicleWork })
}
