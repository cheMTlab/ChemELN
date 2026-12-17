import { describe, expect, it } from 'vitest'

import { formula, type Mol, pairChanges, pairKey, placeForPairs, RADII, splitPieces, toggleSwitch, type Vec, withSwitches } from './rxngeom'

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

describe('scan ends for bonds that break', () => {
  // vinylidene H2C=C: → HC≡CH: H2 moves from C1 to C0 (C0=C1 bonded)
  const sym = ['C', 'C', 'H', 'H']
  const pos: Vec[] = [[0, 0.65, 0], [0, -0.65, 0], [0, -1.2, 0.95], [0, -1.2, -0.95]]
  it('a 1,2-shift ends near the geminal distance, not 1.6 Å further', () => {
    const [form, brk] = pairChanges(sym, pos, [[2, 0], [1, 2]], RADII)
    expect(form.breaking).toBe(false)
    expect(brk.breaking).toBe(true)
    expect(brk.target).toBeGreaterThan(1.9)
    expect(brk.target).toBeLessThan(2.3)
  })
  it('a transfer between two partners keeps the full stretch', () => {
    // H3C–H···CH3 (HAT): the two carbons are not bonded
    const s2 = ['C', 'H', 'C']
    const p2: Vec[] = [[0, 0, 0], [1.09, 0, 0], [3.8, 0, 0]]
    const [brk] = pairChanges(s2, p2, [[0, 1], [1, 2]], RADII)
    expect(brk.target).toBeCloseTo(1.09 + 1.6, 1)
  })
})

describe('pieces to move one by one', () => {
  it('splits a partner that holds several molecules', () => {
    const water = { sym: ['O', 'H', 'H'], pos: [[0, 0, 0], [0.96, 0, 0], [-0.24, 0.93, 0]] as Vec[] }
    const pair = { sym: ['O', 'H', 'H', 'Cl'], pos: [[0, 0, 0], [0.96, 0, 0], [-0.24, 0.93, 0], [3.5, 0, 0]] as Vec[] }
    const pieces = splitPieces([{ name: 'A', mol: water }, { name: 'B', mol: pair }])
    expect(pieces.map((p) => p.label)).toEqual(['A', 'B: H2O', 'B: Cl'])
    expect(pieces[2].atoms).toEqual([6])
    const two = { sym: [...water.sym, ...water.sym], pos: [...water.pos, ...water.pos.map((p) => [p[0] + 4, p[1], p[2]] as Vec)] }
    expect(splitPieces([{ name: '', mol: two }]).map((p) => p.label)).toEqual(['H2O (1)', 'H2O (2)'])
    expect(formula(['H', 'C', 'Cl', 'C', 'H'])).toBe('C2H2Cl')
  })
})

describe('switching a picked bond between forming and breaking', () => {
  it('scans a switched bond the other way, whichever atom was tapped first', () => {
    // C–Cl bonded (1.8 Å, would break) and C···O apart (3 Å, would form)
    const sym = ['C', 'Cl', 'O']
    const pos: Vec[] = [[0, 0, 0], [1.8, 0, 0], [-3, 0, 0]]
    const pairs: [number, number][] = [[0, 1], [2, 0]]
    const auto = pairChanges(sym, pos, pairs, RADII)
    expect(auto.map((c) => c.breaking)).toEqual([true, false])
    const sw = toggleSwitch([], [1, 0])
    expect(sw).toEqual([pairKey([0, 1])])
    const ch = withSwitches(auto, sym, pairs, sw, RADII)
    expect(ch[0]).toMatchObject({ breaking: false, switched: true, target: +(1.05 * (RADII.C + RADII.Cl)).toFixed(2) })
    expect(ch[1]).toMatchObject({ breaking: false, switched: false })
    const both = withSwitches(auto, sym, pairs, toggleSwitch(sw, [2, 0]), RADII)
    expect(both[1]).toMatchObject({ breaking: true, target: 4.6 })
    expect(toggleSwitch(sw, [0, 1])).toEqual([])
  })
})
