import { describe, expect, it } from 'vitest'

import { energeticSpan } from './Mechanism'

describe('energetic span', () => {
  it('takes the TS after the lowest intermediate', () => {
    // Cat+S 0, I1 -8, TS1 +12, I2 -4, TS2 +6, Cat+P -15
    const r = energeticSpan([0, -8, 12, -4, 6, -15], ['int', 'int', 'ts', 'int', 'ts', 'int'], true)!
    expect(r.span).toBeCloseTo(20)
    expect([r.tdi, r.tdts]).toEqual([1, 2])
    expect(r.dGr).toBeCloseTo(-15)
  })
  it('adds ΔGr when the TS comes before the intermediate', () => {
    // a deep intermediate after the highest TS: TS1 (+18) before I2 (-10), ΔGr = -5
    const r = energeticSpan([0, 18, -10, 5, -5], ['int', 'ts', 'int', 'ts', 'int'], true)!
    // pairs: I0→TS1 18, I0→TS3 5, I2→TS3 15, I2 then TS1 (before): 18+10-5 = 23
    expect(r.span).toBeCloseTo(23)
    expect([r.tdi, r.tdts]).toEqual([2, 1])
  })
  it('needs complete energies', () => {
    expect(energeticSpan([0, null, 3], ['int', 'ts', 'int'], true)).toBeNull()
  })
})
