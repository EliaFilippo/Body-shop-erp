import { describe, expect, it } from 'vitest'
import { buildCalendarEvents, calculateCashFlowSnapshot } from './cashflow'
import { normalizeData } from './database'
import { emptyData } from './erp'
import { monthlyContingencySchedule, updateMonthlyContingencyBudget } from './monthlyContingency'
import { treasuryPlan } from './treasury'

describe('accantonamento mensile', () => {
  const settings = updateMonthlyContingencyBudget(emptyData.financeSettings, {
    general: 200, employees: 300, contractors: 100,
  })

  it('uses the last day of each month and does not repeat a settled quota', () => {
    expect(monthlyContingencySchedule(settings, '2027-12-31', '2028-03-01')).toEqual([
      { date: '2027-12-31', amount: 600 }, { date: '2028-01-31', amount: 600 }, { date: '2028-02-29', amount: 600 },
    ])
    const settled = { ...settings, monthlyContingencySettledMonth: '2027-12' }
    expect(monthlyContingencySchedule(settled, '2027-12-31', '2028-03-01')).toEqual([
      { date: '2028-01-31', amount: 600 }, { date: '2028-02-29', amount: 600 },
    ])
    expect(monthlyContingencySchedule(emptyData.financeSettings, '2027-12-31', '2028-03-01')).toEqual([])
  })

  it('persists the quotas and accounts for them in forecasts without creating payments', () => {
    const data = normalizeData({
      ...structuredClone(emptyData), financeSettings: settings,
      bankAccounts: [{ id: 'bank', name: 'Banca', iban: '', creditLimit: 40000, blockOverLimit: true,
        minimumBalanceAlert: 0, currentBalance: 5400, createdAt: '2027-01-01' }],
    })
    expect(data.financeSettings.monthlyContingency).toEqual({ general: 200, employees: 300, contractors: 100 })
    expect(treasuryPlan(data, '2027-01-15', 20)).toMatchObject({
      needed: 200, minimum: 4800, firstShortageDate: '2027-01-31',
    })
    expect(calculateCashFlowSnapshot(data, '2027-01-15', 0).windows[0]).toMatchObject({ outflow: 600, balance: 4800 })
    expect(buildCalendarEvents(data, '2027-01-15')).toContainEqual(expect.objectContaining({
      type: 'contingency', date: '2027-01-31', amount: 600,
    }))
    expect(data.payables).toEqual([])
    expect(data.financialEvents).toEqual([])
    expect(data.bankAccounts[0].currentBalance).toBe(5400)
  })
})
