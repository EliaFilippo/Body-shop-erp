import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { productionRpc } from '../../services/liveProduction'
import { MonthlyEmployeeHours } from './MonthlyEmployeeHours'
import type { NoticesConnection } from './PhaseNotices'

vi.mock('../../services/liveProduction', () => ({ productionRpc: vi.fn() }))

const connection = {
  companyId: 'company', session: { accessToken: 'token' }, config: { url: 'https://example.test', anonKey: 'key' },
} as NoticesConnection

const operator = {
  operatorId: 'stefania', name: 'Stefania', workedSeconds: 24000, earnedExtraSeconds: 7200,
  extraSeconds: 7200, usedExtraSeconds: 0, vacationSeconds: 3600, sickSeconds: 1800,
}

afterEach(() => vi.resetAllMocks())

it('carica il mese selezionato e mostra la compensazione sul tablet', async () => {
  vi.mocked(productionRpc).mockImplementation(async (_name, body) => ({
    month: String(body.p_month).slice(0, 7), canTransfer: false,
    operators: [{ ...operator, extraSeconds: 5400, usedExtraSeconds: 1800 }],
  }))
  render(<MonthlyEmployeeHours connection={connection} />)
  fireEvent.change(screen.getByLabelText('Mese'), { target: { value: '2026-01' } })
  expect(await screen.findByText(/Modifica fatta dall’ufficio/)).toBeInTheDocument()
  expect(screen.getByText('Totale ore lavorate').parentElement).toHaveTextContent('6 h 40 min')
  expect(screen.getByText('Malattia').parentElement).toHaveTextContent('0 h 30 min')
  expect(screen.queryByRole('button', { name: 'Compensa permesso' })).not.toBeInTheDocument()
  expect(vi.mocked(productionRpc).mock.lastCall?.[1]).toMatchObject({ p_month: '2026-01-01' })
})

it('scala gli extra e aggiorna le ore di permesso nel riepilogo dell’ufficio', async () => {
  let transferred = false
  vi.mocked(productionRpc).mockImplementation(async (name, body) => {
    if (name === 'production_transfer_extra_to_leave') {
      expect(body).toMatchObject({ p_operator_id: 'stefania', p_minutes: 30, p_request_id: expect.any(String) })
      transferred = true
      return true
    }
    return {
      month: String(body.p_month).slice(0, 7), canTransfer: true,
      operators: [{ ...operator, extraSeconds: transferred ? 5400 : 7200, usedExtraSeconds: transferred ? 1800 : 0 }],
    }
  })
  render(<MonthlyEmployeeHours connection={connection} office />)
  fireEvent.change(await screen.findByLabelText('Minuti'), { target: { value: '30' } })
  fireEvent.click(screen.getByRole('button', { name: 'Compensa permesso' }))
  await waitFor(() => expect(screen.getByText('Extra disponibili').parentElement).toHaveTextContent('1 h 30 min'))
  expect(screen.getByText(/Modifica fatta dall’ufficio/)).toBeInTheDocument()
})

it.each([14, 15, 19, 20])('mostra il promemoria sul tablet solo da 15 a 19 minuti (%i)', async minutes => {
  vi.mocked(productionRpc).mockImplementation(async (_name, body) => ({
    month: String(body.p_month).slice(0, 7), canTransfer: false,
    operators: [{ ...operator, todayUncreditedOvertimeSeconds: minutes * 60 }],
  }))
  render(<MonthlyEmployeeHours connection={connection} />)
  await screen.findByText('Totale ore lavorate')
  if (minutes >= 15 && minutes < 20) {
    expect(screen.getByRole('status')).toHaveTextContent(`${20 - minutes} min per raggiungere la soglia`)
    expect(screen.getByRole('status')).toHaveTextContent(`${30 - minutes} min per arrivare a 30 min`)
  } else {
    expect(screen.queryByText(/Oggi hai lavorato/)).not.toBeInTheDocument()
  }
})
