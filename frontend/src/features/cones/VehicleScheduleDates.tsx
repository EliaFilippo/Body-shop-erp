import { useEffect, useState } from 'react'
import type { ErpData, Vehicle } from '../../types'
import { previewVehicleSchedule, type AppointmentAction } from '../../services/vehicleScheduleDates'

export function VehicleScheduleDates({ data, vehicle, onSave, saving = false }: {
  data: ErpData; vehicle: Vehicle; saving?: boolean; onSave: (start: string, delivery: string, action?: AppointmentAction) => void
}) {
  const locked = Boolean(vehicle.appointmentConfirmed)
  const [start, setStart] = useState(vehicle.scheduledStartDate ?? '')
  const [delivery, setDelivery] = useState(vehicle.requestedDeliveryDate ?? '')
  const [message, setMessage] = useState('')
  const [compatible, setCompatible] = useState<boolean | null>(null)
  useEffect(() => {
    setStart(vehicle.scheduledStartDate ?? '')
    setDelivery(vehicle.requestedDeliveryDate ?? '')
  }, [vehicle.id, vehicle.scheduledStartDate, vehicle.requestedDeliveryDate, locked])
  const clearResult = () => { setMessage(''); setCompatible(null) }
  const confirm = () => {
    try {
      const result = previewVehicleSchedule(data, vehicle.id, start, delivery, new Date().toISOString(), 'confirm')
      onSave(start, delivery, 'confirm')
      setCompatible(result.compatible)
      setMessage(result.compatible === true ? 'Appuntamento confermato · consegna compatibile.' : 'Appuntamento confermato · ATTENZIONE: consegna a rischio o non stimabile.')
    } catch (error) { setCompatible(null); setMessage(error instanceof Error ? error.message : 'Conferma non riuscita.') }
  }
  const forecastConflict = locked && (!vehicle.calculatedDeliveryDate || vehicle.calculatedDeliveryDate > vehicle.requestedDeliveryDate)
  return <form aria-label={`Programmazione ${vehicle.plate}`} className="vehicle-schedule-dates" onSubmit={event => {
    event.preventDefault()
    if (locked || saving) return
    try {
      if (!start && !delivery) {
        onSave('', '')
        setMessage('Programmazione rimossa.')
        return
      }
      const result = previewVehicleSchedule(data, vehicle.id, start, delivery)
      onSave(start, delivery)
      setCompatible(result.compatible)
      const date = result.date?.split('-').reverse().join('/')
      setMessage(result.compatible === null ? 'Date impostate · consegna non stimabile: verifica tempi, mansioni, ricambi e blocchi.'
        : result.compatible ? `Date impostate · consegna compatibile. Fine lavori stimata ${date}.`
          : `Date impostate · consegna a rischio. Prima fine lavori stimata ${date}.`)
    } catch (error) { setCompatible(null); setMessage(error instanceof Error ? error.message : 'Verifica non riuscita.') }
  }}>
    <label>Inizio lavori<input type="date" disabled={locked || saving} value={start} onChange={event => { setStart(event.target.value); clearResult() }} /></label>
    <label>Consegna richiesta<input type="date" disabled={locked || saving} value={delivery} min={start || undefined} onChange={event => { setDelivery(event.target.value); clearResult() }} /></label>
    <button type="submit" disabled={locked || saving}>Verifica e imposta date</button>
    <button type="button" disabled={locked || saving} onClick={() => { onSave('', ''); setStart(''); setDelivery(''); setCompatible(null); setMessage('Programmazione rimossa.') }}>Togli programmazione</button>
    {locked ? <><p role="status">Appuntamento confermato · date bloccate</p><button type="button" disabled={saving} onClick={() => { onSave(start, delivery, 'unlock'); clearResult() }}>Sblocca appuntamento</button></> : <button type="button" disabled={saving || !start || !delivery} onClick={confirm}>Conferma appuntamento</button>}
    {saving && <p role="status">Salvataggio in corso o da completare. Attendi la conferma dell’archivio prima di modificare le date.</p>}
    {forecastConflict && <p role="alert" style={{color:'var(--red)'}}>ATTENZIONE: consegna confermata a rischio o non stimabile. Le date dell’appuntamento restano bloccate.</p>}
    {message && <p role="status" style={{ color: compatible === true ? 'var(--green)' : compatible === false ? 'var(--red)' : undefined }}>{message}</p>}
  </form>
}
