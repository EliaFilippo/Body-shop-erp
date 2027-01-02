import type { ErpData } from '../types'
import { isRealizedInvoice } from './historicalActuals'
import { expectedPaymentDate } from './paymentTerms'
const round=(amount:number)=>Math.round(amount*100)/100
export function confirmedQuoteForecasts(data: ErpData) {
  const coveredByVehicle = new Map<string, number>()
  for (const batch of data.ribaBatches) {
    if (batch.status === 'Insoluta' || batch.status === 'Stornata') continue
    for (const link of batch.pendingVehicleLinks ?? []) {
      coveredByVehicle.set(link.vehicleId, round((coveredByVehicle.get(link.vehicleId) ?? 0) + link.amount))
    }
  }
  const invoices = data.invoices.filter(invoice => invoice.status !== 'Stornata')
  const estimates = (data.estimates ?? []).filter(estimate => estimate.status === 'Approvato' && estimate.paymentTerms && Boolean(expectedPaymentDate(estimate.paymentTerms,estimate.requestedDeliveryDate)))
    .filter(estimate => {
      const job = (data.jobs ?? []).find(item => item.estimateId === estimate.id)
      if (job?.status === 'Annullata') return false
      const vehicleId = job?.vehicleId ?? estimate.vehicleId
      const linkedQuoteIds = (data.quotes ?? []).filter(quote => quote.estimateId === estimate.id).map(quote => quote.id)
      return !invoices.some(invoice => invoice.quoteId === estimate.id || linkedQuoteIds.includes(invoice.quoteId ?? '') || (vehicleId && (invoice.vehicleId === vehicleId || invoice.lines.some(line => line.vehicleId === vehicleId))))
        && !data.vehicles.some(vehicle => vehicle.id === vehicleId && Boolean(vehicle.invoiceId))
    })
  const quotes = (data.quotes ?? []).filter(quote => quote.status === 'accettato' && !quote.invoiceId && quote.paymentTerms && Boolean(expectedPaymentDate(quote.paymentTerms,data.vehicles.find(vehicle=>vehicle.id===quote.vehicleId)?.requestedDeliveryDate)))
    .filter(quote => !estimates.some(estimate => estimate.id === quote.estimateId) && !invoices.some(invoice => invoice.quoteId === quote.id || Boolean(quote.vehicleId) && (invoice.vehicleId === quote.vehicleId || invoice.lines.some(line => line.vehicleId === quote.vehicleId))))
  return [...estimates, ...quotes].flatMap(document => {
    const estimateId = 'estimateId' in document ? document.estimateId : document.id
    const job = estimateId ? (data.jobs ?? []).find(item => item.estimateId === estimateId) : undefined
    const vehicleId = job?.vehicleId ?? document.vehicleId ?? ''
    const covered = Math.min(document.total, coveredByVehicle.get(vehicleId) ?? 0)
    if (covered > 0) coveredByVehicle.set(vehicleId, round((coveredByVehicle.get(vehicleId) ?? 0) - covered))
    const amount = round(document.total - covered)
    const dueDate = expectedPaymentDate(document.paymentTerms, ('requestedDeliveryDate' in document ? document.requestedDeliveryDate : undefined)
      || data.vehicles.find(vehicle => vehicle.id === vehicleId)?.requestedDeliveryDate)
    return amount > 0 ? [{ amount, dueDate }] : []
  })
}


export function receivableInvoiceBalances(data: ErpData) {
 const allocated = new Map<string, number>()
 for (const batch of data.ribaBatches) {
  if (!['Presentata', 'Anticipata'].includes(batch.status)) continue
  for (const item of batch.allocations) {
   allocated.set(item.invoiceId, (allocated.get(item.invoiceId) ?? 0) + item.amount)
  }
 }
 return data.invoices.filter(invoice => isRealizedInvoice(invoice) && !['Incassata', 'Insoluta', 'Contestata'].includes(invoice.status))
  .map(invoice => ({
   invoice,
   amount: round(Math.max(0, invoice.total - invoice.collectedAmount - Math.max(invoice.ribaAllocatedAmount, allocated.get(invoice.id) ?? 0))),
  }))
}

export function receivableFlows(data:ErpData){
 const active=data.ribaBatches.filter(batch=>['Presentata','Anticipata'].includes(batch.status))
 const invoices=receivableInvoiceBalances(data).map(({invoice, amount}) =>
  ({dueDate:invoice.dueDate,amount,kind:'invoice' as const}))
 const batches=active.map(batch=>({dueDate:batch.collectionDate||batch.dueDate,amount:round(Math.max(0,batch.total-batch.advancedAmount)),kind:'riba' as const}))
 return [...invoices,...batches,...confirmedQuoteForecasts(data).map(item=>({...item,kind:'forecast' as const}))].filter(item=>item.amount>0&&Boolean(item.dueDate))
}
export function ribaDueAlerts(data:ErpData,referenceDate:string){
 const limit=new Date(`${referenceDate}T12:00:00Z`);limit.setUTCDate(limit.getUTCDate()+15)
 return data.ribaBatches.filter(batch=>['Presentata','Anticipata'].includes(batch.status)&&batch.dueDate<=limit.toISOString().slice(0,10)).sort((a,b)=>a.dueDate.localeCompare(b.dueDate))
}
