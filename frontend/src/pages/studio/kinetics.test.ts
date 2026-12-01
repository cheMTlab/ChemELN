import { describe, expect, it } from 'vitest'

import { coalescenceK, eyringK } from './RotationBarrier'

describe('barrier kinetics', () => {
  it('reproduces the DMF coalescence temperature (~120 °C at Δν ≈ 9 Hz)', () => {
    expect(coalescenceK(21, 9) - 273.15).toBeGreaterThan(110)
    expect(coalescenceK(21, 9) - 273.15).toBeLessThan(130)
  })
  it('gives the classic ~1000 s half-life near 23 kcal/mol at 25 °C', () => {
    const t = Math.log(2) / eyringK(22.3, 298.15)
    expect(t).toBeGreaterThan(100)
    expect(t).toBeLessThan(10_000)
  })
})
