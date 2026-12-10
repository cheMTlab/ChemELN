import { describe, expect, it } from 'vitest'

import { toSweeps } from './RotationBarrier'
import { degLabel, sweepRanges, unwrap, xyzDihedral } from './rotationView'

const KCAL = 627.509474

describe('rotation sweeps', () => {
  it('xtb ranges start at the drawn angle: forward, reverse, or both (two jobs)', () => {
    expect(sweepRanges('forward', -70)).toEqual([{ scan_start: -70, scan_end: 290 }])
    expect(sweepRanges('reverse', -70)).toEqual([{ scan_start: -70, scan_end: -430 }])
    expect(sweepRanges('both', 65.04)).toEqual([{ scan_start: 65, scan_end: 425 }, { scan_start: 65, scan_end: -295 }])
  })
  it('measures a dihedral from an XYZ block', () => {
    const xyz = '4\n\nC 1 0 0\nC 0 0 0\nC 0 0 1.5\nC 0 1 1.5\n'
    expect(xyzDihedral(xyz, [0, 1, 2, 3])).toBeCloseTo(90, 5)
    expect(xyzDihedral(xyz, [0, 1, 2, 9])).toBeNull()
  })
  it('unwraps and labels angles with real minus signs', () => {
    expect(unwrap([170, -170, -150])).toEqual([170, 190, 210])
    expect(degLabel(-90)).toBe('−90°')
    expect(degLabel(180)).toBe('±180°')
  })
  it('an xtb scan that ran backwards becomes a reverse sweep', () => {
    const r = {
      points: [], barrier_kcal: 1, ts_angle: 0,
      sweep: [{ angle: 10, energy_eh: -1 }, { angle: -20, energy_eh: -1 + 1 / KCAL }, { angle: -50, energy_eh: -1 }],
    } as unknown as Parameters<typeof toSweeps>[0]
    const s = toSweeps(r)
    expect(s.direction).toBe('reverse')
    expect(s.start).toBe(10)
    expect(s.forward).toEqual([])
    expect(s.reverse.map((p) => p.angle)).toEqual([10, -20, -50])
    expect(s.reverse[1].energy).toBeCloseTo(1, 6)
  })
})
