import type { EstimateLine, FastHourGroup, FastHourOverrides } from '../types'
import { cyclePhaseForLine } from './workCycle'

export const FAST_HOUR_GROUPS = [
  ['sr', 'SR', 'Smontaggio e rimontaggio'],
  ['la', 'LA', 'Lattoneria, raddrizzatura e grandine'],
  ['ve', 'VE', 'Verniciatura'],
  ['sc', 'SC', 'Scartare e incartare'],
  ['p', 'P', 'Preparazione e carteggiatura'],
  ['luc', 'Luc.', 'Lucidatura'],
  ['lavInt', 'Lav int', 'Lavaggio interni'],
  ['lav', 'Lav', 'Lavaggio esterno'],
  ['me', 'ME', 'Meccanica'],
  ['other', 'Altre fasi', 'Altre lavorazioni'],
] as const satisfies readonly [FastHourGroup, string, string][]

const phaseGroups: Record<string, FastHourGroup> = {
  Smontaggio: 'sr', Rimontaggio: 'sr',
  Lattoneria: 'la', 'Riparazione grandine': 'la',
  Verniciatura: 've', Incartatura: 'sc', Scartatura: 'sc',
  Stuccatura: 'p', Lucidatura: 'luc',
  'Lavaggio interni': 'lavInt', 'Lavaggio esterno': 'lav',
  'Meccanica / gommista': 'me',
}

const listGroups = { sr: 'sr', is: 'sc', v: 'paintShared', lc: 'luc', la: 'lavInt' } as const
type AutomaticHourGroup = FastHourGroup | 'paintShared'

export function fastEstimateHours(lines: EstimateLine[], exteriorWashMinutes: number) {
  const minutes = Object.fromEntries(FAST_HOUR_GROUPS.map(([key]) => [key, 0])) as Record<AutomaticHourGroup, number>
  minutes.paintShared = 0
  const add = (group: AutomaticHourGroup, amount: number) => {
    if (Number.isFinite(amount) && amount > 0) minutes[group] += amount
  }
  for (const line of lines) {
    if (line.manualPhaseTimes) {
      for (const time of line.manualPhaseTimes) {
        if (time.phase) add(phaseGroups[time.phase] ?? 'other', time.minutes)
      }
    } else if (line.minorDamageTimes) {
      for (const key of Object.keys(listGroups) as Array<keyof typeof listGroups>) {
        add(listGroups[key], line.minorDamageTimes[key] ?? 0)
      }
    } else {
      add(phaseGroups[cyclePhaseForLine(line)] ?? 'other', line.estimatedMinutes ?? 0)
    }
  }
  add('lav', exteriorWashMinutes)
  return minutes
}

export function summarizeFastEstimateHours(automatic: ReturnType<typeof fastEstimateHours>, overrides: FastHourOverrides) {
  const hasPaintSplit = overrides.p !== undefined && overrides.ve !== undefined
  const pendingPaintMinutes = hasPaintSplit ? 0 : automatic.paintShared
  const total = FAST_HOUR_GROUPS.reduce((hours, [key]) => {
    const isPending = pendingPaintMinutes > 0 && (key === 'p' || key === 've')
    return hours + ((isPending ? undefined : overrides[key]) ?? automatic[key] / 60)
  }, pendingPaintMinutes / 60)
  return { pendingPaintMinutes, total }
}
