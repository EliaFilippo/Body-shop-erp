import type { FinanceSettings, MonthlyContingencyBudget } from '../types'

const round = (amount: number) => Math.round(amount * 100) / 100
const validAmount = (amount: number | undefined) =>
  typeof amount === 'number' && Number.isFinite(amount) && amount >= 0 && amount <= Number.MAX_SAFE_INTEGER / 100

export function monthlyContingencyBudget(settings: FinanceSettings): MonthlyContingencyBudget {
  const clean = (amount: number | undefined) => validAmount(amount) ? round(amount ?? 0) : 0
  return {
    general: clean(settings.monthlyContingency?.general),
    employees: clean(settings.monthlyContingency?.employees),
    contractors: clean(settings.monthlyContingency?.contractors),
  }
}

export function updateMonthlyContingencyBudget(
  settings: FinanceSettings, budget: MonthlyContingencyBudget,
): FinanceSettings {
  if (!Object.values(budget).every(validAmount)) {
    throw new Error('Inserisci importi mensili validi e non negativi.')
  }
  const next = { ...settings, monthlyContingency: budget }
  return { ...next, monthlyContingency: monthlyContingencyBudget(next) }
}

export function monthlyContingencyTotal(budget: MonthlyContingencyBudget) {
  return round(budget.general + budget.employees + budget.contractors)
}

export function monthlyContingencySchedule(settings: FinanceSettings, from: string, to: string) {
  const amount = monthlyContingencyTotal(monthlyContingencyBudget(settings))
  const schedule: { date: string; amount: number }[] = []
  if (!amount || from > to) return schedule

  const endOfMonth = new Date(from + 'T12:00:00Z')
  endOfMonth.setUTCMonth(endOfMonth.getUTCMonth() + 1, 0)
  while (Number.isFinite(endOfMonth.getTime())) {
    const date = endOfMonth.toISOString().slice(0, 10)
    if (date > to) break
    if (date.slice(0, 7) !== settings.monthlyContingencySettledMonth) schedule.push({ date, amount })
    endOfMonth.setUTCMonth(endOfMonth.getUTCMonth() + 2, 0)
  }
  return schedule
}
