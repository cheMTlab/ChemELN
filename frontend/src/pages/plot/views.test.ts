// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { chartSvg, DEFAULT_STYLE, decimate, niceTicks } from './Chart'
import { paramsCsv, pdfWithJpeg, seriesCsv } from './exports'
import { readFiles, type InFile } from './formats'
import { recognise } from './recognise'
import type { Series } from './types'
import { buildView, DEFAULT_OPTS, parseRegions, suggestView } from './views'

const fx = (name: string): InFile => {
  const b = readFileSync(new URL(`./fixtures/${name}`, import.meta.url))
  return { name, data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer }
}
const load = async (...names: string[]) => (await readFiles(names.map(fx))).tables.flatMap(recognise)
const S = DEFAULT_STYLE

describe('views', () => {
  it('suggests the view from what was dropped', async () => {
    expect(suggestView((await load('tcspc_biexp.dat')).map((s) => s.kind))).toBe('decay')
    expect(suggestView((await load('cary_uvvis.csv', 'fls_emission.csv')).map((s) => s.kind))).toBe('absem')
    expect(suggestView((await load('jasco_cd.txt')).map((s) => s.kind))).toBe('overlay')
  })
  it('NMR overlay: reversed ppm axis, integrals in the right ratio', async () => {
    const s = await load('nmr_1h.jdx')
    const b = buildView('overlay', s, { ...DEFAULT_OPTS, integrals: '1.4-1.0, 3.9-3.5', refH: 3 }, S)
    expect(b.spec.reverseX).toBe(true)
    expect(b.spec.xLabel).toBe('δ (ppm)')
    expect(b.params.find((p) => p.name === 'Integral 3.9–3.5')!.value).toBeCloseTo(2, 1)
  })
  it('absorption + emission: twin axes and the Stokes shift', async () => {
    const s = await load('cary_uvvis.csv', 'fls_emission.csv')
    const b = buildView('absem', s, { ...DEFAULT_OPTS, absFrom: 380, absTo: 700 }, S)
    expect(b.spec.traces.filter((t) => t.axis === 'y2')).toHaveLength(2)
    expect(Number(b.params.find((p) => p.name === 'Stokes shift')!.value)).toBeGreaterThan(3700)
  })
  it('decay view: reconvolution with the IRF found by itself, τ in the table', async () => {
    const s = await load('tcspc_biexp.dat')
    const b = buildView('decay', s, DEFAULT_OPTS, S)
    const tau = b.params.filter((p) => /^τ\d$/.test(p.name)).map((p) => Number(p.value))
    expect(tau[0]).toBeCloseTo(0.8, 1)
    expect(tau[1]).toBeCloseTo(4.0, 0)
    expect(b.spec.logY).toBe(true)
    expect(b.spec.residuals).toHaveLength(1)
  })
  it('Michaelis–Menten and Stern–Volmer views from an Excel workbook', async () => {
    const s = await load('enzyme.xlsx')
    const mm = buildView('mm', s, { ...DEFAULT_OPTS, source: s[0].id }, S)
    expect(Number(mm.params.find((p) => p.name === 'Km')!.value)).toBeCloseTo(2.5, 1)
    const sv = buildView('sv', s, { ...DEFAULT_OPTS, source: s[1].id }, S)
    expect(Number(sv.params.find((p) => p.name === 'K_SV')!.value)).toBeCloseTo(120, 0)
  })
  it('Stern–Volmer from emission spectra, one per quencher concentration', () => {
    const x = Array.from({ length: 101 }, (_, i) => 500 + i)
    const spec = (k: number, q: number): Series => ({ id: `e${k}`, name: `${q} M`, file: '', format: '', kind: 'emission', reason: '', x, y: x.map((v) => Math.exp(-(((v - 550) / 15) ** 2)) / (1 + 80 * q)), xLabel: 'Wavelength', xUnit: 'nm', yLabel: 'Intensity', yUnit: 'a.u.', meta: {}, steps: [] })
    const qs = [0, 0.005, 0.01, 0.02]
    const all = qs.map((q, k) => spec(k, q))
    const b = buildView('sv', all, { ...DEFAULT_OPTS, svMode: 'spectra', q: Object.fromEntries(all.map((s, k) => [s.id, qs[k]])) }, S)
    expect(Number(b.params.find((p) => p.name === 'K_SV')!.value)).toBeCloseTo(80, 3)
  })
  it('a view without its data says what it needs', () => {
    expect(buildView('decay', [], DEFAULT_OPTS, S).notes[0]).toMatch(/lifetime decay/)
  })
  it('regions are read in any order and with any dash', () => {
    expect(parseRegions('1.4-1.0, 3.5–3.9; 7 to 8')).toEqual([[1.4, 1.0], [3.5, 3.9], [7, 8]])
  })
})

describe('chart and exports', () => {
  it('ticks are round numbers; long traces are thinned without losing peaks', () => {
    expect(niceTicks(0, 1)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1])
    const x = Array.from({ length: 100000 }, (_, i) => i)
    const y = x.map((i) => (i === 54321 ? 10 : Math.sin(i / 50)))
    const [dx, dy] = decimate(x, y, (v) => v / 100, 1000)
    expect(dx.length).toBeLessThanOrEqual(2000)
    expect(Math.max(...dy)).toBe(10)
  })
  it('the SVG is standalone: literal colours, escaped text, no script', async () => {
    const s = await load('cary_uvvis.csv')
    s[0].name = 'A <b> & "B"'
    const svg = chartSvg(buildView('overlay', s, DEFAULT_OPTS, S).spec)
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true)
    expect(svg).toContain('A &lt;b&gt; &amp;')
    expect(svg).not.toMatch(/var\(--|<script/)
  })
  it('the PDF holds the picture with a correct cross-reference table', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9])
    const pdf = pdfWithJpeg(jpeg, 10, 5, 7.5, 3.75)
    const text = new TextDecoder('latin1').decode(pdf)
    expect(text.startsWith('%PDF-1.4')).toBe(true)
    const xref = Number(text.match(/startxref\n(\d+)/)![1])
    expect(text.slice(xref, xref + 4)).toBe('xref')
    const offsets = [...text.slice(xref).matchAll(/(\d{10}) 00000 n/g)].map((m) => Number(m[1]))
    offsets.forEach((off, k) => expect(text.slice(off, off + 7)).toBe(`${k + 1} 0 obj`))
  })
  it('CSV: series side by side, and the fit table with errors', () => {
    const d = { x: [1, 2, 3], y: [4, 5, 6], xLabel: 'Wavelength', xUnit: 'nm', yLabel: 'Abs', yUnit: '', kind: 'absorbance' as const }
    expect(seriesCsv([{ name: 'A', d }, { name: 'B, 2', d: { ...d, x: [1], y: [9] } }]).split('\r\n').slice(0, 4)).toEqual(['A,,"B, 2",', 'Wavelength (nm),Abs,Wavelength (nm),Abs', '1,4,1,9', '2,5,,'])
    expect(paramsCsv([{ name: 'Km', value: 2.5, se: 0.1, unit: 'mM' }])).toContain(',Km,2.5,0.1,mM')
  })
})
