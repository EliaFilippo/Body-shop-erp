import type { ErpData, MarginPlanningSnapshot } from '../types'
import { configuredMonthlyMarginLedger } from './configuredMonthlyMarginLedger'
import type { ProductionPlanningState } from './productionPlanningState'

const romeDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' })

/** The server must use the real, merged production snapshot, never the
 * simulation with virtually completed phases, invoice totals, or tomorrow's date.
 * An absent vehicle-work feed remains absent (not a fabricated empty feed).
 * Historical coverage and opening balance are governed by the same ledger as UI. */
export function serverMarginSnapshot(actual: ErpData, state: ProductionPlanningState): MarginPlanningSnapshot | undefined {
  if (!actual.plannerSettings.monthlyMarginCarry) return undefined
  const today = romeDate.format(new Date(state.serverNow))
  const row = configuredMonthlyMarginLedger(actual, today, state.vehicleWork)?.find(item => item.monthKey === today.slice(0, 7))
  return row ? { ...row, asOf: state.serverNow } : undefined
}
