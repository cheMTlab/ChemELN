// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { chromPeaks, gFactor, nmrIntegrals, pickPeaks, stokes } from './analysis'
import { arrhenius, binding11, calibration, eyring, firstOrder, fitReconvolution, fitTail, michaelisMenten, quantumYield, secondOrder, sternVolmer } from './fit'
import { readFiles, type InFile } from './formats'
import { applyStep, combine, integrate, processed, savgol } from './process'
import { recognise } from './recognise'
import type { Processed, Series } from './types'

const fx = (name: string): InFile => {
  const b = readFileSync(new URL(`./fixtures/${name}`, import.meta.url))
  return { name, data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer }
}
const load = async (name: string) => (await readFiles([fx(name)])).tables.flatMap(recognise)

/** A small seeded random generator (mulberry32) and Gaussian noise, for repeatable data. */
function rng(seed: number) {
  let a = seed
  const u = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  return (sd: number) => sd * Math.sqrt(-2 * Math.log(u() + 1e-12)) * Math.cos(2 * Math.PI * u())
}

describe('lifetime fits on TCSPC exports', () => {
  it('tail fit of a 2.5 ns mono-exponential decay', async () => {
    const [d] = await load('tcspc_mono.txt')
    const f = fitTail(d.x, d.y, 1, { skip: 0.5 })
    expect(f.tau[0]).toBeCloseTo(2.5, 1)
    expect(Math.abs(f.tau[0] - 2.5)).toBeLessThan(3 * f.seTau[0] + 0.02)
    expect(f.chi2red).toBeGreaterThan(0.8)
    expect(f.chi2red).toBeLessThan(1.3)
  })
  it('reconvolution with the IRF: τ 0.8 and 4.0 ns, amplitudes 0.6/0.4', async () => {
    const [d, irf] = await load('tcspc_biexp.dat')
    expect(irf.kind).toBe('irf')
    const f = fitReconvolution(d.x, d.y, irf.y, 2)
    expect(f.tau[0]).toBeGreaterThan(0.75)
    expect(f.tau[0]).toBeLessThan(0.85)
    expect(f.tau[1]).toBeGreaterThan(3.9)
    expect(f.tau[1]).toBeLessThan(4.1)
    expect(f.amp[0]).toBeCloseTo(0.6, 1)
    expect(f.chi2red).toBeLessThan(1.3)
    // one exponential is clearly worse
    expect(fitReconvolution(d.x, d.y, irf.y, 1).chi2red).toBeGreaterThan(3 * f.chi2red)
  })
})

describe('enzyme, quenching and kinetics', () => {
  it('Michaelis–Menten from an Excel sheet: Km 2.5 mM, Vmax 12', async () => {
    const r = await readFiles([fx('enzyme.xlsx')])
    const [S, v] = r.tables[0].columns
    const m = michaelisMenten(S, v, 0.05)
    expect(m.Km).toBeCloseTo(2.5, 1)
    expect(m.Vmax).toBeCloseTo(12, 0)
    expect(m.kcat).toBeCloseTo(240, -1)
    expect(m.seKm).toBeGreaterThan(0)
  })
  it('Stern–Volmer: K_SV 120 M⁻¹ and kq from τ₀', async () => {
    const r = await readFiles([fx('enzyme.xlsx')])
    const [Q, ratio] = r.tables[1].columns
    const s = sternVolmer(Q, ratio, 5e-9)
    expect(s.Ksv).toBeCloseTo(120, 0)
    expect(s.kq! / 1e10).toBeCloseTo(2.4, 1)
  })
  it('first- and second-order traces', () => {
    const noise = rng(3)
    const t = Array.from({ length: 80 }, (_, i) => i * 5)
    const y1 = t.map((v) => 0.1 + 0.9 * Math.exp(-0.012 * v) + noise(0.003))
    const f1 = firstOrder(t, y1)
    expect(f1.k).toBeCloseTo(0.012, 3)
    expect(f1.half).toBeCloseTo(Math.LN2 / 0.012, -1)
    const y2 = t.map((v) => 0.05 + 0.8 / (1 + 0.02 * v) + noise(0.002))
    const f2 = secondOrder(t, y2, 1e-3)
    expect(f2.kp).toBeCloseTo(0.02, 3)
    expect(f2.k).toBeCloseTo(20, 0)
  })
  it('Eyring and Arrhenius: ΔH‡ 60 kJ/mol, ΔS‡ −50 J/(mol K)', () => {
    const T = [288, 298, 308, 318, 328]
    const R = 8.314462618
    const kbh = 1.380649e-23 / 6.62607015e-34
    const k = T.map((v) => kbh * v * Math.exp(-50 / R) * Math.exp(-60000 / (R * v)))
    const e = eyring(T, k)
    expect(e.dH / 1000).toBeCloseTo(60, 3)
    expect(e.dS).toBeCloseTo(-50, 3)
    expect(e.dG298 / 1000).toBeCloseTo(60 + 298.15 * 0.05, 3)
    const a = arrhenius(T, k)
    expect(a.Ea / 1000).toBeCloseTo(60 + (R * 308) / 1000, 0)
  })
  it('1:1 binding isotherm: Ka 1e4 M⁻¹ with [H]₀ 0.1 mM', () => {
    const noise = rng(7)
    const H0 = 1e-4
    const G = [0, 0.2, 0.5, 1, 2, 3, 5, 8, 12, 20].map((e) => e * H0)
    const y = G.map((g) => { const kd = 1e-4; const b = H0 + g + kd; return 0.2 + 0.5 * ((b - Math.sqrt(b * b - 4 * H0 * g)) / 2 / H0) + noise(0.002) })
    const f = binding11(G, y, H0)
    expect(Math.log10(f.Ka)).toBeCloseTo(4, 1)
    expect(f.dYmax).toBeCloseTo(0.5, 1)
  })
  it('calibration: slope, LOD and reading an unknown back', () => {
    const noise = rng(11)
    const c = [0, 1, 2, 5, 10, 20]
    const y = c.map((v) => 0.01 + 0.05 * v + noise(0.002))
    const cal = calibration(c, y)
    expect(cal.slope).toBeCloseTo(0.05, 3)
    expect(cal.r2).toBeGreaterThan(0.999)
    expect(cal.predict(0.01 + 0.05 * 7)).toBeCloseTo(7, 0)
    expect(cal.lod).toBeGreaterThan(0)
  })
  it('relative quantum yield (gradient method)', () => {
    const A = [0.02, 0.04, 0.06, 0.08]
    const q = quantumYield({ A, F: A.map((a) => 3e6 * a), n: 1.344 }, { A, F: A.map((a) => 5e6 * a), n: 1.333, phi: 0.54 })
    expect(q.phi).toBeCloseTo(0.54 * 0.6 * (1.344 / 1.333) ** 2, 6)
  })
})

describe('peaks and spectra', () => {
  it('HPLC peak areas match the known ones (ChemStation export)', async () => {
    const [s] = await load('hplc_dad1.csv')
    const known = readFileSync(new URL('./fixtures/hplc_areas.txt', import.meta.url), 'utf8').trim().split(/\n/).map((l) => l.split(' ').map(Number))
    const p = chromPeaks(s.x, s.y)
    expect(p.map((x) => +x.rt.toFixed(1))).toEqual(known.map((k) => k[0]))
    p.forEach((x, i) => expect(Math.abs(x.area - known[i][1]) / known[i][1]).toBeLessThan(0.02))
    // the width at half height of the second peak: 2.3548 σ
    expect(p[1].width).toBeCloseTo(2.3548 * 0.06, 2)
  })
  it('NMR: peaks and integrals in the right ratio', async () => {
    const [s] = await load('nmr_1h.jdx')
    const pk = pickPeaks(s.x, s.y, 0.03, 0.05)
    expect(pk.map((p) => +p.x.toFixed(2))).toEqual([0, 1.2, 3.7, 7.26])
    const ints = nmrIntegrals(s.x, s.y, [[1.4, 1.0], [3.9, 3.5], [7.46, 7.06]], 0, 3)
    expect(ints[1].value).toBeCloseTo(2, 1)
    expect(ints[2].value).toBeCloseTo(0.6, 1)
  })
  it('Stokes shift and the crossing of normalised spectra', async () => {
    const [abs] = await load('cary_uvvis.csv')
    const [em] = await load('fls_emission.csv')
    const st = stokes(abs, em, [380, 700])
    expect(st.absMax).toBe(450)
    expect(Math.abs(st.emMax - 545)).toBeLessThanOrEqual(3)
    expect(st.shiftCm).toBeGreaterThan(3700)
    expect(st.cross).toBeGreaterThan(450)
    expect(st.cross).toBeLessThan(545)
    // without a range: the lowest-energy band (450 nm), not the stronger UV band at 300 nm
    expect(stokes(abs, em).absMax).toBe(450)
  })
  it('CD g-factor from mdeg and absorbance', async () => {
    const [cd, , abs] = await load('jasco_cd.txt')
    const g = gFactor(cd, abs)
    const i = g.x.indexOf(290)
    expect(g.y[i]).toBeCloseTo(cd.y[cd.x.indexOf(290)] / (32980 * abs.y[abs.x.indexOf(290)]), 8)
  })
})

describe('processing steps', () => {
  const base = (x: number[], y: number[], extra: Partial<Processed> = {}): Processed => ({ x, y, xLabel: 'Wavelength', xUnit: 'nm', yLabel: 'Intensity', yUnit: 'a.u.', kind: 'emission', ...extra })
  it('normalise, baseline, crop and units', () => {
    const x = [400, 500, 600]
    const d = base(x, [2, 4, 8])
    expect(applyStep(d, { op: 'normalise', params: { mode: 'max' } }).y).toEqual([0.25, 0.5, 1])
    expect(applyStep(d, { op: 'normalise', params: { mode: 'at', at: 500 } }).y).toEqual([0.5, 1, 2])
    expect(integrate(x, applyStep(d, { op: 'normalise', params: { mode: 'area' } }).y)).toBeCloseTo(1, 10)
    expect(applyStep(d, { op: 'baseline', params: { mode: 'constant', from1: 400, to1: 400 } }).y).toEqual([0, 2, 6])
    expect(applyStep(d, { op: 'crop', params: { min: 450, max: 650 } }).x).toEqual([500, 600])
    const e = applyStep(d, { op: 'convertx', params: { to: 'eV', jacobian: true } })
    expect(e.xUnit).toBe('eV')
    expect(e.x[0]).toBeCloseTo(3.0996, 3)
    // λ² weighting: the red end gains against the blue end
    expect(e.y[2] / e.y[0]).toBeCloseTo((8 * 600 ** 2) / (2 * 400 ** 2), 6)
    const t = applyStep(base([1000, 1700], [50, 10], { yUnit: '%T', kind: 'ir' }), { op: 'toabsorbance', params: {} })
    expect(t.y[0]).toBeCloseTo(0.30103, 5)
  })
  it('Savitzky–Golay keeps a parabola and removes noise', () => {
    const x = Array.from({ length: 41 }, (_, i) => i)
    const p = x.map((v) => 0.01 * (v - 20) ** 2)
    expect(savgol(p, 7, 2)[20]).toBeCloseTo(0, 10)
    const noise = rng(5)
    const n = p.map((v) => v + noise(0.2))
    const sm = savgol(n, 11, 2)
    const err = (a: number[]) => a.slice(5, 36).reduce((s, v, i) => s + (v - p[i + 5]) ** 2, 0)
    expect(err(sm)).toBeLessThan(err(n) / 2)
  })
  it('steps apply in order; average and subtract make new series', () => {
    const s: Series = { id: 'a', name: 'A', file: '', format: '', kind: 'absorbance', reason: '', x: [1, 2, 3], y: [1, 2, 3], xLabel: 'x', xUnit: 'nm', yLabel: 'y', yUnit: '', meta: {}, steps: [{ op: 'scale', params: { factor: 2, offset: 0 } }, { op: 'scale', params: { factor: 1, offset: 1 } }] }
    expect(processed(s).y).toEqual([3, 5, 7])
    expect(processed(s, 1).y).toEqual([2, 4, 6])
    const b: Series = { ...s, id: 'b', name: 'B', x: [1, 2, 3], y: [1, 1, 1], steps: [] }
    expect(combine([s, b], 'subtract', 'c').y).toEqual([2, 4, 6])
    expect(combine([s, b], 'average', 'd').y).toEqual([2, 3, 4])
  })
})
