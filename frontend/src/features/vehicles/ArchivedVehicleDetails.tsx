import { HourlyRevenueComparison } from './HourlyRevenueComparison'
import { finalizedJobCosts } from '../../services/finalizedJobCosts'
import { vehicleOperatingProfit } from '../../services/vehicleOperatingProfit'
import { closedJobMargin } from '../../services/closedJobMargin'
import { archivedJobMaterials } from '../../services/archivedJobMaterials'
import { Modal } from '../../components/Modal'
import { deliveredJobReport, deliveredPhaseTime, reportDuration } from '../../services/deliveredJobReport'
import { phaseDisplayName } from '../../services/workCycle'
import { marginTargetRate } from '../../services/marginTargetRate'
import { indexVehicleJobs, isArchivedVehicle } from '../../services/vehicleArchive'
import type { VehicleWork } from '../../services/productionPlanningState'
import type { ErpData, PlannerSettings, PlannerOperator, ProductionWorkLog, RepairJob, Vehicle } from '../../types'

const currency = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' })
const dateTime = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', dateStyle: 'short', timeStyle: 'short' })
const timestamp = (iso?: string) => iso && Number.isFinite(Date.parse(iso)) ? dateTime.format(new Date(iso)) : '—'

export function VehicleWorkDetails({ data, vehicle, vehicleWork, onClose }: {
  data: ErpData
  vehicle: Vehicle
  vehicleWork?: VehicleWork[]
  onClose: () => void
}) {
  const allJobs = data.jobs ?? []
  const jobs = indexVehicleJobs(allJobs)(vehicle).filter(job => job.status !== 'Annullata')
  const deliveredJobs = jobs.filter(job => job.status === 'Consegnata')
  const archivedJobs = deliveredJobs.length ? deliveredJobs : jobs.slice(0, 1)
  const displayedJobs = isArchivedVehicle(data.plannerSettings, vehicle, jobs) ? archivedJobs : jobs
  const month = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit',
  }).format(new Date())

  return <ArchivedVehicleDetails vehicle={vehicle} jobs={displayedJobs} allJobs={allJobs}
    customer={data.customers.find(customer => customer.id === vehicle.customerId)?.name ?? ''}
    operators={data.plannerSettings.operators} settings={data.plannerSettings}
    hourlyTarget={marginTargetRate(data, month, undefined, undefined, vehicleWork)?.marginHourlyRate ?? null}
    logs={(data.production?.workLogs ?? []).filter(log => log.vehicleId === vehicle.id)}
    onClose={onClose} />
}

export function ArchivedVehicleDetails({ vehicle, customer, jobs, allJobs, operators = [], settings, hourlyTarget = null, logs, onClose }: {
  vehicle: Vehicle
  customer: string
  jobs: RepairJob[]
  allJobs?: RepairJob[]
  operators?: PlannerOperator[]
  hourlyTarget?: number | null
  settings?: PlannerSettings
  logs: ProductionWorkLog[]
  onClose: () => void
}) {
  const costs = [...(vehicle.costEntries ?? [])].sort((a, b) => b.usedAt.localeCompare(a.usedAt))

  return <Modal title={`Lavorazioni e materiali · ${vehicle.plate}`} onClose={onClose} className="vehicle-history-detail">
    {customer && <p>{customer}</p>}
    {!jobs.length && <p>Nessuna commessa collegata alla vettura.</p>}
    {jobs.map(job => <ArchivedJob key={job.id} job={archivedJobMaterials(vehicle,job,allJobs??jobs)} operators={operators} vehicle={vehicle} jobs={allJobs??jobs} settings={settings} hourlyTarget={hourlyTarget} />)}

    <section>
      <h3>Materiali, ricambi e costi registrati sulla vettura</h3>
      {costs.length ? <div className="table-wrap"><table>
        <thead><tr><th>Data</th><th>Voce</th><th>Fornitore / documento</th><th>Quantità</th><th>Costo unitario</th><th>Totale registrato</th></tr></thead>
        <tbody>{costs.map(entry => <tr key={entry.id}>
          <td>{entry.usedAt}</td><td>{entry.description}<small>{entry.category}</small>{entry.note && <small>{entry.note}</small>}</td>
          <td>{entry.supplier || '—'}{entry.documentNo && <small>{entry.documentNo}</small>}</td>
          <td>{entry.quantity} {entry.unit}</td><td>{currency.format(entry.unitCost)}{entry.discount > 0 && <small>Sconto {currency.format(entry.discount)}</small>}</td>
          <td>{currency.format(entry.total)}<small>IVA {entry.vatRate}%</small></td>
        </tr>)}</tbody>
      </table></div> : <p>Nessuna voce di costo registrata sulla vettura.</p>}
    </section>

    {logs.length > 0 && <details>
      <summary>Registro timer della vettura</summary>
      <div className="table-wrap"><table>
        <thead><tr><th>Fase</th><th>Operatore</th><th>Inizio</th><th>Fine</th><th>Tempo registrato</th></tr></thead>
        <tbody>{logs.map(log => <tr key={log.id}>
          <td>{phaseDisplayName(log.phase)}</td><td>{log.operatorName}</td><td>{timestamp(log.startedAt)}</td>
          <td>{timestamp(log.endedAt)}</td><td>{reportDuration(log.totalMinutes * 60)}</td>
        </tr>)}</tbody>
      </table></div>
    </details>}
    <div className="form-actions"><button type="button" onClick={onClose}>Chiudi</button></div>
  </Modal>
}

function ArchivedJob({ job, operators, vehicle, jobs, settings, hourlyTarget }: { job: RepairJob; operators: PlannerOperator[]; vehicle: Vehicle; jobs: RepairJob[]; settings?: PlannerSettings; hourlyTarget: number | null }) {
  const report = deliveredJobReport(job)
  const economics = settings ? vehicleOperatingProfit(vehicle,job,jobs,settings) : undefined
  const contribution = economics?.contributionCents !== null && economics?.contributionCents !== undefined ? economics.contributionCents/100 : null
  const phases = job.phases.filter(phase => !phase.notRequired || phase.actualMinutes > 0 || phase.notes
    || phase.blockedReason || phase.operatorAssignments?.length || (phase.tabletWorkedSeconds ?? 0) > 0)
  const closure = settings ? finalizedJobCosts(job,vehicle,jobs,settings) : undefined
  const actual = job.materialActualCost ?? (closure?.costs?.materials !== undefined ? {amount:closure.costs.materials,at:closure.date,note:'Materiali registrati sulla vettura, riferiti a questa lavorazione.'} : undefined)
  return <section className="vehicle-history-job">
    <h3>{job.number} · {job.status}</h3>
    {job.deliveredAt && <p>Consegna {timestamp(job.deliveredAt)}</p>}
    <div className="summary-grid">
      <div className="summary-card"><span>Ore previste</span><strong>{reportDuration(report.plannedSeconds)}</strong></div>
      <div className="summary-card">
        <span>Ore registrate</span><strong>{report.complete || report.workedSeconds > 0 ? reportDuration(report.workedSeconds) : 'Da registrare'}</strong>
        {report.missing > 0 && <small>{report.missing} fasi con tempi mancanti o non conclusi</small>}
      </div>
      <div className="summary-card"><span>Materiali stimati · IVA esclusa</span><strong>{currency.format(report.materials.estimatedMaterials)}</strong></div>
      <div className="summary-card"><span>Materiali a consuntivo · IVA esclusa</span><strong>{actual ? currency.format(actual.amount) : 'Da registrare'}</strong>
        {actual?.note && <small>{actual.note}</small>}
        {actual && <small>{timestamp(actual.at)}</small>}
      </div>
    </div>
    {settings && <ArchivedOperatingProfit vehicle={vehicle} job={job} jobs={jobs} settings={settings} />}
    <HourlyRevenueComparison revenue={contribution ?? NaN} seconds={report.workedSeconds} target={hourlyTarget} net />
    <ArchivedLabor job={job} operators={operators} />
    <h4>Fasi e operatori</h4>
    {phases.length ? <div className="table-wrap"><table>
      <thead><tr><th>Fase e stato</th><th>Inizio / fine</th><th>Tempo registrato</th><th>Operatori</th><th>Note</th></tr></thead>
      <tbody>{phases.map(phase => {
        const time = deliveredPhaseTime(phase)
        return <tr key={phase.id}>
          <th scope="row">{phaseDisplayName(phase.name)}<small>{phase.status}</small></th>
          <td>{timestamp(phase.startedAt)}<small>{timestamp(phase.completedAt || phase.endedAt)}</small></td>
          <td>{time.timeComplete || time.workedSeconds > 0 ? reportDuration(time.workedSeconds)
            : phase.actualMinutes > 0 ? <>{reportDuration(phase.actualMinutes * 60)}<small>Registrato nella fase</small></> : '—'}</td>
          <td>{time.closed.map(assignment => <small key={assignment.id}>{assignment.operatorName} · {reportDuration(assignment.workedMinutes * 60)}</small>)}
            {phase.completedByName && <small>Completata da {phase.completedByName}</small>}
            {!time.closed.length && !phase.completedByName && (phase.operatorName || '—')}
          </td>
          <td>{[phase.notes, phase.blockedReason].filter(Boolean).join(' · ') || '—'}</td>
        </tr>
      })}</tbody>
    </table></div> : <p>Nessuna fase registrata.</p>}
    {job.lines.length > 0 && <details>
      <summary>Voci della commessa</summary>
      <div className="table-wrap"><table>
        <thead><tr><th>Descrizione</th><th>Pannello</th><th>Categoria</th><th>Quantità</th></tr></thead>
        <tbody>{job.lines.map(line => <tr key={line.id}><td>{line.description}{line.panelWorkNote && <small>{line.panelWorkNote}</small>}</td>
          <td>{line.panelName || '—'}</td><td>{line.category}</td><td>{line.quantity}</td></tr>)}</tbody>
      </table></div>
    </details>}
    {!!job.materialCostHistory?.length && <details>
      <summary>Storico dei materiali a consuntivo</summary>
      <ul>{job.materialCostHistory.map((entry, index) => <li key={`${entry.at}-${index}`}>{timestamp(entry.at)} · {currency.format(entry.amount)}
        {entry.note && ` · ${entry.note}`}</li>)}</ul>
    </details>}
  </section>
}

export function ArchivedMargin({margin,percent,estimatedMaterials}:{margin:number|null;percent:number|null;estimatedMaterials:boolean}) {
 const state=margin===null?'Da completare':margin>0?'Positivo':margin<0?'Negativo':'In pareggio'
 return <section className="summary-grid" aria-label="Margine della commessa"><div className="summary-card">
  <span>Margine commessa · IVA esclusa</span>
  <strong style={{color:margin===null?'#e6b85c':margin>0?'#67d9a3':margin<0?'#ff6b6b':undefined}}>{margin===null?'Costi incompleti':`${margin>0?'+':''}${currency.format(margin)}`}</strong>
  <b>{state}{margin!==null&&percent!==null?` · ${percent.toLocaleString('it-IT')}%`:''}</b>
  <small>{margin===null?'Completa i costi delle lavorazioni per calcolare il margine.':`Stima: ricavo meno materiali ${estimatedMaterials?'stimati':'a consuntivo'} e costi interni/diretti della commessa. La manodopera usa i costi preventivati; non è un utile netto definitivo.`}</small>
 </div></section>
}

export function ArchivedLabor({ job, operators, finalized = false }: { job: RepairJob; operators: PlannerOperator[]; finalized?: boolean }) {
  const labor = closedJobMargin(job, operators, undefined, undefined, finalized)
  return <section aria-label="Costo della manodopera registrata">
    <h4>Costo manodopera sulla vettura</h4>
    <div className="summary-grid"><div className="summary-card">
      <span>Costo operatori stimato · ore registrate</span>
      <strong>{labor.laborCents === null ? 'Costo non determinabile' : currency.format(labor.laborCents / 100)}</strong>
      {labor.laborCents === null && <small>Subtotale calcolabile: {currency.format(labor.availableLaborCents / 100)}. Mancano tempi, attribuzioni o costi orari.</small>}
      <small>Ore registrate × costo orario attualmente impostato per ciascun operatore, inclusi gli esterni. Senza una tariffa storica verificata, il costo e il margine sono stime, anche quando tutti i tempi sono disponibili.</small>
    </div></div>
    {labor.operatorLabor.length > 0 ? <div className="table-wrap"><table>
      <thead><tr><th>Operatore</th><th>Ore registrate</th><th>Costo stimato sulla vettura</th></tr></thead>
      <tbody>{labor.operatorLabor.map(worker => <tr key={worker.id}>
        <th scope="row">{worker.name}</th><td>{reportDuration(worker.seconds)}</td>
        <td>{worker.costCents === null ? 'Costo orario da impostare' : currency.format(worker.costCents / 100)}</td>
      </tr>)}</tbody>
    </table></div> : <p>Nessuna ora attribuita agli operatori.</p>}
  </section>
}

export function ArchivedOperatingProfit({vehicle,job,jobs,settings}:{vehicle:Vehicle;job:RepairJob;jobs:RepairJob[];settings:PlannerSettings}) {
  const result=vehicleOperatingProfit(vehicle,job,jobs,settings)
  const amount=result.contributionCents
  const contributionPercent=amount!==null&&job.taxableAmount>0?amount/job.taxableAmount:null
  const money=(value:number|null)=>value===null?'Dati economici mancanti':currency.format(value/100)
  return <section aria-label="Margine della vettura per coprire l’obiettivo">
    <div className="summary-grid"><div className="summary-card">
      <span>Margine dopo i costi diretti · IVA esclusa</span>
      <strong style={{color:amount===null?'#e6b85c':amount>=0?'#67d9a3':'#ff6b6b'}}>{amount===null?'Margine non determinabile':`${amount>0?'+':''}${money(amount)}`}</strong>
      {amount!==null && <b>{amount>0?'Positivo':amount<0?'Negativo':'In pareggio'}{contributionPercent!==null?` · ${contributionPercent.toLocaleString('it-IT',{maximumFractionDigits:2})}%`:''}</b>}
      {job.status === 'Consegnata' && <small>Vettura consegnata · lavorazioni chiuse. Eventuali dati mancanti riguardano il consuntivo economico.</small>}

      <small>Le spese generali sono già comprese nell’obiettivo mensile e non vengono sottratte da questo margine. Il personale viene sottratto una sola volta: ore registrate × costo orario attualmente impostato per ogni operatore. Il costo storico della manodopera resta da verificare. Questo margine serve a coprire l’obiettivo; non è un utile netto dopo tutte le spese.</small>
      {(result.materialsEstimated||result.partsEstimated||result.otherEstimated) && <small>Stima parziale: alcuni materiali, ricambi o costi diretti sono ancora preventivati.</small>}
      {result.missing.length>0 && <small>Dati da completare: {result.missing.join('; ')}.</small>}
    </div></div>
    <div className="table-wrap"><table><thead><tr><th>Calcolo sulla vettura</th><th>Importo</th></tr></thead><tbody>
      <tr><th>Ricavo · IVA esclusa</th><td>{money(result.revenueCents)}</td></tr>
      <tr><th>Materiali</th><td>{money(result.materialCents)}</td></tr>
      <tr><th>Ricambi</th><td>{money(result.partsCents)}</td></tr>
      <tr><th>Manodopera a tariffa attuale (stima)</th><td>{money(result.laborCents)}</td></tr>
      <tr><th>Altri costi diretti</th><td>{money(result.otherCents)}</td></tr>
      <tr><th>Margine disponibile per l’obiettivo</th><td>{money(amount)}</td></tr>
    </tbody></table></div>
  </section>
}
