import { describe, expect, it } from 'vitest'

import { parseXyzMol, placeComplex, placeConcerted } from './ReactionBuilder'

const MEBR = parseXyzMol('5\nCH3Br\nC 0 0 0\nBr 0 0 1.95\nH 1.03 0 -0.36\nH -0.515 0.892 -0.36\nH -0.515 -0.892 -0.36\n')
const CL = parseXyzMol('1\nCl\nCl 0 0 0\n')

describe('reaction complex placement', () => {
  it('puts the nucleophile behind the carbon, opposite the leaving group (SN2)', () => {
    const [cl] = placeComplex(MEBR, CL, 0, 0, 3.0, 0)
    expect(Math.hypot(...cl)).toBeCloseTo(3.0, 5) // 3 Å from C
    expect(cl[2]).toBeLessThan(-2.5) // on the side away from Br (+z)
  })
  it('stacks a dienophile face to face over a diene (concerted)', () => {
    // planar s-cis butadiene in the xy plane (termini C1 and C4), ethylene with its hydrogens
    const BD = parseXyzMol('4\nC4\nC -1.85 0.0 0\nC -0.70 0.80 0\nC 0.70 0.80 0\nC 1.85 0.0 0\n')
    const ET = parseXyzMol('6\nC2H4\nC 0 0 0\nC 1.33 0 0\nH -0.55 0.93 0\nH -0.55 -0.93 0\nH 1.88 0.93 0\nH 1.88 -0.93 0\n')
    const p = placeConcerted(BD, ET, 0, 0, 3, 1, 2.8)
    const d1 = Math.hypot(p[0][0] - BD.pos[0][0], p[0][1] - BD.pos[0][1], p[0][2] - BD.pos[0][2])
    const d2 = Math.hypot(p[1][0] - BD.pos[3][0], p[1][1] - BD.pos[3][1], p[1][2] - BD.pos[3][2])
    expect(Math.abs(d1 - d2)).toBeLessThan(0.05) // both new bonds equally long: synchronous
    expect(d1).toBeLessThan(3.3)
    expect(Math.abs(p[0][2] - p[1][2])).toBeLessThan(1e-6) // ethylene parallel to the diene plane
    expect(Math.abs(p[0][2])).toBeGreaterThan(2.5) // stacked above (or below) the plane
  })
})
