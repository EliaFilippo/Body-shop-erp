import { useState } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { emptyData } from '../../services/erp'
import { VehicleRibaModal } from './VehicleRibaModal'

it('preselects only the requested vehicle and creates the corresponding bank batch', () => {
  const data = structuredClone(emptyData)
  data.vehicles = [{ id: 'first', plate: 'AA123BB' }, { id: 'second', plate: 'CC456DD' }] as typeof data.vehicles
  data.bankAccounts = [{
    id: 'bank', name: 'Banca', iban: '', creditLimit: 5000, blockOverLimit: true,
    minimumBalanceAlert: 0, currentBalance: 1000, createdAt: '',
  }]
  data.invoices = [{
    id: 'invoice', customerId: 'customer', number: 'FAT-1', issueDate: '2026-11-08', dueDate: '2026-12-08',
    paymentMethod: 'R.I.B.A.', taxableAmount: 200, vatAmount: 44, total: 244,
    collectedAmount: 0, ribaAllocatedAmount: 0, status: 'Da incassare', notes: '', createdAt: '', updatedAt: '',
    lines: [{vehicleId:'first', total:122}, {vehicleId:'second', total:122}] as typeof data.invoices[number]['lines'],
  }]
  const save = vi.fn()
  render(<VehicleRibaModal data={data} vehicleId="first" onClose={vi.fn()} onSave={save} onAddBank={vi.fn()} />)
  expect(screen.getByRole('checkbox', {name:'AA123BB'})).toBeChecked()
  expect(screen.queryByRole('checkbox', {name:'CC456DD'})).not.toBeInTheDocument()
  expect(screen.getByLabelText('Scadenza bancaria RIBA')).toHaveValue('2026-12-08')
  expect(screen.getByLabelText('Banca RIBA')).toHaveValue('bank')
  fireEvent.change(screen.getByLabelText('Numero distinta'), {target:{value:'DIST-1'}})
  fireEvent.click(screen.getByRole('button', {name:'Registra RIBA'}))
  expect(save).toHaveBeenCalledOnce()
  expect(save.mock.calls[0][0].ribaBatches[0]).toMatchObject({
    number:'DIST-1', total:122, vehicleLinks:[{vehicleId:'first', invoiceId:'invoice', plate:'AA123BB', amount:122}],
  })
})


it('adds and selects a bank without clearing the draft', () => {
  function TestModal() {
    const [data, setData] = useState(() => structuredClone(emptyData))
    return <VehicleRibaModal data={data} onClose={vi.fn()} onSave={vi.fn()}
      onAddBank={bank => setData({ ...data, bankAccounts: [...data.bankAccounts, bank] })} />
  }
  render(<TestModal />)
  fireEvent.change(screen.getByLabelText('Numero distinta'), { target: { value: 'DIST-2' } })
  fireEvent.change(screen.getByLabelText('Nome banca'), { target: { value: 'Banca di prova' } })
  fireEvent.click(screen.getByRole('button', { name: 'Salva banca' }))
  expect(screen.getByRole('option', { name: 'Banca di prova' })).toHaveProperty('selected', true)
  expect(screen.getByLabelText('Numero distinta')).toHaveValue('DIST-2')
})

it('asks for confirmation before cancelling an existing RIBA', async () => {
 const { createVehicleRiba } = await import('../../services/vehicleRiba')
 const initial=structuredClone(emptyData)
 initial.vehicles=[{id:'v',plate:'TEST'}] as typeof initial.vehicles
 initial.bankAccounts=[{id:'bank',name:'Banca',currentBalance:1000}] as typeof initial.bankAccounts
 const data=createVehicleRiba(initial,{number:'R1',bankAccountId:'bank',presentationDate:'2026-11-01',dueDate:'2026-12-01',collectionDate:'2026-12-01',selections:[{key:'vehicle|v',amount:100}],mode:'maturity',advanceDate:'2026-11-01',fees:0,interest:0})
 const save=vi.fn(), confirm=vi.spyOn(window,'confirm').mockReturnValue(false)
 render(<VehicleRibaModal data={data} vehicleId="v" onClose={vi.fn()} onSave={save} onAddBank={vi.fn()}/>)
 fireEvent.click(screen.getByRole('button',{name:'Annulla distinta R1'}))
 expect(save).not.toHaveBeenCalled()
 confirm.mockReturnValue(true)
 fireEvent.click(screen.getByRole('button',{name:'Annulla distinta R1'}))
 expect(save.mock.calls[0][0].ribaBatches[0].status).toBe('Stornata')
 confirm.mockRestore()
})

it('allows loading unbilled vehicles for only the selected customer',()=>{
 const data=structuredClone(emptyData)
 data.vehicles=[{id:'v1',plate:'AAA',customerId:'c1',expectedRevenue:100},{id:'v2',plate:'BBB',customerId:'c2',expectedRevenue:100}] as typeof data.vehicles
 data.bankAccounts=[{id:'bank',name:'Bank',currentBalance:0}] as typeof data.bankAccounts
 const save=vi.fn()
 render(<VehicleRibaModal data={data} customerId="c1" onSave={save} onClose={vi.fn()} onAddBank={vi.fn()} />)
 expect(screen.queryByRole('checkbox',{name:'BBB'})).not.toBeInTheDocument()
 fireEvent.click(screen.getByRole('checkbox',{name:'AAA'}))
 fireEvent.change(screen.getByLabelText('Numero distinta'),{target:{value:'R-NO-INVOICE'}})
 fireEvent.change(screen.getByLabelText('Scadenza bancaria RIBA'),{target:{value:'2026-12-01'}})
 fireEvent.click(screen.getByRole('button',{name:'Registra RIBA'}))
 expect(save).toHaveBeenCalledOnce()
 expect(save.mock.calls[0][0].invoices).toHaveLength(0)
 expect(save.mock.calls[0][0].ribaBatches[0].pendingVehicleLinks[0].vehicleId).toBe('v1')
})

it('registra più vetture e poi ne aggiunge un’altra con lo stesso numero e le stesse date', () => {
  const data = structuredClone(emptyData)
  data.vehicles = [
    { id: 'v1', plate: 'AAA', expectedRevenue: 100 },
    { id: 'v2', plate: 'BBB', expectedRevenue: 100 },
    { id: 'v3', plate: 'CCC', expectedRevenue: 100 },
  ] as typeof data.vehicles
  data.bankAccounts = [{ id: 'bank', name: 'Banca', currentBalance: 0 }] as typeof data.bankAccounts
  const save = vi.fn<(next: typeof data) => void>()
  const modal = render(<VehicleRibaModal data={data} onSave={save} onClose={vi.fn()} onAddBank={vi.fn()} />)
  fireEvent.change(screen.getByLabelText('Numero distinta'), { target: { value: 'R-100' } })
  fireEvent.change(screen.getByLabelText('Scadenza bancaria RIBA'), { target: { value: '2027-01-15' } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'AAA' }))
  fireEvent.click(screen.getByRole('checkbox', { name: 'BBB' }))
  fireEvent.click(screen.getByRole('button', { name: 'Registra RIBA' }))

  const registered = save.mock.calls[0][0]
  expect(registered.ribaBatches).toHaveLength(1)
  expect(registered.ribaBatches[0]).toMatchObject({
    number: 'R-100', total: 244, pendingVehicleLinks: [{ vehicleId: 'v1' }, { vehicleId: 'v2' }],
  })
  modal.unmount()
  render(<VehicleRibaModal data={registered} vehicleId="v3" onSave={save} onClose={vi.fn()} onAddBank={vi.fn()} />)
  fireEvent.change(screen.getByLabelText('Numero distinta'), { target: { value: 'r-100' } })
  expect(screen.getByLabelText('Scadenza bancaria RIBA')).toHaveValue('2027-01-15')
  fireEvent.click(screen.getByRole('button', { name: 'Aggiungi alla distinta' }))
  const updated = save.mock.calls[1][0]
  expect(updated.ribaBatches).toHaveLength(1)
  expect(updated.ribaBatches[0]).toMatchObject({
    id: registered.ribaBatches[0].id, number: 'R-100', total: 366,
    pendingVehicleLinks: [{ vehicleId: 'v1' }, { vehicleId: 'v2' }, { vehicleId: 'v3' }],
  })
})

it('registra una fattura e una distinta comuni alle due vetture selezionate nello storico', async () => {
  const { InvoiceCreateModal } = await import('./FinancePage')
  const { createInvoice } = await import('../../services/finance')
  const data = structuredClone(emptyData)
  data.customers = [{ id: 'customer', name: 'Cliente prova', usualPaymentMethod: 'R.I.B.A.' }] as typeof data.customers
  data.vehicles = [
    { id: 'v1', plate: 'AA123AA', status: 'Consegnata', customerId: 'customer', expectedRevenue: 100 },
    { id: 'v2', plate: 'BB123BB', status: 'Consegnata', customerId: 'customer', expectedRevenue: 200 },
    { id: 'v3', plate: 'CC123CC', status: 'In lavorazione', customerId: 'customer', expectedRevenue: 300 },
  ] as typeof data.vehicles
  data.bankAccounts = [{ id: 'bank', name: 'Banca', currentBalance: 0 }] as typeof data.bankAccounts
  const onInvoice = vi.fn<(next: typeof data) => void>()
  const invoiceDialog = render(<InvoiceCreateModal customer={data.customers[0]} vehicles={data.vehicles.slice(0, 2)}
    initiallySelectedVehicleIds={['v1']} amounts={new Map([['v1', 100], ['v2', 200]])} defaultVatRate={22}
    onSave={input => onInvoice(createInvoice(data, input))} onClose={vi.fn()} />)

  expect(screen.getByRole('checkbox', { name: /AA123AA/ })).toBeChecked()
  expect(screen.getByRole('checkbox', { name: /BB123BB/ })).not.toBeChecked()
  fireEvent.click(screen.getByRole('checkbox', { name: /BB123BB/ }))
  fireEvent.change(screen.getByLabelText('Numero fattura'), { target: { value: 'F-100' } })
  fireEvent.click(screen.getByRole('button', { name: 'Crea fattura' }))
  const billed = onInvoice.mock.calls[0][0]
  expect(billed.invoices).toHaveLength(1)
  expect(billed.invoices[0]).toMatchObject({ number: 'F-100', total: 366, lines: [{ vehicleId: 'v1' }, { vehicleId: 'v2' }] })

  invoiceDialog.unmount()
  const onRiba = vi.fn<(next: typeof data) => void>()
  render(<VehicleRibaModal data={billed} vehicleId="v1" allowedVehicleIds={new Set(['v1', 'v2'])}
    onSave={onRiba} onClose={vi.fn()} onAddBank={vi.fn()} />)
  expect(screen.getByRole('checkbox', { name: 'AA123AA' })).toBeChecked()
  expect(screen.getByRole('checkbox', { name: 'BB123BB' })).not.toBeChecked()
  expect(screen.queryByRole('checkbox', { name: 'CC123CC' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('checkbox', { name: 'BB123BB' }))
  fireEvent.change(screen.getByLabelText('Numero distinta'), { target: { value: 'R-100' } })
  fireEvent.click(screen.getByRole('button', { name: 'Registra RIBA' }))

  const result = onRiba.mock.calls[0][0]
  expect(result.ribaBatches).toHaveLength(1)
  expect(result.ribaBatches[0]).toMatchObject({
    number: 'R-100', total: 366, allocations: [{ invoiceId: billed.invoices[0].id, amount: 366 }],
    vehicleLinks: [{ vehicleId: 'v1', amount: 122 }, { vehicleId: 'v2', amount: 244 }],
  })
})

it('richiama data, pagamento e IVA della fattura già registrata e aggiunge una seconda vettura', async () => {
  const liveProduction = await import('../../services/liveProduction')
  const { InvoiceCreateModal } = await import('./FinancePage')
  const { createInvoice } = await import('../../services/finance')
  const data = structuredClone(emptyData)
  data.customers = [{ id: 'c', name: 'Cliente prova', paymentDays: 30, usualPaymentMethod: 'Bonifico' }] as typeof data.customers
  data.vehicles = ['first', 'second'].map(id => ({
    id, plate: id, status: 'Consegnata', customerId: 'c', expectedRevenue: 100,
  })) as typeof data.vehicles
  const billed = createInvoice(data, {
    customerId: 'c', vehicleIds: ['first'], number: 'F-200', issueDate: '2026-01-08', paymentMethod: 'R.I.B.A.', vatRate: 10,
  })
  const original = billed.invoices[0]
  billed.customers[0].paymentDays = 90
  const save = vi.fn<(next: typeof data) => void>()
  const verify = vi.spyOn(liveProduction, 'productionRpc')
    .mockResolvedValueOnce({ ok: false, message: 'Password errata' }).mockResolvedValueOnce({ ok: true })
  const passwordConnection = {
    companyId: 'company', session: { accessToken: 'test' }, config: { url: 'https://example.test', anonKey: 'key' },
  } as Parameters<typeof InvoiceCreateModal>[0]['passwordConnection']
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
  try {
    render(<InvoiceCreateModal customer={billed.customers[0]} vehicles={[billed.vehicles[1]]}
      amounts={new Map([['second', 100]])} defaultVatRate={22} invoices={billed.invoices} passwordConnection={passwordConnection}
      onClose={vi.fn()} onSave={input => save(createInvoice(billed, input))} />)
    fireEvent.change(screen.getByLabelText('Numero fattura'), { target: { value: 'f-200' } })
    expect(screen.getByLabelText('Data fattura')).toHaveValue('2026-01-08')
    expect(screen.getByLabelText('Metodo pagamento')).toHaveValue('R.I.B.A.')
    expect(screen.getByLabelText('Aliquota IVA %')).toHaveValue(10)
    fireEvent.click(screen.getByRole('button', { name: 'Modifica imponibili con password' }))
    const price = screen.getByLabelText('Imponibile second (IVA esclusa)')
    fireEvent.change(price, { target: { value: '150' } })
    fireEvent.blur(price)
    const button = screen.getByRole('button', { name: 'Aggiungi alla fattura' })
    expect(button).toBeDisabled()
    const password = screen.getByLabelText('Password dei blocchi')
    fireEvent.change(password, { target: { value: 'errata' } })
    fireEvent.click(button)
    expect(await screen.findByRole('alert')).toHaveTextContent('Password errata')
    expect(save).not.toHaveBeenCalled()
    fireEvent.change(password, { target: { value: 'prova-corretta' } })
    fireEvent.click(button)
    await waitFor(() => expect(save).toHaveBeenCalledOnce())
    expect(verify).toHaveBeenLastCalledWith('production_private_password', {
      p_company_id: 'company', p_action: 'unlock', p_password: 'prova-corretta',
    }, passwordConnection?.session, passwordConnection?.config, undefined, expect.any(AbortSignal))
    const updated = save.mock.calls[0][0]
    expect(updated.invoices).toHaveLength(1)
    expect(updated.invoices[0]).toMatchObject({
      id: original.id, dueDate: original.dueDate, total: 275,
      lines: [{ vehicleId: 'first' }, { vehicleId: 'second', taxableAmount: 150 }],
    })
  } finally {
    confirm.mockRestore()
    verify.mockRestore()
  }
})
