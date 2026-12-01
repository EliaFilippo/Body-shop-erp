import { expect, it } from 'vitest'
import type { EstimateLine } from '../types'
import { fastEstimateHours } from './fastEstimateHours'

it('separates lattoneria from the legacy lavaggio interni key and counts shared catalog time once', () => {
  const lines = [
    { minorDamageTimes: { sr: 45, is: 15, v: 50, lc: 20, la: 10 } },
    { manualPhaseTimes: [
      { phase: 'Lattoneria', minutes: 25 }, { phase: 'Riparazione grandine', minutes: 30 },
      { phase: 'Stuccatura', minutes: 20 }, { phase: 'Verniciatura', minutes: 35 },
      { phase: 'Meccanica / gommista', minutes: 5 }, { phase: 'Trasporto', minutes: 15 },
    ] },
  ] as EstimateLine[]
  expect(fastEstimateHours(lines, 25)).toEqual({
    sr: 45, la: 55, ve: 35, sc: 15, p: 20, luc: 20,
    lavInt: 10, lav: 25, me: 5, paintShared: 50, other: 15,
  })
})
