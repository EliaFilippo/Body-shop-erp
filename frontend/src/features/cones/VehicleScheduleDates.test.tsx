import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Vehicle } from '../../types'
import { emptyData } from '../../services/erp'
import { setVehicleScheduleDates } from '../../services/vehicleScheduleDates'
import { VehicleScheduleDates } from './VehicleScheduleDates'

afterEach(cleanup)

it('confirms both dates, prevents edits and requires a saved unlock before further changes', () => {
  const data = structuredClone(emptyData)
  data.vehicles = [{id:'v',plate:'TEST123',scheduledStartDate:'2026-12-02',requestedDeliveryDate:'2026-12-03'} as Vehicle]
  const onSave = vi.fn()
  const {rerender} = render(<VehicleScheduleDates data={data} vehicle={data.vehicles[0]} onSave={onSave}/>)
  fireEvent.click(screen.getByRole('button',{name:'Conferma appuntamento'}))
  expect(onSave).toHaveBeenLastCalledWith('2026-12-02','2026-12-03','confirm')
  const locked = setVehicleScheduleDates(data,'v','2026-12-02','2026-12-03','confirm')
  rerender(<VehicleScheduleDates data={locked} vehicle={locked.vehicles[0]} onSave={onSave}/>)
  expect(screen.getByLabelText('Inizio lavori')).toBeDisabled()
  expect(screen.getByLabelText('Consegna richiesta')).toBeDisabled()
  expect(screen.getByRole('alert')).toHaveTextContent('consegna confermata a rischio')
  fireEvent.click(screen.getByRole('button',{name:'Sblocca appuntamento'}))
  expect(onSave).toHaveBeenLastCalledWith('2026-12-02','2026-12-03','unlock')
  const unlocked = setVehicleScheduleDates(locked,'v','','','unlock')
  rerender(<VehicleScheduleDates data={unlocked} vehicle={unlocked.vehicles[0]} saving onSave={onSave}/>)
  expect(screen.getByLabelText('Inizio lavori')).toBeDisabled()
  expect(screen.getByLabelText('Consegna richiesta')).toBeDisabled()
  rerender(<VehicleScheduleDates data={unlocked} vehicle={unlocked.vehicles[0]} onSave={onSave}/>)
  expect(screen.getByLabelText('Inizio lavori')).toBeEnabled()
  expect(screen.getByLabelText('Consegna richiesta')).toBeEnabled()
  expect(screen.getByLabelText('Consegna richiesta')).toHaveValue('2026-12-03')
})
