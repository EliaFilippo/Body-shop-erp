export type VehicleBillingFilter = 'all' | 'unbilled' | 'riba'

export function VehicleBillingFilters({ filter, unbilledCount, ribaCount, onChange }: {
  filter: VehicleBillingFilter
  unbilledCount: number
  ribaCount: number
  onChange: (filter: VehicleBillingFilter) => void
}) {
  const availableStyle = { background: '#166534', borderColor: '#15803d', color: '#fff' }
  return <div className="row-actions vehicle-billing-filters">
    <button type="button" aria-pressed={filter === 'unbilled'} onClick={() => onChange(filter === 'unbilled' ? 'all' : 'unbilled')}
      disabled={filter !== 'unbilled' && unbilledCount === 0}
      style={unbilledCount ? availableStyle : undefined}>
      {unbilledCount ? <>Ci sono vetture da fatturare <b className="vehicle-billing-count">({unbilledCount})</b></> : 'Nessuna vettura da fatturare'}
    </button>
    <button type="button" aria-pressed={filter === 'riba'} onClick={() => onChange(filter === 'riba' ? 'all' : 'riba')}
      disabled={filter !== 'riba' && ribaCount === 0}
      style={ribaCount ? availableStyle : undefined}>
      {ribaCount ? <>Ci sono Ri.Ba. da caricare <b className="vehicle-billing-count">({ribaCount})</b></> : 'Nessuna Ri.Ba. da caricare'}
    </button>
    {filter !== 'all' && <button type="button" onClick={() => onChange('all')}>Mostra tutte</button>}
  </div>
}
