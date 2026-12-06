import { useState } from 'react'
import { MoneyInput } from '../../components/MoneyInput'
import type { MonthlyMarginCarryMonth, MonthlyMarginCarrySettings } from '../../types'

const emptyMonth = (monthKey: string): MonthlyMarginCarryMonth => ({
  monthKey, desiredProfit: null, budgetConfirmed: false, historicalBaseGoal: null,
  productionCoverageComplete: false, historicalProductionCoverageComplete: false,
})

/** Owner settings only. Opening a month or entering this screen must not
 * implicitly confirm a zero balance, costs or historical production. */
export function MonthlyMarginCarrySettingsPanel({ config, currentMonth, onChange }: {
  config?: MonthlyMarginCarrySettings
  currentMonth: string
  onChange: (value: MonthlyMarginCarrySettings) => void
}) {
  const [selectedMonth, setSelectedMonth] = useState(currentMonth)
  if (!config) return <section className="panel settings-stack">
    <h3>Riporto mensile del margine</h3>
    <p>Configura il mese iniziale e il residuo precedente solo dopo aver verificato i dati. Nessun saldo viene presunto.</p>
    <button type="button" onClick={() => onChange({ startMonth: currentMonth, openingCarry: null, months: [] })}>Configura riporto del margine</button>
  </section>
  const month = selectedMonth >= config.startMonth && selectedMonth <= currentMonth ? selectedMonth : currentMonth
  const record = config.months.find(item => item.monthKey === month) ?? emptyMonth(month)
  const update = (patch: Partial<MonthlyMarginCarryMonth>) => onChange({
    ...config, months: [...config.months.filter(item => item.monthKey !== month), { ...record, ...patch }]
      .sort((a,b) => a.monthKey.localeCompare(b.monthKey)),
  })
  return <section className="panel settings-stack" aria-label="Configurazione riporto del margine">
    <h3>Riporto mensile del margine · separato dal fatturato</h3>
    <p>Il riporto parte dal saldo iniziale verificato e viene ricalcolato dalla produzione, non dalle fatture. I costi mensili del personale già sottratti alle commesse non vengono contati due volte.</p>
    <label>Mese iniziale del riporto<input type="month" max={currentMonth} value={config.startMonth}
      onChange={event => { if (event.target.value && event.target.value <= currentMonth) onChange({ ...config, startMonth: event.target.value, openingCarry: null }) }} /></label>
    <label>Residuo precedente al mese iniziale (€)<MoneyInput minValue={0} allowEmpty value={config.openingCarry}
      onValueChange={openingCarry => onChange({ ...config, openingCarry })}/></label>
    <small>Lascia vuoto se non verificato; inserisci zero solo se il saldo iniziale è effettivamente zero.</small>
    <label>Mese da verificare<input type="month" min={config.startMonth} max={currentMonth} value={month}
      onChange={event => { if (event.target.value >= config.startMonth && event.target.value <= currentMonth) setSelectedMonth(event.target.value) }}/></label>
    {month === currentMonth ? <>
      <label>Risultato desiderato del mese, oltre alle spese generali (€)<MoneyInput minValue={0} allowEmpty value={record.desiredProfit}
        onValueChange={desiredProfit => update({ desiredProfit, budgetConfirmed: false })}/></label>
      <label><input type="checkbox" checked={record.budgetConfirmed} onChange={event => update({ budgetConfirmed: event.target.checked })}/> Ho verificato la configurazione delle spese generali del mese e del risultato desiderato.</label>
      <label><input type="checkbox" checked={record.productionCoverageComplete} onChange={event => update({ productionCoverageComplete: event.target.checked })}/> Ho verificato la disponibilità dei dati di produzione e dei costi di questo mese.</label>
    </> : <>
      <label>Obiettivo base storico verificato, senza riporto (€)<MoneyInput minValue={0} allowEmpty value={record.historicalBaseGoal}
        onValueChange={historicalBaseGoal => update({ historicalBaseGoal, budgetConfirmed: false })}/></label>
      <label><input type="checkbox" checked={record.budgetConfirmed} onChange={event => update({ budgetConfirmed: event.target.checked })}/> Ho verificato l'obiettivo base storico.</label>
      <label><input type="checkbox" checked={record.historicalProductionCoverageComplete} onChange={event => update({ historicalProductionCoverageComplete: event.target.checked })}/> Ho verificato produzione, ore, tariffe storiche e costi del mese.</label>
    </>}
    <small>Se un mese non è verificabile, il residuo e la tariffa con riporto restano da verificare. Salva con il pulsante Salva obiettivi.</small>
  </section>
}
