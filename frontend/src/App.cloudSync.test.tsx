import { publishProductionJobs } from './services/liveProduction'
import { persistCloudSession } from './services/cloudSession'
import { bootstrapCloudCompany } from './services/cloudAuth'
vi.mock('./features/production/ProductionControlPanel', () => ({ ProductionControlPanel: () => null }))
import 'fake-indexeddb/auto'
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { emptyData } from './services/erp'
import { restoreCloudDatabase, listLocalCheckpoints, readLocalCheckpoint, DB_NAME, loadDatabase, saveDatabase } from './services/database'
import { markPendingCloudSave, createCloudSnapshot, loadCloudSnapshot, updateCloudSnapshot, type CloudSnapshot } from './services/cloudSync'

vi.mock('./services/liveProduction',async(importOriginal)=>({...await importOriginal<typeof import('./services/liveProduction')>(),publishProductionJobs:vi.fn(async()=>[] as string[])}))

const pendingSaves = vi.hoisted(() => [] as Promise<void>[])
vi.mock('./services/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./services/database')>()
  return {
    ...actual,
    restoreCloudDatabase: vi.fn(actual.restoreCloudDatabase),
    saveDatabase: (...args: Parameters<typeof actual.saveDatabase>) => {
      const result = actual.saveDatabase(...args)
      pendingSaves.push(result)
      return result
    },
  }
})

vi.mock('./services/cloudAuth', async (importOriginal) => ({
  ...await importOriginal<typeof import('./services/cloudAuth')>(),
  getCloudAuthConfig: () => ({ url: 'https://supabase.example.test', anonKey: 'test-public-key' }),
  bootstrapCloudCompany: vi.fn(async () => ({ companyId: 'company-1', companyName: 'Carrozzeria di prova', role: 'owner' })),
}))

vi.mock('./services/cloudSync', async (importOriginal) => ({
  ...await importOriginal<typeof import('./services/cloudSync')>(),
  loadCloudSnapshot: vi.fn(),
  createCloudSnapshot: vi.fn(),
  updateCloudSnapshot: vi.fn(),
}))

const session = { accessToken: 'test-token', refreshToken: 'test-refresh', userId: 'user-1', email: 'prova@example.test', expiresIn: 3600 }
const customer = { id: 'customer-cloud', type: 'Privato' as const, name: 'Cliente cloud', phone: '123', email: '', taxId: '', address: '', createdAt: '2026-09-27T10:00:00Z' }

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn(async () => {
    throw new Error('La rete è disabilitata nei test della dashboard.')
  }))
  vi.clearAllMocks()
  vi.mocked(publishProductionJobs).mockReset().mockResolvedValue([])
  localStorage.clear()
  sessionStorage.clear()
  sessionStorage.setItem('body-shop-erp.cloud-session.v1', JSON.stringify(session))
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })
  const local = structuredClone(emptyData)
  local.dbRevision = 11
  await saveDatabase(local)
  let remote: CloudSnapshot = {
    companyId: 'company-1', revision: 3, updatedAt: '2026-09-27T10:00:00Z',
    payload: { ...structuredClone(emptyData), dbRevision: 10, customers: [customer] },
  }
  vi.mocked(loadCloudSnapshot).mockImplementation(async () => structuredClone(remote))
  vi.mocked(updateCloudSnapshot).mockImplementation(async (_company, revision, payload) => {
    remote = { ...remote, revision: revision + 1, payload: structuredClone(payload) }
    return structuredClone(remote)
  })
  vi.mocked(createCloudSnapshot).mockImplementation(async (_company, payload) => ({ ...remote, revision: 1, payload }))
})

afterEach(async () => {
  cleanup()
  await act(async () => { await Promise.allSettled(pendingSaves) })
  pendingSaves.length = 0
  vi.unstubAllGlobals()
})

describe('avvio e salvataggio cloud', () => {
  it('mostra Operaio e rende visibile il passaggio ad Artigiano nella dashboard', async () => {
    const remote = (await loadCloudSnapshot('company-1', session, { url: 'https://supabase.example.test', anonKey: 'test-public-key' }))!
    remote.payload.plannerSettings.operators = [{ id: 'test-op', name: 'Operatore di prova', dailyHours: 8, active: true }]
    vi.mocked(loadCloudSnapshot).mockResolvedValue(remote)
    render(<App />)
    const role = await screen.findByRole('button', { name: 'Artigiano · Operatore di prova' })
    expect(role).toHaveTextContent('Operaio')
    expect(role).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(role)
    expect(role).toHaveTextContent('✓ Artigiano')
    expect(role).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(role)
    expect(role).toHaveTextContent('Operaio')
    expect(role).toHaveAttribute('aria-pressed', 'false')
  })

  it('carica il cloud con revisione locale 12 e payload remoto 10, anche in StrictMode', async () => {
    render(<StrictMode><App /></StrictMode>)
    expect(await screen.findByText('Archivio sincronizzato dal cloud.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clienti' }))
    expect(await screen.findByText('Cliente cloud')).toBeInTheDocument()
    expect((await loadDatabase()).customers).toEqual([customer])
    expect(screen.queryByText(/conflitto revisione/)).not.toBeInTheDocument()
  })

  it('non cancella inserimenti locali assenti dal cloud all’apertura',async()=>{
    const local=await loadDatabase()
    local.customers.push({...customer,id:'morning-local',name:'Inserimento mattina'})
    await saveDatabase(local)
    render(<App />)
    expect(await screen.findByRole('alert')).toHaveTextContent('inserimenti assenti dal cloud')
    expect((await loadDatabase()).customers.some(c=>c.id==='morning-local')).toBe(true)
    expect(updateCloudSnapshot).not.toHaveBeenCalled()
    expect(screen.getByRole('button',{name:'Cerca copie su questo dispositivo'})).toBeInTheDocument()
  })

  it('recupera gli inserimenti locali senza sostituire i clienti già presenti nel cloud',async()=>{
    const local=await loadDatabase()
    local.customers.push({...customer,id:'morning-local',name:'Inserimento mattina'})
    await saveDatabase(local)
    render(<App />)
    await screen.findByRole('alert')
    fireEvent.click(screen.getByRole('button',{name:'Cerca copie su questo dispositivo'}))
    fireEvent.click(await screen.findByRole('button',{name:/Archivio attuale/}))
    fireEvent.click(await screen.findByRole('button',{name:'Recupera inserimenti mancanti'}))
    await waitFor(()=>expect(vi.mocked(updateCloudSnapshot).mock.calls.some(([, , payload])=>payload.customers.some(c=>c.id==='morning-local')&&payload.customers.some(c=>c.id===customer.id))).toBe(true))
    await waitFor(async()=>expect((await loadDatabase()).customers.map(c=>c.id).sort()).toEqual([customer.id,'morning-local'].sort()))
  })

  it('conserva una modifica non inviata anche quando i record hanno gli stessi identificativi',async()=>{
    const local=await loadDatabase()
    local.customers=[{...customer,name:'Modifica senza rete'}]
    await saveDatabase(local)
    markPendingCloudSave('company-1')
    render(<App />)
    expect(await screen.findByRole('alert')).toHaveTextContent('modifiche locali non confermate')
    expect((await loadDatabase()).customers[0].name).toBe('Modifica senza rete')
    expect(updateCloudSnapshot).not.toHaveBeenCalled()
  })

  it('riconosce una conferma cloud già riuscita prima della chiusura del browser',async()=>{
    const local=await loadDatabase()
    local.customers=[customer]
    await saveDatabase(local)
    const persisted=await loadDatabase()
    vi.mocked(loadCloudSnapshot).mockResolvedValue({companyId:'company-1',revision:14,updatedAt:'',payload:{...persisted,dbRevision:1}})
    markPendingCloudSave('company-1')
    render(<App />)
    expect(await screen.findByText('Archivio sincronizzato dal cloud.')).toBeInTheDocument()
  })

  it('apre il gestionale per il reinserimento manuale e conserva automaticamente i dati locali in una copia',async()=>{
    const local=await loadDatabase()
    local.customers.push({...customer,id:'missing-morning',name:'Da conservare nella copia'})
    await saveDatabase(local)
    markPendingCloudSave('company-1')
    render(<App />)
    await screen.findByRole('alert')
    fireEvent.click(screen.getByRole('button',{name:'Apri gestionale e reinserisci le vetture'}))
    expect(await screen.findByText(/Gestionale pronto: puoi reinserire/)).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Nuova vettura' }, { timeout: 4000 })).toBeInTheDocument()
    const copies=await listLocalCheckpoints()
    const archived=copies.find(copy=>copy.key.includes('prima-riapertura-manuale'))
    expect(archived).toBeDefined()
    expect((await readLocalCheckpoint(archived!.key)).customers.some(c=>c.id==='missing-morning')).toBe(true)
    expect((await loadDatabase()).customers.some(c=>c.id===customer.id)).toBe(true)
    expect(vi.mocked(updateCloudSnapshot).mock.calls.every(([, , payload])=>!payload.customers.some(c=>c.id==='missing-morning'))).toBe(true)
  })

  it('un rinnovo dell’accesso non ricarica l’archivio né cancella la bozza in compilazione',async()=>{
    render(<App />)
    await screen.findByText('Archivio sincronizzato dal cloud.')
    const restores=vi.mocked(restoreCloudDatabase).mock.calls.length
    fireEvent.click(screen.getByRole('button',{name:'Nuovo cliente'}))
    fireEvent.change(screen.getByLabelText('Nome / ragione sociale'),{target:{value:'Bozza da conservare'}})
    await act(async()=>persistCloudSession({...session,accessToken:'renewed-access',refreshToken:'rotated-refresh'},'office',{url:'https://supabase.example.test',anonKey:'test-public-key'}))
    expect(screen.getByLabelText('Nome / ragione sociale')).toHaveValue('Bozza da conservare')
    expect(vi.mocked(restoreCloudDatabase).mock.calls.length).toBe(restores)
    expect(screen.queryByRole('button',{name:'Accedi'})).not.toBeInTheDocument()
  })

  it('attende il caricamento cloud prima di aprire le modifiche e avviare autosave', async () => {
    let resolveRemote!: (value: CloudSnapshot | null) => void
    vi.mocked(loadCloudSnapshot).mockReturnValue(new Promise((resolve) => { resolveRemote = resolve }))
    render(<App />)
    await waitFor(() => expect(loadCloudSnapshot).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: 'Nuovo cliente' })).not.toBeInTheDocument()
    expect((await loadDatabase()).dbRevision).toBe(12)
    expect(updateCloudSnapshot).not.toHaveBeenCalled()
    await act(async () => resolveRemote(null))
    await screen.findByRole('button', { name: 'Nuovo cliente' })
    expect(createCloudSnapshot).toHaveBeenCalledOnce()
  })

  it('consente di riprovare dopo un errore iniziale senza modificare l’archivio locale', async () => {
    vi.mocked(loadCloudSnapshot).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    render(<App />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Il browser non riesce a raggiungere l’archivio cloud.')
    expect((await loadDatabase()).dbRevision).toBe(12)
    fireEvent.click(screen.getByRole('button', { name: 'Riprova sincronizzazione' }))
    expect(await screen.findByText('Archivio sincronizzato dal cloud.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('riprova anche il collegamento all’azienda quando la prima richiesta fallisce', async () => {
    vi.mocked(bootstrapCloudCompany).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    render(<App />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Il browser non riesce a raggiungere l’archivio cloud.')
    expect(loadCloudSnapshot).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Riprova sincronizzazione' }))
    expect(await screen.findByText('Archivio sincronizzato dal cloud.')).toBeInTheDocument()
    expect(bootstrapCloudCompany).toHaveBeenCalledTimes(2)
  })

  it('riprende gli invii dopo un errore e ricarica il cliente dal cloud con un archivio locale vuoto', async () => {
    vi.mocked(updateCloudSnapshot).mockRejectedValueOnce(new Error('Invio temporaneamente non riuscito.'))
    const app = render(<App />)
    expect(await screen.findByText('Invio temporaneamente non riuscito.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Nuovo cliente' }))
    fireEvent.change(screen.getByLabelText('Nome / ragione sociale'), { target: { value: 'Cliente salvato online' } })
    fireEvent.change(screen.getByLabelText('Telefono'), { target: { value: '456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salva cliente' }))
    await waitFor(() => expect(vi.mocked(updateCloudSnapshot).mock.calls.some(([, , payload]) => payload.customers.some((item) => item.name === 'Cliente salvato online'))).toBe(true))
    app.unmount()
    await act(async () => { await Promise.allSettled(pendingSaves) })
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(DB_NAME)
      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error)
    })
    localStorage.removeItem('body-shop-erp.pending-cloud-save.v1:company-1')
    render(<App />)
    expect(await screen.findByText('Archivio sincronizzato dal cloud.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clienti' }))
    expect(await screen.findByText('Cliente salvato online')).toBeInTheDocument()
  })

  it('mostra un conflitto reale di un’altra scheda senza sovrascriverne i dati', async () => {
    vi.mocked(loadCloudSnapshot).mockImplementationOnce(async () => {
      const changed = await loadDatabase()
      changed.customers.push({ ...customer, id: 'other-tab', name: 'Cliente altra scheda' })
      await saveDatabase(changed)
      return { companyId: 'company-1', revision: 3, updatedAt: '', payload: structuredClone(emptyData) }
    })
    render(<App />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Le modifiche sono conservate')
    expect((await loadDatabase()).customers[0].name).toBe('Cliente altra scheda')
    expect(updateCloudSnapshot).not.toHaveBeenCalled()
  })

  it('invia subito vettura e modifiche al cloud, conserva coni e consegna su un altro archivio', async () => {
    const app = render(<App />)
    await screen.findByText('Archivio sincronizzato dal cloud.')
    await waitFor(() => expect(updateCloudSnapshot).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'Nuova vettura' }))
    fireEvent.change(screen.getByLabelText('Cliente'), { target: { value: customer.id } })
    fireEvent.change(screen.getByLabelText('Targa'), { target: { value: 'CL123UD' } })
    fireEvent.change(screen.getByLabelText('Marca'), { target: { value: 'Fiat' } })
    fireEvent.change(screen.getByLabelText('Modello'), { target: { value: 'Panda' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salva vettura' }))
    await screen.findByText('Vettura salvata')
    const latestRemote = async () => (await loadCloudSnapshot('company-1', session, { url: 'https://supabase.example.test', anonKey: 'test-public-key' }))!.payload
    await waitFor(async () => expect((await latestRemote()).vehicles).toEqual([
      expect.objectContaining({ plate: 'CL123UD', model: 'Panda' }),
    ]))

    fireEvent.click(await screen.findByRole('button', { name: 'Modifica vettura' }))
    fireEvent.change(screen.getByLabelText('Modello'), { target: { value: 'Panda Hybrid' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salva vettura' }))
    await waitFor(async () => expect((await latestRemote()).vehicles[0].model).toBe('Panda Hybrid'))

    fireEvent.change(screen.getByRole('combobox', { name: 'Stato vettura CL123UD' }), { target: { value: 'da-pianificare' } })
    await waitFor(async () => expect((await latestRemote()).vehicles[0].coneNumber).toBe(1))
    const send = vi.mocked(updateCloudSnapshot).getMockImplementation()!
    let acknowledgeDelivery!: () => void
    const deliveryAcknowledged = new Promise<void>(resolve => { acknowledgeDelivery = resolve })
    vi.mocked(updateCloudSnapshot).mockImplementation(async (...args) => {
      if (args[2].vehicles.some(vehicle => vehicle.plate === 'CL123UD' && vehicle.status === 'consegnata')) {
        await deliveryAcknowledged
      }
      return send(...args)
    })
    fireEvent.change(screen.getByRole('combobox', { name: 'Stato vettura CL123UD' }), { target: { value: 'consegnata' } })
    expect(screen.getByText('· Consegna in attesa di conferma')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Guadagno alla consegna · CL123UD' })).not.toBeInTheDocument()
    await waitFor(async () => expect((await loadDatabase()).vehicles[0]).toMatchObject({ status: 'consegnata', coneNumber: null }))
    expect((await latestRemote()).vehicles[0].status).toBe('da-pianificare')
    acknowledgeDelivery()
    expect(await screen.findByRole('heading', { name: 'Guadagno alla consegna · CL123UD' })).toBeInTheDocument()
    await waitFor(async () => {
      const remote = await latestRemote()
      expect(remote.vehicles[0]).toMatchObject({ status: 'consegnata', coneNumber: null })
      expect(remote.coneHistory).toEqual(expect.arrayContaining([
        expect.objectContaining({ action: 'Assegnato', coneNumber: 1 }),
        expect.objectContaining({ action: 'Liberato', coneNumber: 1 }),
      ]))
    })

    app.unmount()
    await act(async () => { await Promise.allSettled(pendingSaves) })
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(DB_NAME)
      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error)
    })
    // A different device has its own pending-save metadata as well as its own IndexedDB.
    localStorage.removeItem('body-shop-erp.pending-cloud-save.v1:company-1')
    render(<App />)
    await screen.findByText('Archivio sincronizzato dal cloud.')
    fireEvent.click(screen.getByRole('button', { name: 'Storico veicoli' }))
    expect(await screen.findByText('CL123UD')).toBeInTheDocument()
    expect((await loadDatabase()).vehicles[0]).toMatchObject({ model: 'Panda Hybrid', status: 'consegnata', coneNumber: null })
  })

  it('invia anche il cliente salvato esplicitamente dalla schermata Accettazione', async () => {
    render(<App />)
    await screen.findByText('Archivio sincronizzato dal cloud.')
    await waitFor(() => expect(updateCloudSnapshot).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'Accettazione' }))
    const customerPanel = screen.getByRole('heading', { name: 'Cliente' }).closest<HTMLElement>('.panel.table-panel')!
    fireEvent.click(within(customerPanel).getByRole('button', { name: 'Inserisci manualmente' }))
    fireEvent.change(screen.getByLabelText('Nome / ragione sociale'), { target: { value: 'Cliente accettazione cloud' } })
    fireEvent.change(screen.getByLabelText('Telefono'), { target: { value: '789' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salva cliente' }))
    await screen.findByText('Cliente salvato')
    await waitFor(() => expect(vi.mocked(updateCloudSnapshot).mock.calls.some(([, , payload]) =>
      payload.customers.some((item) => item.name === 'Cliente accettazione cloud'),
    )).toBe(true))
  })

  it('segnala un invio vettura fallito, conserva il salvataggio locale e riprende al successivo', async () => {
    render(<App />)
    await screen.findByText('Archivio sincronizzato dal cloud.')
    await waitFor(() => expect(updateCloudSnapshot).toHaveBeenCalled())
    vi.mocked(updateCloudSnapshot).mockRejectedValueOnce(new Error('Connessione cloud interrotta.'))
    fireEvent.click(screen.getByRole('button', { name: 'Nuova vettura' }))
    fireEvent.change(screen.getByLabelText('Cliente'), { target: { value: customer.id } })
    fireEvent.change(screen.getByLabelText('Targa'), { target: { value: 'RT123RY' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salva vettura' }))
    await screen.findByText('Connessione cloud interrotta.')
    expect((await loadDatabase()).vehicles[0].plate).toBe('RT123RY')
    fireEvent.click(await screen.findByRole('button', { name: 'Modifica vettura' }, { timeout: 4000 }))
    fireEvent.change(screen.getByLabelText('Marca'), { target: { value: 'Fiat' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salva vettura' }))
    await waitFor(async () => {
      const remote = await loadCloudSnapshot('company-1', session, { url: 'https://supabase.example.test', anonKey: 'test-public-key' })
      expect(remote!.payload.vehicles).toEqual([expect.objectContaining({ plate: 'RT123RY', make: 'Fiat' })])
    })
  })
})

it('retries a locally saved vehicle on reconnection without another edit',async()=>{
 render(<App />)
 await screen.findByText('Archivio sincronizzato dal cloud.')
 await waitFor(()=>expect(updateCloudSnapshot).toHaveBeenCalled())
 vi.mocked(updateCloudSnapshot).mockRejectedValueOnce(new TypeError('Rete assente'))
 fireEvent.click(screen.getByRole('button',{name:'Nuova vettura'}))
 fireEvent.change(screen.getByLabelText('Cliente'),{target:{value:customer.id}})
 fireEvent.change(screen.getByLabelText('Targa'),{target:{value:'ON123LN'}})
 fireEvent.click(screen.getByRole('button',{name:'Salva vettura'}))
 await screen.findByText('Rete assente')
 expect(screen.getByRole('status',{name:'Stato salvataggio'})).toHaveTextContent('in attesa del cloud')
 expect((await loadDatabase()).vehicles[0].plate).toBe('ON123LN')
 fireEvent(window,new Event('online'))
 await waitFor(()=>expect(screen.getByRole('status',{name:'Stato salvataggio'})).toHaveTextContent('Sincronizzato nel cloud'))
 expect(localStorage.getItem('body-shop-erp.pending-cloud-save.v1:company-1')).toBeNull()
})
it('retries tablet publication separately without repeating the cloud archive write',async()=>{
 vi.mocked(publishProductionJobs).mockRejectedValueOnce(new TypeError('Tablet non raggiungibili'))
 render(<App />)
 await screen.findByText('Archivio sincronizzato dal cloud.')
 await waitFor(()=>expect(screen.getByRole('status',{name:'Stato salvataggio'})).toHaveTextContent('Pubblicazione sui tablet da completare'))
 const writes=vi.mocked(updateCloudSnapshot).mock.calls.length
 fireEvent.click(screen.getByRole('button',{name:'Riprova pubblicazione tablet'}))
 await waitFor(()=>expect(screen.getByRole('status',{name:'Stato salvataggio'})).toHaveTextContent('Lavori pubblicati sui tablet'))
 expect(updateCloudSnapshot).toHaveBeenCalledTimes(writes)
})

it('shows fast estimates in the confirmed and pending queues without fabricating intake sheets',async()=>{
 const payload={...structuredClone(emptyData),customers:[customer],estimates:[
  {id:'fast-approved',number:'FAST-1',date:'2026-10-31',customerId:customer.id,plate:'AA111AA',companyName:customer.name,contactName:'',notes:'',status:'Approvato',lines:[],taxableAmount:100,vatAmount:22,total:122,history:[],createdAt:'2026-10-31T08:00:00Z',updatedAt:'2026-10-31T08:00:00Z'},
  {id:'fast-draft',number:'DRAFT-1',date:'2026-10-31',customerId:customer.id,plate:'BB222BB',companyName:customer.name,contactName:'',notes:'',status:'Bozza',lines:[],taxableAmount:100,vatAmount:22,total:122,history:[],createdAt:'2026-10-31T08:00:00Z',updatedAt:'2026-10-31T08:00:00Z'},
 ]} as typeof emptyData
 vi.mocked(loadCloudSnapshot).mockResolvedValue({companyId:'company-1',revision:3,updatedAt:'',payload})
 render(<App />)
 await screen.findByText('Archivio sincronizzato dal cloud.')
 fireEvent.click(screen.getByRole('button',{name:'Pratiche confermate'}))
 expect(await screen.findByRole('heading',{name:'AA111AA · FAST-1'})).toBeInTheDocument()
 expect(screen.queryByText('Nessuna pratica confermata.')).not.toBeInTheDocument()
 fireEvent.click(screen.getByRole('button',{name:'Apri preventivo / commessa'}))
 await waitFor(()=>expect(screen.getByRole('heading',{level:1})).toHaveTextContent('Preventivi'))
 fireEvent.click(screen.getByRole('button',{name:'Pratiche da confermare'}))
 expect(await screen.findByRole('heading',{name:'BB222BB · DRAFT-1'})).toBeInTheDocument()
 expect((await loadDatabase()).acceptances??[]).toHaveLength(0)
})
