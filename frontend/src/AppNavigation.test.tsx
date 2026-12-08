import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { emptyData } from './services/erp'
import { loadDatabase, saveDatabase } from './services/database'
import { createEstimate, approveEstimateAndCreateJob } from './services/workflow'
import { recalculateOperatorPrograms } from './services/planner'

vi.mock('./services/database', async () => {
  const actual = await vi.importActual<typeof import('./services/database')>('./services/database')
  return {
    ...actual,
    loadDatabase: vi.fn(),
    saveDatabase: vi.fn(),
  }
})

describe('App navigation impostazioni', () => {
  const clickSettingsToggle = () => {
    fireEvent.click(screen.getByRole('button', { name: /⚙ Impostazioni/ }))
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(loadDatabase).mockResolvedValue(structuredClone(emptyData))
    vi.mocked(saveDatabase).mockResolvedValue(undefined)
  })

  it('espande e collassa la sezione Impostazioni nella sidebar', async () => {
    render(<App />)

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument()
    })

    expect(screen.queryByRole('button', { name: 'Planner e tempi' })).not.toBeInTheDocument()

    clickSettingsToggle()
    expect(screen.getByRole('button', { name: 'Planner e tempi' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Planner e tempi' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Planner e tempi' })).toBeInTheDocument()
  })

  it('mostra la dashboard Impostazioni e apre le pagine corrette dalle card', async () => {
    render(<App />)

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument()
    })

    clickSettingsToggle()
    expect(screen.getByRole('heading', { level: 1, name: 'Impostazioni' })).toBeInTheDocument()

    const settingsMain = screen.getByRole('main')
    const clickSettingsCard = (name: string) => fireEvent.click(within(settingsMain).getByRole('button', { name: new RegExp(name, 'i') }))

    clickSettingsCard('Planner e tempi')
    expect(screen.getByRole('heading', { level: 1, name: 'Planner e tempi' })).toBeInTheDocument()

    clickSettingsToggle()
    clickSettingsCard('Orari di lavoro')
    expect(screen.getByRole('heading', { level: 1, name: 'Orari di lavoro' })).toBeInTheDocument()

    clickSettingsToggle()
    clickSettingsCard('Listino prezzi')
    expect(screen.getByRole('heading', { level: 1, name: 'Listino prezzi' })).toBeInTheDocument()

    clickSettingsToggle()
    clickSettingsCard('Costi e tariffe interne')
    expect(screen.getByRole('heading', { level: 1, name: 'Costi e tariffe interne' })).toBeInTheDocument()

    clickSettingsToggle()
    clickSettingsCard('Obiettivi')
    expect(screen.getByRole('heading', { level: 1, name: 'Obiettivi' })).toBeInTheDocument()
  })

  afterEach(() => vi.useRealTimers())

  it('salva il nuovo inizio turno individuale e rigenera il programma anche con il piano notturno', async () => {
    vi.setSystemTime(new Date('2026-12-01T06:00:00Z'))
    let data = structuredClone(emptyData)
    data.plannerSettings.operators = [{ id: 'f', name: 'Federica', active: true, dailyHours: 8, hourlyCost: 25,
      weeklySchedule: Array.from({ length: 7 }, (_, dayOfWeek) => ({ dayOfWeek, active: dayOfWeek === 2,
        intervals: [{ startTime: '07:30', endTime: '16:30' }] })) }]
    data = createEstimate(data, { customerId: 'c', plate: 'PROVA01', companyName: '', contactName: '',
      date: '2026-12-01', notes: '', selectedPhases: [], lines: [{
        description: 'Lattoneria', category: 'carrozzeria', quantity: 1, unitPrice: 200, discount: 0,
        vatRate: 22, manualPhaseTimes: [{ phase: 'Lattoneria', minutes: 45 }],
      }] })
    data = approveEstimateAndCreateJob(data, data.estimates![0].id)
    const job = data.jobs![0]
    job.vehicleId = 'v'
    job.entryDate = '2026-12-01'
    data.vehicles = [{ id: 'v', customerId: 'c', plate: 'PROVA01', make: '', model: '', color: '', year: '',
      vin: '', mileage: '', status: 'Accettata', coneNumber: 1, estimatedHours: 0.75, workedHours: 0,
      plannedEntryDate: '2026-12-01', requestedDeliveryDate: '', calculatedDeliveryDate: '', expectedRevenue: 200,
      expectedMargin: 100, partsStatus: 'Disponibili', blockReason: '', manualPlanningDate: '', createdAt: '2026-12-01T06:00:00Z' }]
    data = recalculateOperatorPrograms(data, '2026-12-01', 'Piano iniziale', '2026-12-01T07:00:00Z')
    data.nightlyPlanning = { enabled: true, hour: 3, plannedFor: '2026-12-01', generatedAt: '2026-12-01T02:00:00Z' }
    const firstStart = (snapshot: typeof data) => snapshot.operatorPrograms?.find(
      program => program.operatorId === 'f' && program.date === '2026-12-01',
    )?.tasks[0]?.startAt
    expect(firstStart(data)).toBe('2026-12-01T07:30:00.000Z')
    vi.mocked(loadDatabase).mockImplementation(async () => data)
    vi.mocked(saveDatabase).mockImplementation(async next => { data = next })
    render(<App />)
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' })
    clickSettingsToggle()
    fireEvent.click(screen.getByRole('button', { name: 'Planner e tempi' }))
    const start = await screen.findByLabelText('Federica Mar inizio 1')
    fireEvent.change(start, { target: { value: '08:30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salva impostazioni' }))
    await waitFor(() => {
      expect(firstStart(data)).toBe('2026-12-01T08:30:00.000Z')
      expect(data.plannerSettings.operatorProgramEditedAt).toBe('2026-12-01T06:00:00.000Z')
    })
  })

  it('preserva accesso a coni, storico vetture e finanza dal menu operativo (#259)', async () => {
    render(<App />)
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' })
    clickSettingsToggle()
    const menu = within(screen.getByLabelText('Menu principale scorrevole'))
    for (const [button, heading] of [
      [/Gestione coni/, 'Gestione coni'],
      [/Storico veicoli/, 'Storico veicoli'],
      [/^Finance$/, 'Finance'],
      [/Gestione RiBa/, 'Gestione RiBa'],
      [/Preventivi \/ Commesse/, 'Preventivi / Commesse'],
    ] as const) {
      fireEvent.click(menu.getByRole('button', { name: button }))
      expect(screen.getByRole('heading', { level: 1, name: heading })).toBeInTheDocument()
    }
  })

  it('non avvia il timer di conferma salvataggio dopo lo smontaggio della pagina', async () => {
    let finishSave!: () => void
    const pending = new Promise<void>(resolve => { finishSave = resolve })
    vi.mocked(saveDatabase).mockImplementation(() => pending)
    const { unmount } = render(<App />)
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' })
    await waitFor(() => expect(saveDatabase).toHaveBeenCalled())
    unmount()
    const timerSpy = vi.spyOn(window, 'setTimeout')
    try {
      finishSave()
      await pending
      await Promise.resolve()
      expect(timerSpy.mock.calls.some(([, delay]) => delay === 1400)).toBe(false)
    } finally {
      timerSpy.mockRestore()
    }
  })

  it('mantiene Preventivi / Commesse nel menu operativo anche con Impostazioni aperto', async () => {
    render(<App />)

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument()
    })

    clickSettingsToggle()
    expect(screen.getByRole('button', { name: 'Preventivi / Commesse' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Preventivi / Commesse' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Preventivi / Commesse' })).toBeInTheDocument()
  })
})
