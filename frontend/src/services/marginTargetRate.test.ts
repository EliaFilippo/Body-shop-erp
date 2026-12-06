import { expect, it } from 'vitest'
import type { NightlyEconomicSnapshot } from '../types'
import { emptyData } from './erp'
import { marginTargetRate } from './marginTargetRate'

it('updates the hourly revenue needed immediately when the margin goal changes', () => {
  const data = structuredClone(emptyData)
  data.plannerSettings.monthlyRevenueGoal = 1
  data.plannerSettings.monthlyMarginGoal = 10_000
  data.plannerSettings.internalCostSettings = {
    internalHourlyRate: 0, minimumMarginPercent: 0, useManualHourlyRate: true, manualHourlyRate: 55, budgetMaterialsPercent: 20,
  }
  data.plannerSettings.operators = [
    { id: 'internal', name: 'Interno', hourlyCost: 30, active: true, dailyHours: 8 },
    { id: 'martin', name: 'Martin', active: true, dailyHours: 8, costMode: 'external-extra', externalHourlyCost: 40 },
  ]
  data.nightlyPlanning = {
    ...data.nightlyPlanning!, economics: { monthKey: '2026-11', plannedFor: '2026-11-11', remainingProductiveHours: 400 } as NightlyEconomicSnapshot,
  }
  const progress = { done: 2_000, incomplete: false }
  expect(marginTargetRate(data, '2026-11', '2026-11-11', progress)).toMatchObject({
    remainingMargin: 8000, hours: 400, marginHourlyRate:20, hourlyCost: 35, hourlyRate: 68.75,
  })
  data.plannerSettings.monthlyMarginGoal = 14_000
  expect(marginTargetRate(data, '2026-11', '2026-11-11', progress)).toMatchObject({
    remainingMargin: 12000, marginHourlyRate:30, hourlyRate: 81.25,
  })
})

it('recovers a loss when the monthly margin target is zero', () => {
  const data = structuredClone(emptyData)
  data.plannerSettings.monthlyMarginGoal = 0
  data.plannerSettings.internalCostSettings = {
    internalHourlyRate: 0, minimumMarginPercent: 0, useManualHourlyRate: true, manualHourlyRate: 55, budgetMaterialsPercent: 20,
  }
  data.plannerSettings.operators = [
    { id: 'internal', name: 'Interno', hourlyCost: 30, active: true, dailyHours: 8 },
  ]
  data.nightlyPlanning = {
    ...data.nightlyPlanning!, economics: { monthKey: '2026-11', plannedFor: '2026-11-11', remainingProductiveHours: 100 } as NightlyEconomicSnapshot,
  }
  expect(marginTargetRate(data, '2026-11', '2026-11-11', { done: -500, incomplete: false })).toMatchObject({
    monthGoal: 0, remainingMargin: 500, hours: 100, marginHourlyRate: 5, hourlyRate: 43.75,
  })
  expect(marginTargetRate(data, '2026-11', '2026-11-11', { done: 0, incomplete: false })).toBeNull()
  expect(marginTargetRate(data, '2026-11', '2026-11-11', { done: 100, incomplete: false })).toBeNull()
})

it('marks a tariff derived from estimated production as provisional even when costs are present', () => {
  const data = structuredClone(emptyData)
  data.plannerSettings.monthlyMarginGoal = 1000
  data.plannerSettings.operators = [
    { id: 'internal', name: 'Interno', hourlyCost: 30, active: true, dailyHours: 8 },
  ]
  data.nightlyPlanning = {
    ...data.nightlyPlanning!, economics: { monthKey: '2026-12', plannedFor: '2026-12-05', remainingProductiveHours: 100 } as NightlyEconomicSnapshot,
  }
  expect(marginTargetRate(data, '2026-12', '2026-12-05', { done: 200, incomplete: false, provisional: true })).toMatchObject({
    remainingMargin: 800, marginHourlyRate: 8, partial: true,
  })
  expect(marginTargetRate(data, '2026-12', '2026-12-05', { done: 200, incomplete: false, provisional: false })).toMatchObject({
    remainingMargin: 800, marginHourlyRate: 8, partial: false,
  })
})
