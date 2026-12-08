import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { PlannerSettingsPage } from './PlannerSettingsPage'
import { emptyData } from '../../services/erp'

describe('PlannerSettingsPage separazione impostazioni', () => {
  it('non mostra storico listino o sezioni prezzi dentro Planner e tempi', () => {
    render(
      <PlannerSettingsPage
        settings={structuredClone(emptyData.plannerSettings)}
        onSave={vi.fn(async () => undefined)}
      />,
    )

    expect(screen.queryByText('STORICO LISTINO')).not.toBeInTheDocument()
    expect(screen.queryByText('LISTINO PREZZI LAVORAZIONI')).not.toBeInTheDocument()
    expect(screen.getByText('STORICO REGOLE')).toBeInTheDocument()
  })
})

it('mostra le ore salvate in ore e minuti e salva 6 ore e 40 minuti', async () => {
  const settings = structuredClone(emptyData.plannerSettings)
  settings.operators = [{ id: 'stefania', name: 'Stefania', active: true, dailyHours: 6.6 }]
  const onSave = vi.fn(async () => undefined)
  render(<PlannerSettingsPage settings={settings} onSave={onSave} />)

  expect(screen.getByRole('spinbutton', { name: 'Ore' })).toHaveValue(6)
  const minutes = screen.getByRole('spinbutton', { name: 'Minuti' })
  expect(minutes).toHaveValue(36)
  fireEvent.change(minutes, { target: { value: '40' } })
  expect(minutes).toHaveValue(40)
  fireEvent.click(screen.getByRole('button', { name: 'Salva impostazioni' }))
  await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
    operators: [expect.objectContaining({ dailyHours: 400 / 60 })],
  })))
})
