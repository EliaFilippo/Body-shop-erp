import type { ErpData } from '../types'
import { ribaVehicleOptions } from './vehicleRiba'
export function ribaCustomerIds(data: ErpData) {
 const ids=new Set<string>()
 for(const option of ribaVehicleOptions(data)) {
  if(option.invoiceId && data.invoices.find(i=>i.id===option.invoiceId)?.paymentMethod!=='R.I.B.A.')continue
  const customerId=data.vehicles.find(v=>v.id===option.vehicleId)?.customerId
  if(customerId)ids.add(customerId)
 }
 for(const batch of data.ribaBatches){
  if(['Stornata','Insoluta'].includes(batch.status))continue
  for(const link of [...(batch.vehicleLinks??[]),...(batch.pendingVehicleLinks??[])]){const customerId=data.vehicles.find(v=>v.id===link.vehicleId)?.customerId;if(customerId)ids.add(customerId)}
  for(const allocation of batch.allocations){const customerId=data.invoices.find(i=>i.id===allocation.invoiceId)?.customerId;if(customerId)ids.add(customerId)}
 }
 return ids
}
export function setRibaInvoiceReference(data:ErpData,batchId:string,vehicleId:string,number:string):ErpData {
 const batch=data.ribaBatches.find(b=>b.id===batchId)
 if(!batch || ['Stornata','Insoluta'].includes(batch.status))throw new Error('RiBa non disponibile.')
 const linked=[...(batch.vehicleLinks??[]),...(batch.pendingVehicleLinks??[])].some(l=>l.vehicleId===vehicleId) || batch.allocations.some(a=>data.invoices.some(i=>i.id===a.invoiceId&&(i.vehicleId===vehicleId||i.lines.some(l=>l.vehicleId===vehicleId))))
 if(!linked)throw new Error('Vettura non collegata alla distinta.')
 const references=(batch.invoiceReferences??[]).filter(r=>r.vehicleId!==vehicleId)
 if(number.trim())references.push({vehicleId,number:number.trim()})
 return {...data,ribaBatches:data.ribaBatches.map(b=>b.id===batchId?{...b,invoiceReferences:references,updatedAt:new Date().toISOString()}:b)}
}

/** Amounts in integer cents. Caricate means open batches (not settled);
 * advance is the actual amount advanced, maturity the remaining face amount.
 * Allocation rows are authoritative for billed amounts; vehicle links only
 * supply detail, and pending links cover amounts not yet billed. */
export function ribaOverview(data: ErpData) {
 type Transfer={id:string;number:string;dueDate:string;amount:number}
 type Row={customerId:string;pending:number;loaded:number;advanced:number;maturity:number;transfers:number;transferRows:Transfer[];nextDue:string}
 const rows=new Map<string,Row>()
 const row=(id:string)=>{let r=rows.get(id);if(!r){r={customerId:id,pending:0,loaded:0,advanced:0,maturity:0,transfers:0,transferRows:[],nextDue:''};rows.set(id,r)}return r}
 const cents=(n:number)=>Math.round(n*100)
 const due=(r:Row,date:string)=>{if(date&&(!r.nextDue||date<r.nextDue))r.nextDue=date}
 const invoiceById=new Map(data.invoices.map(i=>[i.id,i]))
 const vehicleById=new Map(data.vehicles.map(v=>[v.id,v]))
 const customerIds=new Set(data.customers.map(c=>c.id))
 const customerKey=(id:string|undefined)=>id&&customerIds.has(id)?id:''
 for(const i of data.invoices){
  if(i.paymentMethod!=='R.I.B.A.'||i.documentStatus==='bozza'||['Incassata','Stornata','Insoluta','Contestata'].includes(i.status))continue
  const amount=Math.max(0,cents(i.total)-cents(i.collectedAmount)-cents(i.ribaAllocatedAmount))
  if(!amount)continue
  const r=row(customerKey(i.customerId))
  r.pending+=amount;due(r,i.dueDate)
 }
 // Unbilled options are indicative, not a second copy of an invoice.
 for(const o of ribaVehicleOptions(data)){
  if(o.invoiceId)continue
  const r=row(customerKey(vehicleById.get(o.vehicleId)?.customerId))
  r.pending+=cents(o.amount)
 }
 for(const i of data.invoices){
  if(i.paymentMethod!=='Bonifico'||i.documentStatus==='bozza'||['Incassata','Stornata','Insoluta','Contestata'].includes(i.status))continue
  const amount=Math.max(0,cents(i.total)-cents(i.collectedAmount)-cents(i.ribaAllocatedAmount))
  if(!amount)continue
  const r=row(customerKey(i.customerId))
  r.transfers+=amount;r.transferRows.push({id:i.id,number:i.number,dueDate:i.dueDate,amount});due(r,i.dueDate)
 }
 for(const b of data.ribaBatches){
  if(b.status!=='Presentata'&&b.status!=='Anticipata')continue
  const amounts=new Map<string,number>()
  const add=(id:string|undefined,n:number)=>{const key=customerKey(id);amounts.set(key,(amounts.get(key)??0)+cents(n))}
  for(const a of b.allocations)add(invoiceById.get(a.invoiceId)?.customerId,a.amount)
  for(const l of b.pendingVehicleLinks??[])add(vehicleById.get(l.vehicleId)?.customerId,l.amount)
  const total=cents(b.total)
  const accounted=[...amounts.values()].reduce((s,n)=>s+n,0)
  // Reconcile legacy batches without reconstructible links, never duplicate them.
  if(accounted>total||accounted<0){amounts.clear();amounts.set('',total)}
  else if(accounted<total)amounts.set('',(amounts.get('')??0)+total-accounted)
  const advance=Math.max(0,Math.min(total,cents(b.advancedAmount)))
  const recorded=new Map<string,number>()
  for(const [id,value] of Object.entries(b.advancedByCustomer??{})){
   const key=customerKey(id)
   recorded.set(key,(recorded.get(key)??0)+cents(value))
  }
  const useRecorded=[...recorded.values()].reduce((sum,value)=>sum+value,0)===advance
   && [...recorded].every(([id,value])=>value>=0&&value<=(amounts.get(id)??0))
  let cumulative=0,assigned=0
  for(const [id,n] of amounts){
   cumulative+=n
   const next=total>0?Math.round(advance*cumulative/total):0
   const part=useRecorded ? recorded.get(id)??0 : next-assigned;assigned=next
   const r=row(id);r.loaded+=n;r.advanced+=part;r.maturity+=n-part;due(r,b.collectionDate||b.dueDate)
  }
 }
 const customers=[...rows.values()].sort((a,b)=>(a.nextDue||'9999').localeCompare(b.nextDue||'9999')||
  (data.customers.find(c=>c.id===a.customerId)?.name??'').localeCompare(data.customers.find(c=>c.id===b.customerId)?.name??''))
 for(const r of customers)r.transferRows.sort((a,b)=>a.dueDate.localeCompare(b.dueDate))
 const totals=customers.reduce((s,r)=>({pending:s.pending+r.pending,loaded:s.loaded+r.loaded,advanced:s.advanced+r.advanced,maturity:s.maturity+r.maturity,transfers:s.transfers+r.transfers}),{pending:0,loaded:0,advanced:0,maturity:0,transfers:0})
 return {customers,totals}
}
