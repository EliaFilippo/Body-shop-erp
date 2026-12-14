import { useCloudSessionRenewal } from '../../hooks/useCloudSessionRenewal'
import { authenticatedCloudFetch, persistCloudSession, readStoredCloudSession, clearCloudSession } from '../../services/cloudSession'
import { ContinueDay } from './ContinueDay'
import { TabletEfficiency } from './OperationalEfficiency'
import { OperatorActivities } from './OperatorActivities'
import { phaseDisplayName } from '../../services/workCycle'
import { panelTaskDescription } from '../../services/eliasPriceList'
import { ProductionControlPanel } from './ProductionControlPanel'
import { PhaseNotices, useTabletNotices } from './PhaseNotices'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CloudAuthSession } from '../../services/cloudAuth'
import { getCloudAuthConfig, signInWithPassword, signOutCloud } from '../../services/cloudAuth'
import { loadProductionArchive, type ProductionArchiveSnapshot } from '../../services/productionArchive'
import { syncConfirmedProductionJobs, liveTimeAlert, liveCountdown, prepareLiveJob, productionRpc, type LiveFeed, type LivePhase } from '../../services/liveProduction'
import './liveProduction.css'
import { EmployeeHours, HoursTotals } from './EmployeeHours'
import { MonthlyEmployeeHours } from './MonthlyEmployeeHours'
import { OperatorPinAdmin, OperatorPinLogin, TabletPairingSetup } from './OperatorPinAccess'
import { readTabletPairing } from '../../services/operatorPin'
import { InstallApp } from '../install/InstallApp'

const config = getCloudAuthConfig()
function storedSession(): CloudAuthSession | null {return config?readStoredCloudSession('production',config):null}
const clockText = (seconds: number | null) => {
  if (seconds === null) return '—'
  const value = Math.max(0, Math.floor(seconds))
  return `${Math.floor(value / 3600)}:${String(Math.floor(value / 60) % 60).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`
}

function PhaseTimes({ phase, elapsed, office }: { phase: LivePhase; elapsed: number; office: boolean }) {
  const standard = phase.standardClock
  const assigned = standard && standard.totalMinutes > 0 ? Math.round(standard.totalMinutes * 60) : null
  const operatorTimes = phase.operatorTimes ?? []
  const used = operatorTimes.map(time => ({
    ...time, duration: clockText(time.seconds + (time.running ? elapsed : 0)),
  }))

  return <>
    <p>Tempo assegnato dall’ufficio: <strong>{assigned === null ? 'Non assegnato' : clockText(assigned)}</strong>
      {assigned !== null && phase.sharedAssignedTime && <> · Condiviso tra fasi{standard?.label && ` (${standard.label})`}</>}
    </p>
    {!office && <p>Tempo utilizzato da te: <strong>{used[0]?.duration ?? (phase.operatorTimes ? clockText(0) : 'Da aggiornare')}</strong></p>}
    {office && <p>Tempo utilizzato per operatore: <strong>{used.length
      ? used.map(time => `${time.name} · ${time.duration}`).join(', ')
      : phase.operatorTimes ? 'Nessun tempo registrato' : 'Da aggiornare'}</strong></p>}
  </>
}

export function LiveProductionPage() {
  const [tabletPairing,setTabletPairing] = useState(readTabletPairing)
  const [session, setSession] = useState(storedSession)
  const [companyId, setCompanyId] = useState('')
  const [feed, setFeed] = useState<LiveFeed | null>(null)
  const [snapshot, setSnapshot] = useState<ProductionArchiveSnapshot | null>(null)
  const [error, setError] = useState('')
  const [jobActionError, setJobActionError] = useState<{jobId:string; message:string} | null>(null)
  const [publicationWarning,setPublicationWarning]=useState('')
  const [busy, setBusy] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [selectionMode,setSelectionMode] = useState<'automatic'|'manual'>('manual')
  const [vehicleSearch,setVehicleSearch]=useState('')
  const [vehiclePage, setVehiclePage] = useState(0)
  const [adminOpen, setAdminOpen] = useState(false)
  const [manualVehicleId, setManualVehicleId] = useState<string | null>(null)
  const [phaseChoices, setPhaseChoices] = useState<Record<string, string>>({})
  const [openedEarlyTaskId, setOpenedEarlyTaskId] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const tabletNotices = useTabletNotices(companyId, session, config, feed?.jobs.map(job => job.jobId) ?? [])
  useCloudSessionRenewal(session,config,next=>setSession(current=>current?.userId===next.userId?next:current),()=>{setSession(null);setFeed(null);setCompanyId('');setSnapshot(null)})
  const pollDelay = useRef(5000)
  const schedulePoll = useRef<(() => void) | null>(null)
  const lastSample = useRef(-Infinity)
  const actionLock = useRef(false)
  const readRequest = useRef<AbortController | null>(null)
  const cancelRead = useCallback(() => {
    readRequest.current?.abort()
    readRequest.current = null
  }, [])
  const refresh = useCallback(async () => {
    if (!session || !config || !companyId || readRequest.current) return
    const request = new AbortController()
    readRequest.current = request
    try {
      const result = await productionRpc<LiveFeed>('production_live_feed', { p_company_id: companyId }, session, config, undefined, request.signal)
      if (request.signal.aborted) return
      const liveWork = result.jobs.some(job => job.activeCount > 0 || job.ownStatus === 'running')
        || Boolean(result.activity?.kind) || Boolean(result.today?.days.some(day => day.running))
      pollDelay.current = liveWork ? 5000 : 15000
      setFeed(result); lastSample.current = performance.now(); setError('')
    } catch (e) {
      if (!request.signal.aborted) {
        pollDelay.current = 5000
        setError(e instanceof Error && e.name !== 'TimeoutError' ? e.message : 'Il tablet non è riuscito ad aggiornare lo stato. Riprova a caricarlo.')
      }
    } finally {
      if (readRequest.current === request) {
        readRequest.current = null
        schedulePoll.current?.()
      }
    }
  }, [session, companyId])

  useEffect(() => {
    if (!session || !config) return
    let cancelled = false
    async function membership() {
      try {
        const response = await authenticatedCloudFetch(`${config!.url}/rest/v1/company_members?${new URLSearchParams({ user_id: `eq.${session!.userId}`, active: 'eq.true', select: 'company_id,role', limit: '1' })}`,
          { headers: { apikey: config!.anonKey, Authorization: `Bearer ${session!.accessToken}` }, signal: AbortSignal.timeout(10000) }, session!, config!)
        if (!response.ok) throw new Error('Accesso scaduto o non valido. Esci e accedi di nuovo.')
        const memberships = await response.json() as { company_id: string; role: string }[]
        if (!memberships.length) throw new Error('Questo account deve essere abilitato dal titolare per la carrozzeria.')
        if (cancelled) return
        setCompanyId(memberships[0].company_id)
        if (memberships[0].role === 'owner') {
          const loaded = await loadProductionArchive(memberships[0].company_id, session!, config!)
          if (!cancelled) setSnapshot(loaded)
        }
      } catch (e) { if (!cancelled) setError(e instanceof Error ? e.message : 'Impossibile caricare il profilo.') }
    }
    void membership()
    return () => { cancelled = true }
  }, [session])

  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    const schedule = () => {
      clearTimeout(timer)
      if (!stopped && !document.hidden) timer = setTimeout(poll, pollDelay.current)
    }
    const poll = () => {
      if (actionLock.current || readRequest.current) schedule()
      else if (!document.hidden) void refresh()
    }
    schedulePoll.current = schedule
    if (config && session && companyId) poll()
    const visibility = () => {
      clearTimeout(timer)
      if (!document.hidden && config && session && companyId) poll()
    }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('online', visibility)
    return () => { stopped = true; schedulePoll.current = null; clearTimeout(timer); cancelRead(); document.removeEventListener('visibilitychange', visibility); window.removeEventListener('online', visibility) }
  }, [refresh, cancelRead, session, companyId])
  useEffect(() => { const timer = setInterval(() => setTick(t => t + 1), 1000); return () => clearInterval(timer) }, [])
  void tick

  async function act(name: string, body: Record<string, unknown>) {
    if (!session || !config || actionLock.current) return
    actionLock.current = true; setBusy(true); cancelRead()
    const jobId = typeof body.p_job_id === 'string' ? body.p_job_id : null
    setJobActionError(null)
    try {
      await productionRpc(name, { p_company_id: companyId, ...body }, session, config)
      // Ignore a feed sampled before the action; then read authoritative state again.
      await refresh()
    } catch (e) {
      const timedOut = e instanceof Error && e.name === 'TimeoutError'
      if (timedOut) await refresh()
      const message = timedOut ? 'Il server non ha confermato il comando in tempo. Verifica lo stato del timer prima di riprovare.'
        : e instanceof Error ? e.message : 'Comando non riuscito. Verifica lo stato prima di riprovare.'
      if (jobId) setJobActionError({jobId, message})
      else setError(message)
    }
    finally { actionLock.current = false; setBusy(false); schedulePoll.current?.() }
  }
  async function logout() {
    if (!session || !config) return
    setBusy(true)
    try { await signOutCloud(session, config); setError('') }
    catch (e) { setError(e instanceof Error ? e.message : 'Disconnessione non riuscita.') }
    finally { clearCloudSession(session.userId,config); setSession(null); setFeed(null); setCompanyId(''); setSnapshot(null); setBusy(false); setJobActionError(null); setSelectionMode('manual'); setPhaseChoices({}) }
  }
  useEffect(()=>{
    if(!session||!config||!companyId||!feed||!['owner','office'].includes(feed.role))return
    let stopped=false
    let publishing=false
    const publish=async()=>{
      if(publishing||document.hidden||actionLock.current)return
      publishing=true
      try{
        const result=await syncConfirmedProductionJobs(companyId,session,config)
        if(!stopped){
          if(result.snapshot)setSnapshot(result.snapshot)
          if(result.warnings.length)setPublicationWarning(result.warnings.join(' · '))
          else setPublicationWarning('')
        }
      }catch(problem){if(!stopped)setPublicationWarning(problem instanceof Error?problem.message:'Pubblicazione automatica da riprovare.')}
      finally{publishing=false}
    }
    void publish()
    const timer=setInterval(()=>void publish(),15000)
    return()=>{stopped=true;clearInterval(timer)}
  },[session,companyId,feed?.role])

  useEffect(()=>{
    const activate=()=>{
      const params=new URLSearchParams(location.hash.slice(1))
      if(!params.has('tablet'))return // In-page vehicle anchors must not change the login.
      const pairing=readTabletPairing()
      if(!pairing)return
      cancelRead()
      setTabletPairing(pairing)
      setSession(null);setFeed(null);setCompanyId('');setSnapshot(null);setError('');setJobActionError(null);setSelectionMode('manual');setPhaseChoices({})
    }
    window.addEventListener('hashchange',activate)
    return()=>window.removeEventListener('hashchange',activate)
  },[cancelRead])

  const stale = performance.now() - lastSample.current > 20000
  const romeDay = (value: string) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value))
  const programDay = romeDay(feed?.serverNow && Number.isFinite(Date.parse(feed.serverNow)) ? feed.serverNow : new Date().toISOString())
  const todayProgram = (feed?.program ?? []).filter(task => Number.isFinite(Date.parse(task.startAt)) && romeDay(task.startAt) === programDay)
  const ownRunning = feed?.jobs.find(j => j.ownStatus === 'running')
  const query = vehicleSearch.replace(/\s/g, '').toLowerCase()
  const orderedJobs = [...(feed?.jobs ?? [])].sort((a,b) =>
    Number(['running', 'paused'].includes(b.ownStatus ?? '')) - Number(['running', 'paused'].includes(a.ownStatus ?? '')))
  const matchingJobs = orderedJobs.filter(job =>
    (!manualVehicleId || selectionMode !== 'manual' || !feed?.manualSelection || job.jobId === manualVehicleId)
    && (!query || `${job.plate} ${job.coneNumber ?? ''} ${job.number}`.replace(/\s/g, '').toLowerCase().includes(query)))
  const pageSize = 8
  const page = Math.min(vehiclePage, Math.max(0, Math.ceil(matchingJobs.length / pageSize) - 1))
  const visibleJobs = matchingJobs.slice(page * pageSize, (page + 1) * pageSize)

  const timeAlert = liveTimeAlert(feed, (performance.now() - lastSample.current) / 1000, stale)

  return <main className={`live-production ${timeAlert ? 'live-time-alert-screen' : ''}`}>
    {timeAlert && <aside className="live-time-alert-banner" role="alert"><strong>{timeAlert.exhausted ? 'TEMPO DELLA FASE ESAURITO' : 'ATTENZIONE: TEMPO RESIDUO AL 20% O MENO'}</strong>
      <span>{timeAlert.plate} · {timeAlert.phase} · {timeAlert.overrunSeconds > 0 ? `+${clockText(timeAlert.overrunSeconds)}` : clockText(timeAlert.seconds)}</span></aside>}
    <header><div><p>ELIAS · BODY SHOP ERP</p><h1>{feed && ['owner', 'office'].includes(feed.role) ? 'Produzione e monte ore' : 'Il mio lavoro'}</h1></div>
      <div>{feed?.operatorName && <strong>{feed.operatorName}</strong>} {session && <button disabled={busy} onClick={() => void logout()}>Esci dal profilo</button>}
        {feed && ['owner','office'].includes(feed.role) && <a href={import.meta.env.BASE_URL}>Gestionale</a>}</div></header>
    <InstallApp production />
    {!config && <p role="alert">Collegamento Supabase non configurato.</p>}
    {error && <div className="live-alert" role="alert">
      <p>{error}</p>
      <button type="button" disabled={busy} onClick={() => { if (session && companyId) void refresh(); else window.location.reload() }}>Aggiorna stato</button>
    </div>}
    {config && !session && tabletPairing && <OperatorPinLogin pairing={tabletPairing} config={config} onLogin={result=>{setError('');persistCloudSession(result,'production',config);setSession(result)}} />}
    {config && !session && !tabletPairing && <TabletPairingSetup onPair={setTabletPairing} />}
    {config && !session && <details open={!tabletPairing}><summary>Accesso titolare o account con email</summary><form className="live-login" onSubmit={async e => {
      e.preventDefault(); setBusy(true); setError('')
      try { const result = await signInWithPassword(email, password, config); persistCloudSession(result,'production',config); setPassword(''); setSession(result) }
      catch (e) { setError(e instanceof Error ? e.message : 'Accesso non riuscito.') }
      finally { setBusy(false) }
    }}><h2>Accedi al tuo profilo</h2><label>Email <input type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required /></label>
      <label>Password <input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required /></label>
      <button disabled={busy}>Accedi</button><p>Usa il tuo account aziendale personale.</p></form></details>}
    {session && feed && <>
      {!feed.operatorName && <p className="live-alert">Il titolare deve collegare questo account al tuo operatore prima di avviare il lavoro.</p>}
      <p role="status">{stale ? 'Collegamento interrotto: il tempo sul server continua. I comandi sono sospesi finché la connessione non torna.' : 'Tablet aggiornato'}</p>
      {feed.role === 'production' && feed.operatorName && config && <MonthlyEmployeeHours connection={{ companyId, session, config }} />}
      {feed.role === 'production' && feed.operatorName && session && config && <TabletEfficiency connection={{ companyId, session, config }} operatorName={feed.operatorName} />}
      {feed.operatorName && <OperatorActivities activity={feed.activity} busy={busy} stale={stale} elapsed={(performance.now()-lastSample.current)/1000} onAction={kind=>void act('production_activity_action',{p_kind:kind})}/>}
      {feed.operatorName && <ContinueDay feed={feed} busy={busy} stale={stale} onContinue={until=>void act('production_continue_day',{p_until:until})}/>}
      {feed.today && <section className="live-day-hours"><h2>Le mie ore di oggi</h2><HoursTotals report={feed.today} elapsed={(performance.now() - lastSample.current) / 1000} stale={stale} />
        <p>Conteggio dei periodi di lavoro avviati con Start. Pausa e Fine fermano il conteggio personale. Gli extra superano l’orario giornaliero configurato.</p></section>}
      {feed.operatorName && <section className="live-day-hours"><h2>Programma di oggi · i miei lavori assegnati</h2><p>Proposte secondo le priorità di consegna, margine e attesa. Puoi scegliere il lavoro manualmente qui sotto senza modificare il programma.</p>
        {todayProgram.length ? <ol>{todayProgram.map(task => <li key={task.id}><strong>{task.coneNumber!=null&&<span className="live-program-cone">CONO {task.coneNumber}</span>}{task.plate} · {phaseDisplayName(task.phaseName)}</strong>
          {task.id.startsWith('office-manual:') ? <p>Programma manuale dell’ufficio</p> : task.id.startsWith('early-phase:') ? <p>Fase indipendente anticipata</p> : task.updatedFromManual && <p>Fase aggiornata dalle lavorazioni manuali.</p>}<p>Previsto: {new Date(task.startAt).toLocaleString('it-IT', { timeZone: 'Europe/Rome' })}</p>
          {!!task.panels?.length && <p>{task.panels.join(', ')}</p>}
          {task.ready ? <a href={`#vettura-${encodeURIComponent(task.jobId)}`} onClick={() => {setOpenedEarlyTaskId(task.id.startsWith('early-phase:') ? task.id : null);setSelectionMode(task.id.startsWith('early-phase:') ? 'manual' : 'automatic');setManualVehicleId(task.id.startsWith('early-phase:') ? task.jobId : null);setVehiclePage(Math.floor(Math.max(0, orderedJobs.findIndex(job => job.jobId === task.jobId)) / pageSize));setVehicleSearch('');setPhaseChoices(current => ({ ...current, [task.jobId]: task.phaseId }))}}>Apri vettura e fase</a>
            : task.id.startsWith('office-manual:') ? <p>Fase in programma, da verificare prima di avviarla.</p>
            : <p>Pubblicazione automatica in corso. Se il lavoro non compare, l’ufficio può verificare i dati mancanti in Produzione.</p>}</li>)}</ol>
          : <p>Nessun lavoro assegnato nel Programma operatori. Puoi consultare le vetture disponibili qui sotto.</p>}
      </section>}
      {publicationWarning&&['owner','office'].includes(feed.role)&&<p role="status">Pubblicazione automatica: {publicationWarning}</p>}
      {['owner', 'office'].includes(feed.role) && <ProductionControlPanel connection={{ companyId, session, config: config! }} />}
      <p>Ogni fase ha una quota del budget della vettura. I colleghi sulla stessa fase consumano la stessa quota. Pausa e Fine fermano soltanto il tuo timer.</p>
      <section className="live-day-hours"><h2>Scegli una vettura · anche fuori programma</h2><label>Cerca targa o cono<input type="search" value={vehicleSearch} onChange={e=>{setVehicleSearch(e.target.value);setManualVehicleId(null);setVehiclePage(0)}} /></label><p>Tutti vedono le vetture aperte. In manuale scegli qualsiasi fase di lavorazione, anche non prevista nel preventivo, fuori mansione o già completata per un intervento aggiuntivo. Passando a un altro lavoro, il tuo timer precedente va in pausa. Il programma automatico mantiene le priorità e il ricalcolo a ogni fase completata e quello notturno.</p>{feed.manualSelection && <label>Scelta del lavoro<select aria-label="Modalità scelta lavoro" value={selectionMode} disabled={busy} onChange={e=>{setSelectionMode(e.target.value as 'automatic'|'manual');setPhaseChoices({});setOpenedEarlyTaskId(null)}}>
        <option value="automatic">Automatica · fasi abilitate e programma</option><option value="manual">Manuale · scegli vettura e fase</option>
      </select></label>}</section>
      {feed.manualSelection && <section className="live-day-hours" aria-label="Selezione manuale per cono">
        <h2>Scelta manuale · tocca il cono della vettura</h2>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit, minmax(90px, 1fr))',gap:8}}>
          {Array.from({length:30},(_,i)=>i+1).map(number=>{
            const job=feed.jobs.find(item=>item.coneNumber===number)
            return <button key={number} type="button" disabled={!job || busy} aria-pressed={!!job && selectionMode==='manual' && manualVehicleId===job.jobId} onClick={()=>{if(job){setManualVehicleId(job.jobId);setSelectionMode('manual');setVehicleSearch('');setOpenedEarlyTaskId(null)}}}>
              <span>CONO</span><strong style={{display:'block',fontSize:'2rem'}}>{number}</strong><span>{job?.plate ?? 'Libero'}</span>
            </button>
          })}
          {feed.jobs.filter(job=>job.coneNumber==null).map(job=><button key={job.jobId} type="button" disabled={busy} onClick={()=>{setManualVehicleId(job.jobId);setSelectionMode('manual');setVehicleSearch('');setOpenedEarlyTaskId(null)}}>{job.plate} · senza cono</button>)}
        </div>
        {selectionMode==='manual' && !manualVehicleId && <p>Tocca una vettura per aprire la scheda e scegliere la fase di lavoro.</p>}
      </section>}
      <section className="live-job-grid" aria-label="Vetture disponibili">
        {visibleJobs.map(job => {
          const totalClock = liveCountdown(job, (performance.now() - lastSample.current) / 1000)
          const manual = selectionMode === 'manual' && feed.manualSelection
          const availablePhases = (job.phases ?? []).filter(p => p.name !== 'Consegna' && (manual || (!p.notRequired && p.automaticAllowed !== false && !['Completata', 'Bloccata'].includes(p.status))))
          const selected = [phaseChoices[job.jobId], job.ownStatus === 'running' || job.ownStatus === 'paused' ? job.ownPhaseId : undefined, availablePhases[0]?.id].find(id => availablePhases.some(p => p.id === id)) ?? ''
          const requiresPhase = job.dutiesFiltered || (manual ? (job.phases ?? []).length > 0 : (job.phases ?? []).some(p => !p.notRequired))
          const selectedPhase = availablePhases.find(p => p.id === selected)
          const switchesWork=Boolean(feed.activity?.kind || ownRunning && (ownRunning.jobId!==job.jobId || (ownRunning.ownPhaseId??'')!==selected))
          const earlyTask = manual && openedEarlyTaskId ? feed.program?.find(task => task.id === openedEarlyTaskId
            && task.jobId === job.jobId && task.phaseId === selected) : undefined
          const requiredPaint = job.phases?.find(phase => phase.name === 'Verniciatura' && !phase.notRequired)
          const earlyStartBlocked = !!earlyTask && ((requiredPaint && requiredPaint.status !== 'Completata')
            || Date.parse(earlyTask.startAt) > Date.parse(feed.serverNow) + (performance.now() - lastSample.current))
          const startBlockedReason=earlyStartBlocked ? 'Attendi che la fase sia pronta all’orario indicato dal programma.' : !selected&&requiresPhase ? [...new Set((job.phases??[]).filter(p=>!p.notRequired&&p.name!=='Consegna'&&p.automaticAllowed!==false&&p.status==='Bloccata').map(p=>p.blockedReason||'La fase è bloccata: verifica le lavorazioni precedenti.'))].join(' · ')||'Nessuna fase aperta abilitata per questo operatore.' : ''
          const permissionRemoved = job.dutiesFiltered && !job.phases?.some(p => p.id === job.ownPhaseId) && ['running','paused'].includes(job.ownStatus ?? '')
          const phaseActiveCount = selectedPhase?.clock?.activeCount ?? job.activeCount
          const standardClock = !(selectedPhase?.notRequired||selectedPhase?.manualExtra) && selectedPhase?.standardClock ? liveCountdown({ ...job, ...selectedPhase.standardClock }, (performance.now() - lastSample.current) / 1000) : null
          const clock = !(selectedPhase?.notRequired||selectedPhase?.manualExtra) && selectedPhase?.clock ? liveCountdown({ ...job, ...selectedPhase.clock }, (performance.now() - lastSample.current) / 1000) : totalClock
          const workClock = standardClock ?? clock
          const myTimerRunning = job.ownStatus === 'running'
          const activeNames = job.operators.filter(o => o.status === 'running').map(o => o.name)
          return <article key={job.jobId} id={`vettura-${job.jobId}`} className={`live-job ${!stale && myTimerRunning ? 'live-own' : ''} ${!stale && myTimerRunning && workClock.warning ? 'live-warning' : ''}`}>
            <div className="live-cone-identity">{job.coneNumber!=null?<><span>CONO</span><strong aria-label={`Cono ${job.coneNumber}`}>{job.coneNumber}</strong></>:<span>Cono non assegnato</span>}<h2>{job.plate}</h2></div><p>Commessa {job.number}</p>{feed.deliveryForecasts?.find(f=>f.jobId===job.jobId)&&<p>Consegna prevista: {feed.deliveryForecasts.find(f=>f.jobId===job.jobId)?.date??'da verificare'}</p>}{permissionRemoved && <p role="alert">La mansione precedente non è più abilitata. Puoi mettere in pausa o terminare il timer; chiedi all’ufficio per la riassegnazione.</p>}
            <section className={`live-timer-identity ${!stale && myTimerRunning ? 'is-own' : 'is-other'}`} aria-label={`Stato del tuo timer su ${job.plate}`}>
              <strong>{stale ? 'Stato del timer da aggiornare' : myTimerRunning ? 'Il tuo timer è attivo' : job.ownStatus === 'paused' ? 'Il tuo timer è in pausa' : 'Il tuo timer non è attivo'}</strong>
              {!stale && !myTimerRunning && !!activeNames.length && <p>{activeNames.map(name => `${name} al lavoro`).join(' · ')}</p>}
              {!stale && !myTimerRunning && !!activeNames.length && <p>Sta lavorando un collega. Pausa e Fine fermano soltanto il tuo timer.</p>}
            </section>
            <p className="live-shared-label">Tempo residuo condiviso della vettura / fase</p>
            <p>{(selectedPhase?.notRequired||selectedPhase?.manualExtra) ? 'Tempo complessivo residuo della vettura · fase extra senza tempo preventivato' : standardClock && workClock.overrunSeconds > 0 ? `Tempo oltre il previsto · ${selectedPhase?.standardClock?.label}` : standardClock ? `Tempo da rispettare · ${selectedPhase?.standardClock?.label}` : selectedPhase?.clock ? `Tempo disponibile · ${selectedPhase.name}` : 'Tempo complessivo residuo della vettura'}</p>
            <strong className="live-clock" aria-label="Tempo residuo condiviso">{stale ? 'Da aggiornare' : standardClock && workClock.overrunSeconds > 0 ? `+${clockText(workClock.overrunSeconds)}` : clockText(feed.operatorName ? workClock.individualSeconds : workClock.seconds)}</strong>
            <p>Questo conto alla rovescia usa il tempo condiviso della lavorazione. Le tue ore personali sono in «Le mie ore di oggi».</p>
            {(selectedPhase?.notRequired||selectedPhase?.manualExtra) ? null : standardClock ? standardClock.individualSeconds === null && <p>Tempo standard non impostato su questa commessa: richiedi la configurazione all’ufficio.</p> : selectedPhase?.clock && selectedPhase.clock.ownRemainingSeconds === null && <p>Tempo della fase da configurare oppure costo operatore mancante.</p>}
            {standardClock && <section aria-label="Tempo standard della lavorazione"><p>Tempo standard · {selectedPhase?.standardClock?.label}</p>
              <p>Totale condiviso: {selectedPhase?.standardClock?.totalMinutes} min. Ogni minuto lavorato da ciascun operatore consuma questo tempo.</p>
              {!stale && standardClock.warning && <p role="status">{standardClock.exhausted ? 'Tempo standard superato. Il timer continua su questa fase e l’ufficio riceve un avviso nel gestionale.' : 'Attenzione: rimane meno del 20% del tempo standard.'}</p>}
            </section>}
            <details><summary>Limite economico · non aumenta il tempo di lavorazione</summary>
              {!(selectedPhase?.notRequired||selectedPhase?.manualExtra) && <p>Residuo economico della fase: {stale ? 'Da aggiornare' : clockText(clock.individualSeconds)}</p>}
            <p>Residuo complessivo vettura: {stale ? 'Da aggiornare' : clockText(totalClock.individualSeconds)}</p>
            {clock.seconds !== null && phaseActiveCount > 0 && feed.operatorName && <p>{`${selectedPhase?.clock ? 'Tempo residuo fase con' : 'Tempo residuo con'} ${phaseActiveCount} operatori attivi`}: <strong>{stale ? 'Da aggiornare' : clockText(clock.seconds)}</strong></p>}
            </details>
            {!stale && clock.warning && <p role="status">{clock.exhausted ? 'Budget esaurito: lavoro oltre il tempo disponibile' : 'Attenzione: rimane meno del 20% del budget di lavoro'}</p>}
            <p>{job.operators.map(o => `${o.name}: ${o.status === 'running' ? 'al lavoro' : o.status === 'paused' ? 'in pausa' : 'terminato'}`).join(' · ') || 'Nessun operatore avviato'}</p>
            {(!manual || earlyStartBlocked) && feed.manualSelection && <button type="button" disabled={busy} aria-label={`Mostra tutte le fasi su ${job.plate}`} onClick={()=>{setSelectionMode('manual');setOpenedEarlyTaskId(null);setPhaseChoices(current=>({...current,[job.jobId]:earlyStartBlocked?selected:''}))}}>Mostra tutte le fasi</button>}
            {requiresPhase && <label>Fase da lavorare<select aria-label={`Fase da lavorare su ${job.plate}`} value={selected} disabled={busy}
              onChange={e => {
                setOpenedEarlyTaskId(null)
                if (jobActionError?.jobId === job.jobId) setJobActionError(null)
                setPhaseChoices(current => ({ ...current, [job.jobId]: e.target.value }))
              }}>
              {!availablePhases.length && <option value="">Nessuna fase disponibile</option>}
              {availablePhases.map(p => <option value={p.id} key={p.id}>{phaseDisplayName(p.name)}{manual && (p.notRequired||p.manualExtra) ? ' · non prevista nel preventivo' : manual && p.status === 'Completata' ? ' · intervento aggiuntivo' : ''}</option>)}</select></label>}
            {manual && (selectedPhase?.notRequired||selectedPhase?.manualExtra) && <p>Fase non prevista nel preventivo: le ore effettive vengono registrate sulla vettura e il loro costo entra nel margine a consuntivo.</p>}
            {manual && !(selectedPhase?.notRequired||selectedPhase?.manualExtra) && selectedPhase?.status === 'Completata' && <p>Intervento aggiuntivo: il visto precedente resta nello storico; il nuovo tempo si aggiunge alle ore lavorate.</p>}
            {selectedPhase?.remainingTimeUnknown&&<p>Fase extra aperta: l’ufficio deve indicare il tempo residuo prima della pianificazione automatica. Puoi continuarla e completarla manualmente.</p>}
            {selectedPhase?.manualWorkTracked&&selectedPhase.status!=='Completata'&&<p>Premi «✓ Completa {phaseDisplayName(selectedPhase.name)}» per aggiornare anche il processo automatico. Il comando ferma il tuo timer sulla fase; Pausa e Fine fermano solo il conteggio.</p>}
            {startBlockedReason&&<p role="status">Avvio non disponibile: {startBlockedReason}{!manual && feed.manualSelection ? ' Puoi passare alla scelta manuale.' : ''}</p>}
            {stale && <p role="status">Comandi sospesi. <button type="button" disabled={busy} onClick={() => void refresh()}>Aggiorna collegamento</button></p>}
            {manual && job.manualStartAllowed === false && <p role="status">Questa commessa non è aperta all’avvio manuale.</p>}
            {jobActionError?.jobId === job.jobId && <p className="live-alert" role="alert">{jobActionError.message}</p>}
            {feed.activity?.kind&&selected&&<p>Premendo Start termini {feed.activity.kind==='cleaning'?'Pulizie':'Pausa caffè'} e avvii questa vettura. Se l’avvio non riesce, l’attività precedente continua.</p>}
            <div className="live-controls"><button disabled={busy || stale || earlyStartBlocked || !feed.operatorName || (job.ownStatus === 'running' && !switchesWork) || (requiresPhase && !selected) || (manual && job.manualStartAllowed === false)}
              onClick={() => void act(manual ? 'production_manual_start' : switchesWork ? 'production_start_selected_job' : 'production_timer_action', { p_job_id: job.jobId, ...(manual || switchesWork ? {} : {p_action:'start'}), p_phase_id: selected || null })}>{ownRunning && ownRunning.jobId !== job.jobId ? 'Passa a questa vettura' : job.ownStatus === 'paused' ? 'Riprendi' : manual ? 'Avvia manualmente' : 'Start'}</button>
              <button disabled={busy || stale || job.ownStatus !== 'running'} onClick={() => void act('production_timer_action', { p_job_id: job.jobId, p_action: 'pause' })}>Pausa</button>
              <button disabled={busy || stale || !['running', 'paused'].includes(job.ownStatus ?? '')} onClick={() => void act('production_timer_action', { p_job_id: job.jobId, p_action: 'finish' })}>Fine</button></div>
            {!!job.tasks?.length && <details open><summary>Lavori da fare</summary><ul>{job.tasks.map(task => <li key={task.id}>{panelTaskDescription(task.description, task.panel)}{task.quantity > 1 ? ` × ${task.quantity}` : ''}</li>)}</ul></details>}
            {!!job.phases?.length && <section className="live-phases" aria-label={`Fasi di ${job.plate}`}><h3>Avanzamento fasi</h3>
              <p>{availablePhases[0] ? `Prossima fase da completare: ${phaseDisplayName(availablePhases[0].name)}` : 'Nessuna fase aperta e disponibile'}</p>
              <ol>{job.phases.filter(p => !p.notRequired || (manual && p.id === selected) || (p.id === job.ownPhaseId && ['running','paused'].includes(job.ownStatus ?? ''))).map(phase => <li key={phase.id}>
                <strong>{phase.status === 'Completata' ? '✓ ' : ''}{phaseDisplayName(phase.name)}{phase.notRequired||phase.manualExtra ? ' · non prevista nel preventivo' : ''}</strong>
                <PhaseTimes phase={phase} office={feed.role !== 'production'} elapsed={stale ? 0 : (performance.now() - lastSample.current) / 1000} />
                {!phase.notRequired && !phase.manualExtra && phase.clock && phase.name !== 'Consegna' && <p>{phase.standardClock ? 'Tempo standard residuo' : 'Tempo residuo per te'}: {!stale && phase.standardClock && liveCountdown({ ...job, ...phase.standardClock }, (performance.now() - lastSample.current) / 1000).overrunSeconds > 0 ? `+${clockText(liveCountdown({ ...job, ...phase.standardClock }, (performance.now() - lastSample.current) / 1000).overrunSeconds)} oltre il previsto` : stale ? 'Da aggiornare' : (liveCountdown({ ...job, ...(phase.standardClock ?? phase.clock) }, (performance.now() - lastSample.current) / 1000).individualSeconds === null ? 'Da configurare' : clockText(liveCountdown({ ...job, ...(phase.standardClock ?? phase.clock) }, (performance.now() - lastSample.current) / 1000).individualSeconds))}</p>}
                {phase.checkedBy && phase.checkedAt ? <p>Visto di {phase.checkedBy} · {new Date(phase.checkedAt).toLocaleString('it-IT', { timeZone: 'Europe/Rome' })}</p>
                  : <p>{phase.status === 'Completata' ? 'Completata nel gestionale · visto non registrato' : phase.status}</p>}
                {phase.blockedReason && phase.status === 'Bloccata' && <p>{phase.blockedReason}</p>}
                {(phase.manualWorkTracked || (!phase.notRequired && phase.status!=='Bloccata')) && phase.status!=='Completata' && <button disabled={busy || stale || !phase.canComplete}
                  onClick={() => void act('production_complete_phase', { p_job_id: job.jobId, p_phase_id: phase.id })}>✓ Completa {phaseDisplayName(phase.name)}</button>}
              </li>)}</ol><p>Il visto registra chi ha completato la fase e ferma il suo timer su quella fase. Gli altri operatori devono prima mettere in pausa o terminare il lavoro sulla stessa fase.</p>
            </section>}
            <PhaseNotices connection={{ companyId, session, config: config! }} jobId={job.jobId} phases={job.phases ?? []} shared={tabletNotices.forJob(job.jobId)} office={['owner', 'office'].includes(feed.role)} />
          </article>
        })}
        {!feed.jobs.length && <p>Le commesse confermate compariranno automaticamente dopo la sincronizzazione.</p>}
      </section>
      {matchingJobs.length > pageSize && <nav aria-label="Pagine vetture in produzione" className="live-controls">
        <button type="button" disabled={page === 0} onClick={() => setVehiclePage(page - 1)}>Vetture precedenti</button>
        <span>{page * pageSize + 1}–{Math.min((page + 1) * pageSize, matchingJobs.length)} di {matchingJobs.length}</span>
        <button type="button" disabled={(page + 1) * pageSize >= matchingJobs.length} onClick={() => setVehiclePage(page + 1)}>Altre vetture</button>
      </nav>}
      {['owner', 'office'].includes(feed.role) && <EmployeeHours feed={feed} session={session} config={config!} elapsed={(performance.now() - lastSample.current) / 1000} stale={stale} />}
      {feed.role === 'owner' && snapshot && <details className="live-admin" onToggle={event => setAdminOpen(event.currentTarget.open)}><summary>Configurazione tablet e budget · Titolare</summary>
        {adminOpen && <>
        <OperatorPinAdmin companyId={companyId} operators={snapshot.payload.plannerSettings.operators} session={session} config={config!} />
        <h2>Collega gli account agli operatori</h2><p>Gli account devono già appartenere all’azienda. Un profilo per operatore. Anche un account Ufficio può essere collegato: conserva l’accesso all’ufficio e usa sul tablet le mansioni e gli orari del proprio operatore.</p>
        {feed.members.map(member => <label key={member.userId}>{member.name}<select aria-label={`Operatore per ${member.name}`} value={member.operatorId ?? ''} disabled={busy}
          onChange={e => { void act(e.target.value ? 'production_bind_profile' : 'production_unbind_profile', { p_user_id: member.userId, ...(e.target.value ? { p_operator_id: e.target.value } : {}) }) }}>
          <option value="">Da collegare</option>{snapshot.payload.plannerSettings.operators.filter(o => o.active).map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>)}
        <h2>Pubblicazione automatica delle commesse</h2><p>Prezzi IVA esclusa, meno materiali e costi diretti. Il budget e le tariffe si congelano al primo Start. Queste ore sono il limite economico a pareggio; non riservano un margine di utile.</p>
        <button disabled={busy} onClick={async () => { try { setSnapshot(await loadProductionArchive(companyId, session, config!, true)) } catch (e) { setError(e instanceof Error ? e.message : 'Aggiornamento non riuscito.') } }}>Aggiorna stato pubblicazione</button>
        {(snapshot.payload.jobs ?? []).filter(j => !['Consegnata', 'Annullata'].includes(j.status)).map(job => {
          let budget: ReturnType<typeof prepareLiveJob> | undefined; let problem = ''
          try { budget = prepareLiveJob(snapshot.payload, job) } catch (e) { problem = e instanceof Error ? e.message : 'Budget non valido' }
          return <div key={job.id} className="live-budget"><strong>{job.plate} · {job.number}</strong>
            {problem ? <p>{problem}</p> : <p>Ricavo {budget!.revenue.toFixed(2)} € − materiali {budget!.materials.toFixed(2)} € − costi diretti {budget!.directCosts.toFixed(2)} € = budget {budget!.budget.toFixed(2)} €</p>}
            <p>{feed.jobs.some(j=>j.jobId===job.id)?'Disponibile sui tablet':problem?'Completa i dati indicati: la pubblicazione riprova automaticamente.':'Pubblicazione automatica in corso.'}</p></div>
        })}
        </>}
      </details>}
    </>}
  </main>
}
