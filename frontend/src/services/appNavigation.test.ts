import { describe, expect, it } from 'vitest'
import { appViewTitle, nav, settingsCards, settingsNav } from './appNavigation'

describe('office navigation contract (#259)', () => {
  it('preserves every existing operational destination in order', () => {
    expect(nav.map(item => item.id)).toEqual([
      'dashboard', 'today-shop', 'customers', 'vehicles', 'cones', 'planner',
      'work-hours', 'price-list', 'operator-program', 'acceptance', 'pending-cases',
      'confirmed-cases', 'estimates-jobs', 'finance', 'riba-management',
    ])
    expect(appViewTitle('cones')).toBe('Gestione coni')
    expect(appViewTitle('estimates-jobs')).toBe('Preventivi / Commesse')
    expect(appViewTitle('riba-management')).toBe('Gestione RiBa')
    expect(appViewTitle('vehicles')).toBe('Storico veicoli')
  })

  it('uses the same settings destinations and labels for cards, sidebar and page titles', () => {
    expect(settingsNav.map(item => item.id)).toEqual([
      'planner-settings', 'vehicle-statuses', 'work-hours', 'price-list',
      'internal-costs', 'monthly-goals', 'users', 'database-diagnostics',
    ])
    expect(settingsNav).toEqual(settingsCards.map(card => ({ id: card.id, label: card.title })))
    for (const item of settingsNav) expect(appViewTitle(item.id)).toBe(item.label)
    expect(appViewTitle('settings')).toBe('Impostazioni')
    for (const item of nav) expect(appViewTitle(item.id)).toBe(item.label)
  })
})
