import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { PlannerPage } from './PlannerPage'
import { VehicleMarginsPanel } from './VehicleMarginsPanel'
import { emptyData } from '../../services/erp'
import type { ErpData } from '../../types'

function makeData(): ErpData {
  const data = structuredClone(emptyData)
  data.plannerSettings.operators = [{
    id: 'op-1',
    name: 'Operatore Uno',
    dailyHours: 8,
    active: true,
    skills: ['smontaggio', 'verniciatura'],
  }]
  data.customers = [{
    id: 'c1',
    type: 'Privato',
    name: 'Mario Rossi',
    phone: '000',
    email: '',
    taxId: '',
    address: '',
    createdAt: '2026-08-01T00:00:00.000Z',
  }]
  data.vehicles = [{
    id: 'v1',
    customerId: 'c1',
    plate: 'AB123CD',
    make: 'Fiat',
    model: '500',
    color: '',
    year: '',
    vin: '',
    mileage: '',
    status: 'Confermata',
    coneNumber: null,
    deliveryDate: '2026-08-20',
    priority: 'Normale',
    estimatedHours: 16,
    workedHours: 0,
    plannedEntryDate: '2026-08-14',
    requestedDeliveryDate: '2026-08-14',
    calculatedDeliveryDate: '',
    expectedRevenue: 0,
    expectedMargin: 0,
    partsStatus: 'Disponibili',
    blockReason: '',
    manualPlanningDate: '',
    createdAt: '2026-08-14T07:00:00.000Z',
  }]
  data.jobs = [{
    id: 'j1',
    number: 'COMM-00001',
    estimateId: 'e1',
    customerId: 'c1',
    vehicleId: 'v1',
    plate: 'AB123CD',
    coneNumber: null,
    entryDate: '2026-08-14',
    expectedDeliveryDate: '2026-08-20',
    priority: 'Normale',
    responsible: '',
    status: 'Pianificata',
    companyName: '',
    contactName: '',
    notes: '',
    blocks: [],
    lines: [],
    phases: [{
      id: 'p1',
      name: 'Smontaggio',
      status: 'In lavorazione',
      operatorAssignments: [],
      estimatedMinutes: 120,
      actualMinutes: 60,
      notes: '',
      blockedReason: '',
      requiredSkill: 'smontaggio',
      cycleOrder: 10,
      notRequired: false,
      technicalWaitMinutes: 0,
      technicalWaitBlocksPhaseNames: [],
      timeAdjustments: [],
    }, {
      id: 'p2',
      name: 'Verniciatura',
      status: 'Da fare',
      operatorAssignments: [],
      estimatedMinutes: 240,
      actualMinutes: 0,
      notes: '',
      blockedReason: '',
      requiredSkill: 'verniciatura',
      cycleOrder: 20,
      notRequired: false,
      technicalWaitMinutes: 30,
      technicalWaitBlocksPhaseNames: [],
      timeAdjustments: [],
    }],
    qualityChecklist: [],
    taxableAmount: 0,
    vatAmount: 0,
    total: 0,
    progressPercent: 35,
    createdAt: '2026-08-14T07:00:00.000Z',
    updatedAt: '2026-08-14T07:00:00.000Z',
    history: [],
  }]
  data.operatorPrograms = [{
    date: '2026-08-14',
    operatorId: 'op-1',
    operatorName: 'Operatore Uno',
    generatedAt: '2026-08-14T07:30:00.000Z',
    revision: 1,
    tasks: [{
      id: 'task-1',
      operatorId: 'op-1',
      operatorName: 'Operatore Uno',
      vehicleId: 'v1',
      plate: 'AB123CD',
      jobId: 'j1',
      jobNumber: 'COMM-00001',
      phaseId: 'p1',
      phaseName: 'Smontaggio',
      startAt: '2026-08-14T08:00:00.000Z',
      endAt: '2026-08-14T10:00:00.000Z',
      plannedMinutes: 120,
      priority: 'Normale',
      reason: 'Test',
      panelNames: ['Paraurti anteriore'],
      panelNotes: ['Rettifica supporto'],
      revision: 1,
    }, {
      id: 'task-2',
      operatorId: 'op-1',
      operatorName: 'Operatore Uno',
      vehicleId: 'v1',
      plate: 'AB123CD',
      jobId: 'j1',
      jobNumber: 'COMM-00001',
      phaseId: 'p2',
      phaseName: 'Verniciatura',
      startAt: '2026-08-14T10:30:00.000Z',
      endAt: '2026-08-14T14:30:00.000Z',
      plannedMinutes: 240,
      priority: 'Normale',
      reason: 'Test',
      panelNames: ['Paraurti anteriore'],
      panelNotes: ['Mascheratura completa'],
      revision: 1,
    }],
    summary: {
      plannedMinutes: 360,
      actualMinutes: 0,
      differenceMinutes: -360,
      overtimeMinutes: 0,
      advancedMinutes: 0,
      completedPlannedMinutes: 0,
      efficiencyPercent: 0,
    },
  }]
  return data
}

describe('PlannerPage regressione visibilita commessa pianificata', () => {
  it('mostra nel Planner intelligente una commessa con attivita schedulata nel Programma operatori', () => {
    const data = makeData()
    const openJob = vi.fn()
    const openProgram = vi.fn()
    const recalculatePlanning = vi.fn()
    render(
      <PlannerPage
        data={data}
        customerById={(id) => data.customers.find((item) => item.id === id)}
        onMove={() => undefined}
        onOpenSettings={() => undefined}
        onOpenJob={openJob}
        onOpenOperatorProgram={openProgram}
        onRecalculatePlanning={recalculatePlanning}
        onUpdateVehicleStatus={() => undefined}
        statusOptions={[{ id: 'accettata', label: 'Accettata' }, { id: 'in-lavorazione', label: 'In lavorazione' }, { id: 'pronta', label: 'Pronta' }]}
        statusLabel={(status) => status}
      />,
    )

    // La stessa vettura può comparire anche in più giorni del calendario.
    const plannedVehicles = within(screen.getByRole('heading', { name: 'Vetture pianificate' }).closest('section')!)
    fireEvent.click(plannedVehicles.getByRole('button', { name: 'Dettaglio pianificazione AB123CD' }))

    expect(screen.getByText('Dettaglio pianificazione vettura')).toBeInTheDocument()
    expect(screen.getAllByText('Mario Rossi').length).toBeGreaterThan(0)
    expect(screen.getAllByText('COMM-00001').length).toBeGreaterThan(0)
    expect(screen.getAllByText('TEMPO PREVISTO').length).toBeGreaterThan(0)
    expect(screen.getAllByText('TEMPO TECNICO / ATTESA').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Data non rispettabile').length).toBeGreaterThan(0)
    expect(screen.getByText(/Perché\?/i)).toBeInTheDocument()
    expect(screen.getByText(/Prima data realistica/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Apri commessa' }))
    expect(openJob).toHaveBeenCalledWith('COMM-00001')

    fireEvent.click(plannedVehicles.getByRole('button', { name: 'Dettaglio pianificazione AB123CD' }))
    fireEvent.click(screen.getByRole('button', { name: 'Apri programma operatori' }))
    expect(openProgram).toHaveBeenCalledTimes(1)

    fireEvent.click(plannedVehicles.getByRole('button', { name: 'Dettaglio pianificazione AB123CD' }))
    fireEvent.click(screen.getByRole('button', { name: 'Ricalcola pianificazione' }))
    expect(recalculatePlanning).toHaveBeenCalledTimes(1)

  })
})

it('mostra la tariffa obiettivo con fatturato mensile e capacità produttiva',()=>{
 const data=makeData()
 data.plannerSettings.monthlyRevenueGoal=30000
 data.plannerSettings.internalCostSettings={...data.plannerSettings.internalCostSettings!,usePlannerCapacity:false,productiveCapacity:{productiveOperators:3,hoursPerOperatorPerDay:8,workingDaysPerMonth:20,efficiencyPercent:50}}
 const settings=vi.fn()
 render(<PlannerPage data={data} customerById={()=>undefined} onMove={()=>{}} onOpenSettings={settings} onUpdateVehicleStatus={()=>{}} statusOptions={[]} statusLabel={status=>status}/>)
 const panel=within(screen.getByRole('region',{name:'Tariffa oraria obiettivo mensile'}))
 expect(panel.getByText(/125,00/)).toBeInTheDocument()
 expect(panel.getByText(/30.000,00/)).toBeInTheDocument()
 expect(panel.getByText('240,0 h')).toBeInTheDocument()
 fireEvent.click(panel.getByRole('button',{name:'Modifica obiettivo e ore'}))
 expect(settings).toHaveBeenCalledOnce()
})

it('includes a vehicle delivered from its vehicle record and shows the margin on recorded materials', () => {
  const data = makeData()
  data.plannerSettings.internalCostSettings = {
    internalHourlyRate: 0,
    minimumMarginPercent: 0,
    useManualHourlyRate: true,
    manualHourlyRate: 55,
  }
  data.plannerSettings.operators[0].hourlyCost = 55
  const vehicle = data.vehicles[0]
  vehicle.status = 'Consegnata'
  vehicle.deliveredAt = '2026-11-10T14:49:02Z'
  vehicle.costEntries = [{
    id: 'material', usedAt: '2026-11-10', category: 'trasparente', description: 'Trasparente',
    unit: 'pz', quantity: 1, unitCost: 12, discount: 0, total: 12, vatRate: 22,
    createdAt: vehicle.deliveredAt, updatedAt: vehicle.deliveredAt,
  }]
  const job = data.jobs![0]
  job.taxableAmount = 400
  job.phases = [{ ...job.phases[0], status: 'Completata', tabletWorkedSeconds: 906.185057,
    operatorAssignments: [{ id: 'tablet:op-1', operatorName: 'Operatore Uno', startedAt: '2026-11-10T08:00:00Z',
      endedAt: '2026-11-10T08:15:06Z', workedMinutes: 906.185057 / 60, activityStatus: 'Concluso' }],
  }]
  render(<VehicleMarginsPanel data={data} monthKey="2026-11" />)
  fireEvent.click(screen.getByText('Margini a consuntivo per vettura'))
  const table = within(screen.getByRole('table', { name: 'Margini a consuntivo delle commesse consegnate' }))
  expect(table.getByText('10/11/2026')).toBeVisible()
  expect(table.getByText(/374,16/)).toBeVisible()
  expect(table.getByText('Stima · tariffe storiche da verificare')).toBeVisible()
  expect(table.queryByText(/Materiali da confermare/)).not.toBeInTheDocument()
  expect(screen.getByText(/Margine complessivo su/)).toBeVisible()
  fireEvent.click(table.getByRole('button', { name: 'Guadagno alla consegna AB123CD' }))
  const summary = within(screen.getByRole('heading', { name: 'Guadagno alla consegna · AB123CD' }).closest('.modal')!)
  expect(summary.getByText(/374,16/)).toBeVisible()
  expect(summary.getByText('Margine provvisorio')).toBeVisible()
  expect(summary.getByText('Costo operatori a tariffa attuale (stima)')).toBeVisible()
  expect(summary.queryByText('Margine a consuntivo')).not.toBeInTheDocument()
})

it('shows recorded work and the ready vehicle status after the last production phase', () => {
  const data = makeData()
  const vehicle = data.vehicles[0]
  vehicle.status = 'pronta'
  const job = data.jobs![0]
  job.status = 'In lavorazione'
  const phase = job.phases[0]
  job.phases = [{ ...phase, status: 'Completata', tabletWorkedSeconds: 7200, operatorAssignments: [
    { id: 'tablet:a', operatorName: 'Martin', startedAt: '2026-08-14T08:00:00Z', endedAt: '2026-08-14T09:30:00Z', workedMinutes: 90, activityStatus: 'Concluso' },
    { id: 'tablet:b', operatorName: 'Filippo', startedAt: '2026-08-14T09:00:00Z', endedAt: '2026-08-14T09:30:00Z', workedMinutes: 30, activityStatus: 'Concluso' },
  ] }, { ...job.phases[1], name: 'Consegna', status: 'Da fare' }]
  data.operatorPrograms = []
  render(<PlannerPage data={data} customerById={() => undefined} onMove={() => {}} onOpenSettings={() => {}}
    onUpdateVehicleStatus={() => {}} statusOptions={[]} statusLabel={status => status === 'pronta' ? 'Pronta' : status}/>)
  const planned = within(screen.getByRole('heading', { name: 'Vetture pianificate' }).closest('section')!)
  fireEvent.click(planned.getByRole('button', { name: 'Dettaglio pianificazione AB123CD' }))
  const detail = within(screen.getByRole('heading', { name: 'Dettaglio pianificazione vettura' }).closest('.modal')!)
  expect(detail.getByText('Stato vettura').nextElementSibling).toHaveTextContent('Pronta')
  expect(detail.getByText('Ore lavorate').nextElementSibling).toHaveTextContent('2 h 00 min')
  expect(detail.getByText('Ore residue stimate').nextElementSibling).toHaveTextContent('0,0 h')
  expect(detail.getByText('Avanzamento lavorazioni').nextElementSibling).toHaveTextContent('100%')
  expect(detail.getByText('Martin · 90 min')).toBeInTheDocument()
  expect(detail.getByText('Filippo · 30 min')).toBeInTheDocument()
})


it('shows the margin in the open planner detail after the vehicle and job are delivered', () => {
  const data = makeData()
  const vehicle = data.vehicles[0]
  const job = data.jobs![0]
  data.plannerSettings.operators[0].hourlyCost = 20
  job.taxableAmount = 500
  job.materialActualCost = { amount: 100, at: '', note: '' }
  job.phases = [job.phases[0]]
  job.phases[0].operatorAssignments = [{
    id: 'tablet:op-1', operatorName: 'Operatore Uno', startedAt: '2026-11-11T08:00:00Z',
    endedAt: '2026-11-11T09:00:00Z', workedMinutes: 60, activityStatus: 'Concluso',
  }]
  const page = (snapshot: ErpData) => <PlannerPage data={snapshot} customerById={() => undefined}
    onMove={() => {}} onOpenSettings={() => {}} onUpdateVehicleStatus={() => {}} statusOptions={[]} statusLabel={status => status}/>
  const { rerender } = render(page(data))
  const planned = within(screen.getByRole('heading', { name: 'Vetture pianificate' }).closest('section')!)
  fireEvent.click(planned.getByRole('button', { name: 'Dettaglio pianificazione AB123CD' }))
  const deliveredAt = '2026-11-11T10:00:00Z'
  rerender(page({ ...data,
    vehicles: [{ ...vehicle, status: 'consegnata', deliveredAt }],
    jobs: [{ ...job, status: 'Consegnata', deliveredAt }],
  }))
  const detail = within(screen.getByRole('heading', { name: 'Dettaglio pianificazione vettura' }).closest('.modal')!)
  expect(detail.getByText('COMM-00001', { exact: true })).toBeVisible()
  expect(detail.getByRole('heading', { name: 'Guadagno alla consegna' })).toBeVisible()
  expect(detail.getByText('Margine provvisorio').nextElementSibling).toHaveTextContent('380,00')
  expect(detail.getByText('Costo operatori a tariffa attuale (stima)').nextElementSibling).toHaveTextContent('20,00')

})

it('keeps archived job contributions incomplete when the recorded direct expense is unavailable (#260)', () => {
  const data = makeData()
  data.vehicles = []
  data.plannerSettings.operators[0].hourlyCost = 20
  const job = data.jobs![0]
  job.status = 'Consegnata'
  job.deliveredAt = '2026-11-11T10:00:00Z'
  job.taxableAmount = 500
  job.materialActualCost = { amount: 100, at: '', note: '' }
  job.lines = [{ id: 'outside', description: 'Servizio esterno', category: 'altre',
    quantity: 1, unitPrice: 100, discount: 0, taxableAmount: 100, vatRate: 22,
    vatAmount: 22, total: 122, budgetDirectUnitCost: 60 }]
  job.phases = [{ ...job.phases[0], status: 'Completata', tabletWorkedSeconds: 3600,
    operatorAssignments: [{ id: 'tablet:op-1', operatorName: 'Operatore Uno',
      startedAt: '2026-11-11T08:00:00Z', endedAt: '2026-11-11T09:00:00Z',
      workedMinutes: 60, activityStatus: 'Concluso' }],
  }]
  render(<VehicleMarginsPanel data={data} monthKey="2026-11" />)
  fireEvent.click(screen.getByText('Margini a consuntivo per vettura'))
  const table = within(screen.getByRole('table', { name: 'Margini a consuntivo delle commesse consegnate' }))
  expect(table.getByText('Consuntivo da completare')).toBeVisible()
  expect(table.queryByText(/380,00/)).not.toBeInTheDocument()
  fireEvent.click(table.getByRole('button', { name: 'Guadagno alla consegna AB123CD' }))
  const summary = within(screen.getByRole('heading', { name: 'Guadagno alla consegna · AB123CD' }).closest('.modal')!)
  expect(summary.getByText('Margine provvisorio').nextElementSibling).toHaveTextContent('Da completare')
  expect(summary.getByText('Altri costi diretti').nextElementSibling).toHaveTextContent('Da completare')
})
