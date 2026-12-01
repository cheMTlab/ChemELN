import { describe, expect, it } from 'vitest'

import type { PriceEntry } from '../api/modules'
import { cheapestPlan } from './Prices'

const pack = (grams: number, price: number): PriceEntry => ({
  source: 'offer', id: String(grams), supplier: 'BLD Pharm', catalog_number: '', package_amount: grams, package_unit: 'g',
  grams, price, currency: 'EUR', per_g: price / grams, per_mol: null, per_g_pure: null, date: null, stale: false,
  purity: null, url: '', lead_time_days: null, note: '', best: false, times_best: null,
})

describe('cheapestPlan', () => {
  it('mixes pack sizes to cover the amount at the lowest cost', () => {
    // 150 g: 2 × 100 g (60) beats 1 × 500 g (90) and 100 + 25 + 25 (30 + 24 = 54)?
    const p = cheapestPlan([pack(25, 12), pack(100, 30), pack(500, 90)], 150)!
    expect(p.cost).toBe(54)
    expect(p.picks.map((x) => [x.e.grams, x.n])).toEqual([[100, 1], [25, 2]])
    expect(p.grams).toBe(150)
  })
  it('takes the big pack when it is cheaper than several small ones', () => {
    const p = cheapestPlan([pack(25, 12), pack(100, 30), pack(500, 90)], 380)!
    expect(p.cost).toBe(90)
  })
  it('returns null without usable sizes', () => {
    expect(cheapestPlan([], 10)).toBeNull()
  })
})
