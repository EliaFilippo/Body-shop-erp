import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearCloudSnapshotCache, clearPendingCloudSave, hasPendingCloudSave, markPendingCloudSave, CloudSnapshotConflictError, createCloudSnapshot, loadCloudSnapshot, updateCloudSnapshot } from './cloudSync'
import { emptyData } from './erp'
import { createInvoice } from './finance'
import { canRetryCloudSave } from './cloudSync'
import type { ErpData, Vehicle } from '../types'

const config = { url: 'https://project.supabase.co', anonKey: 'public-key' }
const session = { accessToken: 'token', userId: 'user-1' }

beforeEach(()=>clearCloudSnapshotCache())

describe('sincronizzazione snapshot cloud', () => {
  it('restituisce null quando l’azienda non ha ancora uno snapshot', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('[]', { status: 200 }))
    await expect(loadCloudSnapshot('company-1', session, config, fetcher as unknown as typeof fetch)).resolves.toBeNull()
    expect(String(fetcher.mock.calls[0]?.[0])).toContain('company_id=eq.company-1')
  })

  it('legge e normalizza lo snapshot esistente', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify([{ company_id: 'company-1', revision: 4, payload: emptyData, updated_at: '2026-09-27T10:00:00Z' }])))
    await expect(loadCloudSnapshot('company-1', session, config, fetcher as unknown as typeof fetch)).resolves.toMatchObject({ companyId: 'company-1', revision: 4 })
  })

  it('crea il primo snapshot associandolo all’utente autenticato', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify([{ company_id: 'company-1', revision: 1, payload: emptyData, updated_at: '2026-09-27T10:00:00Z' }]), { status: 201 }))
    await expect(createCloudSnapshot('company-1', emptyData, session, config, fetcher as unknown as typeof fetch)).resolves.toMatchObject({ revision: 1 })
    const request = fetcher.mock.calls[0]?.[1] as RequestInit
    expect(JSON.parse(String(request.body))).toMatchObject({ company_id: 'company-1', revision: 1, updated_by: 'user-1' })
  })

  it('aggiorna solo la revisione attesa', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify([{ company_id: 'company-1', revision: 8, payload: emptyData, updated_at: '2026-09-27T10:00:00Z' }])))
    await expect(updateCloudSnapshot('company-1', 7, emptyData, session, config, fetcher as unknown as typeof fetch)).resolves.toMatchObject({ revision: 8 })
    expect(String(fetcher.mock.calls[0]?.[0])).toContain('/rpc/erp_update_snapshot_sections')
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).p_expected_revision).toBe(7)
  })

  it('segnala un conflitto se un altro dispositivo ha già salvato', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('[]', { status: 200 }))
    await expect(updateCloudSnapshot('company-1', 7, emptyData, session, config, fetcher as unknown as typeof fetch)).rejects.toBeInstanceOf(CloudSnapshotConflictError)
  })

  it.each(['lettura', 'creazione', 'aggiornamento'] as const)('spiega in italiano un errore di permessi durante la %s', async (operation) => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ code: '42501', message: 'permission denied for table erp_snapshots' }), { status: 403 }))
    const request = operation === 'lettura'
      ? loadCloudSnapshot('company-1', session, config, fetcher)
      : operation === 'creazione'
        ? createCloudSnapshot('company-1', emptyData, session, config, fetcher)
        : updateCloudSnapshot('company-1', 1, emptyData, session, config, fetcher)
    await expect(request).rejects.toThrow('Accesso ai dati cloud negato. Occorre verificare i permessi del gestionale su Supabase.')
  })

  it('distingue una sessione scaduta da un problema di permessi', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ code: 'PGRST301', message: 'JWT expired' }), { status: 401 }))
    await expect(loadCloudSnapshot('company-1', session, config, fetcher)).rejects.toThrow('La sessione cloud non è valida o è scaduta. Accedi di nuovo al gestionale.')
  })

  it.each(['Service unavailable', JSON.stringify({ message: 'database temporarily unavailable' })])('non mostra errori tecnici in inglese se il servizio non è disponibile', async (body) => {
    const fetcher = vi.fn(async () => new Response(body, { status: 503 }))
    await expect(loadCloudSnapshot('company-1', session, config, fetcher)).rejects.toThrow('Sincronizzazione cloud non riuscita (errore 503). Riprova tra poco.')
  })
})

it('un invio vecchio non cancella il segnale delle modifiche successive e le aziende sono isolate',()=>{
 localStorage.clear()
 const first=markPendingCloudSave('a');const second=markPendingCloudSave('a')
 clearPendingCloudSave('a',first)
 expect(hasPendingCloudSave('a')).toBe(true)
 expect(hasPendingCloudSave('b')).toBe(false)
 clearPendingCloudSave('a',second)
 expect(hasPendingCloudSave('a')).toBe(false)
})

it('non ritrasmette lo storico immutato e non dipende dall’ordine delle proprietà JSON',async()=>{
 const loaded={...structuredClone(emptyData),operatorProgramHistory:[{id:'h',date:'today',reason:'audit',programs:[],revision:1,generatedAt:'now'}]}
 const fetcher=vi.fn(async(_url:RequestInfo|URL,init?:RequestInit)=>new Response(JSON.stringify(init?.method==='POST'?[{company_id:'company-1',revision:8,updated_at:'now'}]:[{company_id:'company-1',revision:7,payload:loaded,updated_at:'before'}])))
 await loadCloudSnapshot('company-1',session,config,fetcher)
 const changed=structuredClone(loaded);changed.operatorProgramHistory=[{generatedAt:'now',revision:1,programs:[],reason:'audit',date:'today',id:'h'}];changed.customers=[{id:'new'} as typeof changed.customers[number]]
 const saved=await updateCloudSnapshot('company-1',7,changed,session,config,fetcher)
 const body=JSON.parse(String(fetcher.mock.calls[1][1]?.body))
 expect(body.p_changes).toEqual({customers:[{id:'new'}]})
 expect(saved.payload).toEqual(changed)
 expect(loaded.customers).toEqual([])
})
it('un invio fallito non avanza la base confermata né perde modifiche al tentativo successivo',async()=>{
 const fetcher=vi.fn(async(_url:RequestInfo|URL,init?:RequestInit)=>new Response(JSON.stringify(init?.method==='POST'?{message:'timeout'}:[{company_id:'company-1',revision:7,payload:emptyData}]),{status:init?.method==='POST'?500:200}))
 await loadCloudSnapshot('company-1',session,config,fetcher)
 const changed={...structuredClone(emptyData),customers:[{id:'new'} as typeof emptyData.customers[number]]}
 await expect(updateCloudSnapshot('company-1',7,changed,session,config,fetcher)).rejects.toThrow('errore 500')
 await expect(updateCloudSnapshot('company-1',7,changed,session,config,fetcher)).rejects.toThrow('errore 500')
 expect(JSON.parse(String(fetcher.mock.calls[2][1]?.body)).p_changes.customers).toEqual([{id:'new'}])
})

it('recognizes a committed save whose response was lost without writing it twice',async()=>{
 const changed={...structuredClone(emptyData),customers:[{id:'new'} as typeof emptyData.customers[number]]}
 const fetcher=vi.fn(async(_url:RequestInfo|URL,init?:RequestInit)=>new Response(JSON.stringify(init?.method==='POST'?[]:[{company_id:'company-1',revision:8,payload:{...changed,dbRevision:999},updated_at:'now'}])))
 const saved=await updateCloudSnapshot('company-1',7,changed,session,config,fetcher)
 expect(saved.revision).toBe(8)
 expect(fetcher.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1)
})

it('does not write a new cloud revision when only local bookkeeping changed',async()=>{
 const fetcher=vi.fn(async()=>Response.json([{company_id:'company-1',revision:7,payload:emptyData}]))
 await loadCloudSnapshot('company-1',session,config,fetcher)
 const saved=await updateCloudSnapshot('company-1',7,{...structuredClone(emptyData),dbRevision:999,dbUpdatedAt:'now',productionPlanningSampleAt:'2026-12-14T08:00:00Z'},session,config,fetcher)
 expect(fetcher).toHaveBeenCalledTimes(1)
 expect(saved.revision).toBe(7)
})
it('isolates the acknowledged baseline from returned snapshots without cloning unchanged history again',async()=>{
 const loaded={...structuredClone(emptyData),operatorProgramHistory:[{id:'private-history',date:'today',reason:'audit',programs:[],revision:1,generatedAt:'now'}]}
 let revision=7
 const fetcher=vi.fn(async(_url:RequestInfo|URL,init?:RequestInit)=>Response.json(init?.method==='POST'?[{company_id:'company-1',revision:++revision}]:[{company_id:'company-1',revision,payload:loaded}]))
 await loadCloudSnapshot('company-1',session,config,fetcher)
 const first=await updateCloudSnapshot('company-1',7,{...structuredClone(loaded),customers:[{id:'new'} as never]},session,config,fetcher)
 first.payload.operatorProgramHistory![0].reason='changed by caller'
 first.payload.customers[0].name='changed by caller'
 await updateCloudSnapshot('company-1',8,first.payload,session,config,fetcher)
 const body=JSON.parse(String(fetcher.mock.calls[2][1]?.body))
 expect(body.p_changes.operatorProgramHistory[0].reason).toBe('changed by caller')
 expect(body.p_changes.customers[0].name).toBe('changed by caller')
})

it('non sovrascrive una fattura cumulativa da un secondo dispositivo (#255)', async () => {
  const vehicle = (id: string): Vehicle => ({
    id, customerId: 'c1', plate: `AA${id}BB`, make: 'Alfa Romeo', model: 'Giulia',
    color: 'Nero', year: '2024', vin: `VIN${id}`, mileage: '10000', status: 'Consegnata',
    coneNumber: null, estimatedHours: 10, workedHours: 8, plannedEntryDate: '2026-03-01',
    requestedDeliveryDate: '2026-03-10', calculatedDeliveryDate: '2026-03-10',
    expectedRevenue: 1000, expectedMargin: 300, partsStatus: 'Disponibili', blockReason: '',
    manualPlanningDate: '2026-03-01', billingStatus: 'Da fatturare', createdAt: '2026-03-01T00:00:00Z',
  })
  const input = { customerId: 'c1', number: 'CUM-255', issueDate: '2026-03-10' }
  const base: ErpData = {
    ...structuredClone(emptyData),
    customers: [{ id: 'c1', type: 'Privato', name: 'Cliente test', phone: '', email: '',
      taxId: '', address: '', usualPaymentMethod: 'R.I.B.A.', paymentDays: 30,
      createdAt: '2026-03-01T00:00:00Z' }],
    vehicles: ['1', '2', '3'].map(vehicle),
  }
  let server = createInvoice(base, { ...input, vehicleIds: ['1'] })
  let revision = 7
  // Model the RPC's compare-and-swap contract; no real backend or real data.
  const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json([{ company_id: 'company-1', revision, payload: server }])
    const body = JSON.parse(String(init.body))
    if (body.p_expected_revision !== revision) return Response.json([])
    server = { ...server, ...body.p_changes }
    for (const key of body.p_remove_keys) delete (server as unknown as Record<string, unknown>)[key]
    return Response.json([{ company_id: 'company-1', revision: ++revision }])
  })
  const secondSession = { accessToken: 'token-2', userId: 'user-2' }
  const first = (await loadCloudSnapshot('company-1', session, config, fetcher))!
  const second = (await loadCloudSnapshot('company-1', secondSession, config, fetcher))!
  const a = createInvoice(first.payload, { ...input, vehicleIds: ['2'] })
  const b = createInvoice(second.payload, { ...input, vehicleIds: ['3'] })
  await updateCloudSnapshot('company-1', first.revision, a, session, config, fetcher)
  const beforeConflict = structuredClone(server)
  await expect(updateCloudSnapshot('company-1', second.revision, b, secondSession, config, fetcher))
    .rejects.toBeInstanceOf(CloudSnapshotConflictError)
  expect(canRetryCloudSave(new CloudSnapshotConflictError())).toBe(false)
  expect(server).toEqual(beforeConflict)
  expect(revision).toBe(8)
  const refreshed = (await loadCloudSnapshot('company-1', secondSession, config, fetcher))!
  const retried = createInvoice(refreshed.payload, { ...input, vehicleIds: ['3'] })
  await updateCloudSnapshot('company-1', refreshed.revision, retried, secondSession, config, fetcher)
  expect(server.invoices).toHaveLength(1)
  expect(server.invoices[0].lines.map(line => line.vehicleId)).toEqual(['1', '2', '3'])
  expect(server.vehicles.every(v => v.invoiceId === server.invoices[0].id)).toBe(true)
  expect(server.financialEvents.filter(event => event.invoiceId === server.invoices[0].id)).toHaveLength(3)
  expect(revision).toBe(9)
})
