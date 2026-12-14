import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { emptyData } from '../../services/erp'
import type { Invoice, Vehicle } from '../../types'
import { VehicleHistory } from './VehicleHistory'

it('mostra il conteggio da fatturare e apre solo le vetture consegnate senza fattura', () => {
  const data = structuredClone(emptyData)
  data.vehicles = [
    { id: 'todo', plate: 'AA123AA', status: 'Consegnata', deliveredAt: '2026-11-20' },
    { id: 'billed', plate: 'BB123BB', status: 'Consegnata', billingStatus: 'Fatturata', deliveredAt: '2026-12-01' },
    { id: 'legacy', plate: 'CC123CC', status: 'Consegnata', deliveredAt: '2026-12-02' },
    { id: 'open', plate: 'DD123DD', status: 'In lavorazione', billingStatus: 'Da fatturare' },
  ] as Vehicle[]
  data.invoices = [{ id: 'invoice', lines: [{ vehicleId: 'legacy' }] }] as Invoice[]
  const props = { data, query: 'BB123BB', isRibaPending: () => false, renderActions: () => null, renderStatus: () => null }
  const { rerender } = render(<VehicleHistory {...props} />)
  const filter = screen.getByRole('button', { name: 'Ci sono vetture da fatturare (1)' })
  expect(filter).toHaveStyle({ background: '#166534' })
  expect(screen.getByText('BB123BB')).toBeInTheDocument()

  fireEvent.click(filter)
  expect(filter).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText('AA123AA')).toBeInTheDocument()
  for (const plate of ['BB123BB', 'CC123CC', 'DD123DD']) expect(screen.queryByText(plate)).not.toBeInTheDocument()

  rerender(<VehicleHistory {...props} data={{ ...data, vehicles: data.vehicles.map(vehicle =>
    vehicle.id === 'todo' ? { ...vehicle, invoiceId: 'new-invoice' } : vehicle,
  ) }} />)
  expect(screen.getByText('Nessuna vettura da fatturare.')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Mostra tutte' }))
  expect(screen.getByText('BB123BB')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Nessuna vettura da fatturare' })).toBeDisabled()
})

it('conta e filtra solo le vetture consegnate con Ri.Ba. da caricare', () => {
  const data = structuredClone(emptyData)
  data.vehicles = [
    { id: 'pending', plate: 'AA123AA', status: 'Consegnata', billingStatus: 'Fatturata', deliveredAt: '2026-11-20' },
    { id: 'loaded', plate: 'BB123BB', status: 'Consegnata', billingStatus: 'Fatturata', deliveredAt: '2026-12-01' },
    { id: 'open', plate: 'CC123CC', status: 'In lavorazione', billingStatus: 'Fatturata' },
    { id: 'unbilled', plate: 'DD123DD', status: 'Consegnata', deliveredAt: '2026-12-03' },
  ] as Vehicle[]
  const props = { data, query: 'BB123BB', renderActions: () => null, renderStatus: () => null }
  const { rerender } = render(<VehicleHistory {...props} isRibaPending={vehicle => ['pending', 'open'].includes(vehicle.id)} />)
  const filter = screen.getByRole('button', { name: 'Ci sono Ri.Ba. da caricare (1)' })
  expect(filter).toHaveStyle({ background: '#166534' })

  fireEvent.click(filter)
  expect(filter).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText('AA123AA')).toBeInTheDocument()
  for (const plate of ['BB123BB', 'CC123CC', 'DD123DD']) expect(screen.queryByText(plate)).not.toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Ci sono vetture da fatturare (1)' }))
  expect(filter).toHaveAttribute('aria-pressed', 'false')
  expect(screen.getByText('DD123DD')).toBeInTheDocument()
  fireEvent.click(filter)

  rerender(<VehicleHistory {...props} isRibaPending={() => false} />)
  expect(screen.getByText('Nessuna Ri.Ba. da caricare.')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Mostra tutte' }))
  expect(screen.getByRole('button', { name: 'Nessuna Ri.Ba. da caricare' })).toBeDisabled()
  expect(screen.getByText('BB123BB')).toBeInTheDocument()
})
