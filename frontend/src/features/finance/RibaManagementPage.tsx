import { useState } from 'react'
import type { ErpData, Invoice, Vehicle } from '../../types'
import type { VehicleWork } from '../../services/productionPlanningState'
import { Modal } from '../../components/Modal'
import { VehicleWorkDetails } from '../vehicles/ArchivedVehicleDetails'
import { ribaVehicleOptions } from '../../services/vehicleRiba'
import { ribaCustomerIds,ribaOverview,setRibaInvoiceReference } from '../../services/ribaManagement'
import { settleRibaBatch } from '../../services/finance'
import type { RibaBatch } from '../../types'
import { VehicleRibaModal } from './VehicleRibaModal'
const money=(n:number)=>n.toLocaleString('it-IT',{style:'currency',currency:'EUR'})
export function RibaManagementPage({data,onChange,vehicleWork}:{data:ErpData;onChange:(data:ErpData)=>void;vehicleWork?:VehicleWork[]}) {
 const [query,setQuery]=useState(''),[customerId,setCustomerId]=useState(''),[vehicleId,setVehicleId]=useState<string>()
 const [error,setError]=useState('')
 const [workVehicleId, setWorkVehicleId] = useState<string>()
 const [invoiceChoice, setInvoiceChoice] = useState<Invoice>()
 const workVehicle = data.vehicles.find(vehicle => vehicle.id === workVehicleId)
 const vehiclesById = new Map(data.vehicles.map(vehicle => [vehicle.id, vehicle]))
 const invoicesById = new Map(data.invoices.map(invoice => [invoice.id, invoice]))

 function invoiceVehicles(invoice: Invoice): Vehicle[] {
  const ids = new Set([invoice.vehicleId, ...invoice.lines.map(line => line.vehicleId)])
  const linked = [...ids].flatMap(id => {
   const vehicle = id ? vehiclesById.get(id) : undefined
   return vehicle ? [vehicle] : []
  })
  return linked.length ? linked : data.vehicles.filter(vehicle => vehicle.invoiceId === invoice.id)
 }

 function openInvoice(invoiceId: string | null) {
  const invoice = invoiceId ? invoicesById.get(invoiceId) : undefined
  if (!invoice) return
  const vehicles = invoiceVehicles(invoice)
  if (vehicles.length === 1) setWorkVehicleId(vehicles[0].id)
  else setInvoiceChoice(invoice)
 }

 const eligible=ribaCustomerIds(data)
 const overview=ribaOverview(data)
 const summaryById=new Map(overview.customers.map(r=>[r.customerId,r]))
 const customers=data.customers.filter(c=>eligible.has(c.id)||summaryById.has(c.id)).filter(c=>c.name.toLocaleLowerCase().includes(query.toLocaleLowerCase())).sort((a,b)=>(summaryById.get(a.id)?.nextDue||'9999').localeCompare(summaryById.get(b.id)?.nextDue||'9999')||a.name.localeCompare(b.name))
 const customer=data.customers.find(c=>c.id===customerId)
 const pending=ribaVehicleOptions(data).filter(o=>o.invoiceId ? data.invoices.some(i=>i.id===o.invoiceId&&i.customerId===customerId&&i.paymentMethod==='R.I.B.A.'&&i.documentStatus!=='bozza') : data.vehicles.find(v=>v.id===o.vehicleId)?.customerId===customerId)
 const unlinkedPending=Math.max(0,(summaryById.get(customerId)?.pending??0)-pending.reduce((s,r)=>s+Math.round(r.amount*100),0))
 const loaded=data.ribaBatches.filter(b=>!['Stornata','Insoluta'].includes(b.status)).flatMap(b=>{
 const links=[...(b.vehicleLinks??[]),...(b.pendingVehicleLinks??[])]
 const rows=links.filter(l=>data.vehicles.find(v=>v.id===l.vehicleId)?.customerId===customerId).map(l=>({vehicleId:l.vehicleId,plate:l.plate,amount:l.amount,batch:b}))
 for(const a of b.allocations){if(links.some(l=>'invoiceId' in l && l.invoiceId===a.invoiceId))continue;const invoice=data.invoices.find(i=>i.id===a.invoiceId&&i.customerId===customerId);if(!invoice)continue;const vehicles=[...new Set(invoice.lines.map(l=>l.vehicleId).filter(Boolean))];if(!vehicles.length&&invoice.vehicleId)vehicles.push(invoice.vehicleId);const weights=vehicles.map(id=>invoice.lines.filter(l=>l.vehicleId===id).reduce((s,l)=>s+l.total,0));const total=weights.reduce((s,n)=>s+n,0);let assigned=0;vehicles.forEach((id,index)=>{const amount=index===vehicles.length-1?a.amount-assigned:Math.round(a.amount*(total?weights[index]/total:1/vehicles.length)*100)/100;assigned+=amount;rows.push({vehicleId:id,plate:data.vehicles.find(v=>v.id===id)?.plate??'Vettura',amount,batch:b})})}
 return rows
 })
 return <section className="panel"><h2>Gestione RiBa</h2><label>Nome cliente<input value={query} onChange={e=>{setQuery(e.target.value);setCustomerId('')}} placeholder="Cerca cliente…" /></label><p>Posizioni aperte · IVA inclusa. Le RiBa caricate sono suddivise tra anticipo effettivo e residuo in maturazione. Le vetture non fatturate sono importi indicativi.</p><div style={{display:'grid',gap:12}}>{customers.map(c=>{const r=summaryById.get(c.id);return <article className="panel" key={c.id}><button onClick={()=>{setCustomerId(c.id);setQuery(c.name)}}>{c.name}</button><RibaOverviewAmounts values={r}/>{r?.nextDue&&<p>Prossima scadenza: {r.nextDue}</p>}{r?.transferRows.map(t=><p key={t.id}>Bonifico <button type="button" onClick={()=>openInvoice(t.id)}>Fattura {t.number}</button> · {money(t.amount/100)} · Scadenza {t.dueDate||'da verificare'}</p>)}</article>})}{!query&&summaryById.has('')&&<article className="panel"><strong>Posizioni senza cliente associato · da verificare</strong><RibaOverviewAmounts values={summaryById.get('')}/></article>}</div>{error&&<p role="alert">{error}</p>}{!customers.length&&<p>Nessun cliente con RiBa caricate o disponibili da caricare.</p>}{customer&&<><h3>{customer.name}</h3><p>Totali IVA inclusa, su tutti i periodi. Le caricate comprendono anche le distinte incassate; quelle stornate o insolute sono escluse. Le quote delle vecchie distinte senza dettaglio vettura sono ripartite in proporzione alle righe fattura.</p><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,320px),1fr))',gap:20}}><section><h3>RiBa caricate · {money(loaded.reduce((s,r)=>s+r.amount,0))}</h3>{loaded.map((r,i)=><div className="panel" key={`${r.batch.id}-${i}`}><strong>{r.plate} · {money(r.amount)}</strong><p>Distinta {r.batch.number} · {r.batch.status}</p><p>Caricata {r.batch.presentationDate} · Scadenza {r.batch.dueDate}</p><RibaRowActions data={data} batch={r.batch} vehicleId={r.vehicleId} onChange={onChange} onError={setError} onOpenVehicle={()=>setWorkVehicleId(r.vehicleId)}/><button onClick={()=>setVehicleId(r.vehicleId)}>Gestisci RiBa</button></div>)}{!loaded.length&&<p>Nessuna RiBa caricata.</p>}</section><section><h3>RiBa da caricare · {money((summaryById.get(customerId)?.pending??0)/100)}</h3>{pending.map(r=><div className="panel" key={r.key}><strong>{r.plate} · {r.amount>0?money(r.amount):'Importo da inserire'}</strong><p>{r.invoiceId ? <button type="button" onClick={()=>openInvoice(r.invoiceId)}>Fattura {r.invoiceNumber}</button> : r.invoiceNumber}</p><button onClick={()=>setVehicleId(r.vehicleId)}>Carica RiBa</button></div>)}{unlinkedPending>0&&<p role="status">{money(unlinkedPending/100)} da associare a vetture o fatture prima di poter caricare la RiBa.</p>}{!pending.length&&<p>Nessuna vettura disponibile da caricare.</p>}</section></div></>}<section className="panel" aria-label="Riepilogo complessivo di tutti i clienti"><h3>Riepilogo complessivo · tutti i clienti</h3><RibaOverviewAmounts values={overview.totals}/><p><strong>Totale posizioni aperte: {money((overview.totals.pending+overview.totals.loaded+overview.totals.transfers)/100)}</strong></p><small>Include le RiBa anticipate ancora aperte; non rappresenta la liquidità ancora da incassare. Il riepilogo non è limitato dal filtro cliente.</small></section>{vehicleId&&<VehicleRibaModal data={data} vehicleId={vehicleId} onClose={()=>setVehicleId(undefined)} onAddBank={bank=>onChange({...data,bankAccounts:[...data.bankAccounts,bank]})} onSave={next=>{onChange(next);setVehicleId(undefined)}}/>}
 {invoiceChoice && <Modal title={`Fattura ${invoiceChoice.number} · Vetture collegate`} onClose={() => setInvoiceChoice(undefined)}>
  {invoiceVehicles(invoiceChoice).length === 0 && <p>Nessuna vettura collegata alla fattura.</p>}
  {invoiceVehicles(invoiceChoice).map(vehicle => <p key={vehicle.id}>
   <button type="button" onClick={() => {
    setInvoiceChoice(undefined)
    setWorkVehicleId(vehicle.id)
   }}>{vehicle.plate} · {vehicle.make} {vehicle.model}</button>
  </p>)}
 </Modal>}
 {workVehicle && <VehicleWorkDetails data={data} vehicle={workVehicle} vehicleWork={vehicleWork}
  onClose={() => setWorkVehicleId(undefined)} />}
 </section>
}

function RibaOverviewAmounts({values}:{values?:{pending:number;loaded:number;advanced:number;maturity:number;transfers:number}}){
 const items=[['RiBa da caricare',values?.pending??0],['RiBa caricate aperte',values?.loaded??0],['RiBa anticipate',values?.advanced??0],['RiBa in maturazione',values?.maturity??0],['Bonifici da incassare',values?.transfers??0]] as const
 return <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(150px,1fr))',gap:12}}>{items.map(([label,amount])=><div key={label}><small>{label}</small><div><strong>{money(amount/100)}</strong></div></div>)}</div>
}

function RibaRowActions({data,batch,vehicleId,onChange,onError,onOpenVehicle}:{data:ErpData;batch:RibaBatch;vehicleId:string;onChange:(data:ErpData)=>void;onError:(message:string)=>void;onOpenVehicle:()=>void}) {
 const linkedInvoice=data.invoices.find(i=>batch.allocations.some(a=>a.invoiceId===i.id)&&(i.vehicleId===vehicleId||i.lines.some(l=>l.vehicleId===vehicleId)))
 const saved=batch.invoiceReferences?.find(r=>r.vehicleId===vehicleId)?.number??linkedInvoice?.number??''
 const [number,setNumber]=useState(saved)
 const [date,setDate]=useState(()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Rome'}).format(new Date()))
 const perform=(action:()=>void)=>{try{action();onError('')}catch(e){onError(e instanceof Error?e.message:'Operazione non riuscita.')}}
 return <div>{saved && <button type="button" onClick={onOpenVehicle}>Fattura {saved}</button>}<label>Numero fattura · riferimento<input value={number} onChange={e=>setNumber(e.target.value)}/></label><button onClick={()=>perform(()=>onChange(setRibaInvoiceReference(data,batch.id,vehicleId,number)))}>Salva numero fattura</button><small>Riferimento della vettura: non emette né modifica una fattura fiscale.</small>{batch.status==='Chiusa'?<p className="tag">Pagata · incasso definitivo registrato</p>:<><label>Data pagamento<input type="date" value={date} onChange={e=>setDate(e.target.value)}/></label><button onClick={()=>{if(window.confirm(`Registrare come pagata l’intera distinta ${batch.number} di ${money(batch.total)}? Sono incluse tutte le vetture della distinta, anche di altri clienti. L’incasso aggiorna il saldo bancario una sola volta.`))perform(()=>onChange(settleRibaBatch(data,batch.id,date)))}}>Segna distinta pagata</button></>}</div>
}
