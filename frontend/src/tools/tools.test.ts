import { describe, expect, it } from 'vitest'

import { TOOLS } from '.'
import { linearFit } from './fits'
import { dbe, exactMass, molarMass, parseFormula } from './formula'
import type { CalcTool, FitTool } from './types'

const calc = (id: string) => TOOLS.find((t) => t.id === id) as CalcTool
const run = (id: string, v: Record<string, number | string>) => {
  const t = calc(id)
  const defaults = Object.fromEntries(t.inputs.map((i) => [i.key, i.default ?? '']))
  return t.compute({ ...defaults, ...v })
}

describe('formula parser', () => {
  it('handles brackets and hydrates', () => {
    expect(parseFormula('Ca(OH)2')).toEqual({ Ca: 1, O: 2, H: 2 })
    expect(parseFormula('CuSO4·5H2O')).toEqual({ Cu: 1, S: 1, O: 9, H: 10 })
    expect(molarMass(parseFormula('C9H8O4'))).toBeCloseTo(180.16, 1) // aspirin
    expect(exactMass(parseFormula('C9H8O4'))).toBeCloseTo(180.0423, 3)
    expect(dbe(parseFormula('C6H6'))).toBe(4)
    expect(() => parseFormula('Xx2')).toThrow()
  })
})

describe('tool registry', () => {
  it('has more than 100 tools with unique ids', () => {
    expect(TOOLS.length).toBeGreaterThanOrEqual(100)
    expect(new Set(TOOLS.map((t) => t.id)).size).toBe(TOOLS.length)
  })
  it('every calculator runs on its defaults', () => {
    for (const t of TOOLS.filter((x) => x.kind === 'calc') as CalcTool[]) {
      const out = run(t.id, {})
      expect(out.length, t.id).toBeGreaterThan(0)
      for (const o of out) if (typeof o.value === 'number') expect(Number.isNaN(o.value), `${t.id}: ${o.label}`).toBe(false)
    }
  })
  it('gives textbook values', () => {
    expect(run('dilution', { c1: 1, c2: 0.1, v2: 50 })[0].value).toBeCloseTo(5)
    expect(run('mass-percent-to-molarity', {})[0].value).toBeCloseTo(12.08, 1) // 37 % HCl
    expect(run('henderson', { pka: 4.76, a: 10, ha: 10 })[0].value).toBeCloseTo(4.76)
    expect(run('rpm-rcf', { rpm: 10000, r: 10 })[0].value).toBeCloseTo(11180, -1)
    expect(run('ddct', { ct_t: 22, ct_r: 18, ct_t0: 24, ct_r0: 18 })[1].value).toBeCloseTo(4)
    expect(run('photon-energy', { nm: 500 })[0].value).toBeCloseTo(2.48, 2)
  })
})

describe('fits', () => {
  it('recovers a Stern–Volmer constant', () => {
    const sv = TOOLS.find((t) => t.id === 'stern-volmer') as FitTool
    const KSV = 120
    const raw: [number, number][] = [0, 2, 4, 6, 8].map((q) => [q, 1000 / (1 + KSV * (q / 1000))])
    const pts = raw.map(([x, y]) => sv.transform(x, y, { i0: 1000, tau: 1000 }))
    const f = linearFit(pts)
    expect(f.slope).toBeCloseTo(KSV, 6)
    expect(f.r2).toBeCloseTo(1, 9)
  })
})
