import { useState, type FormEvent } from 'react'
import { MoneyInput } from '../../components/MoneyInput'
import { monthlyContingencyBudget, monthlyContingencyTotal, updateMonthlyContingencyBudget } from '../../services/monthlyContingency'
import type { FinanceSettings } from '../../types'

const euro = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' })

export function MonthlyContingencyPanel({ settings, month, onSave }: {
  settings: FinanceSettings
  month: string
  onSave: (settings: FinanceSettings) => void
}) {
  const budget = monthlyContingencyBudget(settings)
  const total = monthlyContingencyTotal(budget)
  const settled = settings.monthlyContingencySettledMonth === month
  const [general, setGeneral] = useState<number | null>(budget.general || null)
  const [employees, setEmployees] = useState<number | null>(budget.employees || null)
  const [contractors, setContractors] = useState<number | null>(budget.contractors || null)
  const [error, setError] = useState('')

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    try {
      onSave(updateMonthlyContingencyBudget(settings, {
        general: general ?? 0,
        employees: employees ?? 0,
        contractors: contractors ?? 0,
      }))
      setError('')
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Accantonamento non salvato.')
    }
  }

  return <section className="panel" aria-label="Accantonamento mensile">
    <div className="panel-head">
      <h3>Accantonamento mensile</h3>
      <strong>{euro.format(total)} al mese</strong>
    </div>
    <p>Indica le somme aggiuntive da riservare ogni mese. Stipendi, fatture degli artigiani, IVA e F24 continuano a seguire le proprie scadenze.</p>
    <form className="form-grid" onSubmit={save}>
      <label>Imprevisti generali <MoneyInput value={general} onValueChange={setGeneral} allowEmpty /></label>
      <label>Riserva per i dipendenti <MoneyInput value={employees} onValueChange={setEmployees} allowEmpty /></label>
      <label>Riserva per gli artigiani con partita IVA <MoneyInput value={contractors} onValueChange={setContractors} allowEmpty /></label>
      {error && <p role="alert">{error}</p>}
      <div className="form-actions"><button type="submit" className="primary">Salva accantonamento</button></div>
    </form>
    <p>La quota entra nella previsione di liquidità a fine mese. Dopo il versamento, aggiorna il saldo operativo e segna la quota come accantonata.</p>
    {total > 0 && <div className="row-actions">
      {settled && <span>Quota di questo mese già accantonata</span>}
      <button type="button" onClick={() => onSave({
        ...settings, monthlyContingencySettledMonth: settled ? null : month,
      })}>{settled ? 'Ripristina quota in previsione' : 'Segna quota del mese come accantonata'}</button>
    </div>}
  </section>
}
