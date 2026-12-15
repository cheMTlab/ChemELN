import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { broadenEv, broadenIr, chargeRows, compareRows, defaultIso, excitationRows, nmWindow, type OutputResult, readCube, readsInBrowser, readXyz, relativeEnergies, stepRows } from './outview'

// the same trimmed files the backend tests read
const DATA = resolve(__dirname, '../../../../backend/apps/chemistry/tests/data/outputs')
const file = (n: string) => readFileSync(resolve(DATA, n), 'utf-8')

describe('cube files, read in the browser', () => {
  it('reads the atoms (bohr → Å), the grid and the signs', () => {
    const c = readCube('formaldehyde-homo.cube', file('formaldehyde-homo.cube'))
    expect(c.natoms).toBe(4)
    expect(c.points).toEqual([2, 2, 2])
    expect(c.spacing).toBeCloseTo(2 * 0.529177, 4)
    expect([c.min, c.max]).toEqual([-0.08, 0.07])
    expect(c.signed).toBe(true)
    const lines = c.xyz.trim().split('\n')
    expect(lines[0]).toBe('4')
    expect(lines[3].split(/\s+/)[0]).toBe('O')
    expect(+lines[3].split(/\s+/)[3]).toBeCloseTo(0.674, 4)
    expect(defaultIso(c)).toBe(0.02) // a quarter of the largest value, when that is under 0.05
  })

  it('refuses what is not a cube', () => {
    expect(() => readCube('x.cube', 'hello\nworld\n')).toThrow(/Not a cube/)
  })

  it('knows which files stay in the browser', () => {
    expect(['a.cube', 'b.CUB', 'c.xyz', 'd.trj'].every(readsInBrowser)).toBe(true)
    expect(['a.out', 'xtbopt.log', 'b.fchk', 'c.molden'].some(readsInBrowser)).toBe(false)
  })
})

describe('xyz trajectories', () => {
  it('reads every frame and the energies in the comment lines', () => {
    const r = readXyz('xtbopt.xyz', file('xtbopt.log'))
    expect(r.steps.map((s) => s.e)).toEqual([-7.70123, -7.71011, -7.712345678901])
    expect(r.symbols).toEqual(['C', 'O', 'H', 'H'])
    expect(r.params.find((p) => p.key === 'frames')?.value).toBe(3)
    const rows = stepRows(r.steps)
    expect(rows[3][2]).toBe(0)
    expect(rows[1][2]).toBeCloseTo((-7.70123 + 7.712345678901) * 627.509474, 3)
  })

  it('a single structure has no trajectory', () => {
    const r = readXyz('h2.xyz', '2\nH2\nH 0 0 0\nH 0 0 0.74\n')
    expect(r.steps).toEqual([])
    expect(r.xyz).toContain('H 0 0 0.74')
  })

  it('says where a file is cut short', () => {
    expect(() => readXyz('bad.xyz', '3\n\nH 0 0 0\n')).toThrow(/cut short/)
  })
})

describe('spectra', () => {
  it('a Gaussian band peaks at the excitation', () => {
    const pts = broadenEv([{ ev: 4, y: 1 }], 0.2, [200, 500], 301)
    const top = pts.reduce((a, b) => (b.y > a.y ? b : a))
    expect(top.x).toBeCloseTo(1239.84 / 4, 0)
    expect(top.y).toBeCloseTo(1, 2)
  })

  it('a Lorentzian is half height at half width', () => {
    const [p] = broadenIr([{ x: 1000, y: 2 }], 20, [1010, 1010], 1)
    expect(p.y).toBeCloseTo(1, 6)
  })

  it('the wavelength window covers every excitation', () => {
    expect(nmWindow([{ nm: 154.8 }, { nm: 313.7 }])).toEqual([100, 400])
    expect(nmWindow([])).toEqual([200, 800])
  })
})

const result = (name: string, params: OutputResult['params'], extra: Partial<OutputResult> = {}): OutputResult => ({
  name, kind: 'output', program: 'ORCA', version: '', ok: true, params, xyz: '', symbols: ['C', 'O'], steps: [], modes: [],
  excitations: [], ecd: false, nmr: [], charges: {}, orbitals: null, warnings: [], ...extra,
})

describe('tables', () => {
  it('the compare table has a column per file and every quantity once', () => {
    const a = result('a.out', [{ key: 'method', label: 'Method', value: 'B3LYP' }, { key: 'energy', label: 'Final energy', value: -114.5, unit: 'Eh' }])
    const b = result('b.log', [{ key: 'energy', label: 'Final energy', value: -114.499, unit: 'Eh' }, { key: 's2', label: '⟨S²⟩', value: 0.76 }])
    expect(compareRows([a, b])).toEqual([
      ['Quantity', 'Unit', 'a.out', 'b.log'],
      ['Method', '', 'B3LYP', ''],
      ['Final energy', 'Eh', -114.5, -114.499],
      ['⟨S²⟩', '', '', 0.76],
    ])
    const b2 = result('b2.out', [{ key: 'method', label: 'Method', value: 'B3LYP' }, { key: 'energy', label: 'Final energy', value: -114.499, unit: 'Eh' }])
    const rel = relativeEnergies([a, b2])
    expect(rel[0]).toBe(0)
    expect(rel[1]).toBeCloseTo(0.001 * 627.509474, 6)
    // a different method (or other atoms): no ΔE at all
    const c = result('c.out', [{ key: 'method', label: 'Method', value: 'GFN2-xTB' }, { key: 'energy', label: 'Final energy', value: -7.7, unit: 'Eh' }])
    expect(relativeEnergies([a, c])).toEqual([null, null])
  })

  it('charges and excitations export as rows', () => {
    const r = result('a.out', [], { charges: { mulliken: [0.1, -0.1], loewdin: [0.05, -0.05] } })
    expect(chargeRows(r)).toEqual([['Atom', 'Element', 'Mulliken', 'Löwdin'], [1, 'C', 0.1, 0.05], [2, 'O', -0.1, -0.05]])
    const ex = excitationRows([{ n: 1, ev: 4, nm: 310, f: 0.1, r: -2, mult: 1, transitions: [{ from: '7a', to: '8a', weight: 0.98 }] }], true)
    expect(ex[0]).toContain('R (1e-40 cgs)')
    expect(ex[1]).toEqual([1, 'mult 1', 4, 310, 0.1, -2, '7a→8a (0.98)'])
  })
})
