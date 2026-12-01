import type { ErpData } from '../types'
import { buildCompletionPlan } from './completionPlanning'

export type AppointmentAction = 'save' | 'confirm' | 'unlock'

export function setVehicleScheduleDates(data: ErpData, vehicleId: string, start: string, delivery: string, action: AppointmentAction = 'save'): ErpData {
  const vehicle = data.vehicles.find(v => v.id === vehicleId)
  if (!vehicle) throw new Error('Vettura non trovata.')
  if (action === 'unlock') return { ...data, vehicles: data.vehicles.map(v => v.id === vehicleId ? { ...v, appointmentConfirmed: false } : v) }
  if (vehicle.appointmentConfirmed && (start !== vehicle.scheduledStartDate || delivery !== vehicle.requestedDeliveryDate)) throw new Error('Sblocca prima l’appuntamento confermato.')
  if (action === 'confirm' && (!start || !delivery)) throw new Error('Inserisci entrambe le date per confermare l’appuntamento.')
  const valid = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value + 'T12:00:00Z')) && new Date(value + 'T12:00:00Z').toISOString().slice(0, 10) === value
  if ((start && !valid(start)) || (delivery && !valid(delivery))) throw new Error('Inserisci date valide.')
  if (Boolean(start) !== Boolean(delivery)) throw new Error('Inserisci entrambe le date, oppure cancella entrambe per togliere la programmazione.')
  if (start && delivery < start) throw new Error('La consegna deve essere successiva o uguale all’inizio lavori.')
  if (!data.vehicles.some(vehicle => vehicle.id === vehicleId)) throw new Error('Vettura non trovata.')
  return { ...data,
    vehicles: data.vehicles.map(vehicle => vehicle.id === vehicleId ? { ...vehicle, scheduledStartDate: start || undefined, requestedDeliveryDate: delivery, appointmentConfirmed: action === 'confirm' || vehicle.appointmentConfirmed || undefined } : vehicle),
    jobs: data.jobs?.map(job => job.vehicleId === vehicleId && !['Consegnata', 'Annullata'].includes(job.status)
      ? { ...job, expectedDeliveryDate: delivery } : job),
  }
}

export function previewVehicleSchedule(data: ErpData, vehicleId: string, start: string, delivery: string, now = new Date().toISOString(), action: AppointmentAction = 'save') {
  const next = setVehicleScheduleDates(data, vehicleId, start, delivery, action)
  const job = next.jobs?.find(job => job.vehicleId === vehicleId && !['Consegnata', 'Annullata'].includes(job.status))
  if (!job) return { date: null, compatible: null }
  const plan = buildCompletionPlan(next, { serverNow: now, entries: [] }, 0)
  const forecast = plan.forecasts.find(item => item.jobId === job.id)
  return { date: forecast?.date ?? null, compatible: forecast?.date ? forecast.date <= delivery : null }
}
