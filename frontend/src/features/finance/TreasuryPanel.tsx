import type { ErpData } from '../../types'
import { MINIMUM_OWNER_NET_TARGET, treasuryPlan } from '../../services/treasury'
const money=(amount:number)=>new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR'}).format(amount)
export function TreasuryPanel({data,compact = false}: {data:ErpData;compact?:boolean}) {
 const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Rome'}).format(new Date())
 const plan=treasuryPlan(data,today,90,MINIMUM_OWNER_NET_TARGET)
 if(compact) return <section className="panel"><h3>Scadenze da controllare · 15 giorni</h3>{plan.alerts.length?<ul>{plan.alerts.slice(0,8).map(item=><li key={`${item.kind}-${item.id}`}><strong>{item.kind} · {item.date}</strong>: {item.title} · {money(item.amount)}</li>)}</ul>:<p>Nessuna scadenza da segnalare.</p>}<p>Apri Finance per tutte le scadenze e il prospetto degli anticipi R.I.B.A.</p></section>
 return <section className="panel"><span className="eyebrow">SCADENZE E ANTICIPI · 90 GIORNI</span><h3>Castelletto R.I.B.A. · 40.000 €</h3>
 <div className="stat-grid"><div className="stat-card"><span>Castelletto utilizzato</span><strong>{money(plan.exposure)}</strong></div><div className="stat-card"><span>Disponibile</span><strong>{money(plan.available)}</strong></div><div className="stat-card"><span>Fabbisogno stimato di anticipo</span><strong>{plan.hasBankBalance ? money(plan.needed) : 'Da calcolare'}</strong>{plan.hasBankBalance && plan.needed > 0 && <small>Prima carenza il {plan.firstShortageDate}</small>}</div><div className="stat-card"><span>Proposta anticipo Ri.Ba.</span><strong>{plan.hasBankBalance ? money(plan.proposedAmount) : 'Da calcolare'}</strong><small>{plan.proposed.length} fatture o distinte · al lordo di commissioni e interessi</small></div></div>
 <div className="stat-grid">
  <div className="stat-card"><span>Riserva minima</span><strong>{money(plan.reserve)}</strong></div>
  <div className="stat-card"><span>Obiettivo netto titolare mensile</span><strong>{money(plan.ownerTarget)}</strong>{plan.ownerAlreadyWithdrawn > 0 && <small>Già registrati {money(plan.ownerAlreadyWithdrawn)}</small>}</div>
  {plan.hasBankBalance && plan.needed > 0 && <div className="stat-card"><span>IVA e F24 fino al {plan.criticalDate}</span><strong>{money(plan.taxesByCriticalDate)}</strong><small>In base alle scadenze registrate e all’IVA prevista</small></div>}
  <div className="stat-card"><span>Prelievo massimo disponibile</span><strong>{plan.withdrawable === null ? 'Da calcolare' : money(plan.withdrawable)}</strong><small>Entro il compenso maturato, al netto delle uscite dei prossimi 90 giorni. Si basa sugli accrediti già registrati.</small></div>
  <div className="stat-card"><span>Compenso titolare maturato nel mese</span><strong>{plan.recognizedOwnerPay === null ? 'Indica il titolare nel Planner' : money(plan.recognizedOwnerPay)}</strong></div>
 </div>
 {plan.ownerSchedule.length > 0 && <p>Compensi titolare ancora da coprire nei 90 giorni: <strong>{money(plan.ownerSchedule.reduce((total, item) => total + item.amount, 0))}</strong> ({plan.ownerSchedule.map(item => `${item.monthKey}: ${money(item.amount)}`).join(' · ')}). Obiettivo di previsione, non prelievo automatico.</p>}
 <p>Il saldo registrato è la base del calcolo. Le fatture aperte entrano nella previsione alla data d’incasso prevista. Fatturato IVA esclusa ancora da raggiungere nel mese {money(plan.revenueGap)}.</p>
 {!plan.hasBankBalance&&<p role="alert">Inserisci il saldo della banca: senza saldo il fabbisogno non è attendibile.</p>}
 {plan.hasBankBalance && plan.uncovered>0&&<p role="alert">Fabbisogno che resta da coprire {money(plan.uncovered)}.</p>}
 {plan.proposed.length>0&&<>
  <table><thead><tr><th>Documento da valutare</th><th>Incasso previsto</th><th>Importo proposto</th></tr></thead><tbody>{plan.proposed.map(item=><tr key={`${item.kind}-${item.id}`}><td>{item.kind} {item.number}</td><td>{item.date}</td><td>{money(item.proposedAmount)}</td></tr>)}</tbody></table>
  <p>Verifica con la banca l’importo anticipabile, il costo e la data di accredito. Registra l’anticipo dopo l’accredito.</p>
 </>}
 <h3>Avvisi a 15 giorni</h3><p>Gli avvisi sono visibili nel gestionale e restano fino alla registrazione del pagamento o della presentazione della R.I.B.A.</p>
 {plan.alerts.length? <ul>{plan.alerts.map(item=><li key={`${item.kind}-${item.id}`}><strong>{item.kind} · {item.date<today?'SCADUTO':item.date}</strong>: {item.title} · {money(item.amount)}</li>)}</ul>:<p>Nessuna scadenza da segnalare nei prossimi 15 giorni.</p>}
 </section>
}
