import { expect,it } from 'vitest'
import { emptyData } from './erp'
import { ribaOverview } from './ribaManagement'
it('sums only open batches, splits actual advance without duplication and includes bonifico only once',()=>{
 const data=structuredClone(emptyData)
 data.customers=[{id:'a',name:'Alfa'},{id:'b',name:'Beta'}] as typeof data.customers
 data.invoices=[
  {id:'ia',customerId:'a',paymentMethod:'R.I.B.A.',total:100,collectedAmount:0,ribaAllocatedAmount:100,lines:[],dueDate:'2026-12-20'},
  {id:'ib',customerId:'b',paymentMethod:'R.I.B.A.',total:200,collectedAmount:0,ribaAllocatedAmount:200,lines:[],dueDate:'2026-12-20'},
  {id:'bank',customerId:'b',paymentMethod:'Bonifico',total:80,collectedAmount:20,ribaAllocatedAmount:0,lines:[],dueDate:'2026-12-10'},
 ] as unknown as typeof data.invoices
 data.ribaBatches=[
  {id:'open',status:'Anticipata',total:300,advancedAmount:120,dueDate:'2026-12-20',allocations:[{id:'1',invoiceId:'ia',amount:100},{id:'2',invoiceId:'ib',amount:200}],vehicleLinks:[{vehicleId:'v',invoiceId:'ia',plate:'AA',amount:100}]},
  {id:'closed',status:'Chiusa',total:500,advancedAmount:0,allocations:[]},
 ] as typeof data.ribaBatches
 const before=JSON.stringify(data)
 const result=ribaOverview(data)
 expect(result.totals).toEqual({pending:0,loaded:30000,advanced:12000,maturity:18000,transfers:6000})
 expect(result.customers.map(r=>r.customerId)).toEqual(['b','a'])
 expect(result.customers[1]).toMatchObject({loaded:10000,advanced:4000,maturity:6000})
 expect(JSON.stringify(data)).toBe(before)
})

it('counts an invoice residual even when its historical vehicle no longer resolves',()=>{
 const data=structuredClone(emptyData)
 data.customers=[{id:'a',name:'Alfa'}] as typeof data.customers
 data.invoices=[{id:'ia',customerId:'a',paymentMethod:'R.I.B.A.',total:100,collectedAmount:20,ribaAllocatedAmount:30,lines:[],dueDate:'2026-12-20'}] as unknown as typeof data.invoices
 expect(ribaOverview(data).totals.pending).toBe(5000)
})
