import { compareCustomerNames } from '../../services/customerOrder'
import { HistoricalActualsPanel } from './HistoricalActualsPanel'
import { receivableFlows, ribaDueAlerts } from '../../services/receivableFlows'
import { VehicleRibaModal } from './VehicleRibaModal'
import { OwnerPasswordGate } from '../production/OwnerPasswordGate'
import type { NoticesConnection } from '../production/PhaseNotices'
import { QuoteActions } from './QuoteActions'
import { SupplierInvoiceCapture } from './SupplierInvoiceCapture'
import { TreasuryPanel } from './TreasuryPanel'
import { MonthlyContingencyPanel } from './MonthlyContingencyPanel'
import { monthlyContingencySchedule } from '../../services/monthlyContingency'
import { CASH_RESERVE, treasuryPlan } from '../../services/treasury'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { productionRpc } from '../../services/liveProduction'
import type { FormEvent } from 'react'
import { Modal } from '../../components/Modal'
import { MoneyInput } from '../../components/MoneyInput'
import { parseMoneyDraft, sanitizeMoneyDraft } from '../../components/money'
import type { Customer, ErpData, PayableCategory, PayableEntry, PayableInstallment, PayableKind, PaymentMethod, QuoteStatus, RibaBatch, VatDeductibilityMode, Vehicle } from '../../types'
import {
  addVatQuarterAdjustment,
  calculateInvoiceTotalWithVat,
  canRegisterInvoiceReceipt,
  registerInvoiceReceipt,
  calculateOwnerWithdrawalSnapshot,
  calculateVatAmount,
  createInvoice,
  createPayableEntry,
  createRibaBatch,
  createVatQuarterF24Payable,
  invoiceResidual,
  linkVatQuarterToPayable,
  markOwnerWithdrawalSettled,
  markPayableInstallmentPaid,
  markRibaInsolvent,
  payableDueAlerts,
  payableResidual,
  registerRibaAdvance,
  setVatQuarterConfirmation,
  setVatQuarterStatus,
  settleRibaBatch,
  splitAmountAcrossInstallments,
  updateOwnerWithdrawal,
  updatePayableEntry,
  vehicleInvoiceTaxableAmount,
  vehicleReadyForInvoice,
  canAppendRibaBatch,
  matchingRibaBatches,
  type PayableInput,
  type CreateInvoiceInput,
} from '../../services/finance'
import { CustomerFinanceDetail } from './CustomerFinanceDetail'
import {
  buildDocumentPrintHtml,
  calculateDocumentLines,
  calculateDocumentTotals,
  convertAcceptedQuoteToInvoice,
  createDocumentMessage,
  createQuoteDocument,
  registerCommunication,
  syncInvoiceDocumentStatuses,
  updateQuoteStatus,
} from '../../services/documents'
import { buildCalendarEvents, calculateCreditControl } from '../../services/cashflow'
import { calculateEconomicGoalSnapshot } from '../../services/economic'
import { calculateVatQuarterDetail, calculateVatQuarterOutflows, calculateVatQuarterSnapshot, listVatQuarterKeysForYear } from '../../services/vatQuarterly'

const money = (value: number) => value.toLocaleString('it-IT', { style: 'currency', currency: 'EUR' })
const romeDate = new Intl.DateTimeFormat('sv-SE', {timeZone:'Europe/Rome'})
const displayDate = new Intl.DateTimeFormat('it-IT', {timeZone:'UTC'})
const today = () => romeDate.format(new Date())
const dayDiff = (from: string, to: string) => Math.ceil((new Date(`${to}T12:00:00`).getTime() - new Date(`${from}T12:00:00`).getTime()) / 86400000)
const addDaysKey = (value: string, days: number) => {
  const date = new Date(`${value}T12:00:00`)
  date.setDate(date.getDate() + days)
  return date.toISOString().slice(0, 10)
}
const round = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100
type VatPreset = '22' | '10' | '5' | '4' | '0' | 'custom'
type VatDetailFilter = 'all' | 'issued' | 'received' | 'adjustments'

const vatPresetFromRate = (rate: number): VatPreset => {
  const normalized = round(Math.max(0, Number(rate) || 0))
  if (normalized === 22) return '22'
  if (normalized === 10) return '10'
  if (normalized === 5) return '5'
  if (normalized === 4) return '4'
  if (normalized === 0) return '0'
  return 'custom'
}

type OutflowCategory = 'fornitori' | 'f24-imposte' | 'prelievo-titolare' | 'accantonamento' | 'altri-costi'

type LiquidityPoint = {
  date: string
  label: string
  balance: number
  inflow: number
  outflow: number
}

type OutflowEntry = {
  date: string
  amount: number
  label: string
  category: OutflowCategory
  kind: 'financial-event' | 'owner-withdrawal' | 'payable-installment' | 'contingency'
}

type LiquidityProjection = {
  points: LiquidityPoint[]
  outflows: OutflowEntry[]
  totalInflow: number
  totalOutflow: number
  minPoint: LiquidityPoint | null
}

const categoryLabel: Record<OutflowCategory, string> = {
  fornitori: 'Fornitori',
  'f24-imposte': 'F24 / Imposte',
  'prelievo-titolare': 'Prelievo titolare',
  accantonamento: 'Accantonamento mensile',
  'altri-costi': 'Altri costi',
}

const resolveOutflowCategory = (rawLabel: string) => {
  const value = rawLabel.toLowerCase()
  if (value.includes('iva') || value.includes('impost') || value.includes('f24') || value.includes('contribut')) return 'f24-imposte' as const
  if (value.includes('fornitor') || value.includes('ricamb') || value.includes('material')) return 'fornitori' as const
  return 'altri-costi' as const
}

const mapPayableCategory = (category: PayableCategory): OutflowCategory => {
  if (category === 'fornitori') return 'fornitori'
  if (category === 'f24-imposte') return 'f24-imposte'
  if (category === 'prelievo-titolare') return 'prelievo-titolare'
  return 'altri-costi'
}

const buildLiquidityProjection = (data: ErpData, ownerWithdrawal: ReturnType<typeof calculateOwnerWithdrawalSnapshot>, horizonDays: 7 | 30 | 60 | 90, referenceDate = today()): LiquidityProjection => {
  const endDate = addDaysKey(referenceDate, horizonDays)
  const startBalance = data.bankAccounts.reduce((sum, account) => sum + account.currentBalance, 0)
  const vatQuarterOutflows = calculateVatQuarterOutflows(data)
  const inflowByDate = new Map<string, number>()
  const outflowByDate = new Map<string, number>()
  const outflowEntries: OutflowEntry[] = []

  const addInflow = (date: string, amount: number) => {
    inflowByDate.set(date, round((inflowByDate.get(date) ?? 0) + amount))
  }
  const addOutflow = (entry: OutflowEntry) => {
    outflowByDate.set(entry.date, round((outflowByDate.get(entry.date) ?? 0) + entry.amount))
    outflowEntries.push(entry)
  }

  receivableFlows(data).filter(item=>item.dueDate>=referenceDate&&item.dueDate<=endDate).forEach(item=>addInflow(item.dueDate,item.amount))

  data.financialEvents
    .filter((event) => event.type === 'Uscita prevista' && event.date && event.date <= endDate)
    .forEach((event) => {
      const amount = round(Math.max(0, event.amount))
      if (!amount) return
      addOutflow({
        date: event.date < referenceDate ? referenceDate : event.date,
        amount,
        label: event.note || 'Uscita prevista',
        category: resolveOutflowCategory(event.note || 'Uscita prevista'),
        kind: 'financial-event',
      })
    })

  ;(data.payables ?? [])
    .flatMap((payable) => payable.installments.map((installment) => ({ payable, installment })))
    .filter(({ installment }) => installment.status !== 'Pagato')
    .forEach(({ payable, installment }) => {
      const date = installment.dueDate < referenceDate ? referenceDate : installment.dueDate
      if (date > endDate) return
      addOutflow({
        date,
        amount: round(Math.max(0, installment.amount)),
        label: `${payable.kind === 'f24' ? 'F24' : 'Pagamento'} ${payable.description}`,
        category: mapPayableCategory(payable.category),
        kind: 'payable-installment',
      })
    })

  vatQuarterOutflows.forEach((entry) => {
    if (entry.dueDate > endDate) return
    addOutflow({
      date: entry.dueDate < referenceDate ? referenceDate : entry.dueDate,
      amount: round(Math.max(0, entry.amount)),
      label: `IVA trimestrale ${entry.quarterKey}`,
      category: 'f24-imposte',
      kind: 'financial-event',
    })
  })

  for (const reserve of monthlyContingencySchedule(data.financeSettings, referenceDate, endDate)) {
    addOutflow({ ...reserve, label: 'Accantonamento mensile', category: 'accantonamento', kind: 'contingency' })
  }

  if (ownerWithdrawal.plannedDate <= endDate && ownerWithdrawal.amount > 0) {
    addOutflow({
      date: ownerWithdrawal.plannedDate < referenceDate ? referenceDate : ownerWithdrawal.plannedDate,
      amount: round(ownerWithdrawal.amount),
      label: 'Prelievo titolare',
      category: 'prelievo-titolare',
      kind: 'owner-withdrawal',
    })
  }

  let running = round(startBalance)
  const points: LiquidityPoint[] = []
  let totalInflow = 0
  let totalOutflow = 0
  for (let day = 0; day <= horizonDays; day += 1) {
    const date = addDaysKey(referenceDate, day)
    const inflow = round(inflowByDate.get(date) ?? 0)
    const outflow = round(outflowByDate.get(date) ?? 0)
    totalInflow = round(totalInflow + inflow)
    totalOutflow = round(totalOutflow + outflow)
    running = round(running + inflow - outflow)
    points.push({
      date,
      label: day === 0 ? 'Oggi' : date.slice(5),
      balance: running,
      inflow,
      outflow,
    })
  }

  const minPoint = points.reduce<LiquidityPoint | null>((min, point) => {
    if (!min) return point
    return point.balance < min.balance ? point : min
  }, null)

  return {
    points,
    outflows: outflowEntries.sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount),
    totalInflow,
    totalOutflow,
    minPoint,
  }
}

const weekBucket = (dateValue: string) => {
  const date = new Date(`${dateValue}T12:00:00`)
  const day = date.getDay() || 7
  date.setDate(date.getDate() - (day - 1))
  return date.toISOString().slice(0, 10)
}

const paymentMethods: PaymentMethod[] = ['Bonifico', 'R.I.B.A.', 'Contanti', 'POS', 'Personalizzato']

type CommunicationDraft = {
  documentType: 'preventivo' | 'fattura'
  documentId: string
  customerId: string
  vehicleId?: string
  number: string
  total: number
  dueDate: string
}

type FinanceModalState =
  | { type: 'company-profile' }
  | { type: 'owner-withdrawal' }
  | { type: 'payable-supplier-create' }
  | { type: 'payable-f24-create' }
  | { type: 'payable-other-create' }
  | { type: 'payable-edit'; payableId: string }
  | { type: 'quote-create'; vehicleId: string }
  | { type: 'quote-convert'; quoteId: string }
  | { type: 'customer-terms'; customerId: string }
  | { type: 'invoice-create'; customerId: string; vehicleIds: string[] }
  | { type: 'riba-vehicles'; vehicleId?: string; customerId?: string; batchId?: string }
  | { type: 'riba-create'; invoiceId: string }
  | { type: 'invoice-receipt'; invoiceId: string }
  | { type: 'riba-advance'; batchId: string }
  | { type: 'communication'; draft: CommunicationDraft }

export function FinancePage({ data, onChange, customerById, setError, setNotice, passwordConnection, ribaVehicleId, onRibaVehicleHandled }: {
  passwordConnection?: NoticesConnection
  ribaVehicleId?: string
  onRibaVehicleHandled?: () => void
  data: ErpData
  onChange: (data: ErpData) => void
  customerById: (id: string) => Customer | undefined
  setError: (value: string) => void
  setNotice: (value: string) => void
}) {
  const [confirmedUnlocked, setConfirmedUnlocked] = useState(false)
  const [selectedCustomerId, setSelectedCustomerId] = useState('')
  const [calendarView, setCalendarView] = useState<'giorno' | 'settimana' | 'mese'>('mese')
  const [creditState, setCreditState] = useState<'all' | 'critical' | 'regular'>('all')
  const [liquidityRange, setLiquidityRange] = useState<7 | 30 | 60 | 90>(30)
  const [flowAggregation, setFlowAggregation] = useState<'settimana' | 'mese'>('settimana')
  const [modal, setModal] = useState<FinanceModalState | null>(null)
  useEffect(() => {
    if (!ribaVehicleId) return
    setModal({type:'riba-vehicles', vehicleId:ribaVehicleId})
    onRibaVehicleHandled?.()
  }, [ribaVehicleId, onRibaVehicleHandled])
  const [vatYear, setVatYear] = useState(new Date().getFullYear())
  const [vatQuarter, setVatQuarter] = useState<1 | 2 | 3 | 4>(Math.floor((new Date().getMonth()) / 3 + 1) as 1 | 2 | 3 | 4)
  const [vatConfirmedDraft, setVatConfirmedDraft] = useState(0)
  const [vatAccountantNoteDraft, setVatAccountantNoteDraft] = useState('')
  const [vatAdjustmentAmountDraft, setVatAdjustmentAmountDraft] = useState(0)
  const [vatAdjustmentNoteDraft, setVatAdjustmentNoteDraft] = useState('')
  const [vatLinkPayableId, setVatLinkPayableId] = useState('')
  const [vatInstallmentsCount, setVatInstallmentsCount] = useState(1)
  const [vatDetailFilter, setVatDetailFilter] = useState<VatDetailFilter>('all')

  const toInvoice = data.vehicles.filter((vehicle) => vehicleReadyForInvoice(data, vehicle) && vehicle.billingStatus !== 'Fatturata' && !vehicle.invoiceId)
  const openInvoices = data.invoices.filter((invoice) => invoice.status !== 'Incassata' && invoice.status !== 'Stornata')
  const quotes = [...(data.quotes ?? [])].sort((a, b) => compareCustomerNames(
    { name: customerById(a.customerId)?.name ?? '' }, { name: customerById(b.customerId)?.name ?? '' }))
  const communications = data.communications ?? []
  useEffect(() => {
    if (confirmedUnlocked || !modal) return
    const quoteId = modal.type === 'quote-convert' ? modal.quoteId : modal.type === 'communication' && modal.draft.documentType === 'preventivo' ? modal.draft.documentId : ''
    if (quotes.some(q => q.id === quoteId && q.status === 'accettato')) setModal(null)
  }, [confirmedUnlocked,modal,quotes])
  const overdue = openInvoices.filter((invoice) => invoice.dueDate < today()).reduce((sum, invoice) => sum + Math.max(0, invoice.total - invoice.collectedAmount), 0)
  const economicGoal = useMemo(() => calculateEconomicGoalSnapshot(data), [data])
  const nightlyEconomics=data.nightlyPlanning?.economics?.monthKey===economicGoal.monthKey?data.nightlyPlanning.economics:null
  const ownerWithdrawal = useMemo(() => calculateOwnerWithdrawalSnapshot(data), [data])
  const withdrawalLimit = useMemo(() => treasuryPlan(data, today()).withdrawable, [data])
  const projectedWithdrawal = useMemo(() => ({ ...ownerWithdrawal,
    amount: ownerWithdrawal.settled ? 0 : Math.min(ownerWithdrawal.amount, withdrawalLimit ?? 0),
  }), [ownerWithdrawal, withdrawalLimit])
  const liquidityProjection = useMemo(() => buildLiquidityProjection(data, projectedWithdrawal, liquidityRange), [data, projectedWithdrawal, liquidityRange])
  const liquidityProjection30 = useMemo(() => buildLiquidityProjection(data, projectedWithdrawal, 30), [data, projectedWithdrawal])
  const creditRows = useMemo(() => calculateCreditControl(data, { state: creditState }), [data, creditState])
  const calendarEvents = useMemo(() => buildCalendarEvents(data, today(), calendarView), [data, calendarView])
  const payables = data.payables ?? []
  const supplierPayables = payables.filter((item) => item.kind === 'supplier-invoice')
  const f24Payables = payables.filter((item) => item.kind === 'f24')
  const plannedOutflows = payables.filter((item) => item.kind === 'planned-outflow')
  const vatF24Candidates = f24Payables.filter((item) => item.status !== 'Pagato')
  const vatQuarterKeys = useMemo(() => listVatQuarterKeysForYear(data, vatYear), [data, vatYear])
  const vatQuarterKey = `${vatYear}-Q${vatQuarter}`
  const vatQuarterSnapshot = useMemo(() => calculateVatQuarterSnapshot(data, vatQuarterKey), [data, vatQuarterKey])
  const vatQuarterDetail = useMemo(() => calculateVatQuarterDetail(data, vatQuarterKey), [data, vatQuarterKey])
  const payableRows = payables.flatMap((payable) => payable.installments.map((installment) => ({ payable, installment }))).sort((a, b) => a.installment.dueDate.localeCompare(b.installment.dueDate) || b.installment.amount - a.installment.amount)
  const dueBadge = (installment: PayableInstallment) => {
    if (installment.status === 'Pagato') return 'pagata'
    const diff = dayDiff(today(), installment.dueDate)
    if (diff < 0) return 'scaduta'
    if (diff <= 7) return 'entro 7 giorni'
    return 'programmata'
  }

  const currentLiquidity = data.bankAccounts.reduce((sum,account)=>sum+account.currentBalance,0)
  const minLiquidityPoint = liquidityProjection.minPoint
  const overdueInvoices = data.invoices.filter((invoice) => !['Incassata', 'Stornata'].includes(invoice.status) && invoice.dueDate < today())
  const overdueInvoicesAmount = overdueInvoices.reduce((sum, invoice) => sum + Math.max(0, invoice.total - invoice.collectedAmount), 0)

  const paymentCritical = useMemo(() => {
    const threshold = Math.max(1500, liquidityProjection.totalOutflow * 0.2)
    const majorOutflow = liquidityProjection.outflows
      .filter((entry) => entry.amount >= threshold)
      .sort((a, b) => b.amount - a.amount)[0]
    if (!majorOutflow) return null

    const point = liquidityProjection.points.find((item) => item.date === majorOutflow.date)
    if (!point) return null
    if (point.balance >= 0) return null
    return majorOutflow
  }, [liquidityProjection])

  const flowBars = useMemo(() => {
    const buckets = new Map<string, { label: string; inflow: number; outflow: number }>()
    for (const point of liquidityProjection.points) {
      const key = flowAggregation === 'settimana' ? weekBucket(point.date) : point.date.slice(0, 7)
      const label = flowAggregation === 'settimana' ? `Sett. ${key.slice(5)}` : key
      const current = buckets.get(key) ?? { label, inflow: 0, outflow: 0 }
      current.inflow = round(current.inflow + point.inflow)
      current.outflow = round(current.outflow + point.outflow)
      buckets.set(key, current)
    }
    return [...buckets.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([, value]) => value)
  }, [liquidityProjection.points, flowAggregation])

  const outflowByCategory = useMemo(() => {
    const totals: Record<OutflowCategory, number> = {
      fornitori: 0,
      'f24-imposte': 0,
      'prelievo-titolare': 0,
      accantonamento: 0,
      'altri-costi': 0,
    }
    liquidityProjection.outflows.forEach((entry) => {
      totals[entry.category] = round(totals[entry.category] + entry.amount)
    })
    return (Object.keys(totals) as OutflowCategory[])
      .map((key) => ({ key, label: categoryLabel[key], value: totals[key] }))
      .filter((row) => row.value > 0)
      .sort((a, b) => b.value - a.value)
  }, [liquidityProjection.outflows])

  const maxFlowBar = useMemo(() => {
    const values = flowBars.flatMap((row) => [row.inflow, row.outflow])
    return Math.max(1, ...values)
  }, [flowBars])

  const maxCategoryBar = useMemo(() => Math.max(1, ...outflowByCategory.map((row) => row.value)), [outflowByCategory])
  const showIssuedVatRows = vatDetailFilter === 'all' || vatDetailFilter === 'issued'
  const showReceivedVatRows = vatDetailFilter === 'all' || vatDetailFilter === 'received'
  const showAdjustmentRows = vatDetailFilter === 'all' || vatDetailFilter === 'adjustments'

  useEffect(() => {
    setVatConfirmedDraft(vatQuarterSnapshot.confirmedAmount ?? vatQuarterSnapshot.estimatedPayable)
    setVatAccountantNoteDraft((data.vatQuarterlyRecords ?? []).find((item) => item.quarterKey === vatQuarterKey)?.accountantNote ?? '')
    setVatInstallmentsCount(1)
  }, [vatQuarterKey, vatQuarterSnapshot.confirmedAmount, vatQuarterSnapshot.estimatedPayable, data.vatQuarterlyRecords])

  const invoiceAmounts = useMemo(() => new Map(toInvoice.map(vehicle => [
    vehicle.id, vehicleInvoiceTaxableAmount({ jobs: data.jobs }, vehicle),
  ])), [toInvoice, data.jobs])

  const groups = useMemo(() => {
    const map = new Map<string, typeof toInvoice>()
    for (const vehicle of toInvoice) map.set(vehicle.customerId, [...(map.get(vehicle.customerId) ?? []), vehicle])
    return [...map.entries()].sort(([a], [b]) => compareCustomerNames(
      { name: customerById(a)?.name ?? '' }, { name: customerById(b)?.name ?? '' }))
  }, [toInvoice, customerById])

  const customerRows = useMemo(() => data.customers.map((customer) => {
    const vehicles = data.vehicles.filter((vehicle) => vehicle.customerId === customer.id)
    const invoices = data.invoices.filter((invoice) => invoice.customerId === customer.id && invoice.status !== 'Stornata')
    const open = invoices.filter((invoice) => invoice.status !== 'Incassata')
    const invoiced = invoices.reduce((sum, invoice) => sum + invoice.total, 0)
    const collected = invoices.reduce((sum, invoice) => sum + invoice.collectedAmount, 0)
    const inRiba = invoices.reduce((sum, invoice) => sum + invoice.ribaAllocatedAmount, 0)
    const outstanding = Math.max(0, invoiced - collected)
    const expired = open.filter((invoice) => invoice.dueDate < today()).reduce((sum, invoice) => sum + Math.max(0, invoice.total - invoice.collectedAmount), 0)
    const insolvents = invoices.filter((invoice) => invoice.status === 'Insoluta').length
    const lateDays = invoices.filter((invoice) => invoice.status === 'Incassata' && invoice.dueDate < invoice.updatedAt.slice(0, 10)).map((invoice) => dayDiff(invoice.dueDate, invoice.updatedAt.slice(0, 10)))
    const averageDelay = lateDays.length ? Math.round(lateDays.reduce((sum, value) => sum + value, 0) / lateDays.length) : 0
    const rating = insolvents > 0 || expired > 20000 ? 'D' : expired > 5000 || averageDelay > 30 ? 'C' : expired > 0 || averageDelay > 10 ? 'B' : 'A'
    return { customer, vehicles, invoices, open, invoiced, collected, inRiba, outstanding, expired, insolvents, averageDelay, rating }
  }).sort((a, b) => compareCustomerNames(a.customer, b.customer)), [data.customers, data.vehicles, data.invoices])

  const selected = customerRows.find((row) => row.customer.id === selectedCustomerId) ?? customerRows[0]
  const projected = (days:number)=>receivableFlows(data).filter(item=>dayDiff(today(),item.dueDate)>=0&&dayDiff(today(),item.dueDate)<=days).reduce((sum,item)=>sum+item.amount,0)
  const bankExposure = data.ribaBatches.filter((batch) => batch.status === 'Anticipata').reduce((sum, batch) => sum + batch.advancedAmount, 0)
  const bankLimit = data.bankAccounts.reduce((sum, bank) => sum + bank.creditLimit, 0)
  const availableLimit = Math.max(0, bankLimit - bankExposure)

  const run = (action: () => ErpData, message: string) => {
    try {
      onChange(action())
      setError('')
      setNotice(message)
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Operazione non riuscita.')
    }
  }

  const printDocument = (documentType: 'preventivo' | 'fattura', documentId: string) => {
    try {
      const html = buildDocumentPrintHtml(data, documentType, documentId)
      const popup = window.open('', '_blank', 'noopener,noreferrer,width=980,height=900')
      if (!popup) throw new Error('Popup bloccato dal browser.')
      popup.document.open()
      popup.document.write(html)
      popup.document.close()
      popup.focus()
      popup.print()
      setNotice(`${documentType === 'preventivo' ? 'Preventivo' : 'Fattura'} pronto per stampa/PDF.`)
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Impossibile aprire la stampa documento.')
    }
  }

  const bankReminders=ribaDueAlerts(data,today())
  const alerts = [
    overdue > 0 ? `Hai ${money(overdue)} di fatture scadute da controllare.` : '',
    availableLimit < data.financeSettings.minimumProjectedBalance ? `Plafond bancario disponibile basso: ${money(availableLimit)}.` : '',
    customerRows.some((row) => row.rating === 'D') ? `${customerRows.filter((row) => row.rating === 'D').length} clienti risultano ad alto rischio finanziario.` : '',
    projected(30) < data.financeSettings.minimumProjectedBalance ? 'Gli incassi previsti nei prossimi 30 giorni sono sotto la soglia impostata.' : '',
  ].filter(Boolean)

  const liquidityWarnings = [
    minLiquidityPoint && minLiquidityPoint.balance < CASH_RESERVE
      ? `Liquidità prevista sotto la riserva di ${money(CASH_RESERVE)}: minimo ${money(minLiquidityPoint.balance)} il ${minLiquidityPoint.date}.`
      : '',
    paymentCritical
      ? `Pagamento importante senza copertura sufficiente prima della scadenza: ${paymentCritical.label} (${money(paymentCritical.amount)}) il ${paymentCritical.date}.`
      : '',
  ].filter(Boolean)
  const cashAlerts = [
    ...liquidityWarnings,
    overdueInvoicesAmount > 0
      ? `Fatture clienti scadute: ${money(overdueInvoicesAmount)} su ${overdueInvoices.length} documenti.`
      : '',
    minLiquidityPoint
      ? `Saldo minimo previsto nell'orizzonte ${liquidityRange} giorni: ${money(minLiquidityPoint.balance)} (${minLiquidityPoint.date}).`
      : '',
  ].filter(Boolean)

  const paymentDeadlines = payableDueAlerts(data, today())

  return <>
    <HistoricalActualsPanel data={data} connection={passwordConnection} onChange={onChange} />
    <section className="panel" aria-label="Scadenzario pagamenti">
      <div className="panel-head">
        <div><span className="eyebrow">PAGAMENTI</span><h3>Scadenzario pagamenti</h3></div>
        <div className="row-actions">
          <button className="primary" onClick={() => setModal({type:'payable-other-create'})}>+ Nuova scadenza</button>
          <button onClick={() => setModal({type:'payable-supplier-create'})}>+ Fattura fornitore</button>
          <button onClick={() => setModal({type:'payable-f24-create'})}>+ F24</button>
        </div>
      </div>
      <p>Pagamenti aperti già scaduti o in scadenza entro 15 giorni.</p>
      {liquidityWarnings.map(warning => <p key={warning}><strong>Attenzione</strong> · {warning}</p>)}
      {paymentDeadlines.length ? <div className="activity">
        {paymentDeadlines.map(({payable, installment, overdue}) => <div key={`${payable.id}:${installment.id}`}>
          <b>!</b><span><strong>{overdue ? 'Scaduta' : installment.dueDate === today() ? 'Scade oggi' : 'In scadenza'} · {payable.description}</strong>
          <small>{displayDate.format(new Date(`${installment.dueDate}T12:00:00Z`))} · {money(installment.amount)}</small></span>
        </div>)}
      </div> : <p>Nessun pagamento aperto in questa fascia.</p>}
    </section>
    {!!bankReminders.length&&<section className="panel" aria-label="Avvisi scadenza RIBA"><h3>RIBA in scadenza entro 15 giorni</h3>{bankReminders.map(batch=><p key={batch.id}><strong>{batch.number} · {money(batch.total)}</strong> · scadenza {batch.dueDate} · {batch.dueDate<today()?'SCADUTA':`tra ${dayDiff(today(),batch.dueDate)} giorni`}</p>)}</section>}
    <TreasuryPanel data={data} />
    <MonthlyContingencyPanel
      key={JSON.stringify(data.financeSettings.monthlyContingency)}
      settings={data.financeSettings}
      month={today().slice(0, 7)}
      onSave={(financeSettings) => run(() => ({ ...data, financeSettings }), 'Accantonamento mensile salvato.')}
    />
    <SupplierInvoiceCapture data={data} onSave={input => { onChange(createPayableEntry(data, input)); setNotice('Fattura registrata nello scadenziario.') }} />
    <section className="stat-grid cashflow-kpi-grid">
      <div className="stat-card"><span>Liquidità attuale</span><strong>{money(currentLiquidity)}</strong><small>Saldo bancario registrato</small></div>
      <div className="stat-card"><span>Incassi previsti 30 giorni</span><strong>{money(liquidityProjection30.totalInflow)}</strong><small>Fatture, RIBA e preventivi confermati: previsioni senza doppioni</small></div>
      <div className="stat-card"><span>Pagamenti previsti 30 giorni</span><strong>{money(liquidityProjection30.totalOutflow)}</strong><small>Uscite previste + costi + prelievo titolare</small></div>
      <div className="stat-card"><span>Liquidità minima prevista</span><strong>{money(minLiquidityPoint?.balance ?? currentLiquidity)}</strong><small>{minLiquidityPoint ? `Data: ${minLiquidityPoint.date}` : 'Nessuna proiezione disponibile'}</small></div>
    </section>

    {!!cashAlerts.length && <section className="panel cashflow-alert-panel"><div className="panel-head"><div><span className="eyebrow">ALERT LIQUIDITÀ</span><h3>Priorità immediate</h3></div></div><div className="cashflow-alert-list">{cashAlerts.map((alert) => <article key={alert}><strong>Attenzione</strong><small>{alert}</small></article>)}</div></section>}

    <section className="panel">
      <div className="panel-head"><div><span className="eyebrow">CONFIGURAZIONE DOCUMENTI</span><h3>Profilo azienda e progressivi</h3></div></div>
      <div className="stat-grid">
        <div className="stat-card"><span>Ragione sociale</span><strong>{data.companyProfile?.name || 'ELIAS BODY SHOP'}</strong><small>P.IVA {data.companyProfile?.vatId || 'non impostata'}</small></div>
        <div className="stat-card"><span>Progressivo preventivi</span><strong>{data.documentCounters?.quote ?? 0}</strong><small>Formato PREV-AAAA-00001</small></div>
        <div className="stat-card"><span>Progressivo fatture</span><strong>{data.documentCounters?.invoice ?? 0}</strong><small>Formato FAT-AAAA-00001</small></div>
        <div className="stat-card"><span>Azioni</span><strong>Profilo</strong><small><button onClick={() => setModal({ type: 'company-profile' })}>Aggiorna dati azienda</button></small></div>
      </div>
    </section>

    <section className="panel"><div className="panel-head"><div><span className="eyebrow">ASSISTENTE FINANZIARIO</span><h3>Avvisi e liquidità prevista</h3></div></div>
      <div className="stat-grid"><div className="stat-card"><span>Entro 30 giorni</span><strong>{money(projected(30))}</strong><small>Incassi previsti</small></div><div className="stat-card"><span>Entro 60 giorni</span><strong>{money(projected(60))}</strong><small>Incassi previsti</small></div><div className="stat-card"><span>Entro 90 giorni</span><strong>{money(projected(90))}</strong><small>Incassi previsti</small></div><div className="stat-card"><span>Plafond disponibile</span><strong>{money(availableLimit)}</strong><small>Esposizione {money(bankExposure)}</small></div></div>
      <div className="stat-grid"><div className="stat-card"><span>Obiettivo dinamico</span><strong>{money(nightlyEconomics?.monthlyGoal??economicGoal.appliedRevenueGoal)}</strong><small>{nightlyEconomics?'Ricalcolo notturno':economicGoal.status === 'ok' ? 'In linea' : economicGoal.status === 'warning' ? 'Attenzione' : 'In ritardo'} · residuo {money(nightlyEconomics?.residualRevenue??economicGoal.residualNeed)}</small></div><div className="stat-card"><span>Fabbisogno giornaliero</span><strong>{nightlyEconomics?(nightlyEconomics.dailyGoal===null?'Dato non disponibile':money(nightlyEconomics.dailyGoal)):money(economicGoal.dailyRevenueNeed)}</strong><small>{nightlyEconomics?`Obiettivo del ${nightlyEconomics.plannedFor}`:`${economicGoal.remainingWorkingDays} giorni lavorativi residui`}</small></div><div className="stat-card"><span>Prelievo titolare</span><strong>{money(ownerWithdrawal.amount)}</strong><small>Voce separata dai costi operativi</small></div><div className="stat-card"><span>Cuscinetto 10%</span><strong>{money(economicGoal.safetyBuffer)}</strong><small>Su base fabbisogno mensile</small></div></div>
      <div className="activity">{alerts.map((alert) => <div key={alert}><b>!</b><span><strong>Attenzione</strong><small>{alert}</small></span></div>)}{!alerts.length && <div className="empty"><div>✓</div><p>Nessuna criticità finanziaria rilevata.</p></div>}</div>
    </section>

    <section className="panel">
      <div className="panel-head"><div><span className="eyebrow">PRELIEVO TITOLARE</span><h3>Voce finanziaria separata</h3></div><div className="row-actions"><button onClick={() => setModal({ type: 'owner-withdrawal' })}>Modifica</button><button className="primary" onClick={() => run(() => markOwnerWithdrawalSettled(data), 'Prelievo titolare segnato come effettuato.')}>{ownerWithdrawal.settled ? 'Effettuato' : 'Marca effettuato'}</button></div></div>
      <div className="stat-grid"><div className="stat-card"><span>Importo mensile</span><strong>{money(ownerWithdrawal.amount)}</strong><small>Separa cassa personale e costi aziendali</small></div><div className="stat-card"><span>Data prevista</span><strong>{ownerWithdrawal.plannedDate}</strong><small>{ownerWithdrawal.settled ? 'Già effettuato questo mese' : 'In attesa di prelievo'}</small></div><div className="stat-card"><span>Stato</span><strong>{ownerWithdrawal.settled ? 'Effettuato' : 'Da effettuare'}</strong><small>{ownerWithdrawal.settledAt ? new Date(ownerWithdrawal.settledAt).toLocaleString('it-IT') : 'Non ancora registrato'}</small></div><div className="stat-card"><span>Prelievo previsto entro la riserva</span><strong>{money(projectedWithdrawal.amount)}</strong><small>Considerato nella previsione di liquidità</small></div></div>
    </section>

    <OwnerPasswordGate title="Preventivi confermati in finanza" connection={passwordConnection} onAccessChange={setConfirmedUnlocked}>{() => <p>Modifiche sbloccate per 5 minuti.</p>}</OwnerPasswordGate>
    <section className="panel table-panel"><div className="panel-head"><div><span className="eyebrow">PREVENTIVI PROFESSIONALI</span><h3>Creazione, invio, conversione e PDF</h3></div></div>
      <div className="table-wrap"><table><thead><tr><th>Numero</th><th>Cliente / Vettura</th><th>Emissione</th><th>Scadenza</th><th>Imponibile</th><th>IVA</th><th>Totale</th><th>Stato</th><th>Azioni</th></tr></thead><tbody>
        {quotes.map((quote) => {
          const customer = customerById(quote.customerId)
          const vehicle = data.vehicles.find((item) => item.id === quote.vehicleId)
          return <tr key={quote.id}><td><strong>{quote.number}</strong><small>{quote.lines.length} righe</small></td><td><strong>{customer?.name ?? '—'}</strong><small>{vehicle?.plate ?? '—'} · {vehicle ? `${vehicle.make} ${vehicle.model}` : ''}</small></td><td>{quote.issueDate}</td><td>{quote.dueDate}</td><td>{money(quote.taxableAmount)}</td><td>{money(quote.vatAmount)}</td><td>{money(quote.total)}</td><td><span className="tag">{quote.status}</span></td><td><div className="row-actions"><button disabled={quote.status === 'accettato'} onClick={() => run(() => updateQuoteStatus(data, quote.id, quote.status === 'inviato' ? 'bozza' : 'inviato'), quote.status === 'inviato' ? 'Preventivo riportato in bozza.' : 'Preventivo marcato come inviato.')}>{quote.status === 'inviato' ? 'Bozza' : 'Inviato'}</button><button disabled={!!quote.estimateId || quote.status === 'accettato'} onClick={() => run(() => updateQuoteStatus(data, quote.id, 'accettato'), 'Preventivo accettato registrato.')}>Accetta documento</button><button className="danger" disabled={quote.status === 'accettato'} onClick={() => run(() => updateQuoteStatus(data, quote.id, 'rifiutato'), 'Preventivo rifiutato registrato.')}>Rifiuta</button><button onClick={() => setModal({ type: 'quote-convert', quoteId: quote.id })} disabled={quote.status !== 'accettato' || !!quote.invoiceId}>In fattura</button><QuoteActions data={data} quote={quote} onChange={onChange}/><button onClick={() => setModal({ type: 'communication', draft: { documentType: 'preventivo', documentId: quote.id, customerId: quote.customerId, vehicleId: quote.vehicleId, number: quote.number, total: quote.total, dueDate: quote.dueDate } })}>Comunica</button></div></td></tr>
        })}
      </tbody></table></div>
      {!quotes.length && <div className="empty"><div>◇</div><p>Nessun preventivo registrato.</p></div>}
      {!!toInvoice.length && <div className="table-wrap"><table><thead><tr><th>Vettura</th><th>Cliente</th><th>Ricavo previsto</th><th>Azione preventivo</th></tr></thead><tbody>{toInvoice.map((vehicle) => <tr key={vehicle.id}><td><strong>{vehicle.plate}</strong><small>{vehicle.make} {vehicle.model}</small></td><td>{customerById(vehicle.customerId)?.name ?? '—'}</td><td>{money(vehicle.expectedRevenue)}</td><td><button className="primary" onClick={() => setModal({ type: 'quote-create', vehicleId: vehicle.id })}>Crea preventivo professionale</button></td></tr>)}</tbody></table></div>}
    </section>

    <section className="panel table-panel"><div className="panel-head"><div><span className="eyebrow">SITUAZIONE CONCESSIONARI E CLIENTI</span><h3>Esposizione per cliente</h3></div></div>
      <div className="table-wrap"><table><thead><tr><th>Cliente</th><th>Vetture</th><th>Fatturato</th><th>Incassato</th><th>Credito aperto</th><th>Scaduto</th><th>In R.I.B.A.</th><th>Ritardo medio</th><th>Rating</th><th>Azioni</th></tr></thead><tbody>{customerRows.map((row) => <tr key={row.customer.id}><td><strong>{row.customer.name}</strong><small>{row.customer.usualPaymentMethod ?? 'Bonifico'} · {row.customer.endOfMonth ? 'FM +' : ''} {row.customer.paymentDays ?? data.financeSettings.defaultPaymentDays} gg</small></td><td>{row.vehicles.length}</td><td>{money(row.invoiced)}</td><td>{money(row.collected)}</td><td>{money(row.outstanding)}</td><td>{money(row.expired)}</td><td>{money(row.inRiba)}</td><td>{row.averageDelay} gg</td><td><span className="tag">{row.rating}</span></td><td><div className="row-actions"><button onClick={() => setSelectedCustomerId(row.customer.id)}>Dettaglio</button><button onClick={() => setModal({ type: 'customer-terms', customerId: row.customer.id })}>Condizioni</button></div></td></tr>)}</tbody></table></div>
    </section>

    {selected && <CustomerFinanceDetail row={selected} data={data} onLoadRiba={()=>setModal({type:'riba-vehicles',customerId:selected.customer.id})} onEditTerms={() => setModal({ type: 'customer-terms', customerId: selected.customer.id })} />}

    <section className="panel table-panel"><div className="panel-head"><div><h3>Vetture da fatturare</h3></div></div><div className="table-wrap"><table><thead><tr><th>Cliente</th><th>Vetture</th><th>Imponibile previsto</th><th>Azione</th></tr></thead><tbody>{groups.map(([customerId, vehicles]) => <tr key={customerId}><td><strong>{customerById(customerId)?.name ?? 'Cliente'}</strong></td><td>{vehicles.map((vehicle) => vehicle.plate).join(', ')}</td><td>{vehicles.some(vehicle => invoiceAmounts.get(vehicle.id) == null)
        ? 'Importi da verificare'
        : money(vehicles.reduce((sum, vehicle) => sum + (invoiceAmounts.get(vehicle.id) ?? 0), 0))}</td><td><button className="primary" onClick={() => setModal({ type: 'invoice-create', customerId, vehicleIds: vehicles.map((vehicle) => vehicle.id) })}>Crea fattura</button></td></tr>)}</tbody></table></div>{!groups.length && <div className="empty"><div>◇</div><p>Nessuna vettura da fatturare.</p></div>}</section>

    <section className="panel cashflow-visual-panel">
      <div className="panel-head"><div><span className="eyebrow">LIQUIDITÀ PREVISTA</span><h3>Scadenzario visivo e immediato</h3></div><div className="row-actions">{([7, 30, 60, 90] as const).map((days) => <button key={days} className={liquidityRange === days ? 'active-filter' : ''} onClick={() => setLiquidityRange(days)}>{days} giorni</button>)}</div></div>
      <LiquidityTrendChart points={liquidityProjection.points} />

      <div className="cashflow-visual-grid">
        <article className="cashflow-card">
          <div className="panel-head"><div><span className="eyebrow">INCASSI VS PAGAMENTI</span><h3>Confronto {flowAggregation}</h3></div><div className="row-actions"><button className={flowAggregation === 'settimana' ? 'active-filter' : ''} onClick={() => setFlowAggregation('settimana')}>Settimana</button><button className={flowAggregation === 'mese' ? 'active-filter' : ''} onClick={() => setFlowAggregation('mese')}>Mese</button></div></div>
          <div className="flow-bars">{flowBars.map((row) => <div className="flow-bar-col" key={row.label}><div className="flow-bar-track"><i className="inflow" style={{ height: `${Math.max(4, (row.inflow / maxFlowBar) * 100)}%` }} /><i className="outflow" style={{ height: `${Math.max(4, (row.outflow / maxFlowBar) * 100)}%` }} /></div><strong>{row.label}</strong><small>+ {money(row.inflow)} · - {money(row.outflow)}</small></div>)}</div>
          {!flowBars.length && <div className="empty"><div>◇</div><p>Nessun movimento nel periodo selezionato.</p></div>}
        </article>

        <article className="cashflow-card">
          <div className="panel-head"><div><span className="eyebrow">USCITE PER CATEGORIA</span><h3>Solo dati reali registrati</h3></div></div>
          <div className="category-bars">{outflowByCategory.map((item) => <div className="category-row" key={item.key}><span>{item.label}</span><div className="category-track"><i style={{ width: `${Math.max(6, (item.value / maxCategoryBar) * 100)}%` }} /></div><strong>{money(item.value)}</strong></div>)}</div>
          {!outflowByCategory.length && <div className="empty"><div>◇</div><p>Nessuna uscita categorizzabile nel periodo selezionato.</p></div>}
          <small className="cashflow-footnote">Il prelievo titolare resta separato dalle uscite operative.</small>
        </article>
      </div>
    </section>

    <section className="panel table-panel">
      <div className="panel-head"><div><span className="eyebrow">PAGAMENTI E SCADENZE</span><h3>Uscite da pagare</h3></div><div className="row-actions"><button onClick={() => setModal({ type: 'payable-supplier-create' })}>+ Nuova fattura da pagare</button><button onClick={() => setModal({ type: 'payable-f24-create' })}>+ Nuovo F24</button><button onClick={() => setModal({ type: 'payable-other-create' })}>+ Altra uscita pianificata</button></div></div>
      <div className="stat-grid">
        <div className="stat-card"><span>Fatture fornitori</span><strong>{supplierPayables.length}</strong><small>{money(supplierPayables.reduce((sum, item) => sum + payableResidual(item), 0))} residuo</small></div>
        <div className="stat-card"><span>F24 / imposte</span><strong>{f24Payables.length}</strong><small>{money(f24Payables.reduce((sum, item) => sum + payableResidual(item), 0))} residuo</small></div>
        <div className="stat-card"><span>Prelievo titolare</span><strong>{money(ownerWithdrawal.amount)}</strong><small>{ownerWithdrawal.plannedDate} · voce separata</small></div>
        <div className="stat-card"><span>Altre uscite pianificate</span><strong>{plannedOutflows.length}</strong><small>{money(plannedOutflows.reduce((sum, item) => sum + payableResidual(item), 0))} residuo</small></div>
      </div>

      <div className="table-wrap"><table><thead><tr><th>Tipo</th><th>Descrizione</th><th>Totale</th><th>Piano rate</th><th>Pagate</th><th>Residuo</th><th>Stato</th><th>Azioni</th></tr></thead><tbody>
        {payables.map((payable) => {
          const paid = payable.installments.filter((item) => item.status === 'Pagato').length
          const residual = payableResidual(payable)
          const planLabel = payable.installments.length > 1 ? `${payable.installments.length} rate` : 'Unica soluzione'
          const title = payable.kind === 'f24'
            ? `F24 ${payable.description} — Totale ${money(payable.totalAmount)} — ${payable.installments.length} rate — ${paid} pagate — ${payable.installments.length - paid} residue`
            : payable.description
          return <tr key={payable.id}><td><span className="tag">{payable.kind === 'supplier-invoice' ? 'Fornitore' : payable.kind === 'f24' ? 'F24' : 'Altra uscita'}</span><small>{payable.category}</small></td><td><strong>{title}</strong><small>{payable.supplierName || payable.referencePeriod || '—'}</small></td><td>{money(payable.totalAmount)}</td><td>{planLabel}</td><td>{paid}/{payable.installments.length}</td><td>{money(residual)}</td><td><span className="tag">{payable.status}</span></td><td><div className="row-actions"><button onClick={() => setModal({ type: 'payable-edit', payableId: payable.id })}>Modifica</button></div></td></tr>
        })}
        {!payables.length && <tr><td colSpan={8}><div className="empty-small">Nessuna uscita da pagare registrata.</div></td></tr>}
      </tbody></table></div>

      <div className="table-wrap"><table><thead><tr><th>Scadenza rata</th><th>Tipo</th><th>Dettaglio</th><th>Importo</th><th>Stato</th><th>Pagata il</th><th>Azione</th></tr></thead><tbody>
        {payableRows.map(({ payable, installment }) => <tr key={`${payable.id}-${installment.id}`}><td>{installment.dueDate}<small>Rata {installment.installmentNo}</small></td><td><span className="tag">{payable.kind === 'f24' ? 'F24' : payable.kind === 'supplier-invoice' ? 'Fornitore' : 'Uscita'}</span></td><td><strong>{payable.description}</strong><small>{payable.invoiceNumber || payable.referencePeriod || payable.supplierName || '—'}</small></td><td>{money(installment.amount)}</td><td><span className={`tag ${installment.status === 'Pagato' ? 'ok' : installment.status === 'Scaduto' ? 'warn' : ''}`}>{installment.status}</span><small>{dueBadge(installment)}</small></td><td>{installment.paidAt || '—'}</td><td>{installment.status !== 'Pagato' ? <button onClick={() => run(() => markPayableInstallmentPaid(data, { payableId: payable.id, installmentId: installment.id, paymentDate: today() }), 'Rata segnata come pagata e registrata nei movimenti.')}>Segna pagata</button> : '—'}</td></tr>)}
        {!payableRows.length && <tr><td colSpan={7}><div className="empty-small">Nessuna rata/scadenza da monitorare.</div></td></tr>}
      </tbody></table></div>
    </section>

    <section className="panel table-panel">
      <div className="panel-head">
        <div><span className="eyebrow">IVA TRIMESTRALE</span><h3>Previsione, conferma commercialista e F24</h3></div>
        <div className="row-actions">
          <label>Anno
            <select value={vatYear} onChange={(event) => setVatYear(Number(event.target.value) || new Date().getFullYear())}>
              {[vatYear - 1, vatYear, vatYear + 1].map((year) => <option key={year} value={year}>{year}</option>)}
            </select>
          </label>
          <label>Trimestre
            <select value={vatQuarter} onChange={(event) => setVatQuarter(Number(event.target.value) as 1 | 2 | 3 | 4)}>
              {[1, 2, 3, 4].map((quarter) => <option key={quarter} value={quarter}>Q{quarter}</option>)}
            </select>
          </label>
        </div>
      </div>

      <div className="stat-grid">
        <div className="stat-card"><span>IVA a debito</span><strong>{money(vatQuarterSnapshot.vatDebit)}</strong><small>Fatture emesse {vatQuarterKey}</small></div>
        <div className="stat-card"><span>IVA detraibile</span><strong>{money(vatQuarterSnapshot.vatCredit)}</strong><small>Fatture fornitori con deducibilità</small></div>
        <div className="stat-card"><span>Rettifiche</span><strong>{money(vatQuarterSnapshot.adjustments)}</strong><small>Conguagli manuali del trimestre</small></div>
        <div className="stat-card"><span>Stima da versare</span><strong>{money(vatQuarterSnapshot.estimatedPayable)}</strong><small>Scadenza prevista {vatQuarterSnapshot.dueDate}</small></div>
      </div>

      <div className="table-wrap"><table><thead><tr><th>Trimestre</th><th>Stato</th><th>Confermata commercialista</th><th>Importo per cash flow/obiettivo</th><th>F24 collegato</th><th>Scadenza</th></tr></thead><tbody>
        {vatQuarterKeys.map((key) => {
          const snapshot = calculateVatQuarterSnapshot(data, key)
          return <tr key={key}>
            <td><strong>{key}</strong></td>
            <td><span className="tag">{snapshot.status}</span></td>
            <td>{snapshot.confirmedAmount != null ? money(snapshot.confirmedAmount) : '—'}</td>
            <td>{money(snapshot.amountForPlanning)}</td>
            <td>{snapshot.linkedPayableId ? 'Sì' : 'No'}</td>
            <td>{snapshot.dueDate}</td>
          </tr>
        })}
      </tbody></table></div>

      <div className="form-grid finance-form-grid">
        <label>Importo confermato commercialista
          <MoneyInput minValue={0} value={vatConfirmedDraft} onValueChange={(value) => setVatConfirmedDraft(value ?? 0)} />
        </label>
        <label>Nota commercialista
          <input value={vatAccountantNoteDraft} onChange={(event) => setVatAccountantNoteDraft(event.target.value)} placeholder="Conferma importo / note" />
        </label>
        <div className="row-actions">
          <button onClick={() => run(() => setVatQuarterConfirmation(data, { quarterKey: vatQuarterKey, confirmedAmount: vatConfirmedDraft, accountantNote: vatAccountantNoteDraft, dueDate: vatQuarterSnapshot.dueDate }), 'Conferma commercialista salvata sul trimestre IVA.')}>Conferma importo</button>
          <button onClick={() => run(() => setVatQuarterStatus(data, vatQuarterKey, 'Da verificare'), 'Trimestre IVA impostato su Da verificare.')}>Da verificare</button>
          <button onClick={() => run(() => setVatQuarterStatus(data, vatQuarterKey, 'Pagata'), 'Trimestre IVA segnato come pagato.')}>Segna pagata</button>
        </div>

        <label>Rettifica (+/-)
          <MoneyInput value={vatAdjustmentAmountDraft} onValueChange={(value) => setVatAdjustmentAmountDraft(value ?? 0)} />
        </label>
        <label>Motivazione rettifica
          <input value={vatAdjustmentNoteDraft} onChange={(event) => setVatAdjustmentNoteDraft(event.target.value)} placeholder="Credito, arrotondamento, conguaglio..." />
        </label>
        <div className="row-actions">
          <button
            onClick={() => {
              if (!vatAdjustmentNoteDraft.trim()) return
              run(
                () => addVatQuarterAdjustment(data, { quarterKey: vatQuarterKey, amount: vatAdjustmentAmountDraft, note: vatAdjustmentNoteDraft }),
                'Rettifica IVA trimestrale registrata.',
              )
              setVatAdjustmentAmountDraft(0)
              setVatAdjustmentNoteDraft('')
            }}
          >Aggiungi rettifica</button>
        </div>

        <label>Rate F24 generate
          <input type="number" min="1" step="1" value={vatInstallmentsCount} onChange={(event) => setVatInstallmentsCount(Math.max(1, Number(event.target.value) || 1))} />
        </label>
        <div className="row-actions">
          <button
            onClick={() => {
              const baseAmount = vatQuarterSnapshot.confirmedAmount ?? vatQuarterSnapshot.estimatedPayable
              const portions = splitAmountAcrossInstallments(baseAmount, vatInstallmentsCount)
              const installments = portions.map((amount, index) => ({
                installmentNo: index + 1,
                amount,
                dueDate: addDaysKey(vatQuarterSnapshot.dueDate, index * 30),
              }))
              run(
                () => createVatQuarterF24Payable(data, {
                  quarterKey: vatQuarterKey,
                  dueDate: vatQuarterSnapshot.dueDate,
                  referencePeriod: `IVA ${vatQuarterKey}`,
                  accountantNote: vatAccountantNoteDraft,
                  installments,
                }),
                'F24 IVA trimestrale generato e collegato allo scadenzario.',
              )
            }}
          >Genera F24 dal trimestre</button>
        </div>

        <label>Collega F24 esistente
          <select value={vatLinkPayableId} onChange={(event) => setVatLinkPayableId(event.target.value)}>
            <option value="">Seleziona F24</option>
            {vatF24Candidates.map((payable) => <option key={payable.id} value={payable.id}>{payable.description} · {money(payableResidual(payable))}</option>)}
          </select>
        </label>
        <div className="row-actions">
          <button
            onClick={() => {
              if (!vatLinkPayableId) return
              run(
                () => linkVatQuarterToPayable(data, { quarterKey: vatQuarterKey, payableId: vatLinkPayableId }),
                'F24 esistente collegato al trimestre IVA.',
              )
              setVatLinkPayableId('')
            }}
            disabled={!vatLinkPayableId}
          >Collega F24</button>
        </div>
      </div>

      <div className="vat-detail-panel">
        <button
          type="button"
          className="vat-detail-toggle"
          onClick={(event) => {
            const panel = event.currentTarget.nextElementSibling
            if (!(panel instanceof HTMLDivElement)) return
            panel.dataset.open = panel.dataset.open === 'true' ? 'false' : 'true'
          }}
        >Dettaglio calcolo IVA</button>
        <div className="vat-detail-content" data-open="false">
          <div className="row-actions vat-detail-filters">
            <button className={vatDetailFilter === 'all' ? 'active-filter' : ''} onClick={() => setVatDetailFilter('all')}>Tutti</button>
            <button className={vatDetailFilter === 'issued' ? 'active-filter' : ''} onClick={() => setVatDetailFilter('issued')}>Fatture emesse</button>
            <button className={vatDetailFilter === 'received' ? 'active-filter' : ''} onClick={() => setVatDetailFilter('received')}>Fatture ricevute</button>
            <button className={vatDetailFilter === 'adjustments' ? 'active-filter' : ''} onClick={() => setVatDetailFilter('adjustments')}>Rettifiche</button>
          </div>

          {showIssuedVatRows && <div className="table-wrap"><table><thead><tr><th colSpan={9}>1. IVA a debito - Fatture emesse</th></tr><tr><th>Numero</th><th>Data</th><th>Cliente</th><th>Imponibile</th><th>Aliquota IVA</th><th>IVA documento</th><th>Nota credito/rettifica</th><th>IVA conteggiata</th><th>Azione</th></tr></thead><tbody>
            {vatQuarterDetail.debitRows.map((row) => <tr key={row.invoiceId}><td><strong>{row.number}</strong></td><td>{row.date}</td><td>{customerById(row.customerId)?.name ?? '—'}</td><td>{money(row.taxableAmount)}</td><td>{row.vatRatePercent == null ? '—' : `${row.vatRatePercent.toFixed(2)}%`}</td><td>{money(row.vatDocumentAmount)}</td><td>{row.adjustmentNote || '—'}</td><td>{money(row.vatCountedAmount)}</td><td><button onClick={() => printDocument('fattura', row.invoiceId)}>Apri PDF</button></td></tr>)}
            {!vatQuarterDetail.debitRows.length && <tr><td colSpan={9}><div className="empty-small">Nessuna fattura emessa nel trimestre selezionato.</div></td></tr>}
            <tr className="vat-detail-total"><td colSpan={7}><strong>Totale IVA a debito (dettaglio)</strong></td><td><strong>{money(vatQuarterDetail.debitTotal)}</strong></td><td><small>KPI: {money(vatQuarterSnapshot.vatDebit)}</small></td></tr>
          </tbody></table></div>}

          {showReceivedVatRows && <div className="table-wrap"><table><thead><tr><th colSpan={9}>2. IVA detraibile - Fatture ricevute</th></tr><tr><th>Numero</th><th>Data</th><th>Fornitore</th><th>Imponibile</th><th>Aliquota IVA</th><th>IVA documento</th><th>Detraibilità</th><th>IVA detratta</th><th>Azione</th></tr></thead><tbody>
            {vatQuarterDetail.creditRows.map((row) => <tr key={row.payableId}><td><strong>{row.invoiceNumber}</strong></td><td>{row.date}</td><td>{row.supplierName}</td><td>{money(row.taxableAmount)}</td><td>{row.vatRatePercent == null ? '—' : `${row.vatRatePercent.toFixed(2)}%`}</td><td>{money(row.vatDocumentAmount)}</td><td><span className={`tag ${row.deductibilityMode === 'none' ? 'warn' : row.deductibilityMode === 'partial' ? '' : 'ok'}`}>{row.deductibilityMode === 'full' ? `100% detraibile` : row.deductibilityMode === 'partial' ? `${row.deductibilityPercent.toFixed(2)}% detraibile` : 'Non detraibile'}</span></td><td>{money(row.vatDeductedAmount)}</td><td><button onClick={() => setModal({ type: 'payable-edit', payableId: row.payableId })}>Apri documento</button></td></tr>)}
            {!vatQuarterDetail.creditRows.length && <tr><td colSpan={9}><div className="empty-small">Nessuna fattura ricevuta nel trimestre selezionato.</div></td></tr>}
            <tr className="vat-detail-total"><td colSpan={7}><strong>Totale IVA detraibile (dettaglio)</strong></td><td><strong>{money(vatQuarterDetail.creditTotal)}</strong></td><td><small>KPI: {money(vatQuarterSnapshot.vatCredit)}</small></td></tr>
          </tbody></table></div>}

          {showAdjustmentRows && <div className="table-wrap"><table><thead><tr><th colSpan={4}>Rettifiche trimestre</th></tr><tr><th>Data</th><th>Nota</th><th>Importo</th><th>Origine</th></tr></thead><tbody>
            {vatQuarterDetail.adjustmentRows.map((row) => <tr key={row.id}><td>{row.createdAt.slice(0, 10)}</td><td>{row.note}</td><td>{money(row.amount)}</td><td>Registro IVA trimestrale</td></tr>)}
            {!vatQuarterDetail.adjustmentRows.length && <tr><td colSpan={4}><div className="empty-small">Nessuna rettifica registrata per il trimestre.</div></td></tr>}
            <tr className="vat-detail-total"><td colSpan={2}><strong>Totale rettifiche</strong></td><td><strong>{money(vatQuarterDetail.adjustmentsTotal)}</strong></td><td><small>KPI: {money(vatQuarterSnapshot.adjustments)}</small></td></tr>
          </tbody></table></div>}

          <div className="vat-detail-summary">
            <h4>Riepilogo finale</h4>
            <div><span>IVA a debito</span><strong>{money(vatQuarterDetail.debitTotal)}</strong></div>
            <div><span>- IVA detraibile</span><strong>{money(vatQuarterDetail.creditTotal)}</strong></div>
            <div><span>+/- rettifiche</span><strong>{money(vatQuarterDetail.adjustmentsTotal)}</strong></div>
            <div><span>= {vatQuarterDetail.estimatedNet >= 0 ? 'IVA stimata da versare' : 'Credito IVA'}</span><strong>{money(Math.abs(vatQuarterDetail.estimatedNet))}</strong></div>
          </div>
        </div>
      </div>
    </section>

    <section className="panel table-panel"><div className="panel-head"><div><span className="eyebrow">SCADENZIARIO</span><h3>Fatture e residui</h3></div></div><div className="table-wrap"><table><thead><tr><th>Fattura</th><th>Cliente</th><th>Scadenza</th><th>Totale</th><th>In R.I.B.A.</th><th>Residuo disponibile</th><th>Stato</th><th>Azione</th></tr></thead><tbody>{data.invoices.map((invoice) => <tr key={invoice.id}><td><strong>{invoice.number}</strong><small>{invoice.issueDate}</small></td><td>{customerById(invoice.customerId)?.name ?? '—'}</td><td>{invoice.dueDate}</td><td>{money(invoice.total)}</td><td>{money(invoice.ribaAllocatedAmount)}</td><td>{money(invoiceResidual(invoice))}</td><td><span className="tag">{invoice.status}</span></td><td>{invoiceResidual(invoice) > 0 && invoice.documentStatus !== 'bozza' && !['Incassata','Stornata','Contestata'].includes(invoice.status) && invoice.paymentMethod === 'R.I.B.A.' ? <button onClick={() => setModal({ type: 'riba-create', invoiceId: invoice.id })}>Inserisci in R.I.B.A.</button> : canRegisterInvoiceReceipt(invoice) ? <button onClick={() => setModal({ type: 'invoice-receipt', invoiceId: invoice.id })}>Registra accredito</button> : '—'}</td></tr>)}</tbody></table></div>{!data.invoices.length && <div className="empty"><div>◇</div><p>Nessuna fattura emessa.</p></div>}</section>

    <section className="panel table-panel"><div className="panel-head"><div><span className="eyebrow">FATTURE PROFESSIONALI</span><h3>Comunicazioni e stampa documento</h3></div><button onClick={() => run(() => syncInvoiceDocumentStatuses(data), 'Stati documento fattura sincronizzati.')}>Sincronizza stati</button></div>
      <div className="table-wrap"><table><thead><tr><th>Numero</th><th>Cliente</th><th>Scadenza</th><th>Totale</th><th>Incassato</th><th>Residuo</th><th>Stato doc.</th><th>Azioni</th></tr></thead><tbody>{data.invoices.map((invoice) => <tr key={invoice.id}><td><strong>{invoice.number}</strong><small>{invoice.issueDate}</small></td><td>{customerById(invoice.customerId)?.name ?? '—'}</td><td>{invoice.dueDate}</td><td>{money(invoice.total)}</td><td>{money(invoice.collectedAmount)}</td><td>{money(Math.max(0, invoice.total - invoice.collectedAmount))}</td><td><span className="tag">{invoice.documentStatus ?? 'emessa'}</span></td><td><div className="row-actions"><button onClick={() => printDocument('fattura', invoice.id)}>PDF</button><button onClick={() => setModal({ type: 'communication', draft: { documentType: 'fattura', documentId: invoice.id, customerId: invoice.customerId, vehicleId: invoice.vehicleId, number: invoice.number, total: invoice.total, dueDate: invoice.dueDate } })}>Comunica</button></div></td></tr>)}</tbody></table></div>
      {!data.invoices.length && <div className="empty"><div>◇</div><p>Nessuna fattura disponibile.</p></div>}
    </section>

    <section className="panel table-panel"><div className="panel-head"><div><span className="eyebrow">CALENDARIO SCADENZE</span><h3>Giorno, settimana e mese</h3></div><div className="row-actions"><button onClick={() => setCalendarView('giorno')}>Giorno</button><button onClick={() => setCalendarView('settimana')}>Settimana</button><button onClick={() => setCalendarView('mese')}>Mese</button></div></div>
      <div className="table-wrap"><table><thead><tr><th>Data</th><th>Evento</th><th>Tipo</th><th>Cliente</th><th>Importo</th><th>Priorità</th></tr></thead><tbody>{calendarEvents.map((event) => <tr key={event.id}><td>{event.date}</td><td>{event.title}</td><td><span className="tag">{event.type}</span></td><td>{event.customerId ? (customerById(event.customerId)?.name ?? '—') : '—'}</td><td>{event.amount ? money(event.amount) : '—'}</td><td><span className="tag">{event.status}</span></td></tr>)}</tbody></table></div>
      {!calendarEvents.length && <div className="empty"><div>◇</div><p>Nessun evento nel periodo selezionato.</p></div>}
    </section>

    <section className="panel table-panel"><div className="panel-head"><div><span className="eyebrow">CREDIT CONTROL</span><h3>Scaduti e rischio cliente</h3></div><div className="row-actions"><button onClick={() => setCreditState('all')}>Tutti</button><button onClick={() => setCreditState('critical')}>Critici</button><button onClick={() => setCreditState('regular')}>Regolari</button></div></div>
      <div className="table-wrap"><table><thead><tr><th>Cliente</th><th>Credito aperto</th><th>Scaduto</th><th>Ritardo medio</th><th>Fatture aperte</th><th>Classe rischio</th></tr></thead><tbody>{creditRows.map((row) => <tr key={row.customerId}><td>{row.customerName}</td><td>{money(row.openCredit)}</td><td>{money(row.overdueCredit)}</td><td>{row.averageCollectionDays} gg</td><td>{row.openInvoices}</td><td><span className="tag">{row.critical ? 'Critico' : 'Regolare'}</span></td></tr>)}</tbody></table></div>
      {!creditRows.length && <div className="empty"><div>✓</div><p>Nessuna esposizione aperta per il filtro selezionato.</p></div>}
    </section>

    <section className="panel table-panel"><div className="panel-head"><div><span className="eyebrow">STORICO COMUNICAZIONI</span><h3>Messaggi inviati o preparati</h3></div></div>
      <div className="table-wrap"><table><thead><tr><th>Data</th><th>Canale</th><th>Documento</th><th>Cliente</th><th>Destinazione</th><th>Messaggio</th></tr></thead><tbody>{communications.map((entry) => <tr key={entry.id}><td>{entry.createdAt.slice(0, 10)}</td><td><span className="tag">{entry.channel}</span></td><td>{entry.documentType} {entry.documentId}</td><td>{customerById(entry.customerId)?.name ?? '—'}</td><td>{entry.target}</td><td><small>{entry.message}</small></td></tr>)}</tbody></table></div>
      {!communications.length && <div className="empty"><div>◇</div><p>Nessuna comunicazione registrata.</p></div>}
    </section>

    <section id="riba-batches" className="panel table-panel"><div className="panel-head"><div><span className="eyebrow">DISTINTE BANCARIE</span><h3>R.I.B.A. e anticipi</h3></div><button className="primary" onClick={()=>setModal({type:'riba-vehicles'})}>Carica RIBA per vetture</button></div><p>Distinte effettive: date indipendenti dalle previsioni dei preventivi. L’anticipo aggiorna il saldo bancario al netto di commissioni e interessi.</p><div className="table-wrap"><table><thead><tr><th>Distinta</th><th>Banca</th><th>Totale</th><th>Anticipato</th><th>Scadenza</th><th>Stato</th><th>Azioni</th></tr></thead><tbody>{data.ribaBatches.map((batch) => <tr key={batch.id}><td><strong>{batch.number}</strong><small>{batch.presentationDate}</small><small>{[...new Set([...(batch.vehicleLinks ?? []), ...(batch.pendingVehicleLinks ?? [])].map(link => link.plate))].join(', ')||batch.allocations.map(allocation=>{const invoice=data.invoices.find(item=>item.id===allocation.invoiceId);return invoice?.lines.map(line=>data.vehicles.find(vehicle=>vehicle.id===line.vehicleId)?.plate).filter(Boolean).join(', ')}).join(', ')}</small></td><td>{data.bankAccounts.find((bank) => bank.id === batch.bankAccountId)?.name ?? '—'}</td><td>{money(batch.total)}</td><td>{money(batch.advancedAmount)}</td><td>{batch.dueDate}<small>Incasso previsto: {batch.collectionDate||batch.dueDate}</small><small>A maturazione: {money(Math.max(0,batch.total-batch.advancedAmount))}</small></td><td><span className="tag">{batch.status}</span></td><td><div className="row-actions">{canAppendRibaBatch(batch) && <button onClick={() => setModal({ type: 'riba-vehicles', batchId: batch.id })}>Aggiungi vetture</button>}{batch.status === 'Presentata' && <button onClick={() => setModal({ type: 'riba-advance', batchId: batch.id })}>Registra anticipo</button>}{!['Chiusa', 'Insoluta', 'Stornata'].includes(batch.status) && <button onClick={() => run(() => settleRibaBatch(data, batch.id, today()), 'Incasso definitivo registrato.')}>Incassata</button>}{!['Chiusa', 'Insoluta', 'Stornata'].includes(batch.status) && <button className="danger" onClick={() => run(() => markRibaInsolvent(data, batch.id, today()), 'Insoluto registrato e credito riaperto.')}>Insoluta</button>}</div></td></tr>)}</tbody></table></div>{!data.ribaBatches.length && <div className="empty"><div>◇</div><p>Nessuna distinta R.I.B.A. registrata.</p></div>}</section>

    {modal?.type === 'company-profile' && <CompanyProfileModal
      profile={data.companyProfile}
      onClose={() => setModal(null)}
      onSave={(profile) => {
        onChange({ ...data, companyProfile: profile })
        setModal(null)
        setNotice('Profilo azienda aggiornato per stampa preventivi/fatture.')
      }}
    />}

    {modal?.type === 'owner-withdrawal' && <OwnerWithdrawalModal
      amount={ownerWithdrawal.amount}
      plannedDate={ownerWithdrawal.plannedDate}
      onClose={() => setModal(null)}
      onSave={(input) => {
        onChange(updateOwnerWithdrawal(data, input))
        setModal(null)
        setNotice('Prelievo titolare aggiornato.')
      }}
    />}

    {modal?.type === 'payable-supplier-create' && <PayableModal
      title="Nuova fattura fornitore"
      kind="supplier-invoice"
      initial={null}
      onClose={() => setModal(null)}
      onSave={(input) => {
        run(() => createPayableEntry(data, input), 'Fattura fornitore salvata nello scadenzario pagamenti.')
        setModal(null)
      }}
    />}

    {modal?.type === 'payable-f24-create' && <PayableModal
      title="Nuovo F24"
      kind="f24"
      initial={null}
      onClose={() => setModal(null)}
      onSave={(input) => {
        run(() => createPayableEntry(data, input), 'F24 salvato nello scadenzario pagamenti.')
        setModal(null)
      }}
    />}

    {modal?.type === 'payable-other-create' && <PayableModal
      title="Nuova scadenza di pagamento"
      kind="planned-outflow"
      initial={null}
      onClose={() => setModal(null)}
      onSave={(input) => {
        run(() => createPayableEntry(data, input), 'Uscita pianificata registrata.')
        setModal(null)
      }}
    />}

    {modal?.type === 'payable-edit' && (() => {
      const payable = (data.payables ?? []).find((item) => item.id === modal.payableId)
      if (!payable) return null
      return <PayableModal
        title={`Modifica pagamento · ${payable.description}`}
        kind={payable.kind}
        initial={payable}
        onClose={() => setModal(null)}
        onSave={(input) => {
          run(() => updatePayableEntry(data, payable.id, input), 'Pagamento aggiornato.')
          setModal(null)
        }}
      />
    })()}

    {modal?.type === 'quote-create' && (() => {
      const vehicle = data.vehicles.find((item) => item.id === modal.vehicleId)
      if (!vehicle) return null
      const customer = customerById(vehicle.customerId)
      if (!customer) return null
      return <QuoteCreateModal
        vehicle={vehicle}
        customer={customer}
        defaultVatRate={data.financeSettings.defaultVatRate}
        onClose={() => setModal(null)}
        onSave={(input) => {
          run(() => createQuoteDocument(data, input), `Preventivo creato per ${customer.name} (${vehicle.plate}).`)
          setModal(null)
        }}
      />
    })()}

    {modal?.type === 'quote-convert' && (() => {
      const quote = quotes.find((item) => item.id === modal.quoteId)
      if (!quote) return null
      return <QuoteConvertModal
        quoteNumber={quote.number}
        onClose={() => setModal(null)}
        onSave={(input) => {
          run(() => syncInvoiceDocumentStatuses(convertAcceptedQuoteToInvoice(data, input)), `Preventivo ${quote.number} convertito in fattura.`)
          setModal(null)
        }}
        quoteId={quote.id}
      />
    })()}

    {modal?.type === 'customer-terms' && (() => {
      const customer = customerById(modal.customerId)
      if (!customer) return null
      return <CustomerTermsModal
        customer={customer}
        defaultPaymentDays={data.financeSettings.defaultPaymentDays}
        onClose={() => setModal(null)}
        onSave={(input) => {
          onChange({ ...data, customers: data.customers.map((item) => item.id === customer.id ? { ...item, ...input } : item) })
          setModal(null)
          setNotice(`Condizioni di pagamento aggiornate per ${customer.name}.`)
        }}
      />
    })()}

    {modal?.type === 'invoice-create' && (() => {
      const customer = customerById(modal.customerId)
      if (!customer) return null
      const vehicles = data.vehicles.filter((item) => modal.vehicleIds.includes(item.id))
      return <InvoiceCreateModal
        customer={customer}
        passwordConnection={passwordConnection}
        vehicles={vehicles}
        amounts={invoiceAmounts}
        defaultVatRate={data.financeSettings.defaultVatRate}
        invoices={data.invoices}
        onClose={() => setModal(null)}
        onSave={(input) => {
          const next = createInvoice(data, input)
          onChange(next)
          setError('')
          setNotice(`Fattura ${input.number} registrata correttamente.`)
          setModal(null)
        }}
      />
    })()}

    {modal?.type==='riba-vehicles'&&<VehicleRibaModal data={data} vehicleId={modal.vehicleId} customerId={modal.customerId} batchId={modal.batchId} onClose={()=>setModal(null)} onAddBank={bank => onChange({ ...data, bankAccounts: [...data.bankAccounts, bank] })} onSave={next=>{
      onChange(next)
      setNotice('RIBA registrata in R.I.B.A. e anticipi.')
      setModal(null)
      requestAnimationFrame(() => document.getElementById('riba-batches')?.scrollIntoView?.({block:'start'}))
    }}/>}
    {modal?.type === 'invoice-receipt' && (() => {
      const invoice = data.invoices.find(item => item.id === modal.invoiceId)
      if (!invoice) return null
      return <Modal title={`Accredito fattura ${invoice.number}`} onClose={() => setModal(null)}>
        <form onSubmit={event => {
          event.preventDefault()
          const fields = new FormData(event.currentTarget)
          run(() => {
            const next = registerInvoiceReceipt(data, invoice.id, {
              bankId: String(fields.get('bankId')),
              date: String(fields.get('date')),
              amount: parseMoneyDraft(String(fields.get('amount'))) ?? NaN,
              reference: String(fields.get('reference')),
            })
            setModal(null)
            return next
          }, 'Accredito registrato sul conto e sulla fattura.')
        }}>
          <label>Conto dell’accredito<select name="bankId" defaultValue="" required>
            <option value="" disabled>Seleziona il conto</option>
            {data.bankAccounts.map(bank => <option key={bank.id} value={bank.id}>{bank.name}</option>)}
          </select></label>
          <label>Data effettiva<input name="date" type="date" min={invoice.issueDate} max={today()} defaultValue={today()} required /></label>
          <label>Importo accreditato<input name="amount" inputMode="decimal" defaultValue={invoiceResidual(invoice).toFixed(2).replace('.', ',')} required /></label>
          <label>Riferimento del movimento<input name="reference" required /></label>
          <button className="primary" disabled={!data.bankAccounts.length}>Registra accredito</button>
        </form>
      </Modal>
    })()}

    {modal?.type === 'riba-create'  && (() => {
      const invoice = data.invoices.find((item) => item.id === modal.invoiceId)
      if (!invoice) return null
      return <RibaCreateModal
        invoice={invoice}
        banks={data.bankAccounts}
        ribaBatches={data.ribaBatches}
        residual={invoiceResidual(invoice)}
        onClose={() => setModal(null)}
        onSave={(input) => {
          onChange(createRibaBatch(data, input))
          setNotice(`Distinta ${input.number} registrata.`)
          setModal(null)
        }}
      />
    })()}

    {modal?.type === 'riba-advance' && (() => {
      const batch = data.ribaBatches.find((item) => item.id === modal.batchId)
      if (!batch) return null
      return <RibaAdvanceModal
        batch={batch}
        onClose={() => setModal(null)}
        onSave={(input) => {
          run(() => registerRibaAdvance(data, batch.id, input.amount, input.date, input.fees, input.interest), 'Anticipo registrato. Il credito cliente resta aperto.')
          setModal(null)
        }}
      />
    })()}

    {modal?.type === 'communication' && (() => {
      const customer = customerById(modal.draft.customerId)
      if (!customer) return null
      const vehicle = modal.draft.vehicleId ? data.vehicles.find((item) => item.id === modal.draft.vehicleId) : undefined
      return <CommunicationModal
        draft={modal.draft}
        customer={customer}
        vehicle={vehicle}
        onClose={() => setModal(null)}
        onSave={({ channel, target, message }) => {
          if (channel === 'copy') {
            navigator.clipboard?.writeText(message).catch(() => undefined)
            setNotice('Testo comunicazione copiato negli appunti.')
          } else if (channel === 'email') {
            const subject = `${modal.draft.documentType === 'preventivo' ? 'PREVENTIVO' : 'FATTURA'} ${modal.draft.number}`
            const link = `mailto:${encodeURIComponent(target)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(message)}`
            window.open(link, '_blank', 'noopener,noreferrer')
            setNotice('Bozza email aperta.')
          } else {
            const link = `https://wa.me/${encodeURIComponent(target.replace(/\s+/g, ''))}?text=${encodeURIComponent(message)}`
            window.open(link, '_blank', 'noopener,noreferrer')
            setNotice('Bozza WhatsApp aperta.')
          }

          onChange(registerCommunication(data, {
            channel,
            documentType: modal.draft.documentType,
            documentId: modal.draft.documentId,
            customerId: modal.draft.customerId,
            vehicleId: modal.draft.vehicleId,
            message,
            target,
          }))

          setModal(null)
        }}
      />
    })()}
  </>
}

function LiquidityTrendChart({ points }: { points: LiquidityPoint[] }) {
  if (!points.length) return <div className="empty"><div>◇</div><p>Nessuna proiezione disponibile.</p></div>

  const width = 980
  const height = 280
  const padding = 24
  const min = Math.min(0, ...points.map((point) => point.balance))
  const max = Math.max(0, ...points.map((point) => point.balance))
  const span = Math.max(1, max - min)
  const stepX = points.length > 1 ? (width - padding * 2) / (points.length - 1) : 0
  const toX = (index: number) => padding + stepX * index
  const toY = (value: number) => padding + ((max - value) / span) * (height - padding * 2)
  const zeroY = toY(0)
  const linePath = points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${toX(index)} ${toY(point.balance)}`).join(' ')
  const minPoint = points.reduce((acc, point) => point.balance < acc.balance ? point : acc, points[0])

  return <div className="liquidity-trend">
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Andamento liquidità prevista">
      <rect x={0} y={0} width={width} height={height} rx={12} fill="#121214" />
      {points.map((point, index) => {
        if (index === 0) return null
        const previous = points[index - 1]
        if (previous.balance >= 0 && point.balance >= 0) return null
        const x = toX(index - 1)
        return <rect key={`neg-${point.date}`} x={x} y={zeroY} width={Math.max(2, stepX)} height={Math.max(1, height - padding - zeroY)} fill="rgba(232,118,118,0.16)" />
      })}
      <line x1={padding} y1={zeroY} x2={width - padding} y2={zeroY} className="liquidity-zero-line" />
      <path d={linePath} className="liquidity-line" />
      {points.map((point, index) => <circle key={point.date} cx={toX(index)} cy={toY(point.balance)} r={point.balance < 0 ? 3.2 : 2.6} className={point.balance < 0 ? 'liquidity-dot negative' : 'liquidity-dot'} />)}
      <circle cx={toX(points.findIndex((point) => point.date === minPoint.date))} cy={toY(minPoint.balance)} r={4.4} className="liquidity-dot min" />
      <text x={padding + 4} y={padding + 10} className="liquidity-caption">Linea oro: saldo previsto · Linea rossa: soglia zero</text>
    </svg>
    <div className="liquidity-axis">
      <span>{points[0].date}</span>
      <strong>Min {money(minPoint.balance)} · {minPoint.date}</strong>
      <span>{points[points.length - 1].date}</span>
    </div>
  </div>
}

function CompanyProfileModal({ profile, onClose, onSave }: {
  profile: ErpData['companyProfile']
  onClose: () => void
  onSave: (value: NonNullable<ErpData['companyProfile']>) => void
}) {
  const [form, setForm] = useState({
    name: profile?.name ?? 'ELIAS BODY SHOP',
    vatId: profile?.vatId ?? '',
    taxCode: profile?.taxCode ?? '',
    address: profile?.address ?? '',
    phone: profile?.phone ?? '',
    email: profile?.email ?? '',
    logoText: profile?.logoText ?? 'ELIAS',
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!form.name.trim()) return
    onSave({
      name: form.name.trim(),
      vatId: form.vatId.trim(),
      taxCode: form.taxCode.trim(),
      address: form.address.trim(),
      phone: form.phone.trim(),
      email: form.email.trim(),
      logoText: form.logoText.trim() || 'ELIAS',
    })
  }

  return <Modal title="Profilo azienda" onClose={onClose}>
    <form className="form-grid" onSubmit={submit}>
      <label>Ragione sociale<input value={form.name} onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))} required /></label>
      <label>Partita IVA<input value={form.vatId} onChange={(event) => setForm((prev) => ({ ...prev, vatId: event.target.value }))} /></label>
      <label>Codice fiscale<input value={form.taxCode} onChange={(event) => setForm((prev) => ({ ...prev, taxCode: event.target.value }))} /></label>
      <label>Indirizzo<input value={form.address} onChange={(event) => setForm((prev) => ({ ...prev, address: event.target.value }))} /></label>
      <label>Telefono<input value={form.phone} onChange={(event) => setForm((prev) => ({ ...prev, phone: event.target.value }))} /></label>
      <label>Email<input type="email" value={form.email} onChange={(event) => setForm((prev) => ({ ...prev, email: event.target.value }))} /></label>
      <label>Logo testo<input value={form.logoText} onChange={(event) => setForm((prev) => ({ ...prev, logoText: event.target.value }))} /></label>
      <div className="form-actions"><button type="button" onClick={onClose}>Annulla</button><button className="primary" type="submit">Salva</button></div>
    </form>
  </Modal>
}

function OwnerWithdrawalModal({ amount, plannedDate, onClose, onSave }: {
  amount: number
  plannedDate: string
  onClose: () => void
  onSave: (value: { amount: number; plannedDate: string }) => void
}) {
  const [draftAmount, setDraftAmount] = useState(amount)
  const [draftPlannedDate, setDraftPlannedDate] = useState(plannedDate)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    onSave({ amount: Math.max(0, draftAmount), plannedDate: draftPlannedDate })
  }

  return <Modal title="Prelievo titolare" onClose={onClose}>
    <form className="form-grid" onSubmit={submit}>
      <label>Importo mensile<MoneyInput minValue={0} value={draftAmount} onValueChange={(value) => setDraftAmount(value ?? 0)} required /></label>
      <label>Data prevista<input type="date" value={draftPlannedDate} onChange={(event) => setDraftPlannedDate(event.target.value)} required /></label>
      <div className="form-actions"><button type="button" onClick={onClose}>Annulla</button><button className="primary" type="submit">Salva</button></div>
    </form>
  </Modal>
}

function PayableModal({ title, kind, initial, onClose, onSave }: {
  title: string
  kind: PayableKind
  initial: PayableEntry | null
  onClose: () => void
  onSave: (value: PayableInput) => void
}) {
  const todayDate = today()
  const [description, setDescription] = useState(initial?.description ?? (kind === 'f24' ? 'F24 IVA' : kind === 'supplier-invoice' ? 'Fattura fornitore' : 'Uscita pianificata'))
  const [supplierName, setSupplierName] = useState(initial?.supplierName ?? '')
  const [invoiceNumber, setInvoiceNumber] = useState(initial?.invoiceNumber ?? '')
  const [invoiceDate, setInvoiceDate] = useState(initial?.invoiceDate ?? todayDate)
  const initialVatRate = initial?.taxableAmount
    ? round(((initial?.vatAmount ?? 0) / Math.max(0.01, initial.taxableAmount)) * 100)
    : 22
  const initialVatPreset = vatPresetFromRate(initialVatRate)
  const [taxableAmount, setTaxableAmount] = useState(initial?.taxableAmount ?? 0)
  const [vatAmount, setVatAmount] = useState(initial?.vatAmount ?? 0)
  const [totalAmount, setTotalAmount] = useState(initial?.totalAmount ?? 0)
  const [vatRatePreset, setVatRatePreset] = useState<VatPreset>(kind === 'supplier-invoice' ? initialVatPreset : '22')
  const [vatRateCustomDraft, setVatRateCustomDraft] = useState(String(initialVatRate).replace('.', ','))
  const [vatAmountManual, setVatAmountManual] = useState(false)
  const [vatDeductibilityMode, setVatDeductibilityMode] = useState<VatDeductibilityMode>(initial?.vatDeductibilityMode ?? 'full')
  const [vatDeductibilityPercent, setVatDeductibilityPercent] = useState(initial?.vatDeductibilityPercent ?? 100)
  const [dueDate, setDueDate] = useState(initial?.dueDate ?? todayDate)
  const [referencePeriod, setReferencePeriod] = useState(initial?.referencePeriod ?? '')
  const [accountantNote, setAccountantNote] = useState(initial?.accountantNote ?? '')
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const [paymentMethod, setPaymentMethod] = useState<PayableInput['paymentMethod']>(initial?.paymentMethod ?? (kind === 'f24' ? 'F24' : 'Bonifico'))
  const [category, setCategory] = useState<PayableCategory>(initial?.category ?? (kind === 'f24' ? 'f24-imposte' : kind === 'supplier-invoice' ? 'fornitori' : 'altre-uscite'))
  const [planMode, setPlanMode] = useState<'single' | 'installments'>(initial && initial.installments.length > 1 ? 'installments' : 'single')
  const [installments, setInstallments] = useState<Array<{ installmentNo: number; amount: number; dueDate: string; note: string }>>(
    initial?.installments.length
      ? initial.installments.map((item) => ({ installmentNo: item.installmentNo, amount: item.amount, dueDate: item.dueDate, note: item.note || '' }))
      : [{ installmentNo: 1, amount: 0, dueDate: todayDate, note: '' }],
  )
  const [installmentsCount, setInstallmentsCount] = useState(initial && initial.installments.length > 1 ? initial.installments.length : 2)
  const vatRatePercent = vatRatePreset === 'custom'
    ? Math.max(0, parseMoneyDraft(vatRateCustomDraft) ?? 0)
    : Number(vatRatePreset)

  useEffect(() => {
    if (kind !== 'supplier-invoice') return
    if (vatAmountManual) return
    setVatAmount(calculateVatAmount(taxableAmount, vatRatePercent))
  }, [kind, taxableAmount, vatRatePercent, vatAmountManual])

  useEffect(() => {
    if (kind !== 'supplier-invoice') return
    setTotalAmount(calculateInvoiceTotalWithVat(taxableAmount, vatAmount))
  }, [kind, taxableAmount, vatAmount])

  useEffect(() => {
    if (planMode !== 'single') return
    setInstallments((prev) => [{ installmentNo: 1, amount: round(totalAmount), dueDate, note: prev[0]?.note ?? '' }])
  }, [planMode, totalAmount, dueDate])

  useEffect(() => {
    if (planMode !== 'installments') return
    setInstallments((prev) => {
      if (prev.length >= 2) return prev.map((item, index) => ({ ...item, installmentNo: index + 1 }))
      const firstDueDate = prev[0]?.dueDate || dueDate
      const firstNote = prev[0]?.note ?? ''
      const firstAmount = prev[0]?.amount ?? 0
      return [
        { installmentNo: 1, amount: firstAmount, dueDate: firstDueDate, note: firstNote },
        { installmentNo: 2, amount: 0, dueDate: addDaysKey(firstDueDate, 30), note: '' },
      ]
    })
  }, [planMode, dueDate])

  useEffect(() => {
    if (planMode !== 'installments') return
    setInstallmentsCount(installments.length)
  }, [installments.length, planMode])

  const installmentsTotal = round(installments.reduce((sum, item) => sum + (Number(item.amount) || 0), 0))
  const documentTotal = round(totalAmount)
  const difference = round(documentTotal - installmentsTotal)
  const residualToPay = round(Math.max(0, installmentsTotal))
  const canSubmit = totalAmount > 0 && installments.length > 0 && Math.abs(difference) <= 0.01

  const resizeInstallments = (nextCountRaw: number) => {
    const nextCount = Math.max(2, Math.floor(Number(nextCountRaw) || 0))
    setInstallmentsCount(nextCount)
    setInstallments((prev) => {
      const resized = Array.from({ length: nextCount }, (_, index) => {
        const existing = prev[index]
        return {
          installmentNo: index + 1,
          amount: existing?.amount ?? 0,
          dueDate: existing?.dueDate ?? addDaysKey(dueDate, index * 30),
          note: existing?.note ?? '',
        }
      })
      return resized
    })
  }

  const autoSplitInstallments = () => {
    const portions = splitAmountAcrossInstallments(documentTotal, installmentsCount)
    setInstallments((prev) => portions.map((amount, index) => ({
      installmentNo: index + 1,
      amount,
      dueDate: prev[index]?.dueDate ?? addDaysKey(dueDate, index * 30),
      note: prev[index]?.note ?? '',
    })))
  }

  const updateInstallment = (index: number, field: 'amount' | 'dueDate' | 'note' | 'installmentNo', value: string) => {
    setInstallments((prev) => prev.map((item, rowIndex) => {
      if (rowIndex !== index) return item
      if (field === 'amount') return { ...item, amount: Number(value) || 0 }
      if (field === 'installmentNo') return { ...item, installmentNo: Number(value) || 1 }
      if (field === 'note') return { ...item, note: value }
      return { ...item, dueDate: value }
    }))
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!canSubmit) return
    onSave({
      kind,
      category,
      description,
      supplierName,
      invoiceNumber,
      invoiceDate,
      taxableAmount: kind === 'supplier-invoice' ? taxableAmount : undefined,
      vatAmount: kind === 'supplier-invoice' ? vatAmount : undefined,
      vatDeductibilityMode: kind === 'supplier-invoice' ? vatDeductibilityMode : undefined,
      vatDeductibilityPercent: kind === 'supplier-invoice'
        ? (vatDeductibilityMode === 'partial' ? Math.max(0, Math.min(100, vatDeductibilityPercent)) : vatDeductibilityMode === 'none' ? 0 : 100)
        : undefined,
      totalAmount,
      paymentMethod,
      dueDate,
      referencePeriod,
      accountantNote,
      notes,
      installments: installments.map((item) => ({ installmentNo: item.installmentNo, amount: round(item.amount), dueDate: item.dueDate, note: item.note })),
    })
  }

  return <Modal title={title} onClose={onClose}>
    <form className="form-grid finance-form-grid" onSubmit={submit}>
      {initial?.costLines?.length ? <div className="full"><h4>Classificazione righe fattura</h4>{initial.costLines.map((line,index)=><p key={index}>{line.description} · {line.category} · {money(line.amount)} IVA esclusa</p>)}</div> : null}
      <label>Descrizione<input value={description} onChange={(event) => setDescription(event.target.value)} required /></label>
      {kind === 'supplier-invoice' && <label>Fornitore<input value={supplierName} onChange={(event) => setSupplierName(event.target.value)} required /></label>}
      {kind === 'supplier-invoice' && <label>Numero fattura<input value={invoiceNumber} onChange={(event) => setInvoiceNumber(event.target.value)} required /></label>}
      {kind === 'supplier-invoice' && <label>Data fattura<input type="date" value={invoiceDate} onChange={(event) => setInvoiceDate(event.target.value)} required /></label>}
      {kind === 'supplier-invoice' && <label>Imponibile<MoneyInput minValue={0} value={taxableAmount} onValueChange={(value) => { setTaxableAmount(value ?? 0); setVatAmountManual(false) }} required /></label>}
      {kind === 'supplier-invoice' && <label>Aliquota IVA
        <select value={vatRatePreset} onChange={(event) => { setVatRatePreset(event.target.value as VatPreset); setVatAmountManual(false) }}>
          <option value="22">22%</option>
          <option value="10">10%</option>
          <option value="5">5%</option>
          <option value="4">4%</option>
          <option value="0">0%</option>
          <option value="custom">Personalizzata</option>
        </select>
      </label>}
      {kind === 'supplier-invoice' && vatRatePreset === 'custom' && <label>Aliquota personalizzata (%)
        <input
          value={vatRateCustomDraft}
          onChange={(event) => {
            setVatRateCustomDraft(sanitizeMoneyDraft(event.target.value, 2))
            setVatAmountManual(false)
          }}
          onBlur={() => {
            const parsed = Math.max(0, parseMoneyDraft(vatRateCustomDraft) ?? 0)
            setVatRateCustomDraft(parsed.toFixed(2).replace('.', ','))
          }}
          inputMode="decimal"
        />
      </label>}
      {kind === 'supplier-invoice' && <label className="finance-checkbox"><input type="checkbox" checked={vatAmountManual} onChange={(event) => setVatAmountManual(event.target.checked)} />Modifica IVA euro manualmente</label>}
      {kind === 'supplier-invoice' && <label>IVA in euro<MoneyInput minValue={0} value={vatAmount} onValueChange={(value) => { setVatAmount(value ?? 0); setVatAmountManual(true) }} required /></label>}
      {kind === 'supplier-invoice' && <label>Detraibilità IVA
        <select value={vatDeductibilityMode} onChange={(event) => setVatDeductibilityMode(event.target.value as VatDeductibilityMode)}>
          <option value="full">100% detraibile</option>
          <option value="partial">Parzialmente detraibile</option>
          <option value="none">Non detraibile</option>
        </select>
      </label>}
      {kind === 'supplier-invoice' && vatDeductibilityMode === 'partial' && <label>Percentuale detraibile (%)
        <MoneyInput minValue={0} maxValue={100} value={vatDeductibilityPercent} onValueChange={(value) => setVatDeductibilityPercent(value ?? 0)} required />
      </label>}
      {kind !== 'supplier-invoice' && <label>Periodo di riferimento<input value={referencePeriod} onChange={(event) => setReferencePeriod(event.target.value)} placeholder="es. 2026-08" /></label>}
      {kind === 'f24' && <label>Riferimento commercialista<input value={accountantNote} onChange={(event) => setAccountantNote(event.target.value)} placeholder="Codice tributo / note" /></label>}
      <label>Categoria<select value={category} onChange={(event) => setCategory(event.target.value as PayableCategory)}><option value="fornitori">Fornitori</option><option value="f24-imposte">F24 / imposte</option><option value="prelievo-titolare">Prelievo titolare</option><option value="altre-uscite">Altre uscite</option></select></label>
      <label>Modalità pagamento<select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as PayableInput['paymentMethod'])}><option value="Bonifico">Bonifico</option><option value="R.I.B.A.">R.I.B.A.</option><option value="Contanti">Contanti</option><option value="POS">POS</option><option value="Personalizzato">Personalizzato</option><option value="F24">F24</option><option value="Addebito">Addebito</option><option value="Altro">Altro</option></select></label>
      {kind === 'supplier-invoice'
        ? <label>Totale fattura (IVA inclusa)<input value={money(totalAmount)} readOnly aria-label="Totale fattura IVA inclusa" /></label>
        : <label>Totale<MoneyInput minValue={0.01} value={totalAmount} onValueChange={(value) => setTotalAmount(value ?? 0)} required /></label>}
      <label>Scadenza principale<input type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} required /></label>
      <label className="full">Note<textarea rows={3} value={notes} onChange={(event) => setNotes(event.target.value)} /></label>

      <label>Piano pagamento<select value={planMode} onChange={(event) => setPlanMode(event.target.value as 'single' | 'installments')}><option value="single">Unica soluzione</option><option value="installments">Rateizzato</option></select></label>
      {planMode === 'installments' && <div className="row-actions finance-installments-toolbar">
        <label>Numero rate
          <input type="number" min="2" step="1" value={installmentsCount} onChange={(event) => resizeInstallments(Number(event.target.value) || 2)} />
        </label>
        <button type="button" onClick={autoSplitInstallments} disabled={documentTotal <= 0}>Dividi automaticamente</button>
        <button type="button" onClick={() => setInstallments((prev) => [...prev, { installmentNo: prev.length + 1, amount: 0, dueDate: addDaysKey(dueDate, prev.length * 30), note: '' }])}>Aggiungi rata</button>
      </div>}

      <div className="full finance-selection-list">
        {installments.map((row, index) => <div className="finance-line-grid" key={`${row.installmentNo}-${index}`}>
          <label>Rata n.<input type="number" min="1" value={row.installmentNo} onChange={(event) => updateInstallment(index, 'installmentNo', event.target.value)} /></label>
          <label>Importo<MoneyInput minValue={0.01} value={row.amount} onValueChange={(value) => updateInstallment(index, 'amount', String(value ?? 0))} required /></label>
          <label>Scadenza<input type="date" value={row.dueDate} onChange={(event) => updateInstallment(index, 'dueDate', event.target.value)} required /></label>
          <label>Nota rata<input value={row.note} onChange={(event) => updateInstallment(index, 'note', event.target.value)} /></label>
          <button type="button" className="danger" onClick={() => setInstallments((prev) => prev.length > 1 ? prev.filter((_, rowIndex) => rowIndex !== index) : prev)} disabled={installments.length === 1}>Rimuovi</button>
        </div>)}
      </div>

      <div className="full finance-plan-summary">
        <small>Totale documento: <strong>{money(documentTotal)}</strong></small>
        <small>Totale rate: <strong>{money(installmentsTotal)}</strong></small>
        <small>Differenza: <strong className={Math.abs(difference) <= 0.01 ? 'goal-ok' : 'goal-critical'}>{money(difference)}</strong></small>
        <small>Residuo da pagare: <strong>{money(residualToPay)}</strong></small>
      </div>
      {!canSubmit && <small className="full goal-critical">La somma delle rate deve coincidere con il totale documento prima del salvataggio.</small>}
      <div className="form-actions"><button type="button" onClick={onClose}>Annulla</button><button className="primary" type="submit" disabled={!canSubmit}>Salva</button></div>
    </form>
  </Modal>
}

function QuoteCreateModal({ vehicle, customer, defaultVatRate, onClose, onSave }: {
  vehicle: Vehicle
  customer: Customer
  defaultVatRate: number
  onClose: () => void
  onSave: (value: {
    customerId: string
    vehicleId: string
    issueDate: string
    validityDays: number
    number?: string
    status?: QuoteStatus
    notes?: string
    lines: { description: string; quantity: number; unitPrice: number; vatRate: number; discountRate?: number }[]
  }) => void
}) {
  const [number, setNumber] = useState('')
  const [issueDate, setIssueDate] = useState(today())
  const [validityDays, setValidityDays] = useState(30)
  const [status, setStatus] = useState<QuoteStatus>('bozza')
  const [notes, setNotes] = useState(`Preventivo relativo alla vettura ${vehicle.plate}`)
  const [lines, setLines] = useState([{ description: `Lavorazione ${vehicle.plate}`, quantity: 1, unitPrice: vehicle.expectedRevenue || 0, vatRate: defaultVatRate, discountRate: 0 }])

  const calculatedLines = useMemo(() => calculateDocumentLines(lines), [lines])
  const totals = useMemo(() => calculateDocumentTotals(calculatedLines), [calculatedLines])

  const updateLine = (index: number, field: keyof (typeof lines)[number], value: string) => {
    setLines((prev) => prev.map((line, rowIndex) => rowIndex === index
      ? {
          ...line,
          [field]: field === 'description' ? value : Number(value),
        }
      : line))
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    onSave({
      customerId: customer.id,
      vehicleId: vehicle.id,
      issueDate,
      validityDays,
      number: number.trim() || undefined,
      status,
      notes,
      lines,
    })
  }

  return <Modal title={`Nuovo preventivo · ${vehicle.plate}`} onClose={onClose}>
    <form className="form-grid finance-form-grid" onSubmit={submit}>
      <div className="form-section-title">Cliente {customer.name}</div>
      <label>Numero (opzionale)<input value={number} onChange={(event) => setNumber(event.target.value)} placeholder="PREV-2026-00001" /></label>
      <label>Data emissione<input type="date" value={issueDate} onChange={(event) => setIssueDate(event.target.value)} required /></label>
      <label>Validità giorni<input type="number" min="0" value={validityDays} onChange={(event) => setValidityDays(Number(event.target.value) || 0)} required /></label>
      <label>Stato<select value={status} onChange={(event) => setStatus(event.target.value as QuoteStatus)}><option value="bozza">bozza</option><option value="inviato">inviato</option><option value="accettato">accettato</option><option value="rifiutato">rifiutato</option></select></label>
      <label className="full">Note<textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} /></label>

      <div className="form-section-title">Righe documento</div>
      {lines.map((line, index) => <div key={index} className="finance-line-grid">
        <label>Descrizione<input value={line.description} onChange={(event) => updateLine(index, 'description', event.target.value)} required /></label>
        <label>Q.tà<input type="number" min="0.01" step="0.01" value={line.quantity} onChange={(event) => updateLine(index, 'quantity', event.target.value)} required /></label>
        <label>Prezzo<MoneyInput minValue={0} value={line.unitPrice} onValueChange={(value) => updateLine(index, 'unitPrice', String(value ?? 0))} required /></label>
        <label>IVA %<input type="number" min="0" step="0.01" value={line.vatRate} onChange={(event) => updateLine(index, 'vatRate', event.target.value)} required /></label>
        <label>Sconto %<input type="number" min="0" step="0.01" value={line.discountRate} onChange={(event) => updateLine(index, 'discountRate', event.target.value)} /></label>
        <button type="button" className="danger" onClick={() => setLines((prev) => prev.length > 1 ? prev.filter((_, rowIndex) => rowIndex !== index) : prev)} disabled={lines.length === 1}>Rimuovi</button>
      </div>)}
      <div className="row-actions"><button type="button" onClick={() => setLines((prev) => [...prev, { description: '', quantity: 1, unitPrice: 0, vatRate: defaultVatRate, discountRate: 0 }])}>Aggiungi riga</button></div>

      <div className="stat-grid finance-mini-totals"><div className="stat-card"><span>Imponibile</span><strong>{money(totals.taxableAmount)}</strong></div><div className="stat-card"><span>IVA</span><strong>{money(totals.vatAmount)}</strong></div><div className="stat-card"><span>Totale</span><strong>{money(totals.total)}</strong></div></div>
      <div className="form-actions"><button type="button" onClick={onClose}>Annulla</button><button className="primary" type="submit">Crea preventivo</button></div>
    </form>
  </Modal>
}

function QuoteConvertModal({ quoteId, quoteNumber, onClose, onSave }: {
  quoteId: string
  quoteNumber: string
  onClose: () => void
  onSave: (value: { quoteId: string; issueDate: string; dueDate?: string; paymentMethod?: PaymentMethod }) => void
}) {
  const [issueDate, setIssueDate] = useState(today())
  const [dueDate, setDueDate] = useState('')
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Bonifico')

  const submit = (event: FormEvent) => {
    event.preventDefault()
    onSave({ quoteId, issueDate, dueDate: dueDate || undefined, paymentMethod })
  }

  return <Modal title={`Converti in fattura · ${quoteNumber}`} onClose={onClose}>
    <form className="form-grid" onSubmit={submit}>
      <label>Data fattura<input type="date" value={issueDate} onChange={(event) => setIssueDate(event.target.value)} required /></label>
      <label>Scadenza (opzionale)<input type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} /></label>
      <label>Metodo pagamento<select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as PaymentMethod)}>{paymentMethods.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
      <div className="form-actions"><button type="button" onClick={onClose}>Annulla</button><button className="primary" type="submit">Converti</button></div>
    </form>
  </Modal>
}

function CustomerTermsModal({ customer, defaultPaymentDays, onClose, onSave }: {
  customer: Customer
  defaultPaymentDays: number
  onClose: () => void
  onSave: (value: { usualPaymentMethod: PaymentMethod; paymentDays: number; endOfMonth: boolean }) => void
}) {
  const [method, setMethod] = useState<PaymentMethod>(customer.usualPaymentMethod ?? 'Bonifico')
  const [days, setDays] = useState(customer.paymentDays ?? defaultPaymentDays)
  const [endOfMonth, setEndOfMonth] = useState(Boolean(customer.endOfMonth))

  const submit = (event: FormEvent) => {
    event.preventDefault()
    onSave({ usualPaymentMethod: method, paymentDays: Math.max(0, days), endOfMonth })
  }

  return <Modal title={`Condizioni pagamento · ${customer.name}`} onClose={onClose}>
    <form className="form-grid" onSubmit={submit}>
      <label>Metodo pagamento<select value={method} onChange={(event) => setMethod(event.target.value as PaymentMethod)}>{paymentMethods.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
      <label>Giorni pagamento<input type="number" min="0" value={days} onChange={(event) => setDays(Number(event.target.value) || 0)} /></label>
      <label className="finance-checkbox"><input type="checkbox" checked={endOfMonth} onChange={(event) => setEndOfMonth(event.target.checked)} />Calcolo scadenza a fine mese</label>
      <div className="form-actions"><button type="button" onClick={onClose}>Annulla</button><button className="primary" type="submit">Salva</button></div>
    </form>
  </Modal>
}

export function InvoiceCreateModal({ customer, vehicles, initiallySelectedVehicleIds, amounts, defaultVatRate, invoices = [], passwordConnection, onClose, onSave }: {
  customer: Customer
  vehicles: Vehicle[]
  initiallySelectedVehicleIds?: string[]
  amounts: ReadonlyMap<string, number | null>
  defaultVatRate: number
  invoices?: ErpData['invoices']
  passwordConnection?: NoticesConnection
  onClose: () => void
  onSave: (value: CreateInvoiceInput) => void
}) {
  const [number, setNumber] = useState('')
  const [issueDate, setIssueDate] = useState(today())
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(customer.usualPaymentMethod ?? 'Bonifico')
  const [vatRate, setVatRate] = useState(defaultVatRate)
  const [selectedVehicleIds, setSelectedVehicleIds] = useState<string[]>(() => initiallySelectedVehicleIds ?? vehicles.map(vehicle => vehicle.id))

  const toggleVehicle = (vehicleId: string) => {
    setSelectedVehicleIds((prev) => prev.includes(vehicleId) ? prev.filter((id) => id !== vehicleId) : [...prev, vehicleId])
  }

  const [priceEditing, setPriceEditing] = useState(false)
  const [priceDrafts, setPriceDrafts] = useState<Record<string, number | null>>({})
  const priceFor = (id: string) => Object.hasOwn(priceDrafts, id) ? priceDrafts[id] : amounts.get(id)
  const [saveError, setSaveError] = useState('')
  const [password, setPassword] = useState('')
  const [verifying, setVerifying] = useState(false)
  const pendingVerification = useRef<AbortController | null>(null)
  const saveCurrent = useRef(onSave)
  useLayoutEffect(() => { saveCurrent.current = onSave }, [onSave])
  useLayoutEffect(() => () => pendingVerification.current?.abort(), [])
  const hasUnverifiedAmounts = selectedVehicleIds.some(id => (priceFor(id) ?? 0) <= 0)
  const matching = number.trim() ? invoices.filter(invoice => invoice.number.trim().toLowerCase() === number.trim().toLowerCase()) : []
  const existing = matching.length === 1 && matching[0].customerId === customer.id ? matching[0] : undefined
  const conflict = matching.length > 0 && !existing
  const invoiceDate = existing?.issueDate ?? issueDate
  const invoicePayment = existing?.paymentMethod ?? paymentMethod
  const invoiceVat = existing?.lines[0]?.vatRate ?? vatRate
  const taxableOverrides = Object.fromEntries(selectedVehicleIds.flatMap(id =>
    Object.hasOwn(priceDrafts, id) && priceDrafts[id] !== null && priceDrafts[id] !== amounts.get(id)
      ? [[id, priceDrafts[id]]] : [],
  )) as Record<string, number>
  const needsPassword = !!existing || Object.keys(taxableOverrides).length > 0
  const selectedAmounts = selectedVehicleIds.map(id => priceFor(id) ?? 0)
  const addedTaxable = round(selectedAmounts.reduce((sum, amount) => sum + amount, 0))
  const addedVat = round(selectedAmounts.reduce((sum, amount) => sum + calculateVatAmount(amount, invoiceVat), 0))
  const addedTotal = round(addedTaxable + addedVat)
  const validVat = Number.isFinite(invoiceVat) && invoiceVat >= 0 && invoiceVat <= 100

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (pendingVerification.current || !number.trim() || !selectedVehicleIds.length || hasUnverifiedAmounts || conflict || !validVat) return
    setSaveError('')
    if (needsPassword && (!passwordConnection || !password)) return
    if (existing && !window.confirm(`Confermi che il documento fiscale corrisponde al riepilogo? Fattura ${existing.number}: totale precedente ${money(existing.total)}, aggiunta ${money(addedTotal)}, nuovo totale ${money(round(existing.total + addedTotal))}. Non viene emesso né rettificato alcun documento fiscale automaticamente.`)) return
    const controller = needsPassword ? new AbortController() : undefined
    try {
      if (controller && passwordConnection) {
        pendingVerification.current = controller
        setVerifying(true)
        const result = await productionRpc<{ ok: boolean; message?: string }>('production_private_password', {
          p_company_id: passwordConnection.companyId, p_action: 'unlock', p_password: password,
        }, passwordConnection.session, passwordConnection.config, undefined, controller.signal)
        if (controller.signal.aborted) return
        if (!result?.ok) throw new Error(result?.message || 'Password dei blocchi non corretta.')
      }
      saveCurrent.current({ customerId: customer.id, vehicleIds: selectedVehicleIds, number: number.trim(),
        issueDate: invoiceDate, paymentMethod: invoicePayment, vatRate: invoiceVat, taxableOverrides })
    } catch (problem) {
      if (!controller?.signal.aborted) setSaveError(problem instanceof Error ? problem.message : 'Registrazione fattura non riuscita.')
    } finally {
      if (controller && !controller.signal.aborted) {
        pendingVerification.current = null
        setPassword('')
        setVerifying(false)
      }
    }
  }

  return <Modal title={`Nuova fattura · ${customer.name}`} onClose={onClose}>
    <form className="form-grid finance-form-grid" onSubmit={submit}>
      <p>Per aggiungere vetture a una fattura aperta dello stesso cliente, inserisci il suo numero. Il gestionale riprende data, metodo di pagamento e IVA dal documento.</p><label>Numero fattura<input value={number} disabled={verifying} onChange={event => { setNumber(event.target.value); setPassword(''); setSaveError('') }} required /></label>
      <label>Data fattura<input type="date" value={invoiceDate} readOnly={!!existing} onChange={(event) => setIssueDate(event.target.value)} required /></label>
      <label>Metodo pagamento<select value={invoicePayment} disabled={!!existing} onChange={(event) => setPaymentMethod(event.target.value as PaymentMethod)}>{paymentMethods.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
      <label>Aliquota IVA %<input type="number" min="0" step="0.01" value={invoiceVat} readOnly={!!existing} onChange={(event) => setVatRate(Number(event.target.value) || 0)} /></label>

      <div className="form-section-title">Vetture da fatturare</div>
      {passwordConnection && <button type="button" disabled={verifying} aria-pressed={priceEditing}
        onClick={() => {
          if (priceEditing) setPriceDrafts({})
          setPriceEditing(!priceEditing)
        }}>{priceEditing ? 'Ripristina imponibili proposti' : 'Modifica imponibili con password'}</button>}
      <div className="finance-selection-list">
        {vehicles.map((vehicle) => {
          const amount = priceFor(vehicle.id)
          return <div key={vehicle.id}><label className="finance-checkbox"><input type="checkbox" disabled={verifying} checked={selectedVehicleIds.includes(vehicle.id)} onChange={() => toggleVehicle(vehicle.id)} />{vehicle.plate} · {vehicle.make} {vehicle.model} · {amount == null ? 'Imponibile o commessa da verificare' : money(amount)}</label>
            {priceEditing && selectedVehicleIds.includes(vehicle.id) &&
              <label>Imponibile {vehicle.plate} (IVA esclusa)<MoneyInput value={amount ?? null} disabled={verifying}
                minValue={0.01} onValueChange={value => setPriceDrafts(current => ({ ...current, [vehicle.id]: value }))} /></label>}
          </div>
        })}
      </div>

      {conflict && <p role="alert">Il numero appartiene a un altro cliente oppure identifica più fatture. Verifica il documento.</p>}
      {!hasUnverifiedAmounts && validVat && <div>
        <p>Vetture selezionate: imponibile {money(addedTaxable)} · IVA {money(addedVat)} · totale {money(addedTotal)}</p>
        {existing && !conflict && <p>Fattura esistente: {money(existing.total)} · nuovo totale previsto: {money(round(existing.total + addedTotal))}. Verifica la corrispondenza con il documento fiscale prima di aggiungere le vetture.</p>}
      </div>}
      {needsPassword && <label>Password dei blocchi<input type="password" autoComplete="current-password"
        required value={password} disabled={verifying || !passwordConnection} onChange={event => setPassword(event.target.value)} /></label>}
      {needsPassword && !passwordConnection && <p role="status">Per aggiungere vetture serve l’accesso del titolare e il collegamento al cloud.</p>}
      {saveError && <p role="alert">{saveError}</p>}
      <div className="form-actions"><button type="button" onClick={onClose}>Annulla</button><button className="primary" type="submit" disabled={verifying || !selectedVehicleIds.length || hasUnverifiedAmounts || conflict || !validVat || (needsPassword && (!password || !passwordConnection))}>{verifying ? 'Verifica password…' : existing ? 'Aggiungi alla fattura' : 'Crea fattura'}</button></div>
    </form>
  </Modal>
}

function RibaCreateModal({ invoice, banks, ribaBatches, residual, onClose, onSave }: {
  invoice: ErpData['invoices'][number]
  banks: ErpData['bankAccounts']
  ribaBatches: RibaBatch[]
  residual: number
  onClose: () => void
  onSave: (value: { number: string; bankAccountId: string; presentationDate: string; dueDate: string; collectionDate?: string; allocations: { invoiceId: string; amount: number }[] }) => void
}) {
  const [number, setNumber] = useState('')
  const [bankAccountId, setBankAccountId] = useState(banks[0]?.id ?? '')
  const [presentationDate, setPresentationDate] = useState(today())
  const [dueDate, setDueDate] = useState(invoice.dueDate)
  const [amount, setAmount] = useState(residual)
  const [error, setError] = useState('')
  const matching = matchingRibaBatches({ ribaBatches }, bankAccountId, number)
  const existing = matching.length === 1 && canAppendRibaBatch(matching[0]) ? matching[0] : undefined
  const blocked = matching.length > 0 && !existing

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!number.trim() || !bankAccountId || blocked) return
    setError('')
    try {
      onSave({
        number: number.trim(), bankAccountId,
        presentationDate: existing?.presentationDate ?? presentationDate,
        dueDate: existing?.dueDate ?? dueDate,
        collectionDate: existing?.collectionDate,
        allocations: [{ invoiceId: invoice.id, amount }],
      })
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Registrazione RiBa non riuscita.')
    }
  }

  return <Modal title={`Distinta R.I.B.A. · ${invoice.number}`} onClose={onClose}>
    <form className="form-grid" onSubmit={submit}>
      <label>Numero distinta<input value={number} onChange={(event) => setNumber(event.target.value)} required /></label>
      <label>Banca<select value={bankAccountId} onChange={(event) => setBankAccountId(event.target.value)} required>{banks.map((bank) => <option key={bank.id} value={bank.id}>{bank.name}</option>)}</select></label>
      <label>Data presentazione<input type="date" value={existing?.presentationDate ?? presentationDate} readOnly={!!existing} onChange={(event) => setPresentationDate(event.target.value)} required /></label>
      <label>Data scadenza<input type="date" value={existing?.dueDate ?? dueDate} readOnly={!!existing} onChange={(event) => setDueDate(event.target.value)} required /></label>
      <label>Importo da presentare<MoneyInput minValue={0.01} maxValue={residual} value={amount} onValueChange={(value) => setAmount(value ?? 0)} required /></label>
      {blocked && <p role="alert">La distinta è chiusa o ha un numero ambiguo su questo conto.</p>}
      {existing?.status === 'Anticipata' && <p>Il nuovo importo va a maturazione. L’anticipo già registrato resta quello attuale.</p>}
      {error && <p role="alert">{error}</p>}
      <small>Residuo disponibile: {money(residual)}</small>
      <div className="form-actions"><button type="button" onClick={onClose}>Annulla</button><button className="primary" type="submit" disabled={blocked}>{existing ? 'Aggiungi alla distinta' : 'Crea distinta'}</button></div>
    </form>
  </Modal>
}

function RibaAdvanceModal({ batch, onClose, onSave }: {
  batch: RibaBatch
  onClose: () => void
  onSave: (value: { amount: number; date: string; fees: number; interest: number }) => void
}) {
  const [date, setDate] = useState(today())
  const [amount, setAmount] = useState(batch.total)
  const [fees, setFees] = useState(0)
  const [interest, setInterest] = useState(0)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    onSave({ amount, date, fees, interest })
  }

  return <Modal title={`Registra anticipo · ${batch.number}`} onClose={onClose}>
    <form className="form-grid" onSubmit={submit}>
      <label>Data anticipo<input type="date" value={date} onChange={(event) => setDate(event.target.value)} required /></label>
      <label>Importo anticipato<MoneyInput minValue={0.01} maxValue={batch.total} value={amount} onValueChange={(value) => setAmount(value ?? 0)} required /></label>
      <label>Commissioni<MoneyInput minValue={0} value={fees} onValueChange={(value) => setFees(value ?? 0)} /></label>
      <label>Interessi<MoneyInput minValue={0} value={interest} onValueChange={(value) => setInterest(value ?? 0)} /></label>
      <div className="form-actions"><button type="button" onClick={onClose}>Annulla</button><button className="primary" type="submit">Registra</button></div>
    </form>
  </Modal>
}

function CommunicationModal({ draft, customer, vehicle, onClose, onSave }: {
  draft: CommunicationDraft
  customer: Customer
  vehicle?: Vehicle
  onClose: () => void
  onSave: (value: { channel: 'email' | 'whatsapp' | 'copy'; target: string; message: string }) => void
}) {
  const [channel, setChannel] = useState<'email' | 'whatsapp' | 'copy'>(customer.email ? 'email' : customer.phone ? 'whatsapp' : 'copy')
  const [target, setTarget] = useState(customer.email || customer.phone || 'appunti')
  const defaultMessage = useMemo(() => createDocumentMessage({
    channel,
    documentType: draft.documentType,
    customerName: customer.name,
    plate: vehicle?.plate ?? '-',
    number: draft.number,
    total: draft.total,
    dueDate: draft.dueDate,
  }).text, [channel, customer.name, vehicle?.plate, draft.documentType, draft.number, draft.total, draft.dueDate])
  const [message, setMessage] = useState(defaultMessage)

  useEffect(() => {
    setMessage(defaultMessage)
    if (channel === 'email') setTarget(customer.email || '')
    if (channel === 'whatsapp') setTarget(customer.phone || '')
    if (channel === 'copy') setTarget('appunti')
  }, [channel, customer.email, customer.phone, defaultMessage])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    onSave({ channel, target: target.trim() || 'appunti', message })
  }

  return <Modal title={`${draft.documentType === 'preventivo' ? 'Comunicazione preventivo' : 'Comunicazione fattura'} · ${draft.number}`} onClose={onClose}>
    <form className="form-grid finance-form-grid" onSubmit={submit}>
      <label>Canale<select value={channel} onChange={(event) => setChannel(event.target.value as 'email' | 'whatsapp' | 'copy')}><option value="email">Email</option><option value="whatsapp">WhatsApp</option><option value="copy">Copia testo</option></select></label>
      <label>Destinazione<input value={target} onChange={(event) => setTarget(event.target.value)} disabled={channel === 'copy'} /></label>
      <label className="full">Messaggio<textarea rows={8} value={message} onChange={(event) => setMessage(event.target.value)} /></label>
      <div className="form-actions"><button type="button" onClick={onClose}>Annulla</button><button className="primary" type="submit">Registra e apri</button></div>
    </form>
  </Modal>
}
