import type { View } from '../types'

export const nav: { id: View; label: string }[] = [
  { id: 'dashboard', label: 'Dashboard' }, { id: 'today-shop', label: 'Oggi in carrozzeria' }, { id: 'customers', label: 'Clienti' },
  { id: 'vehicles', label: 'Storico veicoli' }, { id: 'cones', label: 'Gestione coni' },
  { id: 'planner', label: 'Planner intelligente' },
  { id: 'work-hours', label: 'Orari di lavoro' },
  { id: 'price-list', label: 'Listino prezzi' }, { id: 'operator-program', label: 'Programma operatori' },
  { id: 'acceptance', label: 'Accettazione' },
  { id: 'pending-cases', label: 'Pratiche da confermare' },
  { id: 'confirmed-cases', label: 'Pratiche confermate' },
  { id: 'estimates-jobs', label: 'Preventivi / Commesse' },
  { id: 'finance', label: 'Finance' }, {id:'riba-management',label:'Gestione RiBa'},
]
export const settingsCards: Array<{ id: View; title: string; description: string }> = [
  { id: 'planner-settings', title: 'Planner e tempi', description: 'Lavorazioni, tempi standard, tempi tecnici e regole produttive' },
  { id: 'vehicle-statuses', title: 'Stati vettura', description: 'Catalogo stati, colori, icone, ordine, default e attivazione' },
  { id: 'work-hours', title: 'Orari di lavoro', description: 'Calendario aziendale, pause, chiusure e disponibilità' },
  { id: 'price-list', title: 'Listino prezzi', description: 'Prezzi per pannello, lavorazione, estensione e variante' },
  { id: 'internal-costs', title: 'Costi e tariffe interne', description: 'Spese mensili, capacità produttiva, tariffa oraria interna e marginalità' },
  { id: 'monthly-goals', title: 'Obiettivi', description: 'Obiettivi produttivi ed economici' },
  { id: 'users', title: 'Utenti e permessi', description: 'Profili titolare, ufficio e produzione con accessi separati' },
  { id: 'database-diagnostics', title: 'Diagnostica database', description: 'Analisi integrità snapshot corrente e risoluzione duplicati guidata' },
]

// Keep the sidebar and settings cards in sync without duplicating their labels.
export const settingsNav: { id: View; label: string }[] = settingsCards.map(({ id, title }) => ({ id, label: title }))

export function appViewTitle(view: View): string | undefined {
  if (view === 'settings') return 'Impostazioni'
  return settingsCards.find(card => card.id === view)?.title ?? nav.find(item => item.id === view)?.label
}
