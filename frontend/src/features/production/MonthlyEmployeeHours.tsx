import { useEffect, useRef, useState } from 'react'
import { productionRpc } from '../../services/liveProduction'
import { hourLabel } from './hourLabel'
import type { NoticesConnection } from './PhaseNotices'

interface MonthlyOperator {
  operatorId: string
  name: string
  workedSeconds: number
  earnedExtraSeconds: number | null
  extraSeconds: number | null
  usedExtraSeconds: number
  vacationSeconds: number
  sickSeconds: number
  todayUncreditedOvertimeSeconds?: number | null
}

interface MonthlyReport {
  month: string
  operators: MonthlyOperator[]
  canTransfer: boolean
}

const currentMonth = () => new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit',
}).format(new Date())

export function MonthlyEmployeeHours({ connection, office = false }: {
  connection: NoticesConnection
  office?: boolean
}) {
  const [month, setMonth] = useState(currentMonth)
  const [report, setReport] = useState<MonthlyReport>()
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const { companyId, session, config } = connection

  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const next = await productionRpc<MonthlyReport>('production_monthly_hours', {
          p_company_id: companyId, p_month: month + '-01',
        }, session, config, undefined, controller.signal)
        if (!controller.signal.aborted) {
          setReport(next)
          setError('')
        }
      } catch (problem) {
        if (!controller.signal.aborted) setError(problem instanceof Error ? problem.message : 'Riepilogo non disponibile.')
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(load, 30000)
      }
    }
    void load()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [companyId, session, config, month, refresh])

  const selected = report?.month === month ? report : undefined
  const uncreditedSeconds = selected?.operators[0]?.todayUncreditedOvertimeSeconds ?? 0
  const overtimeMinutes = Math.floor(uncreditedSeconds / 60)
  return <section className="panel" aria-label="Riepilogo ore mensile">
    <h2>{office ? 'Riepilogo ore mensile' : 'Le mie ore del mese'}</h2>
    {!office && overtimeMinutes >= 15 && overtimeMinutes < 20 && <div className="live-alert" role="status" aria-live="polite">
      <strong>Oggi hai lavorato {overtimeMinutes} minuti oltre l’orario</strong>
      <p>Se ti fermi ora, questi minuti non maturano come extra. Ti mancano {20 - overtimeMinutes} min per raggiungere la soglia e {30 - overtimeMinutes} min per arrivare a 30 min di extra.</p>
    </div>}
    <label>Mese <input type="month" value={month} max={currentMonth()} onChange={event => {
      const value = event.target.value
      if (value && value <= currentMonth()) {
        setMonth(value)
        setError('')
      }
    }} /></label>
    {error && <p role="alert">{error}</p>}
    {!selected && !error && <p>Caricamento riepilogo…</p>}
    {selected?.operators.length === 0 && <p>Nessun operatore disponibile.</p>}
    {selected?.operators.map(operator => <article key={operator.operatorId}>
      {office && <h3>{operator.name}</h3>}
      <div className="summary-grid">
        <div className="summary-card"><span>Totale ore lavorate</span><strong>{hourLabel(operator.workedSeconds)}</strong></div>
        <div className="summary-card">
          <span>Extra disponibili</span>
          <strong>{operator.extraSeconds !== null && operator.extraSeconds < 0 ? '−' : ''}{hourLabel(operator.extraSeconds)}</strong>
          <small>Maturate nel mese {hourLabel(operator.earnedExtraSeconds)}</small>
          {operator.usedExtraSeconds > 0 && <small>Modifica fatta dall’ufficio · {hourLabel(operator.usedExtraSeconds)} usate per permessi</small>}
        </div>
        <div className="summary-card">
          <span>Ferie e permessi compensati</span>
          <strong>{hourLabel(operator.vacationSeconds + operator.usedExtraSeconds)}</strong>
          <small>Ferie {hourLabel(operator.vacationSeconds)} · Permessi compensati {hourLabel(operator.usedExtraSeconds)}</small>
        </div>
        <div className="summary-card"><span>Malattia</span><strong>{hourLabel(operator.sickSeconds)}</strong></div>
      </div>
      {office && selected.canTransfer && <ExtraLeaveTransfer key={month} operator={operator} month={month}
        connection={connection} onSaved={() => setRefresh(value => value + 1)} />}
    </article>)}
  </section>
}

function ExtraLeaveTransfer({ operator, month, connection, onSaved }: {
  operator: MonthlyOperator
  month: string
  connection: NoticesConnection
  onSaved: () => void
}) {
  const [hours, setHours] = useState('')
  const [minutes, setMinutes] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const pending = useRef<{ minutes: number; id: string } | undefined>(undefined)
  const sending = useRef(false)
  const availableMinutes = Math.floor((operator.extraSeconds ?? 0) / 60)

  return <form onSubmit={async event => {
    event.preventDefault()
    if (sending.current) return
    const duration = Number(hours) * 60 + Number(minutes)
    if (!Number.isInteger(duration) || duration <= 0 || duration > availableMinutes) {
      setError('Inserisci una durata entro le ore extra disponibili.')
      return
    }
    if (pending.current?.minutes !== duration) pending.current = { minutes: duration, id: crypto.randomUUID() }
    sending.current = true
    setBusy(true)
    setError('')
    setSaved(false)
    try {
      await productionRpc<boolean>('production_transfer_extra_to_leave', {
        p_company_id: connection.companyId, p_operator_id: operator.operatorId,
        p_month: month + '-01', p_minutes: duration, p_request_id: pending.current.id,
      }, connection.session, connection.config)
      pending.current = undefined
      setHours('')
      setMinutes('')
      setSaved(true)
      onSaved()
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Compensazione non salvata.')
    } finally {
      sending.current = false
      setBusy(false)
    }
  }}>
    <fieldset disabled={busy || availableMinutes <= 0}>
      <legend>Usa ore extra per un permesso</legend>
      <label>Ore <input type="number" min="0" step="1" value={hours} onChange={event => setHours(event.target.value)} /></label>
      <label>Minuti <input type="number" min="0" max="59" step="1" value={minutes} onChange={event => setMinutes(event.target.value)} /></label>
      <button type="submit">{busy ? 'Salvataggio…' : 'Compensa permesso'}</button>
    </fieldset>
    {error && <p role="alert">{error}</p>}
    {saved && <p role="status">Compensazione registrata.</p>}
  </form>
}
