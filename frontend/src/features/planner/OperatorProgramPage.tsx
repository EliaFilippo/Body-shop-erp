import { OperatorAbsences } from './OperatorAbsences'
import { ManualOperatorDayEditor } from './ManualOperatorDayEditor'
import { toRomePlanningClock } from '../../services/romePlanningClock'
import { closedPlanningWork, waitingPartsPlanningWork } from '../../services/closedPlanningWork'
import { RemoteTimers } from '../production/RemoteTimers'
import { DailyEmployeeHours } from '../production/DailyEmployeeHours'
import { RunningTaskCard, useOperatorStatus } from './operatorLiveStatus'
import type { NoticesConnection } from '../production/PhaseNotices'
import { workingMinutesForDate } from '../../services/workCalendar'
import { phaseDisplayName } from '../../services/workCycle'
import { useMemo, useRef, useState } from 'react'
import { isVehicleWaitingForCone } from '../../services/erp'
import { recalculateOperatorPrograms, selectSchedulablePhase, todayKey } from '../../services/planner'
import { supportsOperatorDuty } from '../../services/operatorSkills'
import type { ErpData, PlannerAbsence } from '../../types'

const timeLabel = (iso: string, liveClock = false) => new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: liveClock ? 'Europe/Rome' : 'UTC' }).format(new Date(iso))

export function OperatorProgramPage({ data, onChange, onSaveAbsences, connection, liveClock = false, visiblePrograms = data.operatorPrograms }: {
  data: ErpData
  onChange: (next: ErpData) => void
  onSaveAbsences?: (absences: PlannerAbsence[]) => Promise<void>
  connection?: NoticesConnection
  liveClock?: boolean
  visiblePrograms?: ErpData['operatorPrograms']
}) {
  const [showHours,setShowHours]=useState(false)
  const [showTimers,setShowTimers]=useState(false)
  const {running,message}=useOperatorStatus(showHours||showTimers?undefined:connection)
  const [editingDay, setEditingDay] = useState(false)
  const [date, setDate] = useState(todayKey)
  const applyProgramChange = (next: ErpData, reason: string) => {
    const editedAt = new Date().toISOString()
    const planningNow = toRomePlanningClock(editedAt)
    const updated = { ...next, plannerSettings: { ...next.plannerSettings, operatorProgramEditedAt: editedAt } }
    onChange(recalculateOperatorPrograms(updated, planningNow.slice(0, 10), reason, planningNow))
  }
  const absenceSaveInProgress = useRef(false)
  const saveAbsences = async (absences: PlannerAbsence[]) => {
    if (!onSaveAbsences || absenceSaveInProgress.current) throw new Error('Salvataggio in corso')
    absenceSaveInProgress.current = true
    try {
      await onSaveAbsences(absences)
    } finally {
      absenceSaveInProgress.current = false
    }
  }
  const [selectedPhases, setSelectedPhases] = useState<Record<string, string>>({})
  const moveDay = (days: number) => { const next = new Date(`${date}T12:00:00Z`); next.setUTCDate(next.getUTCDate()+days); setDate(next.toISOString().slice(0,10)) }
  const closed = useMemo(() => closedPlanningWork(data), [data])
  const waiting = useMemo(() => waitingPartsPlanningWork(data), [data])
  const openJobs = (data.jobs ?? []).filter(job => !closed.jobIds.has(job.id))
  const programs = useMemo(() => data.plannerSettings.operators.filter(operator => operator.active).map(operator => {
    const program = (visiblePrograms ?? []).find(item => item.date === date && item.operatorId === operator.id)
    const hasAbsence = data.plannerSettings.absences.some(absence =>
      absence.operatorId === operator.id && date >= absence.startDate && date <= absence.endDate)
    if (program && hasAbsence && workingMinutesForDate(date, data.plannerSettings, operator) === 0) {
      return { ...program, tasks: [] }
    }
    return program ? {...program, tasks: program.tasks.filter(task => !closed.hasTask(task) && (task.id.startsWith('office-manual:') || !waiting.hasTask(task)))}
      : { operatorId: operator.id, operatorName: operator.name, date, revision: 0, tasks: [] }
  }).sort((a,b) => a.operatorName.localeCompare(b.operatorName,'it-IT')), [visiblePrograms, data.plannerSettings, date, closed, waiting])
  const history = useMemo(() => (data.operatorProgramHistory ?? []).filter((item) => item.date === date).slice(0, 6), [data.operatorProgramHistory, date])
  const attendance = [data.nightlyPlanning?.economics, ...(data.nightlyPlanning?.economicsHistory ?? [])]
    .map(item => item?.attendance).find(item => item && date >= item.from && date <= item.through)
  const attendanceMinutes=(id:string)=>workingMinutesForDate(date,data.plannerSettings,data.plannerSettings.operators.find(o=>o.id===id))
  const idleReason=(id:string)=>{
    const op=data.plannerSettings.operators.find(o=>o.id===id)!
    if(attendanceMinutes(id)<=0)return (data.plannerSettings.absences??[]).some(a=>a.operatorId===id&&date>=a.startDate&&date<=a.endDate)?'Assente in questa giornata. Nessuna lavorazione pianificabile.':'Nessuna presenza lavorativa configurata per questa data.'
    if(!openJobs.length)return 'Non ci sono commesse aperte da assegnare.'
    const compatible=openJobs.filter(j=>j.phases.some(p=>!p.notRequired&&p.status!=='Completata'&&p.name!=='Consegna'&&supportsOperatorDuty(op,p.requiredSkill||p.name)))
    if(!compatible.length)return 'Nessuna fase da svolgere compatibile con le mansioni abilitate.'
    if(compatible.every(j=>waiting.jobIds.has(j.id)||j.blocks.length>0||!!data.vehicles.find(v=>v.id===j.vehicleId)?.blockReason))return 'Le commesse compatibili sono bloccate: verifica ricambi e blocchi operativi.'
    return 'Nessuna assegnazione nella data scelta. Verifica disponibilità delle vetture, fasi precedenti e assegnazioni manuali delle commesse compatibili.'
  }
  const coneLabel = (jobId: string, vehicleId?: string) => {
    const job = (data.jobs ?? []).find((item) => item.id === jobId)
    if (job?.coneNumber != null) return `Cono ${job.coneNumber}`
    const vehicle = data.vehicles.find((item) => item.id === vehicleId)
    if (vehicle?.coneNumber != null) return `Cono ${vehicle.coneNumber}`
    return vehicle && isVehicleWaitingForCone(vehicle) ? 'In attesa di cono' : 'Senza cono'
  }

  if(showTimers&&connection)return <RemoteTimers connection={connection} onBack={()=>setShowTimers(false)}/>

  if(showHours&&connection)return <DailyEmployeeHours connection={connection} onBack={()=>setShowHours(false)}/>

  return <>
    {data.nightlyPlanning?.enabled&&<p role="status">Piano notturno: preparato per {data.nightlyPlanning.plannedFor} alle {new Date(data.nightlyPlanning.generatedAt).toLocaleString('it-IT',{timeZone:'Europe/Rome'})}. Il server riprogramma alle 03:00. Le modifiche dall’ufficio aggiornano subito il programma.</p>}
    <section className="welcome">
      <div>
        <span className="eyebrow">PROGRAMMA OPERATORI</span>
        <h2>Piano giornaliero autonomo</h2>
        <p>Prima il flusso delle cabine: scartare le vetture già verniciate e asciutte, verniciare quelle pronte, incartare e preparare le prossime. Poi gli altri lavori, con precedenza per consegna, margine e anzianità. Mansioni e disponibilità restano vincolanti.</p>
      </div>
      <div className="planner-actions">
        <button className="primary" disabled={!connection} onClick={()=>setShowTimers(true)}>Timer attivi</button>
        <button className="primary" disabled={!connection} onClick={()=>setShowHours(true)}>Monte ore giornaliero</button>
        <button className="primary" onClick={() => applyProgramChange(data, 'Ricalcolo piano manuale')}>Ricalcola piano</button>
      </div>
    </section>

    <section className="panel table-panel">
      <h3>Assegna le fasi di lavorazione</h3>
      <p>Per ogni vettura scegli una fase e l’operatore, oppure lascia Automatico. Puoi assegnare in anticipo anche le fasi successive.</p>
      {openJobs.filter(job => !waiting.jobIds.has(job.id)).map(job => {
        const phases = job.phases.filter(phase => !phase.notRequired && phase.status !== 'Completata' && phase.name !== 'Consegna')
        const nextPhase = selectSchedulablePhase(job)?.phase
        const phase = phases.find(item => item.id === selectedPhases[job.id])
          ?? phases.find(item => item.id === nextPhase?.id)
          ?? phases[0]
        if (!phase) return null
        const operators = data.plannerSettings.operators.filter(o => o.active && supportsOperatorDuty(o, phase.requiredSkill || phase.name))
        return <div key={job.id}>
          <strong>{job.plate} · {coneLabel(job.id, job.vehicleId)}</strong>
          <label>Fase di lavorazione
            <select aria-label={`Fase di lavorazione ${job.plate}`} value={phase.id} onChange={event => {
              const phaseId = event.target.value
              setSelectedPhases(previous => ({ ...previous, [job.id]: phaseId }))
            }}>
              {phases.map(item => <option key={item.id} value={item.id}>
                {phaseDisplayName(item.name)}{item.id === nextPhase?.id ? ' · Prossima fase' : ''}
              </option>)}
            </select>
          </label>
          <select aria-label={`Assegnazione ${job.plate}`} value={phase.preferredOperatorId ?? ''} onChange={event => {
            const operatorId = event.target.value
            const operator = operators.find(o => o.id === operatorId)
            const next = { ...data, jobs: (data.jobs ?? []).map(j => j.id !== job.id ? j : { ...j,
              phases: j.phases.map(p => p.id === phase.id ? { ...p, preferredOperatorId: operatorId || undefined, supportOperatorId: p.supportOperatorId === operatorId ? undefined : p.supportOperatorId } : p),
              updatedAt: new Date().toISOString(), history: [{ id: crypto.randomUUID(), at: new Date().toISOString(), actor: 'Ufficio', message: `${phase.name}: ${operator ? `operatore scelto ${operator.name}` : 'assegnazione automatica per margine'}` }, ...j.history],
            }) }
            applyProgramChange(next, 'Scelta operatore aggiornata')
          }}>
            <option value="">Automatico · in base al margine</option>
            {phase.preferredOperatorId && !operators.some(o => o.id === phase.preferredOperatorId) && <option value={phase.preferredOperatorId}>Operatore non disponibile: modifica la scelta</option>}
            {operators.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
          <label>Secondo operatore sulla stessa fase
            <select aria-label={`Secondo operatore ${job.plate}`} value={phase.supportOperatorId ?? ''} onChange={event => {
              const supportOperatorId = event.target.value || undefined
              const operator = operators.find(o => o.id === supportOperatorId)
              const stamp = new Date().toISOString()
              const next = { ...data, jobs: (data.jobs ?? []).map(j => j.id !== job.id ? j : { ...j,
                phases: j.phases.map(p => p.id === phase.id ? { ...p, supportOperatorId } : p), updatedAt: stamp,
                history: [{ id: crypto.randomUUID(), at: stamp, actor: 'Ufficio', message: `${phase.name}: ${operator ? `affiancamento di ${operator.name}` : 'affiancamento rimosso'}` }, ...j.history],
              }) }
              applyProgramChange(next, 'Affiancamento aggiornato')
            }}>
              <option value="">Nessun affiancamento manuale</option>
              {phase.supportOperatorId && !operators.some(o => o.id === phase.supportOperatorId) && <option value={phase.supportOperatorId}>Operatore non disponibile</option>}
              {operators.filter(o => o.id !== phase.preferredOperatorId).map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          </label>
          <small>Entrambi premono Start dal proprio tablet. Pausa e Fine agiscono soltanto sul singolo operatore; il tempo della fase è condiviso.</small>
          <small>{'Automatico è la scelta iniziale. Puoi cambiare operatore anche a fase iniziata. Per il passaggio effettivo, il precedente operatore preme Pausa e il nuovo preme Start: le ore restano ai rispettivi profili.'}</small>
        </div>
      })}
      {!openJobs.length && <p>Conferma un preventivo per assegnare la prima commessa.</p>}
    </section>

    <section className="panel table-panel">
      <div className="panel-head"><div><span className="eyebrow">TIMELINE</span><h3>{date}</h3></div><div className="planner-actions"><button onClick={()=>moveDay(-1)}>← Giorno precedente</button><label>Data programma operatori<input type="date" value={date} onChange={e=>{if(e.target.value)setDate(e.target.value)}} /></label><button onClick={()=>setDate(todayKey())}>Oggi</button><button onClick={()=>moveDay(1)}>Giorno successivo →</button></div></div><p>Consulta le mansioni già pianificate per ciascun operatore, anche nei prossimi giorni. Cambiare la data non modifica le assegnazioni. Il tablet mostra se la fase programmata è già avviabile. Le quote dei tempi condivisi servono a organizzare il piano; il totale del timer resta unico.</p>
      <button type="button" disabled={date < todayKey()} onClick={() => setEditingDay(value => !value)}>{editingDay ? 'Chiudi modifica programma' : 'Modifica programma del giorno'}</button>
      {editingDay && date >= todayKey() && <ManualOperatorDayEditor key={date} date={date} data={data} programs={programs} timeLabel={iso => timeLabel(iso, liveClock)} coneLabel={coneLabel} onSave={plan => {
        const selected = new Set(plan.assignments.map(item => item.jobId + '|' + item.phaseId))
        const remaining = (data.plannerSettings.manualOperatorDays ?? []).filter(item => item.date !== date).map(item =>
          item.date < todayKey() ? item : { ...item, assignments: item.assignments.filter(row => !selected.has(row.jobId + '|' + row.phaseId)) },
        ).filter(item => item.assignments.length)
        const manualOperatorDays = plan.assignments.length ? [...remaining, plan] : remaining
        const next = { ...data, plannerSettings: { ...data.plannerSettings, manualOperatorDays } }
        applyProgramChange(next, 'Programma del giorno modificato dall’ufficio')
        setEditingDay(false)
      }} />}
      <p>Timer attivi: verde = nei tempi; rosso = fuori tempo. Aggiornamento ogni 5 secondi. Le schede programmate restano neutre.</p>
      {message&&<p role="status">{message}</p>}
      <div className="week-grid">
        {programs.map((program) => {
          const shortfall = attendance?.shortfalls.find(row => row.date === date && row.operatorId === program.operatorId)
          return <article className="day-card" key={program.operatorId}>
          <div className="day-head"><strong>{program.operatorName}</strong><span>{program.revision ? `rev. ${program.revision}` : 'Senza assegnazioni'}</span></div>
          {shortfall && <p><strong>{shortfall.workedSeconds === 0 ? 'Assenza automatica · nessuna ora registrata' : 'Ore mancanti a fine giornata'}</strong>
            {' · '}{Math.round((shortfall.plannedSeconds - shortfall.workedSeconds) / 60)} min mancanti rispetto all’orario assegnato.</p>}
          {onSaveAbsences && <OperatorAbsences key={date} operatorId={program.operatorId} operatorName={program.operatorName}
            date={date} absences={data.plannerSettings.absences} onSave={saveAbsences} />}
          <p>{Math.round(program.tasks.reduce((sum,task)=>sum+task.plannedMinutes,0))} min programmati / {Math.round(attendanceMinutes(program.operatorId))} min di presenza</p><div className="day-jobs">
            {date===todayKey()&&running.filter(t=>t.operatorId===program.operatorId&&!closed.jobIds.has(t.jobId)).map(task=>{
              const job=data.jobs?.find(j=>j.id===task.jobId)
              const phase=job?.phases.find(p=>p.id===task.phaseId)
              return <RunningTaskCard key={task.jobId+task.phaseId} task={task} plate={job?.plate??'Vettura'} phase={phaseDisplayName(phase?.name??'Lavorazione')} cone={job?.coneNumber}/>
            })}
            {program.tasks.map((task) => <div className="day-job" key={task.id}>
              <strong className="plate">{timeLabel(task.startAt,liveClock)}-{timeLabel(task.endAt,liveClock)}</strong>
              <span>{task.jobNumber} - {phaseDisplayName(task.phaseName)} - {task.plate} · {coneLabel(task.jobId, task.vehicleId)}</span>
              <small>{task.plannedMinutes} min · {task.priority}</small>
              {!!task.panelNames?.length && <small>Pannelli: {task.panelNames.join(', ')}</small>}
              {!!task.panelNotes?.length && <small>Note pannello: {task.panelNotes.join(' | ')}</small>}
              <small>{task.reason}</small>
            </div>)}
            {!program.tasks.length && <small>{idleReason(program.operatorId)}</small>}
          </div>
        </article>})}
        {!programs.length && <article className="day-card"><div className="day-head"><strong>Nessun programma disponibile</strong></div><small>Esegui Ricalcola piano per generare il piano giornaliero.</small></article>}
      </div>
    </section>

    <section className="panel table-panel">
      <div className="panel-head"><div><span className="eyebrow">STORICO</span><h3>Revisioni automatiche</h3></div></div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Revisione</th><th>Generato</th><th>Motivo</th><th>Operatori</th><th>Attivita</th></tr></thead>
          <tbody>
            {history.map((entry) => <tr key={entry.id}>
              <td>{entry.revision}</td>
              <td>{new Intl.DateTimeFormat('it-IT', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(entry.generatedAt))}</td>
              <td>{entry.reason}</td>
              <td>{entry.archivedCounts?.operators ?? entry.programs.length}</td>
              <td>{entry.archivedCounts?.tasks ?? entry.programs.reduce((sum, program) => sum + program.tasks.length, 0)}</td>
            </tr>)}
            {!history.length && <tr><td colSpan={5}><div className="empty">Nessuna revisione disponibile.</div></td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  </>
}
