import { useEffect, useMemo, useState } from 'react'
import { marginTargetRate } from '../../services/marginTargetRate'
import { configuredMonthlyMarginLedger } from '../../services/configuredMonthlyMarginLedger'
import { currentMonthlyMarginPresentation } from '../../services/monthlyMarginPresentation'
import type { monthlyMarginLedger } from '../../services/monthlyMarginLedger'
import { MarginTargetRatePanel } from './MarginTargetRatePanel'
import { calculateGoalProgress, goalWeekStart, remainingWeeklyMarginGoals } from '../../services/goalProgress'
import { addDays } from '../../services/workCalendar'
import type { VehicleWork } from '../../services/productionPlanningState'
import type { ErpData } from '../../types'

const money = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' })
const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' })
const displayDate = new Intl.DateTimeFormat('it-IT', { timeZone: 'UTC', dateStyle: 'medium' })
const formatDate = (day: string) => displayDate.format(new Date(day + 'T12:00:00Z'))

type LedgerRow = ReturnType<typeof monthlyMarginLedger>[number]

export function GoalProgressPanel({ data, vehicleWork, monthlyLedgerRow }: { data: ErpData; vehicleWork?: VehicleWork[]; monthlyLedgerRow?: LedgerRow }) {
  const [today, setToday] = useState(() => date.format(new Date()))
  const [selectedDay, setSelectedDay] = useState<string>()
  const [selectedWeek, setSelectedWeek] = useState<string>()
  useEffect(() => {
    const timer = setInterval(() => setToday(date.format(new Date())), 30_000)
    return () => clearInterval(timer)
  }, [])
  const monday = goalWeekStart(today)
  const day = selectedDay ?? today
  const week = selectedWeek ?? monday
  const legacyPeriods = useMemo(() => calculateGoalProgress(data, today, vehicleWork, { day, week }), [data, today, vehicleWork, day, week])
  const configuredRow = useMemo(() => monthlyLedgerRow === undefined
    ? configuredMonthlyMarginLedger(data, today, vehicleWork)?.find(item => item.monthKey === today.slice(0, 7))
    : undefined, [data, today, vehicleWork, monthlyLedgerRow])
  const suppliedRow = monthlyLedgerRow ?? configuredRow
  const row = suppliedRow?.monthKey === today.slice(0, 7) ? suppliedRow : undefined
  const presentation = useMemo(() => row ? currentMonthlyMarginPresentation(data, row, today, vehicleWork, { day, week }) : null, [data, row, today, vehicleWork, day, week])
  const periods = presentation?.periods ?? legacyPeriods
  const liveMonth = legacyPeriods[2]
  // Production may be visible before the overhead budget is entered. Never
  // present a partial, unverified or stale production snapshot as confirmed.
  const productionVerified = row?.marginProduced != null && liveMonth.hasMargin &&
    !liveMonth.incomplete && !liveMonth.provisional &&
    Math.round(row.marginProduced * 100) === Math.round(liveMonth.done * 100)
  const productionEstimate = liveMonth.hasMargin ? liveMonth.done : null
  // Once ledger mode is supplied, never fall back to a base-only tariff or
  // residual during a missing/stale month or incomplete historical coverage.
  const ledgerEnabled = monthlyLedgerRow !== undefined || data.plannerSettings.monthlyMarginCarry !== undefined
  const ledgerUnavailable = ledgerEnabled && !presentation?.periods
  const target = useMemo(() => ledgerEnabled ? presentation?.rate ?? null : marginTargetRate(data, today.slice(0, 7), today, periods[2]), [data, today, periods, ledgerEnabled, presentation])
  const breakdown = useMemo(() => presentation?.weekly ?? remainingWeeklyMarginGoals(data, today, target?.remainingMargin ?? 0), [data, today, target?.remainingMargin, presentation])

  return <>
  <section className="panel" aria-label="Avanzamento obiettivi di margine">
    <div className="panel-head"><div><span className="eyebrow">MARGINE · IVA ESCLUSA</span><h3>Avanzamento del margine</h3></div></div>
    {ledgerEnabled && <div className="planner-detail-summary-grid economic-grid" aria-label="Composizione obiettivo mensile">
      <div><span>Obiettivo base del mese</span><strong>{row?.baseGoal != null ? money.format(row.baseGoal) : 'Da verificare'}</strong></div>
      <div><span>Riporto mesi precedenti</span><strong>{row?.carryIn != null ? money.format(row.carryIn) : 'Da verificare'}</strong>{row?.carryProvisional && <small>Riporto provvisorio · da confermare</small>}</div>
      <div><span>Margine prodotto nel mese</span><strong>{productionEstimate !== null ? money.format(productionEstimate) : 'Da verificare'}</strong>
        {productionEstimate !== null && !productionVerified && <small>Stima parziale o non verificata</small>}</div>
      <div><span>Residuo mensile complessivo</span><strong>{!ledgerUnavailable && row?.remaining != null ? money.format(row.remaining) : 'Da verificare'}</strong>{!ledgerUnavailable && row?.provisional && <small>Residuo provvisorio · da confermare</small>}</div>
    </div>}
    {ledgerUnavailable && <p role="status">Obiettivo con riporto non ancora verificabile: il residuo e la tariffa non sono calcolabili.</p>}
    {!ledgerUnavailable && <div className="owner-kpi-grid">
      {periods.map(period => {
        const hasGoal = period.goal > 0
        // A rolling daily/weekly target is actual margin plus its share of
        // the residual, so it can be negative even while recovery is required.
        const currentPeriod = period.label === 'Mese' || (period.label === 'Oggi' && day === today) ||
          (period.label === 'Settimana' && week === monday)
        const recoveringLoss = currentPeriod && period.goal <= 0 && period.done < 0 && period.gap > 0
        const canCalculate = (hasGoal || recoveringLoss) && period.hasMargin
        const reached = canCalculate && period.gap === 0
        const partial = period.incomplete || period.provisional
        const confirmed = reached && !partial
        const width = canCalculate && hasGoal ? Math.min(100, Math.max(0, 100 * period.done / period.goal)) : 0
        const history = period.label === 'Oggi'
          ? { value: day, current: today, step: 1, unit: 'giorno', set: setSelectedDay, label: formatDate(day) }
          : period.label === 'Settimana'
            ? { value: week, current: monday, step: 7, unit: 'settimana', set: setSelectedWeek, label: formatDate(week) + ' – ' + formatDate(addDays(week, 6)) }
            : null
        const historical = history && history.value !== history.current
        return <article className="owner-kpi-card" key={period.label}>
          <span>{historical && period.label === 'Oggi' ? 'Giorno' : period.label}</span>
          {history && <div>
            <small aria-live="polite">{history.label}</small>
            <div className="planner-actions" style={{ justifyContent: 'flex-start' }}>
              <button type="button" aria-label={history.unit === 'giorno' ? 'Giorno precedente' : 'Settimana precedente'}
                onClick={() => history.set(addDays(history.value, -history.step))}>‹</button>
              <button type="button" aria-label={history.unit === 'giorno' ? 'Giorno successivo' : 'Settimana successiva'}
                disabled={!historical} onClick={() => {
                  const next = addDays(history.value, history.step)
                  history.set(next >= history.current ? undefined : next)
                }}>›</button>
              {historical && <button type="button" onClick={() => history.set(undefined)}>
                {history.unit === 'giorno' ? 'Torna a oggi' : 'Settimana attuale'}
              </button>}
            </div>
          </div>}
          <strong>{canCalculate ? money.format(period.gap) : '—'}</strong>
          <small>{!hasGoal && !recoveringLoss ? 'Obiettivo da impostare' : !canCalculate ? 'Dati da completare'
            : recoveringLoss ? (partial ? 'Perdita da recuperare · stima parziale' : 'Perdita da recuperare')
            : reached ? (partial ? 'Stima sopra o pari all’obiettivo · da confermare' : 'Obiettivo raggiunto')
            : historical ? (partial ? 'Scostamento · stima parziale' : 'Scostamento dall’obiettivo')
            : (partial ? 'Da raggiungere · stima parziale' : 'Da raggiungere')}</small>
          {period.payrollActual !== undefined && <small>Conguaglio dipendenti: {money.format(period.payrollAdjustment)} di costo aggiuntivo</small>}
          {historical && period.label === 'Oggi' && <>
            <small>Obiettivo base del giorno: {hasGoal ? money.format(period.goal) : '—'}</small>
            <small>{partial ? 'Margine provvisorio' : 'Margine registrato'}: {period.hasMargin ? money.format(period.done) : '—'}</small>
          </>}
          {canCalculate && hasGoal && <div role="progressbar" aria-label={`Avanzamento ${period.label.toLowerCase()}`}
            aria-valuenow={Math.round(width)} aria-valuetext={`${money.format(period.gap)} da raggiungere${partial ? ', stima parziale' : ''}`}
            style={{ height: 7, borderRadius: 6, overflow: 'hidden', background: confirmed ? 'var(--green)' : reached ? '#a96918' : '#9c3939' }}>
            {!reached && <div style={{ height: '100%', width: `${width}%`, background: 'var(--red)' }} />}
          </div>}
        </article>
      })}
    </div>}
  </section>
  <section className="panel" aria-label="Avanzamento fatturato prodotto">
    <h3>Fatturato prodotto · IVA esclusa</h3>
    <div className="owner-kpi-grid">{periods.map(period => <article className="owner-kpi-card" key={period.label}>
      <span>{period.label}</span><strong>{money.format(period.produced)}</strong>
      <small>Fatture emesse e consuntivi: {money.format(period.billed)}</small>
      {period.revenueGoal !== null && period.revenueGoal > 0 && <small>Obiettivo mensile {money.format(period.revenueGoal)} · residuo {money.format(Math.max(0, period.revenueGoal - period.produced))}</small>}
    </article>)}</div>
  </section>
  {target && <section className="panel" aria-label="Ripartizione del margine residuo fino a fine mese">
    <div className="panel-head"><h3>Obiettivi delle settimane rimanenti</h3></div>
    <p>Margine da recuperare dal {formatDate(today)} alla fine del mese, distribuito in base alle ore disponibili degli operatori. Le settimane già trascorse non vengono conteggiate.</p>
    <div className="planner-detail-summary-grid economic-grid">
      <div><span>Residuo mensile da recuperare</span><strong>{money.format(target.remainingMargin)}</strong></div>
      <div><span>Ore lavorative ancora disponibili</span><strong>{(breakdown.totalMinutes / 60).toLocaleString('it-IT', { maximumFractionDigits: 1 })} h</strong></div>
      <div><span>Media necessaria per ora</span><strong>{breakdown.totalMinutes > 0 ? money.format(target.remainingMargin / (breakdown.totalMinutes / 60)) + '/h' : 'Non calcolabile'}</strong></div>
    </div>
    <div className="planner-detail-summary-grid economic-grid">
      {breakdown.weeks.map(week => <div key={week.start}>
        <span>{formatDate(week.start)} – {formatDate(week.end)}</span>
        <strong>{money.format(week.amount)}</strong>
        <small>Ore previste: {(week.minutes / 60).toLocaleString('it-IT', { maximumFractionDigits: 1 })} ore disponibili</small>
      </div>)}
    </div>
    <p><strong>Somma degli obiettivi settimanali: {money.format(breakdown.weeks.reduce((sum, week) => sum + week.amount, 0) + breakdown.unallocated)}</strong> · Residuo mensile: {money.format(target.remainingMargin)}</p>
    {breakdown.unallocated > 0 && <small>Attenzione: nessuna ora lavorativa disponibile. {money.format(breakdown.unallocated)} non sono assegnabili alle settimane: controlla turni e assenze.</small>}
    {target.partial && <small>Importi provvisori: la produzione include costi stimati o dati ancora da completare.</small>}
  </section>}
  {target && <MarginTargetRatePanel target={target} />}
  </>
}
