import { fireEvent,render,screen,within } from '@testing-library/react'
import { describe,it,expect,vi } from 'vitest'
import { emptyData } from '../../services/erp'
import { downloadEstimatePdf,estimatePdfFile } from '../../services/estimatePdf'
vi.mock('../../services/estimatePdf',()=>({estimatePdfFile:vi.fn(()=>new File(['pdf'],'AB123CD.pdf',{type:'application/pdf'})),downloadEstimatePdf:vi.fn()}))
import { isFastEstimateDraft } from '../../services/fastEstimate'
import { FastEstimateEditor } from './FastEstimateEditor'
describe('percorso fast in ufficio',()=>{
 it('elenca le lavorazioni in ordine alfabetico e permette di aggiungere Ritocchi',()=>{
  const done=vi.fn()
  render(<FastEstimateEditor data={structuredClone(emptyData)} onDone={done} onCancel={()=>{}}/>)
  fireEvent.change(screen.getByLabelText('Pannello'),{target:{value:'vettura-intera'}})
  const choices=screen.getAllByRole('button',{name:/ · (.*€|Inserisci tempo e prezzo)/})
  const names=choices.map(button=>button.textContent!.split(' · ')[0])
  expect(names).toEqual([...names].sort((a,b)=>a.localeCompare(b,'it')))
  fireEvent.click(screen.getByRole('button',{name:/^Ritocchi ·/}))
  expect(screen.getByLabelText('Descrizione riga 1')).toHaveValue('Ritocchi (lieve) · materiali inclusi')
 })
 it('bastano targa, cliente, pezzo e lavorazione per salvare un preventivo',()=>{
  const data=structuredClone(emptyData)
  data.customers=[{id:'c',name:'Mario Rossi',phone:'333',type:'Privato',email:'',taxId:'',address:'',createdAt:''}]
  const done=vi.fn();const {unmount}=render(<FastEstimateEditor data={data} onDone={done} onCancel={()=>{}}/>)
  fireEvent.change(screen.getByLabelText('Targa'),{target:{value:'AB123CD'}})
  fireEvent.change(screen.getByLabelText('Cliente'),{target:{value:'c'}})
  fireEvent.change(screen.getByLabelText('Pannello'),{target:{value:'porta-ant-sx'}})
  fireEvent.click(screen.getByRole('button',{name:/^Porta anteriore SX ·/}))
  expect(screen.getByLabelText('Riepilogo preventivo fast')).toHaveTextContent('180 min')
  fireEvent.click(screen.getByRole('button',{name:'Salva preventivo fast'}))
  expect(done).toHaveBeenCalledOnce()
  const [next,confirmed]=done.mock.calls[0]
  expect(confirmed).toBe(false);expect(next.estimates).toHaveLength(1);expect(next.jobs||[]).toHaveLength(0)
  const original = next.estimates[0]
  const legacy = {...original, source: undefined}
  expect(isFastEstimateDraft(next, legacy)).toBe(true)
  unmount()
  done.mockClear()
  render(<FastEstimateEditor data={{...next,estimates:[legacy]}} initial={legacy} onDone={done} onCancel={()=>{}}/>)
  expect(screen.getByLabelText('Targa')).toHaveValue('AB123CD')
  expect(screen.getByLabelText('Previsione consegna preventivo')).toBeVisible()
  fireEvent.change(screen.getByLabelText('Data consegna concordata'),{target:{value:'2027-12-20'}})
  fireEvent.click(screen.getByRole('button',{name:'Salva preventivo fast'}))
  const edited = done.mock.calls[0][0]
  expect(edited.estimates).toHaveLength(1)
  expect(edited.quotes).toHaveLength(1)
  expect(edited.estimates[0]).toMatchObject({id:original.id,number:original.number,source:'fast',requestedDeliveryDate:'2027-12-20'})
 })
 it('riapre le ore manuali decimali, le conserva nel ricalcolo e ripristina il valore automatico',()=>{
  const data=structuredClone(emptyData)
  data.customers=[{id:'c',name:'Mario Rossi',phone:'333',type:'Privato',email:'',taxId:'',address:'',createdAt:''}]
  const done=vi.fn()
  const {unmount}=render(<FastEstimateEditor data={data} onDone={done} onCancel={()=>{}}/>)
  fireEvent.change(screen.getByLabelText('Targa'),{target:{value:'AB123CD'}})
  fireEvent.change(screen.getByLabelText('Cliente'),{target:{value:'c'}})
  fireEvent.change(screen.getByLabelText('Pannello'),{target:{value:'porta-ant-sx'}})
  fireEvent.click(screen.getByRole('button',{name:/^Porta anteriore SX ·/}))
  const summary=()=>screen.getByRole('region',{name:'Riepilogo ore'})
  const edit=(label:string,value:string)=>{
   const card=within(summary()).getByText(new RegExp('^'+label+' ·')).closest('details')!
   if(!card.open)fireEvent.click(card.querySelector('summary')!)
   fireEvent.change(within(card).getByLabelText('Ore '+label),{target:{value}})
  }
  expect(summary()).toHaveTextContent('Totale ore · 3,00 h')
  edit('SR','1,25')
  edit('VE','0,75')
  expect(summary()).toHaveTextContent('60 min da ripartire tra P e VE')
  expect(summary()).toHaveTextContent('Totale ore · 3,25 h')
  edit('P','0')
  expect(summary()).not.toHaveTextContent('da ripartire')
  expect(summary()).toHaveTextContent('Totale ore · 3,00 h')
  fireEvent.click(screen.getByRole('button',{name:'Salva preventivo fast'}))
  expect(done).toHaveBeenCalledOnce()
  const saved=done.mock.calls[0][0]
  expect(saved.estimates[0]).toMatchObject({fastHourOverrides:{sr:1.25,ve:0.75,p:0},fastHoursTotal:3})
  unmount()
  done.mockClear()
  render(<FastEstimateEditor data={saved} initial={saved.estimates[0]} onDone={done} onCancel={()=>{}}/>)
  expect(summary()).toHaveTextContent('SR · 1,25 h · Manuale')
  expect(summary()).toHaveTextContent('P · 0,00 h · Manuale')
  fireEvent.click(screen.getByLabelText(/Includi lavaggio esterno/))
  expect(summary()).toHaveTextContent('Lav · 0,42 h')
  expect(summary()).toHaveTextContent('VE · 0,75 h · Manuale')
  edit('SR','')
  fireEvent.click(screen.getByRole('button',{name:'Salva preventivo fast'}))
  expect(done.mock.calls[0][0].estimates[0].fastHourOverrides).toEqual({ve:0.75,p:0})
 })
 it('solo la spunta cliente confermato abilita la creazione della commessa',()=>{
  const data=structuredClone(emptyData)
  const done=vi.fn();render(<FastEstimateEditor data={data} onDone={done} onCancel={()=>{}}/>)
  fireEvent.change(screen.getByLabelText('Targa'),{target:{value:'AB123CD'}})
  fireEvent.change(screen.getByLabelText('Cliente'),{target:{value:'new'}})
  fireEvent.change(screen.getByLabelText('Nome nuovo cliente'),{target:{value:'Mario Rossi'}})
  fireEvent.change(screen.getByLabelText('Telefono nuovo cliente'),{target:{value:'3331234567'}})
  fireEvent.change(screen.getByLabelText('Pannello'),{target:{value:'porta-ant-sx'}})
  fireEvent.click(screen.getByRole('button',{name:/^Porta anteriore SX ·/}))
  const discount = screen.getByLabelText('Sconto (%)')
  fireEvent.change(discount, {target:{value:'101'}})
  expect(screen.getByRole('button',{name:'Salva preventivo fast'})).toBeDisabled()
  fireEvent.change(discount, {target:{value:'10,5'}})
  expect(screen.getByLabelText('Riepilogo preventivo fast')).toHaveTextContent('134,25')
  fireEvent.click(screen.getByLabelText('Il cliente ha già confermato questo preventivo'))
  fireEvent.click(screen.getByRole('button',{name:'Conferma e crea commessa'}))
  const next = done.mock.calls[0][0]
  expect(next.jobs).toHaveLength(1)
  for (const saved of [next.estimates[0], next.quotes[0], next.jobs[0]]) {
   expect(saved).toMatchObject({taxableAmount:134.25,vatAmount:29.54,total:163.79})
  }
  expect(next.estimates[0].lines[0]).toMatchObject({unitPrice:150,discount:15.75,estimatedMinutes:180})
 })
 it('apre WhatsApp Web al cliente senza approvare automaticamente il preventivo',()=>{
  const data=structuredClone(emptyData)
  data.customers=[{id:'c',name:'Mario Rossi',phone:'3331234567',type:'Privato',email:'',taxId:'',address:'',createdAt:''}]
  const chat={opener:{},location:{href:''},close:vi.fn()}
  const open=vi.spyOn(window,'open').mockReturnValue(chat as unknown as Window)
  const done=vi.fn();render(<FastEstimateEditor data={data} onDone={done} onCancel={()=>{}}/>)
  fireEvent.change(screen.getByLabelText('Targa'),{target:{value:'AB123CD'}})
  fireEvent.change(screen.getByLabelText('Cliente'),{target:{value:'c'}})
  fireEvent.change(screen.getByLabelText('Pannello'),{target:{value:'porta-ant-sx'}})
  fireEvent.click(screen.getByRole('button',{name:/^Porta anteriore SX ·/}))
  fireEvent.click(screen.getByRole('button',{name:'Salva e invia su WhatsApp'}))
  expect(done).toHaveBeenCalledOnce()
  expect(done.mock.calls[0][1]).toBe(false)
  expect(done.mock.calls[0][0].estimates[0].status).toBe('Bozza')
  const url=new URL(chat.location.href)
  expect(url.hostname).toBe('web.whatsapp.com')
  expect(url.searchParams.get('phone')).toBe('393331234567')
  expect(url.searchParams.get('text')).toContain('in allegato il preventivo')
  expect(url.searchParams.get('text')).not.toContain('margine')
  expect(estimatePdfFile).toHaveBeenCalled()
  expect(downloadEstimatePdf).toHaveBeenCalledWith(expect.objectContaining({name:'AB123CD.pdf'}))
  open.mockRestore()
 })
 it('numero mancante impedisce apertura e salvataggio parziale',()=>{
  const data=structuredClone(emptyData)
  data.customers=[{id:'c',name:'Mario Rossi',phone:'',type:'Privato',email:'',taxId:'',address:'',createdAt:''}]
  const done=vi.fn();render(<FastEstimateEditor data={data} onDone={done} onCancel={()=>{}}/>)
  fireEvent.change(screen.getByLabelText('Targa'),{target:{value:'AB123CD'}})
  fireEvent.change(screen.getByLabelText('Cliente'),{target:{value:'c'}})
  fireEvent.change(screen.getByLabelText('Pannello'),{target:{value:'porta-ant-sx'}})
  fireEvent.click(screen.getByRole('button',{name:/^Porta anteriore SX ·/}))
  fireEvent.click(screen.getByRole('button',{name:'Salva e invia su WhatsApp'}))
  expect(done).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).toHaveTextContent('numero WhatsApp valido')
 })

})

describe('righe libere nel preventivo fast',()=>{
 const fillCustomer=()=>{
  fireEvent.change(screen.getByLabelText('Targa'),{target:{value:'AB123CD'}})
  fireEvent.change(screen.getByLabelText('Cliente'),{target:{value:'new'}})
  fireEvent.change(screen.getByLabelText('Nome nuovo cliente'),{target:{value:'Mario Rossi'}})
  fireEvent.change(screen.getByLabelText('Telefono nuovo cliente'),{target:{value:'3331234567'}})
 }
 it('modifica il testo della riga di listino conservando tempario e pannello',()=>{
  const done=vi.fn();render(<FastEstimateEditor data={structuredClone(emptyData)} onDone={done} onCancel={()=>{}}/>)
  fillCustomer()
  fireEvent.change(screen.getByLabelText('Pannello'),{target:{value:'porta-ant-sx'}})
  fireEvent.click(screen.getByRole('button',{name:/^Porta anteriore SX ·/}))
  fireEvent.change(screen.getByLabelText('Descrizione riga 1'),{target:{value:'Ripristino graffio porta sinistra'}})
  fireEvent.click(screen.getByRole('button',{name:'Salva preventivo fast'}))
  const next=done.mock.calls[0][0]
  expect(next.estimates[0].lines[0]).toMatchObject({description:'Ripristino graffio porta sinistra',estimatedMinutes:180,panelId:'porta-ant-sx'})
  expect(next.quotes[0].lines[0].description).toBe('Ripristino graffio porta sinistra')
 })
 it('salva e conferma una riga manuale con prezzo e tempo sulla fase selezionata',()=>{
  const done=vi.fn();render(<FastEstimateEditor data={structuredClone(emptyData)} onDone={done} onCancel={()=>{}}/>)
  fillCustomer()
  fireEvent.click(screen.getByRole('button',{name:'+ Aggiungi lavorazione manuale'}))
  expect(screen.getByRole('button',{name:'Salva preventivo fast'})).toBeDisabled()
  const description=screen.getByLabelText<HTMLInputElement>('Descrizione riga 1')
  fireEvent.change(description,{target:{value:'Ripristino '}})
  expect(description).toHaveValue('Ripristino ')
  fireEvent.change(description,{target:{value:description.value+'supporto personalizzato '}})
  fireEvent.change(screen.getByLabelText('Fase riga 1'),{target:{value:'Lattoneria'}})
  fireEvent.change(screen.getByLabelText('Prezzo riga 1 €'),{target:{value:'125'}})
  fireEvent.change(screen.getByLabelText('Minuti riga 1'),{target:{value:'45'}})
  expect(screen.getByLabelText('Riepilogo preventivo fast')).toHaveTextContent('45 min')
  fireEvent.click(screen.getByLabelText('Il cliente ha già confermato questo preventivo'))
  fireEvent.click(screen.getByRole('button',{name:'Conferma e crea commessa'}))
  expect(done).toHaveBeenCalledOnce()
  const next=done.mock.calls[0][0]
  expect(next.estimates[0].lines[0]).toMatchObject({description:'Ripristino supporto personalizzato',estimatedMinutes:45,unitPrice:125})
  expect(next.estimates[0].total).toBe(152.5)
  expect(next.jobs[0].phases.find((phase:{name:string})=>phase.name==='Lattoneria')).toMatchObject({notRequired:false,estimatedMinutes:45})
  expect(next.quotes[0].lines[0].description).toBe('Ripristino supporto personalizzato')
 })
})

it('permette più tempi sotto lo stesso prezzo nella riga manuale',()=>{
 const done=vi.fn();render(<FastEstimateEditor data={structuredClone(emptyData)} onDone={done} onCancel={()=>{}}/>)
 fireEvent.change(screen.getByLabelText('Targa'),{target:{value:'AB123CD'}})
 fireEvent.change(screen.getByLabelText('Cliente'),{target:{value:'new'}})
 fireEvent.change(screen.getByLabelText('Nome nuovo cliente'),{target:{value:'Mario Rossi'}})
 fireEvent.change(screen.getByLabelText('Telefono nuovo cliente'),{target:{value:'3331234567'}})
 fireEvent.click(screen.getByRole('button',{name:'+ Aggiungi lavorazione manuale'}))
 fireEvent.change(screen.getByLabelText('Descrizione riga 1'),{target:{value:'Verniciatura paraurti'}})
 fireEvent.change(screen.getByLabelText('Fase riga 1'),{target:{value:'Verniciatura'}})
 fireEvent.change(screen.getByLabelText('Minuti riga 1'),{target:{value:'60'}})
 fireEvent.change(screen.getByLabelText('Prezzo riga 1 €'),{target:{value:'185'}})
 fireEvent.click(screen.getByRole('button',{name:'+ Aggiungi fase riga 1'}))
 expect(screen.getByRole('button',{name:'Salva preventivo fast'})).toBeEnabled()
 fireEvent.change(screen.getByLabelText('Fase 2 riga 1'),{target:{value:'Incartatura'}})
 expect(screen.getByRole('button',{name:'Salva preventivo fast'})).toBeDisabled()
 fireEvent.change(screen.getByLabelText('Minuti fase 2 riga 1'),{target:{value:'20'}})
 fireEvent.click(screen.getByRole('button',{name:'+ Aggiungi fase riga 1'}))
 fireEvent.change(screen.getByLabelText('Fase 3 riga 1'),{target:{value:'Scartatura'}})
 fireEvent.change(screen.getByLabelText('Minuti fase 3 riga 1'),{target:{value:'10'}})
 expect(screen.getByLabelText('Riepilogo preventivo fast')).toHaveTextContent('90 min')
 fireEvent.click(screen.getByRole('button',{name:'Salva preventivo fast'}))
 expect(done.mock.calls[0][0].estimates[0].lines[0]).toMatchObject({unitPrice:185,estimatedMinutes:90,manualPhaseTimes:[{phase:'Verniciatura',minutes:60},{phase:'Incartatura',minutes:20},{phase:'Scartatura',minutes:10}]})
})

it('mostra il confronto economico prima della conferma e lo aggiorna cambiando prezzo e tempi',()=>{
 vi.useFakeTimers({toFake:['Date']})
 try {
  vi.setSystemTime(new Date('2026-11-02T06:00:00.000Z'))
 const data=structuredClone(emptyData)
 data.plannerSettings.monthlyRevenueGoal=25000
 data.plannerSettings.monthlyMarginGoal=16000
 data.plannerSettings.operators=[{id:'op',name:'Operatore',active:true,dailyHours:8,hourlyCost:20}]
 data.plannerSettings.internalCostSettings={...data.plannerSettings.internalCostSettings!,usePlannerCapacity:false,budgetMaterialsPercent:20,
 monthlyCostItems:[{id:'p',category:'personale',description:'Personale',monthlyAmount:4000,active:true},{id:'s',category:'affitto',description:'Struttura',monthlyAmount:6000,active:true}],
 productiveCapacity:{productiveOperators:2,hoursPerOperatorPerDay:8,workingDaysPerMonth:20,efficiencyPercent:62.5}}
 const done=vi.fn()
 render(<FastEstimateEditor data={data} onDone={done} onCancel={()=>{}}/>)
 fireEvent.click(screen.getByRole('button',{name:'+ Aggiungi lavorazione manuale'}))
 fireEvent.change(screen.getByLabelText('Descrizione riga 1'),{target:{value:'Ripristino personalizzato'}})
 fireEvent.change(screen.getByLabelText('Fase riga 1'),{target:{value:'Verniciatura'}})
 fireEvent.change(screen.getByLabelText('Minuti riga 1'),{target:{value:'120'}})
 fireEvent.change(screen.getByLabelText('Prezzo riga 1 €'),{target:{value:'200'}})
 const preview=screen.getByLabelText('Convenienza del preventivo')
 expect(preview).toHaveTextContent('60,00')
 expect(preview).toHaveTextContent('Margine orario obiettivo')
 expect(preview).toHaveTextContent('SOTTO L’OBIETTIVO ORARIO')
 fireEvent.change(screen.getByLabelText('Prezzo riga 1 €'),{target:{value:'50'}})
 expect(preview).toHaveTextContent('SOTTO L’OBIETTIVO ORARIO')
 fireEvent.change(screen.getByLabelText('Minuti riga 1'),{target:{value:'5'}})
 expect(preview).toHaveTextContent('SOPRA L’OBIETTIVO ORARIO')
 expect(done).not.toHaveBeenCalled()
 } finally {
  vi.useRealTimers()
 }
})

it('ignora una fase aggiuntiva intatta, mostra ore e tariffa dal listino e conferma senza costi suddivisi per categoria',()=>{
 const data=structuredClone(emptyData)
 data.plannerSettings.internalCostSettings={...data.plannerSettings.internalCostSettings!,usePlannerCapacity:false,minimumMarginPercent:20,budgetMaterialsPercent:20,
  monthlyCostItems:[{id:'all',category:'altri-costi-generali',description:'Costi complessivi',monthlyAmount:10000,active:true}],
  productiveCapacity:{productiveOperators:2,hoursPerOperatorPerDay:8,workingDaysPerMonth:20,efficiencyPercent:62.5}}
 const done=vi.fn()
 render(<FastEstimateEditor data={data} onDone={done} onCancel={()=>{}}/>)
 fireEvent.change(screen.getByLabelText('Targa'),{target:{value:'AB123CD'}})
 fireEvent.change(screen.getByLabelText('Cliente'),{target:{value:'new'}})
 fireEvent.change(screen.getByLabelText('Nome nuovo cliente'),{target:{value:'Mario Rossi'}})
 fireEvent.change(screen.getByLabelText('Telefono nuovo cliente'),{target:{value:'3331234567'}})
 fireEvent.change(screen.getByLabelText('Pannello'),{target:{value:'porta-ant-sx'}})
 fireEvent.click(screen.getByRole('button',{name:/^Porta anteriore SX ·/}))
 fireEvent.click(screen.getByRole('button',{name:'+ Aggiungi lavorazione manuale'}))
 fireEvent.change(screen.getByLabelText('Descrizione riga 1'),{target:{value:'Supporto'}})
 fireEvent.change(screen.getByLabelText('Fase riga 1'),{target:{value:'Lattoneria'}})
 fireEvent.change(screen.getByLabelText('Minuti riga 1'),{target:{value:'60'}})
 fireEvent.change(screen.getByLabelText('Prezzo riga 1 €'),{target:{value:'50'}})
 fireEvent.click(screen.getByRole('button',{name:'+ Aggiungi fase riga 1'}))
 const preview=screen.getByLabelText('Convenienza del preventivo')
 expect(preview).toHaveTextContent('Ricavo senza IVA: 200,00')
 expect(preview).toHaveTextContent('4 h 0 min')
 expect(preview).not.toHaveTextContent('Ore disponibili con margine')
 expect(preview).not.toHaveTextContent('Ore a disposizione a pareggio')
 expect(preview).toHaveTextContent('Tempo massimo per rispettare l’obiettivo')
 expect(preview).not.toHaveTextContent('Completa i costi mensili')
 expect(screen.getByRole('button',{name:'Salva preventivo fast'})).toBeEnabled()
 // A partially filled phase remains actionable and blocks confirmation.
 fireEvent.change(screen.getByLabelText('Fase 2 riga 1'),{target:{value:'Ritocchi'}})
 expect(screen.getByRole('button',{name:'Salva preventivo fast'})).toBeDisabled()
 fireEvent.click(screen.getByRole('button',{name:'Vai alla riga 1 da completare'}))
 expect(screen.getByLabelText('Minuti fase 2 riga 1')).toHaveFocus()
 expect(preview).toHaveTextContent('Ricavo orario provvisorio')
 fireEvent.click(screen.getByRole('button',{name:'Rimuovi fase 2 riga 1'}))
 fireEvent.click(screen.getByRole('button',{name:'+ Aggiungi fase riga 1'}))
 fireEvent.click(screen.getByLabelText('Il cliente ha già confermato questo preventivo'))
 fireEvent.click(screen.getByRole('button',{name:'Conferma e crea commessa'}))
 expect(done).toHaveBeenCalledOnce()
 const next=done.mock.calls[0][0]
 expect(next.jobs).toHaveLength(1)
 expect(next.estimates[0].lines[0]).toMatchObject({unitPrice:50,estimatedMinutes:60,manualPhaseTimes:[{phase:'Lattoneria',minutes:60}]})
 expect(next.jobs[0].phases.some((phase:{name:string})=>!phase.name)).toBe(false)
})

it('verifica dal calendario il primo giorno in cui è disponibile un operatore abilitato',()=>{
 vi.useFakeTimers()
 try {
  vi.setSystemTime(new Date('2026-11-09T06:00:00.000Z'))
  const data=structuredClone(emptyData)
  data.plannerSettings.operators=[
   {id:'painter',name:'Verniciatore',dailyHours:8,active:true,skills:['verniciatura']},
   {id:'bodyworker',name:'Lattoniere',dailyHours:8,active:true,skills:['lattoneria']},
  ]
  data.plannerSettings.absences=[{id:'absence',operatorId:'bodyworker',startDate:'2026-11-09',endDate:'2026-11-09',hoursPerDay:null,reason:'Assenza'}]
  const done=vi.fn()
  data.customers=[{id:'c',name:'Mario Rossi',phone:'333',type:'Privato',email:'',taxId:'',address:'',createdAt:''}]
  render(<FastEstimateEditor data={data} onDone={done} onCancel={()=>{}}/>)
  const delivery=screen.getByLabelText('Data consegna concordata')
  const forecast=screen.getByLabelText('Previsione consegna preventivo')
  fireEvent.change(delivery,{target:{value:'2026-11-09'}})
  expect(forecast).toHaveTextContent('Compatibilità da verificare')
  fireEvent.change(screen.getByLabelText('Targa'),{target:{value:'AB123CD'}})
  fireEvent.click(screen.getByRole('button',{name:'+ Aggiungi lavorazione manuale'}))
  fireEvent.change(screen.getByLabelText('Descrizione riga 1'),{target:{value:'Supporto'}})
  fireEvent.change(screen.getByLabelText('Fase riga 1'),{target:{value:'Lattoneria'}})
  fireEvent.change(screen.getByLabelText('Minuti riga 1'),{target:{value:'60'}})
  fireEvent.change(screen.getByLabelText('Prezzo riga 1 €'),{target:{value:'50'}})
  expect(forecast).toHaveTextContent('Data verificata 09/11/2026 · Data non compatibile')
  expect(forecast).toHaveTextContent('10/11/2026')
  expect(screen.getByRole('radio',{name:'Segui il programma'})).toBeChecked()
  fireEvent.click(screen.getByRole('radio',{name:'Dai precedenza a questa vettura'}))
  expect(forecast).toHaveTextContent('Data non compatibile anche con precedenza')
  expect(forecast).toHaveTextContent('10/11/2026')

  fireEvent.change(delivery,{target:{value:'2026-11-11'}})
  expect(forecast).toHaveTextContent('Data verificata 11/11/2026 · Data compatibile con precedenza')
  expect(forecast).toHaveTextContent('Prima consegna stimata: 10/11/2026')
  fireEvent.change(screen.getByLabelText('Pannello'),{target:{value:'porta-ant-sx'}})
  fireEvent.click(screen.getByRole('button',{name:/^Porta anteriore SX ·/}))
  expect(screen.getByLabelText('Descrizione riga 2')).toHaveValue('Supporto')
  fireEvent.click(screen.getByRole('button',{name:/^Rimuovi Porta anteriore SX/}))
  fireEvent.change(screen.getByLabelText('Cliente'),{target:{value:'c'}})
  fireEvent.click(screen.getByLabelText('Il cliente ha già confermato questo preventivo'))
  fireEvent.click(screen.getByRole('button',{name:'Conferma e crea commessa'}))
  const snapshot=done.mock.calls[0][0]
  expect(snapshot.estimates[0]).toMatchObject({planningPrecedence:true,requestedDeliveryDate:'2026-11-11'})
  expect(snapshot.jobs[0]).toMatchObject({planningPrecedence:true,agreedDeliveryDate:'2026-11-11'})
 } finally {
  vi.useRealTimers()
 }
})
