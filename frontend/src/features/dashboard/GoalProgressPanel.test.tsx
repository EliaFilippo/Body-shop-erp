// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GoalProgressPanel } from './GoalProgressPanel'
import { calculateGoalProgress } from '../../services/goalProgress'
import { emptyData } from '../../services/erp'
import { monthlyMarginLedger } from '../../services/monthlyMarginLedger'

vi.mock('../../services/goalProgress', async importOriginal => {
  const original = await importOriginal<typeof import('../../services/goalProgress')>()
  return {
    ...original,
    calculateGoalProgress: vi.fn(() => [{ label: 'Oggi', goal: 694.14, done: 885.68, gap: 0,
      hasMargin: true, provisional: true, incomplete: false },
      { label: 'Settimana', goal: 100, done: 30, gap: 70, hasMargin: true, provisional: false, incomplete: false },
      { label: 'Mese', goal: 100, done: 30, gap: 70, hasMargin: true, provisional: false, incomplete: false }]),
  }
})
vi.mock('../../services/marginTargetRate', () => ({ marginTargetRate: () => null }))

afterEach(cleanup)

it('spiega lo zero storico con obiettivo base e margine provvisorio senza confermare il risultato', () => {
  render(<GoalProgressPanel data={emptyData} />)
  fireEvent.click(screen.getByRole('button', { name: 'Giorno precedente' }))
  expect(screen.getByText(/Obiettivo base del giorno: 694,14/)).toBeTruthy()
  expect(screen.getByText(/Margine provvisorio: 885,68/)).toBeTruthy()
  expect(screen.getByText('Stima sopra o pari all’obiettivo · da confermare')).toBeTruthy()
  expect(screen.queryByText('Obiettivo raggiunto')).toBeNull()
  expect(screen.getByRole('progressbar', { name: 'Avanzamento oggi' }).style.background).toBe('rgb(169, 105, 24)')
})

const currentMonth = () => new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date()).slice(0, 7)

it('mostra il margine prodotto anche con riporto non verificato, senza residuo base o tariffa ingannevoli', () => {
  const row = monthlyMarginLedger([{ monthKey: currentMonth(), baseGoal: 100, marginProduced: 30 }], null)[0]
  render(<GoalProgressPanel data={emptyData} monthlyLedgerRow={row} />)
  expect(screen.getByLabelText('Composizione obiettivo mensile')).toBeTruthy()
  expect(screen.getByText('Margine prodotto nel mese').parentElement?.textContent).toContain('30,00')
  expect(screen.getByText('Residuo mensile complessivo').parentElement?.textContent).toContain('Da verificare')
  expect(screen.getByRole('status').textContent).toContain('riporto non ancora verificabile')
  expect(screen.queryByRole('progressbar')).toBeNull()
  expect(screen.queryByLabelText('Ripartizione del margine residuo fino a fine mese')).toBeNull()
})

it('non riutilizza il residuo del mese precedente durante il cambio mese', () => {
  const row = monthlyMarginLedger([{ monthKey: '2000-01', baseGoal: 100, marginProduced: 30 }])[0]
  render(<GoalProgressPanel data={emptyData} monthlyLedgerRow={row} />)
  expect(screen.getByText('Obiettivo base del mese').parentElement?.textContent).toContain('Da verificare')
  expect(screen.getByText('Residuo mensile complessivo').parentElement?.textContent).toContain('Da verificare')
  expect(screen.queryByRole('progressbar')).toBeNull()
})

it('mostra il residuo verificato senza modificare le impostazioni del gestionale', () => {
  const row = monthlyMarginLedger([{ monthKey: currentMonth(), baseGoal: 100, marginProduced: 30 }])[0]
  const before = JSON.stringify(emptyData)
  render(<GoalProgressPanel data={emptyData} monthlyLedgerRow={row} />)
  expect(screen.getByText('Residuo mensile complessivo').parentElement?.textContent).toContain('70,00')
  expect(screen.getByRole('progressbar', { name: 'Avanzamento mese' })).toBeTruthy()
  expect(screen.queryByRole('status')).toBeNull()
  expect(JSON.stringify(emptyData)).toBe(before)
})

it('shows a monthly loss to recover at zero target without dividing by zero', () => {
  const periods = calculateGoalProgress(emptyData)
  vi.mocked(calculateGoalProgress).mockReturnValueOnce(periods.map(period => period.label === 'Mese'
    ? { ...period, goal: 0, done: -40, gap: 40 } : period))
  render(<GoalProgressPanel data={emptyData} />)
  const card = screen.getByText('Perdita da recuperare').parentElement
  expect(card?.textContent).toContain('40,00')
  expect(screen.queryByRole('progressbar', { name: 'Avanzamento mese' })).toBeNull()
})

it('shows recovery allocated to today and this week even if their rolling targets are negative', () => {
  const periods = calculateGoalProgress(emptyData)
  vi.mocked(calculateGoalProgress).mockReturnValueOnce(periods.map(period => period.label === 'Oggi'
    ? { ...period, goal: -36, done: -40, gap: 4, provisional: false }
    : period.label === 'Settimana' ? { ...period, goal: -20, done: -40, gap: 20 } : period))
  render(<GoalProgressPanel data={emptyData} />)
  const recoveryCards = screen.getAllByText('Perdita da recuperare').map(label => label.parentElement?.textContent)
  expect(recoveryCards).toHaveLength(2)
  expect(recoveryCards[0]).toContain('4,00')
  expect(recoveryCards[1]).toContain('20,00')
  expect(screen.queryByRole('progressbar', { name: 'Avanzamento oggi' })).toBeNull()
  expect(screen.queryByRole('progressbar', { name: 'Avanzamento settimana' })).toBeNull()
})

it('distingue il margine visibile da quello verificato quando manca la copertura della produzione', () => {
  const row = monthlyMarginLedger([{ monthKey: currentMonth(), baseGoal: 100, marginProduced: null, incomplete: true }])[0]
  render(<GoalProgressPanel data={emptyData} monthlyLedgerRow={row} />)
  const production = screen.getByText('Margine prodotto nel mese').parentElement
  expect(production?.textContent).toContain('30,00')
  expect(production?.textContent).toContain('Stima parziale o non verificata')
  expect(screen.getByText('Residuo mensile complessivo').parentElement?.textContent).toContain('Da verificare')
})

it('non considera verificata la produzione di uno snapshot non aggiornato', () => {
  const row = monthlyMarginLedger([{ monthKey: currentMonth(), baseGoal: 100, marginProduced: 20 }])[0]
  render(<GoalProgressPanel data={emptyData} monthlyLedgerRow={row} />)
  expect(screen.getByText('Margine prodotto nel mese').parentElement?.textContent).toContain('Stima parziale o non verificata')
  expect(screen.getByText('Residuo mensile complessivo').parentElement?.textContent).toContain('Da verificare')
})

it('indica il margine disponibile senza avviso quando coincide con i dati completi', () => {
  const row = monthlyMarginLedger([{ monthKey: currentMonth(), baseGoal: 100, marginProduced: 30 }])[0]
  render(<GoalProgressPanel data={emptyData} monthlyLedgerRow={row} />)
  expect(screen.getByText('Margine prodotto nel mese').parentElement?.textContent).toContain('30,00')
  expect(screen.queryByText('Stima parziale o non verificata')).toBeNull()
})


it('segnala il riporto e residuo provvisori senza confonderli con il margine corrente', () => {
  const current = currentMonth()
  const d = new Date(current + '-01T12:00:00Z')
  d.setUTCMonth(d.getUTCMonth() - 1)
  const row = monthlyMarginLedger([
    { monthKey: d.toISOString().slice(0, 7), baseGoal: 100, marginProduced: 120, provisional: true },
    { monthKey: current, baseGoal: 100, marginProduced: 30 },
  ])[1]
  render(<GoalProgressPanel data={emptyData} monthlyLedgerRow={row} />)
  expect(screen.getByText('Riporto provvisorio · da confermare')).toBeTruthy()
  expect(screen.getByText('Residuo provvisorio · da confermare')).toBeTruthy()
  expect(screen.queryByText('Stima parziale o non verificata')).toBeNull()
})
