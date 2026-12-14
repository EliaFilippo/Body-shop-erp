import { createVehicleRiba,ribaVehicleOptions } from './vehicleRiba'
import { receivableFlows,ribaDueAlerts } from './receivableFlows'
import { describe, expect, it } from 'vitest'
import type { ErpData, Vehicle } from '../types'
import {
  calculateDueDate,
  createInvoice,
  createRibaBatch,
  invoiceResidual,
  payableDueAlerts,
  markRibaInsolvent,
  registerRibaAdvance,
  settleRibaBatch,
} from './finance'
import { emptyData } from './erp'
import { createDirectJob } from './workflow'
import { ribaOverview } from './ribaManagement'

const vehicle = (id: string, customerId: string): Vehicle => ({
  id,
  customerId,
  plate: `AA${id}BB`,
  make: 'Alfa Romeo',
  model: 'Giulia',
  color: 'Nero',
  year: '2024',
  vin: `VIN${id}`,
  mileage: '10000',
  status: 'Consegnata',
  coneNumber: null,
  estimatedHours: 10,
  workedHours: 8,
  plannedEntryDate: '2026-03-01',
  requestedDeliveryDate: '2026-03-10',
  calculatedDeliveryDate: '2026-03-10',
  expectedRevenue: 1000,
  expectedMargin: 300,
  partsStatus: 'Disponibili',
  blockReason: '',
  manualPlanningDate: '2026-03-01',
  billingStatus: 'Da fatturare',
  createdAt: '2026-03-01T00:00:00.000Z',
})

const makeData = (): ErpData => ({
  ...structuredClone(emptyData),
  customers: [{
    id: 'c1',
    type: 'Privato',
    name: 'Cliente',
    phone: '',
    email: '',
    taxId: '',
    address: '',
    usualPaymentMethod: 'R.I.B.A.',
    paymentDays: 30,
    createdAt: '2026-03-01T00:00:00.000Z',
  }],
  vehicles: [vehicle('1', 'c1')],
  bankAccounts: [{
    id: 'b1',
    name: 'Banca Test',
    iban: 'IT00X',
    creditLimit: 5000,
    blockOverLimit: true,
    minimumBalanceAlert: 0,
    currentBalance: 1000,
    createdAt: '2026-03-01T00:00:00.000Z',
  }],
})

describe('finance core rules', () => {
  it('calcola scadenze a 30/60/90 giorni', () => {
    expect(calculateDueDate('2026-03-01', 30)).toBe('2026-03-31')
    expect(calculateDueDate('2026-03-01', 60)).toBe('2026-04-30')
    expect(calculateDueDate('2026-03-01', 90)).toBe('2026-05-30')
  })

  it('crea fattura e mantiene residuo corretto prima e dopo RIBA', () => {
    const data = createInvoice(makeData(), {
      customerId: 'c1',
      vehicleIds: ['1'],
      number: 'FAT-001',
      issueDate: '2026-03-01',
    })
    const invoice = data.invoices[0]
    expect(invoiceResidual(invoice)).toBe(invoice.total)

    const withRiba = createRibaBatch(data, {
      number: 'RIBA-001',
      bankAccountId: 'b1',
      presentationDate: '2026-03-02',
      dueDate: invoice.dueDate,
      allocations: [{ invoiceId: invoice.id, amount: invoice.total }],
    })

    expect(withRiba.invoices[0].status).toBe('Inserita in R.I.B.A.')
    expect(invoiceResidual(withRiba.invoices[0])).toBe(0)
  })

  it('distingue lo stesso numero di distinta su conti diversi e applica il residuo della fattura a entrambi', () => {
    const source = makeData()
    source.bankAccounts.push({ ...source.bankAccounts[0], id: 'b2', name: 'Secondo conto' })
    const data = createInvoice(source, {
      customerId: 'c1', vehicleIds: ['1'], number: 'RIBA-001', issueDate: '2026-03-01',
    })
    const invoice = data.invoices[0]
    const input = {
      number: 'RIBA-001', bankAccountId: 'b1', presentationDate: '2026-03-02', dueDate: invoice.dueDate,
      allocations: [{ invoiceId: invoice.id, amount: 10 }],
    }
    const first = createRibaBatch(data, input)
    const second = createRibaBatch(first, { ...input, number: ' riba-001 ', bankAccountId: 'b2' })
    expect(second.ribaBatches.map(batch => batch.bankAccountId)).toEqual(['b2', 'b1'])
    expect(second.invoices[0].ribaAllocatedAmount).toBe(20)
    const appended = createRibaBatch(second, input)
    expect(appended.ribaBatches).toHaveLength(2)
    expect(appended.ribaBatches.find(batch => batch.bankAccountId === 'b1')?.allocations[0].amount).toBe(20)
    expect(() => createRibaBatch(appended, { ...input, dueDate: '2026-12-01' })).toThrow(/stesse date/)
    expect(() => createRibaBatch(appended, {
      ...input, bankAccountId: 'b2', allocations: [{ invoiceId: invoice.id, amount: invoice.total }],
    })).toThrow(/residuo disponibile/)
  })

  it('registra anticipo e poi incasso definitivo della distinta RIBA', () => {
    const data = createInvoice(makeData(), {
      customerId: 'c1',
      vehicleIds: ['1'],
      number: 'FAT-002',
      issueDate: '2026-03-01',
    })
    const withRiba = createRibaBatch(data, {
      number: 'RIBA-002',
      bankAccountId: 'b1',
      presentationDate: '2026-03-02',
      dueDate: data.invoices[0]?.dueDate ?? '2026-03-31',
      allocations: [{ invoiceId: data.invoices[0].id, amount: data.invoices[0].total }],
    })
    const batch = withRiba.ribaBatches[0]

    const advanced = registerRibaAdvance(withRiba, batch.id, batch.total, '2026-03-03', 20, 10)
    expect(advanced.ribaBatches[0].status).toBe('Anticipata')
    expect(advanced.invoices[0].status).toBe('Anticipata')

    const settled = settleRibaBatch(advanced, batch.id, '2026-03-31')
    expect(settled.ribaBatches[0].status).toBe('Chiusa')
    expect(settled.invoices[0].status).toBe('Incassata')
    expect(settled.invoices[0].collectedAmount).toBe(settled.invoices[0].total)
  })

  it('aggiunge un nuovo importo a maturazione a una distinta anticipata senza cambiare il saldo', () => {
    const source = makeData()
    source.customers.push({ ...source.customers[0], id: 'c2', name: 'Altro cliente' })
    source.vehicles.push(vehicle('2', 'c2'))
    const secondBilled = createInvoice(source, { customerId: 'c2', vehicleIds: ['2'], number: 'FAT-822', issueDate: '2026-03-01' })
    const data = createInvoice(secondBilled, { customerId: 'c1', vehicleIds: ['1'], number: 'FAT-821', issueDate: '2026-03-01' })
    const invoice = data.invoices[0]
    const input = {
      number: '821', bankAccountId: 'b1', presentationDate: '2026-03-02', dueDate: invoice.dueDate,
      allocations: [{ invoiceId: invoice.id, amount: 10 }],
    }
    const opened = createRibaBatch(data, input)
    const advanced = registerRibaAdvance(opened, opened.ribaBatches[0].id, 10, '2026-03-03')
    const secondInvoice = data.invoices.find(row => row.customerId === 'c2')!
    const updated = createRibaBatch(advanced, { ...input, allocations: [{ invoiceId: secondInvoice.id, amount: 10 }] })
    expect(updated.ribaBatches).toHaveLength(1)
    expect(updated.ribaBatches[0]).toMatchObject({ number: '821', total: 20, advancedAmount: 10, status: 'Anticipata' })
    expect(updated.bankAccounts).toEqual(advanced.bankAccounts)
    expect(updated.invoices[0].status).toBe('Anticipata')
    expect(ribaOverview(updated).customers.find(row => row.customerId === 'c2')).toMatchObject({ advanced: 0, maturity: 1000 })
    const closed = settleRibaBatch(updated, updated.ribaBatches[0].id, '2026-03-31')
    expect(closed.bankAccounts[0].currentBalance).toBe(updated.bankAccounts[0].currentBalance + 10)
    expect(() => createRibaBatch(closed, input)).toThrow('già chiusa')
  })

  it('riapre il credito in caso di insoluto', () => {
    const data = createInvoice(makeData(), {
      customerId: 'c1',
      vehicleIds: ['1'],
      number: 'FAT-003',
      issueDate: '2026-03-01',
    })
    const withRiba = createRibaBatch(data, {
      number: 'RIBA-003',
      bankAccountId: 'b1',
      presentationDate: '2026-03-02',
      dueDate: data.invoices[0]?.dueDate ?? '2026-03-31',
      allocations: [{ invoiceId: data.invoices[0].id, amount: 600 }],
    })
    const insolvent = markRibaInsolvent(withRiba, withRiba.ribaBatches[0].id, '2026-04-01')

    expect(insolvent.ribaBatches[0].status).toBe('Insoluta')
    expect(insolvent.invoices[0].status).toBe('Insoluta')
    expect(insolvent.invoices[0].ribaAllocatedAmount).toBe(0)
  })
})

describe('RIBA per vetture e liquidità senza duplicazioni',()=>{
 const source=()=>{
  const base=makeData();base.vehicles.push(vehicle('2','c1'))
  return createInvoice(base,{customerId:'c1',vehicleIds:['1','2'],number:'FAT-VEHICLES',issueDate:'2026-03-01'})
 }
 const input=(data:ErpData)=>({number:'RIBA-CARS',bankAccountId:'b1',presentationDate:'2026-03-02',dueDate:'2026-03-31',collectionDate:'2026-04-02',selections:ribaVehicleOptions(data).map(row=>({key:row.key,amount:row.amount})),mode:'maturity' as const,advanceDate:'2026-03-03',fees:0,interest:0})
 it('collega più vetture e raggruppa gli importi della stessa fattura una sola volta',()=>{
  const data=source(),next=createVehicleRiba(data,input(data))
  expect(next.ribaBatches[0].vehicleLinks).toHaveLength(2)
  expect(next.ribaBatches[0].allocations).toHaveLength(1)
  expect(next.ribaBatches[0].total).toBe(2440)
  expect(next.ribaBatches[0].collectionDate).toBe('2026-04-02')
  expect(receivableFlows(next)).toEqual([{dueDate:'2026-04-02',amount:2440,kind:'riba'}])
  expect(ribaVehicleOptions(next)).toHaveLength(0)
  expect(data.ribaBatches).toHaveLength(0)
 })
 it('non ripropone la quota di una vettura già registrata nella fattura condivisa', () => {
  const data = source()
  const [first, second] = ribaVehicleOptions(data)
  const next = createVehicleRiba(data, {...input(data), selections:[{key:first.key, amount:first.amount}]})
  expect(ribaVehicleOptions(next)).toEqual([second])
  const settled = settleRibaBatch(next, next.ribaBatches[0].id, '2026-03-31')
  expect(ribaVehicleOptions(settled)).toEqual([second])
 })
 it('l’anticipo incrementa il saldo netto e a maturazione rimane soltanto il residuo',()=>{
  const data=source()
  const next=createVehicleRiba(data,{...input(data),mode:'advance',advanceAmount:1000,fees:20,interest:10})
  expect(next.bankAccounts[0].currentBalance).toBe(1970)
  expect(receivableFlows(next)).toEqual([{dueDate:'2026-04-02',amount:1440,kind:'riba'}])
  const settled=settleRibaBatch(next,next.ribaBatches[0].id,'2026-04-02')
  expect(settled.bankAccounts[0].currentBalance).toBe(3410)
  expect(receivableFlows(settled)).toEqual([])
  expect(()=>settleRibaBatch(settled,settled.ribaBatches[0].id,'2026-04-02')).toThrow('già chiusa')
 })
 it('avvisa da 15 giorni prima soltanto per distinte caricate e mantiene i costi dopo insoluto',()=>{
  const data=source()
  expect(ribaDueAlerts(data,'2026-03-16')).toHaveLength(0)
  const next=createVehicleRiba(data,{...input(data),mode:'advance',advanceAmount:1000,fees:20,interest:10})
  expect(ribaDueAlerts(next,'2026-03-15')).toHaveLength(0)
  expect(ribaDueAlerts(next,'2026-03-16')).toHaveLength(1)
  const failed=markRibaInsolvent(next,next.ribaBatches[0].id,'2026-04-02')
  expect(failed.bankAccounts[0].currentBalance).toBe(970)
  expect(failed.invoices[0].ribaAllocatedAmount).toBe(0)
  expect(ribaDueAlerts(failed,'2026-04-02')).toHaveLength(0)
 })
 it('una RIBA a maturazione non consuma il castelletto dell’anticipo',()=>{
  const data=source();data.bankAccounts[0].creditLimit=500
  expect(createVehicleRiba(data,input(data)).ribaBatches[0].total).toBe(2440)
  expect(()=>createVehicleRiba(data,{...input(data),mode:'advance',advanceAmount:1000})).toThrow('castelletto')
 })
})


it('lists unpaid deadlines through the fifteenth day, including overdue installments', () => {
  const data = makeData()
  data.payables = [{
    id: 'p', description: 'Pagamento rateizzato', installments: [
      {id:'late', dueDate:'2026-11-07', status:'Da pagare'},
      {id:'today', dueDate:'2026-11-08', status:'Da pagare'},
      {id:'boundary', dueDate:'2026-11-23', status:'Da pagare'},
      {id:'later', dueDate:'2026-11-24', status:'Da pagare'},
      {id:'paid', dueDate:'2026-11-06', status:'Pagato'},
    ],
  }] as NonNullable<ErpData['payables']>
  expect(payableDueAlerts(data, '2026-11-08').map(({installment, overdue}) => [installment.id, overdue]))
    .toEqual([['late', true], ['today', false], ['boundary', false]])
})

describe('imponibile delle vetture da fatturare', () => {
  const input = { customerId: 'c1', vehicleIds: ['1'], number: 'FAT-IMPORTI', issueDate: '2026-03-10', vatRate: 22 }
  const addJob = (data: ErpData) => createDirectJob(data, {
    customerId: 'c1', vehicleId: '1', plate: 'AA1BB', companyName: '', contactName: '',
    entryDate: '2026-03-01', expectedDeliveryDate: '2026-03-10', priority: 'Normale', responsible: '', notes: '',
    lines: [{ description: 'Riparazione', category: 'carrozzeria', quantity: 1, unitPrice: 325.55, discount: 0, vatRate: 22 }],
  })

  it('fattura l’imponibile della commessa anche quando la scheda vettura è a zero', () => {
    const data = addJob(makeData())
    data.vehicles[0] = { ...data.vehicles[0], status: 'Consegnata', expectedRevenue: 0 }
    const next = createInvoice(data, input)
    expect(next.invoices[0].lines[0]).toMatchObject({ taxableAmount: 325.55, vatAmount: 71.62, total: 397.17 })
  })

  it.each(['In lavorazione', 'verniciatura'])('permette di fatturare in stato %s con lavorazioni aperte', status => {
    const data = addJob(makeData())
    const job = data.jobs![0]
    data.vehicles[0] = { ...data.vehicles[0], status, billingStatus: undefined }
    const phase = { ...job.phases[0], name: 'Riparazione', notRequired: false, status: 'Da fare' as const }
    job.phases = [phase, { ...phase, id: 'delivery', name: 'Consegna' }]
    const billed = createInvoice(data, input)
    expect(billed.invoices[0].taxableAmount).toBe(325.55)
    expect(billed.vehicles[0]).toMatchObject({ status, billingStatus: 'Fatturata' })
    expect(billed.jobs).toEqual(data.jobs)
  })

  it('blocca importi mancanti e commesse ambigue', () => {
    const data = makeData()
    data.vehicles[0].expectedRevenue = 0
    expect(() => createInvoice(data, input)).toThrow('Controlla l’imponibile')
    const ambiguous = addJob(addJob(makeData()))
    ambiguous.vehicles[0] = { ...ambiguous.vehicles[0], status: 'Consegnata' }
    expect(() => createInvoice(ambiguous, input)).toThrow('Controlla l’imponibile')
  })
})

describe('Ri.Ba. prima della fattura', () => {
  const invoice = { customerId: 'c1', vehicleIds: ['1'], number: 'FAT-RIBA', issueDate: '2026-03-10', vatRate: 22 }
  const load = (data: ErpData, amount = 600) => createVehicleRiba(data, {
    number: 'RIBA-PRIMA', bankAccountId: 'b1', presentationDate: '2026-03-08',
    dueDate: '2026-04-08', collectionDate: '2026-04-08',
    selections: [{ key: 'vehicle|1', amount }], mode: 'maturity', advanceDate: '', fees: 0, interest: 0,
  })

  it('registra la distinta senza fattura e all’emissione scala la quota una sola volta', () => {
    const data = makeData()
    data.vehicles[0].status = 'In lavorazione'
    const next = load(data)
    expect(next.invoices).toHaveLength(0)
    expect(next.ribaBatches[0]).toMatchObject({ total: 600, allocations: [], pendingVehicleLinks: [{ vehicleId: '1', amount: 600 }] })
    expect(ribaVehicleOptions(next)).toHaveLength(0)
    const billed = createInvoice(next, invoice)
    expect(billed.vehicles[0].status).toBe('In lavorazione')
    expect(billed.invoices[0]).toMatchObject({ ribaAllocatedAmount: 600, status: 'Parzialmente inserita in R.I.B.A.' })
    expect(billed.ribaBatches[0]).toMatchObject({ total: 600, pendingVehicleLinks: [], allocations: [{ invoiceId: billed.invoices[0].id, amount: 600 }] })
    expect(receivableFlows(billed).reduce((sum, flow) => sum + flow.amount, 0)).toBe(1220)
  })

  it('carica la Ri.Ba. anche dopo la fattura di una vettura ancora in lavorazione', () => {
    const data = makeData()
    data.vehicles[0].status = 'In lavorazione'
    const billed = createInvoice(data, { ...invoice, paymentMethod: 'R.I.B.A.' })
    const [option] = ribaVehicleOptions(billed)
    const loaded = createVehicleRiba(billed, {
      number: 'RIBA-DOPO', bankAccountId: 'b1', presentationDate: '2026-03-10',
      dueDate: '2026-04-10', collectionDate: '2026-04-10',
      selections: [{ key: option.key, amount: 600 }], mode: 'maturity', advanceDate: '', fees: 0, interest: 0,
    })
    expect(loaded.invoices[0].ribaAllocatedAmount).toBe(600)
    expect(loaded.vehicles[0].status).toBe('In lavorazione')
  })

  it('riconosce l’incasso già registrato senza accreditare nuovamente la banca', () => {
    const loaded = load(makeData())
    const closed = settleRibaBatch(loaded, loaded.ribaBatches[0].id, '2026-03-09')
    const billed = createInvoice(closed, invoice)
    expect(billed.invoices[0]).toMatchObject({ collectedAmount: 600, ribaAllocatedAmount: 0 })
    expect(billed.bankAccounts).toEqual(closed.bankAccounts)
  })

  it('segnala una Ri.Ba. maggiore del totale della fattura', () => {
    expect(() => createInvoice(load(makeData(), 1300), invoice)).toThrow('supera il totale')
  })
})

it('adds another vehicle to the same invoice and batch without duplicating document totals', () => {
 const base=makeData();base.vehicles.push(vehicle('2','c1'))
 let data=createInvoice(base,{customerId:'c1',vehicleIds:['1'],number:'SHARED',issueDate:'2026-03-01'})
 const invoiceId=data.invoices[0].id
 data=createInvoice(data,{customerId:'c1',vehicleIds:['2'],number:'SHARED',issueDate:'2026-03-01'})
 expect(data.invoices).toHaveLength(1)
 expect(data.invoices[0]).toMatchObject({id:invoiceId,total:2440})
 expect(data.invoices[0].lines).toHaveLength(2)
 expect(data.vehicles.every(v=>v.invoiceId===invoiceId)).toBe(true)
 const input={number:'DIST-SHARED',bankAccountId:'b1',presentationDate:'2026-03-01',dueDate:'2026-03-31',collectionDate:'2026-03-31',mode:'maturity' as const,advanceDate:'2026-03-01',fees:0,interest:0}
 data=createVehicleRiba(data,{...input,selections:[{key:`${invoiceId}|1`,amount:1220}]})
 const batchId=data.ribaBatches[0].id
 data=createVehicleRiba(data,{...input,selections:[{key:`${invoiceId}|2`,amount:1220}]})
 expect(data.ribaBatches).toHaveLength(1)
 expect(data.ribaBatches[0]).toMatchObject({id:batchId,total:2440})
 expect(data.ribaBatches[0].allocations).toHaveLength(1)
 expect(data.invoices[0].ribaAllocatedAmount).toBe(2440)
 expect(()=>createInvoice(data,{customerId:'c1',vehicleIds:['1'],number:'SHARED',issueDate:'2026-03-01'})).toThrow()
 expect(()=>createVehicleRiba(data,{...input,selections:[{key:`${invoiceId}|2`,amount:1220}]})).toThrow()
})
it('rejects a repeated invoice number for a different customer or date',()=>{
 const base=makeData();base.vehicles.push(vehicle('2','c1'))
 const data=createInvoice(base,{customerId:'c1',vehicleIds:['1'],number:'SHARED',issueDate:'2026-03-01'})
 expect(()=>createInvoice(data,{customerId:'c1',vehicleIds:['2'],number:'SHARED',issueDate:'2026-03-02'})).toThrow()
})


describe('cumulative invoice safeguards (#255)', () => {
  const request = { customerId: 'c1', vehicleIds: ['2'], number: 'SHARED', issueDate: '2026-03-01' }
  const fixture = () => {
    const base = makeData()
    base.vehicles.push(vehicle('2', 'c1'))
    return createInvoice(base, { ...request, vehicleIds: ['1'] })
  }

  const deliveryPaymentFixture = () => {
    const data = makeData()
    data.vehicles.push({ ...vehicle('2', 'c1'), requestedDeliveryDate: '2026-03-15' })
    data.estimates = data.vehicles.map(car => ({
      id: 'estimate-' + car.id, number: car.id, date: '2026-03-01',
      customerId: car.customerId, vehicleId: car.id, plate: car.plate,
      companyName: 'Cliente', contactName: '', notes: '', status: 'Approvato',
      lines: [], taxableAmount: 1000, vatAmount: 220, total: 1220,
      history: [], createdAt: car.createdAt, updatedAt: car.createdAt,
      paymentTerms: { method: 'Bonifico', days: 0, endOfMonth: false, expectedInvoiceDate: '', atDelivery: true },
    }))
    return data
  }

  it('rejects a single cumulative invoice for delivery payments with distinct due dates', () => {
    const data = deliveryPaymentFixture()
    const before = JSON.stringify(data)
    expect(() => createInvoice(data, { ...request, vehicleIds: ['1', '2'] })).toThrow('scadenze di pagamento diverse')
    expect(JSON.stringify(data)).toBe(before)
  })

  it('allows delivery payments on the same due date to share a cumulative invoice', () => {
    const data = deliveryPaymentFixture()
    data.vehicles[1].requestedDeliveryDate = data.vehicles[0].requestedDeliveryDate
    const next = createInvoice(data, { ...request, vehicleIds: ['1', '2'] })
    expect(next.invoices).toHaveLength(1)
    expect(next.invoices[0]).toMatchObject({ dueDate: '2026-03-10', total: 2440 })
    expect(next.invoices[0].lines).toHaveLength(2)
  })

  it('rejects invalid invoice dates and VAT rates without changing an existing document', () => {
    const data = fixture()
    const before = JSON.stringify(data)
    for (const issueDate of ['', '2026-02-30', '2026-3-01']) {
      expect(() => createInvoice(data, { ...request, issueDate })).toThrow('data della fattura')
    }
    for (const vatRate of [-1, 101, NaN, Infinity]) {
      expect(() => createInvoice(data, { ...request, vatRate })).toThrow('aliquota IVA')
    }
    expect(JSON.stringify(data)).toBe(before)
  })

  it('rejects an impossible agreed collection date instead of storing an invalid receivable', () => {
    const data = deliveryPaymentFixture()
    data.estimates![0].paymentTerms!.expectedCollectionDate = '2026-02-30'
    const before = JSON.stringify(data)
    expect(() => createInvoice(data, { ...request, vehicleIds: ['1'], number: 'INVALID-DUE' })).toThrow('scadenza di pagamento')
    expect(JSON.stringify(data)).toBe(before)
  })

  it('rejects unknown and repeated vehicle ids rather than silently invoicing a subset', () => {
    const data = fixture()
    expect(() => createInvoice(data, { ...request, vehicleIds: ['2', 'unknown'] })).toThrow('Selezione vetture')
    expect(() => createInvoice(data, { ...request, vehicleIds: ['2', '2'] })).toThrow('Selezione vetture')
  })

  it('rejects ambiguous invoice numbers even if the first match is otherwise compatible', () => {
    const data = fixture()
    data.invoices.push({ ...data.invoices[0], id: 'duplicate', number: ' shared ' })
    expect(() => createInvoice(data, request)).toThrow('Numero fattura ambiguo')
  })

  it('preserves a partially collected invoice and financial history', () => {
    const data = fixture()
    data.invoices[0].collectedAmount = 100
    const before = JSON.stringify(data)
    expect(() => createInvoice(data, request)).toThrow('Fattura con movimenti')
    expect(JSON.stringify(data)).toBe(before)
  })

  it('adds a vehicle to an invoice with an existing RiBa, linking a pending share without counting it twice', () => {
    const data = fixture()
    const invoiceId = data.invoices[0].id
    const input = {
      number: 'RIBA-EXISTING', bankAccountId: 'b1', presentationDate: '2026-03-01',
      dueDate: '2026-03-31', collectionDate: '2026-03-31',
      selections: [{ key: `${invoiceId}|1`, amount: 600 }, { key: 'vehicle|2', amount: 400 }],
      mode: 'maturity' as const, advanceDate: '', fees: 0, interest: 0,
    }
    const linked = createVehicleRiba(data, input)
    const previousAllocation = linked.ribaBatches[0].allocations[0]
    const billed = createInvoice(linked, { ...request, taxableOverrides: { '2': 500 } })
    expect(billed.invoices[0]).toMatchObject({ id: invoiceId, total: 1830, ribaAllocatedAmount: 1000 })
    expect(billed.ribaBatches[0]).toMatchObject({
      id: linked.ribaBatches[0].id, total: 1000, pendingVehicleLinks: [],
      allocations: [{ ...previousAllocation, amount: 1000 }],
      vehicleLinks: [{ vehicleId: '1', amount: 600 }, { vehicleId: '2', amount: 400 }],
    })
    expect(billed.bankAccounts).toEqual(linked.bankAccounts)
    expect(billed.vehicles[1].expectedRevenue).toBe(linked.vehicles[1].expectedRevenue)
    const settled = settleRibaBatch(billed, billed.ribaBatches[0].id, '2026-03-31')
    expect(settled.invoices[0]).toMatchObject({ collectedAmount: 1000, ribaAllocatedAmount: 0 })
  })

  it('keeps an existing RiBa unchanged when the added vehicle has no pending share', () => {
    const data = fixture()
    const invoiceId = data.invoices[0].id
    const linked = createVehicleRiba(data, {
      number: 'RIBA-EXISTING', bankAccountId: 'b1', presentationDate: '2026-03-01',
      dueDate: '2026-03-31', collectionDate: '2026-03-31',
      selections: [{ key: `${invoiceId}|1`, amount: 600 }],
      mode: 'maturity', advanceDate: '', fees: 0, interest: 0,
    })
    const billed = createInvoice(linked, request)
    expect(billed.ribaBatches).toEqual(linked.ribaBatches)
    expect(billed.invoices[0]).toMatchObject({ id: invoiceId, total: 2440, ribaAllocatedAmount: 600 })
  })

  it('does not alter a bank-linked invoice even if its status or allocation summary is stale', () => {
    const data = fixture()
    const invoiceId = data.invoices[0].id
    const linked = createVehicleRiba(data, {
      number: 'RIBA-EXISTING', bankAccountId: 'b1', presentationDate: '2026-03-01',
      dueDate: '2026-03-31', collectionDate: '2026-03-31',
      selections: [{ key: `${invoiceId}|1`, amount: 600 }],
      mode: 'maturity', advanceDate: '', fees: 0, interest: 0,
    })
    linked.invoices[0].ribaAllocatedAmount = 0
    linked.invoices[0].status = 'Da incassare'
    const before = JSON.stringify(linked)
    expect(() => createInvoice(linked, request)).toThrow('Fattura con movimenti')
    expect(JSON.stringify(linked)).toBe(before)
  })

  it('adds a second invoice to the same bank batch when only the new invoice has vehicle detail', () => {
    const source = fixture()
    const first = source.invoices[0]
    const billed = createInvoice(source, { ...request, number: 'SECOND' })
    const second = billed.invoices.find(invoice => invoice.number === 'SECOND')!
    const batch = {
      number: 'RIBA-EXISTING', bankAccountId: 'b1', presentationDate: '2026-03-01',
      dueDate: '2026-03-31', collectionDate: '2026-03-31',
    }
    const original = createRibaBatch(billed, { ...batch, allocations: [{ invoiceId: first.id, amount: 600 }] })
    const updated = createVehicleRiba(original, {
      ...batch, selections: [{ key: `${second.id}|2`, amount: 400 }],
      mode: 'maturity', advanceDate: '', fees: 0, interest: 0,
    })
    expect(updated.ribaBatches).toHaveLength(1)
    expect(updated.ribaBatches[0]).toMatchObject({
      id: original.ribaBatches[0].id, total: 1000,
      allocations: [{ invoiceId: first.id, amount: 600 }, { invoiceId: second.id, amount: 400 }],
      vehicleLinks: [{ vehicleId: '2', invoiceId: second.id, amount: 400 }],
    })
  })

  it('rejects a conflicting VAT rate or inconsistent invoice totals', () => {
    const data = fixture()
    expect(() => createInvoice(data, { ...request, vatRate: 10 })).toThrow('Imponibile o IVA')
    data.invoices[0].total += 0.01
    expect(() => createInvoice(data, request)).toThrow('Imponibile o IVA')
  })

  it('rejects a document already linked to an accepted quote', () => {
    const data = fixture()
    data.invoices[0].quoteId = 'existing-quote'
    expect(() => createInvoice(data, request)).toThrow('documento collegato')
  })
})
