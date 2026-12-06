import { describe, expect, it } from 'vitest'

import { fragments, moveFragments, NO_MOVE, shiftToDistance, type Vec } from './rxngeom'

// Cl- ··· CH3Br: chloride 3.2 Å from carbon, two pieces
const sym = ['Cl', 'C', 'H', 'H', 'H', 'Br']
const pos: Vec[] = [[-3.2, 0, 0], [0, 0, 0], [0.36, 1.03, 0], [0.36, -0.5, 0.9], [0.36, -0.5, -0.9], [1.95, 0, 0]]

describe('fragments', () => {
  it('splits a reaction complex into its molecules', () => {
    expect(fragments(sym, pos)).toEqual([[0], [1, 2, 3, 4, 5]])
  })
  it('brings two pieces to a distance by moving the second one along the bond', () => {
    const frags = fragments(sym, pos)
    const s = shiftToDistance(pos, 0, 1, 2.5)
    const moved = moveFragments(pos, frags, [NO_MOVE, { ...NO_MOVE, dx: s[0], dy: s[1], dz: s[2] }])
    expect(Math.hypot(...moved[1].map((v, k) => v - moved[0][k]))).toBeCloseTo(2.5, 6)
    expect(moved[0]).toEqual(pos[0]) // the chloride stays
    expect(moved[5][0] - moved[1][0]).toBeCloseTo(1.95, 6) // C–Br unchanged
  })
})
