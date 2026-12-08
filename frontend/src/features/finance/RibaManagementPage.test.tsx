import { fireEvent,render,screen } from '@testing-library/react'
import { expect,it,vi } from 'vitest'
import { emptyData } from '../../services/erp'
import { RibaManagementPage } from './RibaManagementPage'
it('shows only the chosen customer vehicles in the two columns',()=>{
 const data=structuredClone(emptyData)
 data.customers=[{id:'c',name:'Cliente Alfa'},{id:'d',name:'Altro'}] as typeof data.customers
 data.vehicles=[{id:'v',plate:'AAA',customerId:'c',expectedRevenue:100},{id:'w',plate:'BBB',customerId:'d',expectedRevenue:200}] as typeof data.vehicles
 render(<RibaManagementPage data={data} onChange={vi.fn()}/> )
 fireEvent.change(screen.getByLabelText('Nome cliente'),{target:{value:'Alfa'}})
 fireEvent.click(screen.getByRole('button',{name:'Cliente Alfa'}))
 expect(screen.getByText(/AAA/)).toBeInTheDocument()
 expect(screen.queryByText(/BBB/)).not.toBeInTheDocument()
 expect(screen.getByRole('heading',{name:/RiBa caricate/})).toBeInTheDocument()
 expect(screen.getByRole('heading',{name:/RiBa da caricare/})).toBeInTheDocument()
 expect(screen.getByRole('button',{name:'Carica RiBa'})).toBeInTheDocument()
})

it('shows customer summaries immediately and preserves the all-client total when searching',()=>{
 const data=structuredClone(emptyData)
 data.customers=[{id:'a',name:'Alfa'},{id:'b',name:'Beta'}] as typeof data.customers
 data.vehicles=[{id:'v',plate:'AAA',customerId:'a',expectedRevenue:100},{id:'w',plate:'BBB',customerId:'b',expectedRevenue:200}] as typeof data.vehicles
 render(<RibaManagementPage data={data} onChange={vi.fn()}/>)
 expect(screen.getByRole('button',{name:'Alfa'})).toBeInTheDocument()
 expect(screen.getByRole('button',{name:'Beta'})).toBeInTheDocument()
 const summary=screen.getByRole('region',{name:'Riepilogo complessivo di tutti i clienti'})
 const original=summary.textContent
 fireEvent.change(screen.getByLabelText('Nome cliente'),{target:{value:'Alfa'}})
 expect(screen.queryByRole('button',{name:'Beta'})).not.toBeInTheDocument()
 expect(summary.textContent).toBe(original)
})

it.each([1, 2, 0])('opens the vehicle details from an invoice with %i linked vehicles', vehicleCount => {
 const data = structuredClone(emptyData)
 data.customers = [{ id: 'c', name: 'Cliente Alfa' }] as typeof data.customers
 data.vehicles = [
  { id: 'a', plate: 'AAA', customerId: 'c', status: 'Consegnata' },
  { id: 'b', plate: 'BBB', customerId: 'c', status: 'Consegnata' },
 ] as typeof data.vehicles
 data.invoices = [{
  id: 'invoice', number: '206', customerId: 'c', paymentMethod: 'Bonifico',
  status: 'Da incassare', total: 466.04, collectedAmount: 0, ribaAllocatedAmount: 0,
  dueDate: '2026-12-31', issueDate: '2026-11-19', vehicleId: vehicleCount === 1 ? 'a' : undefined,
  lines: vehicleCount === 2 ? [{ vehicleId: 'a' }, { vehicleId: 'a' }, { vehicleId: 'b' }] : [],
 }] as typeof data.invoices

 const onChange = vi.fn()
 render(<RibaManagementPage data={data} onChange={onChange} />)
 fireEvent.click(screen.getByRole('button', { name: 'Fattura 206' }))
 if (vehicleCount === 0) {
  expect(screen.getByText('Nessuna vettura collegata alla fattura.')).toBeInTheDocument()
 } else {
  if (vehicleCount === 2) {
   expect(screen.getByRole('heading', { name: 'Fattura 206 · Vetture collegate' })).toBeInTheDocument()
   expect(screen.getAllByRole('button', { name: /AAA/ })).toHaveLength(1)
   fireEvent.click(screen.getByRole('button', { name: /BBB/ }))
  }
  expect(screen.getByRole('heading', { name: `Lavorazioni e materiali · ${vehicleCount === 1 ? 'AAA' : 'BBB'}` })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Chiudi' }))
  expect(screen.queryByRole('heading', { name: /Lavorazioni e materiali ·/ })).not.toBeInTheDocument()
 }
 expect(onChange).not.toHaveBeenCalled()
})
