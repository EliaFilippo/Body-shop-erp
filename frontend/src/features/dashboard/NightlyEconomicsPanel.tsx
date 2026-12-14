import type {NightlyEconomicSnapshot} from '../../types'
const money=(n:number|null)=>n===null?'Dato non disponibile':n.toLocaleString('it-IT',{style:'currency',currency:'EUR'})
const hours=(n:number)=>`${n.toLocaleString('it-IT',{maximumFractionDigits:2})} h`
export function NightlyEconomicsPanel({snapshot:s}:{snapshot:NightlyEconomicSnapshot}){
 const missingHours=s.attendance?.shortfalls.filter(row=>row.date.startsWith(s.monthKey))
  .reduce((sum,row)=>sum+(row.plannedSeconds-row.workedSeconds)/3600,0)
 return <section className="panel" aria-label="Tariffe e obiettivo dal ricalcolo notturno">
  <div className="panel-head"><div><span className="eyebrow">RICALCOLO NOTTURNO · {s.plannedFor}</span><h3>Tariffe separate e obiettivo giornaliero</h3></div></div>
  <div className="planner-detail-summary-grid economic-grid">
   <div><span>Costo orario consuntivo</span><strong>{money(s.realHourlyCost)}{s.realHourlyCost!==null?'/h':''}</strong></div>
   <div><span>Tariffa obiettivo sul fatturato residuo</span><strong>{money(s.targetHourlyRate)}{s.targetHourlyRate!==null?'/h':''}</strong></div>
   <div><span>Obiettivo del {s.plannedFor}</span><strong>{money(s.dailyGoal)}</strong></div>
   <div><span>Ore produttive registrate nel mese</span><strong>{hours(s.productiveHours)}</strong></div>
   <div><span>Ore produttive residue stimate</span><strong>{hours(s.remainingProductiveHours)}</strong></div>
   {missingHours!==undefined&&<div><span>Ore mancanti a giornata chiusa</span><strong>{hours(missingHours)}</strong></div>}
   <div><span>Fatturato netto ancora necessario</span><strong>{money(s.residualRevenue)}</strong></div>
  </div>
  {s.margin && <section aria-label="Margine al ricalcolo notturno">
   <h4>Margine prodotto · {s.margin.monthKey}</h4>
   <div className="planner-detail-summary-grid economic-grid">
    <div><span>Obiettivo base margine</span><strong>{money(s.margin.baseGoal)}</strong></div>
    <div><span>Riporto precedente</span><strong>{money(s.margin.carryIn)}</strong></div>
    <div><span>Margine prodotto</span><strong>{money(s.margin.marginProduced)}</strong></div>
    <div><span>Residuo margine</span><strong>{money(s.margin.remaining)}</strong></div>
   </div>
   {(s.margin.incomplete || s.margin.provisional) && <small>Margine provvisorio o incompleto: non è un risultato definitivo.</small>}
   <small>Fotografia al {new Date(s.margin.asOf).toLocaleString('it-IT',{timeZone:'Europe/Rome'})}; distinta dal fatturato e dalle stime di consegna.</small>
  </section>}
  <p>Priorità ai box: scartare le vetture verniciate e asciutte, verniciare quelle pronte, incartare e preparare le successive. Poi consegna, margine e attesa.</p>
  <details><summary>Come vengono calcolati i valori</summary>
   <p>Obiettivo mensile {money(s.monthlyGoal)}; fatturato emesso IVA esclusa {money(s.realizedNetRevenue)}. Il fatturato residuo è ripartito sulle ore produttive ancora disponibili; il peso di ogni giornata segue i suoi turni e le assenze.</p>
   <p>Capacità residua: {s.capacitySource==='observed'?'resa produttiva osservata':'efficienza configurata in attesa di uno storico sufficiente'} ({s.utilizationPercent.toLocaleString('it-IT')}%). {s.attendance
    ? 'Il ricalcolo considera le ore mancanti delle giornate concluse. Le presenze vengono confrontate con il totale assegnato alla giornata, a prescindere dall’ora di inizio.'
    : 'Sono incluse le ore dei tablet e le ore storiche per le giornate senza registrazioni.'}</p>
   <p>Costo consuntivo: {money(s.accruedOperatingCosts)} di costi operativi maturati ÷ {hours(s.productiveHours)} produttive. I costi mensili sono riproporzionati allo stesso periodo delle ore registrate{s.observationStart?` (dal ${s.observationStart}, ${s.observationDays??0} giorni)`:""}. {s.payrollInMonthlyCosts?'Il personale è già nei costi mensili; si aggiungono solo gli operatori con costo esterno extra.':'Il personale è valorizzato alle tariffe operatore sulle ore registrate, comprese pulizie e pause caffè.'} I costi aggiuntivi inseriti nei Consuntivi entrano nel calcolo se rientrano nel periodo delle ore registrate.</p>
   <p>Calcolo aggiornato alle {new Date(s.asOf).toLocaleString('it-IT',{timeZone:'Europe/Rome'})}. I valori restano stabili fino al successivo ricalcolo notturno.</p>
  </details>
  {s.warnings.length>0&&<ul>{s.warnings.map(w=><li key={w}>{w}</li>)}</ul>}
 </section>
}
