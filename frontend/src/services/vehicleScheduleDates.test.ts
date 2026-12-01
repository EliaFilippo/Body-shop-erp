import { expect, it } from 'vitest'
import { emptyData } from './erp'
import type { Vehicle } from '../types'
import { setVehicleScheduleDates, previewVehicleSchedule } from './vehicleScheduleDates'
it('salva entrambe le date senza cambiare lo stato o la presenza della vettura',()=>{
 const data=structuredClone(emptyData)
 data.vehicles=[{id:'v',status:'in-lavorazione',presentInShop:true,requestedDeliveryDate:''} as Vehicle]
 const next=setVehicleScheduleDates(data,'v','2026-11-19','2026-11-20')
 expect(next.vehicles[0]).toMatchObject({scheduledStartDate:'2026-11-19',requestedDeliveryDate:'2026-11-20',status:'in-lavorazione',presentInShop:true})
 expect(data.vehicles[0].scheduledStartDate).toBeUndefined()
 expect(previewVehicleSchedule(data,'v','2026-11-19','2026-11-20')).toEqual({date:null,compatible:null})
 expect(()=>setVehicleScheduleDates(data,'v','2026-11-20','2026-11-19')).toThrow('consegna')
 expect(setVehicleScheduleDates(next,'v','','').vehicles[0].scheduledStartDate).toBeUndefined()
})

it('conferma e sblocca esplicitamente senza spostare le date',()=>{
 const data=structuredClone(emptyData)
 data.vehicles=[{id:'v',status:'in-lavorazione',requestedDeliveryDate:''} as Vehicle]
 const confirmed=setVehicleScheduleDates(data,'v','2026-12-02','2026-12-02','confirm')
 expect(confirmed.vehicles[0]).toMatchObject({appointmentConfirmed:true,scheduledStartDate:'2026-12-02',requestedDeliveryDate:'2026-12-02'})
 expect(()=>setVehicleScheduleDates(confirmed,'v','2026-12-10','2026-12-10')).toThrow('Sblocca')
 expect(()=>setVehicleScheduleDates(confirmed,'v','','')).toThrow('Sblocca')
 const unlocked=setVehicleScheduleDates(confirmed,'v','','','unlock')
 expect(unlocked.vehicles[0]).toMatchObject({appointmentConfirmed:false,scheduledStartDate:'2026-12-02',requestedDeliveryDate:'2026-12-02'})
 expect(setVehicleScheduleDates(unlocked,'v','','').vehicles[0].scheduledStartDate).toBeUndefined()
 expect(()=>setVehicleScheduleDates(data,'v','','','confirm')).toThrow('entrambe')
})
