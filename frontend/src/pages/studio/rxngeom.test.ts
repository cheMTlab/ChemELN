import { describe, expect, it } from 'vitest'

import { type Mol, placeForPairs } from './rxngeom'

const carbene: Mol = { sym: ['C', 'Cl', 'Cl'], pos: [[0, 0, 0], [1.3, 1.0, 0], [-1.3, 1.0, 0]], charge: 0, mult: 1, label: '' }
const ethene: Mol = { sym: ['C', 'C', 'H', 'H', 'H', 'H'], pos: [[0, 0, 0], [1.33, 0, 0], [-0.55, 0.93, 0], [-0.55, -0.93, 0], [1.88, 0.93, 0], [1.88, -0.93, 0]], charge: 0, mult: 1, label: '' }
const d = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

describe('placing partners for any reaction', () => {
  it('[2+1]: the carbene carbon in both bonds sits over the middle of the C=C', () => {
    const nA = carbene.sym.length
    const pos = placeForPairs(carbene, ethene, [[0, nA], [0, nA + 1]], 2.5)!
    expect(pos.flat().every(Number.isFinite)).toBe(true)
    const c1 = pos[0], c2 = pos[1]
    expect(d(carbene.pos[0], c1)).toBeCloseTo(d(carbene.pos[0], c2), 5) // symmetric approach
    const mid = [(c1[0] + c2[0]) / 2, (c1[1] + c2[1]) / 2, (c1[2] + c2[2]) / 2]
    expect(d(carbene.pos[0], mid)).toBeCloseTo(2.5, 5)
  })
  it('works the other way round (alkene is A) and ignores bonds inside a partner (SN2 C–X)', () => {
    const nA = ethene.sym.length
    const pos = placeForPairs(ethene, carbene, [[0, nA], [1, nA]], 2.5)!
    expect(pos.flat().every(Number.isFinite)).toBe(true)
    const mid = [0.665, 0, 0]
    expect(d(pos[0], mid)).toBeCloseTo(2.5, 5)
    expect(placeForPairs(ethene, carbene, [[0, 1]], 2.5)).toBeNull()
  })
})
