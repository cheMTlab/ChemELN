import { describe, expect, it } from 'vitest'

import { chartSvg, DEFAULT_STYLE } from '../pages/plot/Chart'
import { colourAt, DASHES, MARKERS, markerSvg, ramp, RAMPS, seriesStyle } from './chartPalette'
import { applyTones, PALETTES, paletteById, paletteOf, STATUS_CUES } from './sectionColors'

// --- colour-vision simulation (Machado, Oliveira & Fernandes 2009, severity 1) and CIE Lab ----
const SIM: Record<string, number[][]> = {
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritanopia: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
}
const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const rgb = (h: string) => h.match(/\w\w/g)!.map((x) => lin(parseInt(x, 16) / 255))
const lab = (l: number[]) => {
  const [r, g, b] = l.map((v) => Math.min(1, Math.max(0, v)))
  const xyz = [0.4124 * r + 0.3576 * g + 0.1805 * b, 0.2126 * r + 0.7152 * g + 0.0722 * b, 0.0193 * r + 0.1192 * g + 0.9505 * b]
  const [x, y, z] = xyz.map((v, i) => v / [0.95047, 1, 1.08883][i]).map((t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116))
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}
const seen = (h: string, m?: number[][]) => { const c = rgb(h); return lab(m ? m.map((row) => row.reduce((s, v, i) => s + v * c[i], 0)) : c) }
const dE = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
/** The closest two colours of a list, as seen with a colour-vision deficiency. */
function closest(colours: string[], m?: number[][]) {
  const cs = colours.map((c) => seen(c, m))
  let min = Infinity
  for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) min = Math.min(min, dE(cs[i], cs[j]))
  return min
}
/** White text on a colour: the WCAG contrast ratio. */
const contrast = (h: string) => { const [r, g, b] = rgb(h); const L = 0.2126 * r + 0.7152 * g + 0.0722 * b; return 1.05 / (L + 0.05) }

const SAFE = PALETTES.filter((p) => p.safe && !p.shapes)
const forWhom: Record<string, string[]> = {
  'okabe-ito': ['protanopia', 'deuteranopia', 'tritanopia'], 'tol-bright': ['protanopia', 'deuteranopia', 'tritanopia'],
  'tol-muted': ['protanopia', 'deuteranopia', 'tritanopia'], 'red-green': ['protanopia', 'deuteranopia'], 'blue-yellow': ['tritanopia'],
}

describe('colour-blind safe site palettes', () => {
  it('the first five chart colours stay apart for the colour vision each palette is made for', () => {
    for (const p of SAFE) for (const name of forWhom[p.id]) expect(closest(p.series.slice(0, 5), SIM[name]), `${p.id}, ${name}`).toBeGreaterThan(9)
  })
  it('success, warning and danger stay apart too (and carry icons as a second cue)', () => {
    for (const p of SAFE) {
      for (const name of forWhom[p.id]) expect(closest([p.tones.success, p.tones.warning, p.tones.danger], SIM[name]), `${p.id}, ${name}`).toBeGreaterThan(9)
    }
    for (const cue of Object.values(STATUS_CUES)) expect(cue.icon).toBeTruthy()
    // what a red-green colour-blind reader could not tell apart in the default palette
    expect(closest([PALETTES[0].tones.success, PALETTES[0].tones.danger], SIM.deuteranopia)).toBeLessThan(closest([paletteById('red-green')!.tones.success, paletteById('red-green')!.tones.danger], SIM.deuteranopia))
  })
  it('their section colours carry white button text (WCAG 3:1 for large text and controls)', () => {
    for (const p of PALETTES.filter((q) => q.safe)) for (const c of Object.values(p.colors)) expect(contrast(c), `${p.id} ${c}`).toBeGreaterThan(3)
  })
  it('high contrast is greys, with line styles and markers', () => {
    const hc = paletteById('contrast')!
    expect(hc.shapes).toBe(true)
    expect(closest(hc.series)).toBeGreaterThan(9)
    for (const c of hc.series) { const [, a, b] = seen(c); expect(Math.hypot(a, b)).toBeLessThan(1) }
  })
  it('every palette is complete: sections, series, tones and a scale', () => {
    for (const p of PALETTES) {
      expect(Object.keys(p.colors)).toHaveLength(6)
      expect(p.series.length).toBeGreaterThanOrEqual(4)
      expect(Object.keys(p.tones)).toEqual(['neutral', 'info', 'success', 'warning', 'danger'])
      expect(RAMPS[p.sequential]).toBeTruthy()
    }
  })
  it('sequential scales get lighter all along, for every kind of colour vision', () => {
    for (const id of ['viridis', 'cividis', 'greys'] as const) {
      for (const m of [undefined, ...Object.values(SIM)]) {
        const L = Array.from({ length: 11 }, (_, k) => seen(ramp(id, k / 10), m)[0])
        L.slice(1).forEach((v, k) => expect(v).toBeGreaterThan(L[k]))
      }
    }
  })
})

describe('the chosen palette and series styles', () => {
  it('comes from the account, the default otherwise', () => {
    expect(paletteOf({ preferences: { palette: 'tol-muted' } } as never).id).toBe('tol-muted')
    expect(paletteOf({ preferences: { palette: 'rainbow' } } as never).id).toBe('default')
    expect(paletteOf(undefined).id).toBe('default')
  })
  it('series take the palette in turn, or spread along a sequential scale', () => {
    expect(colourAt('okabe-ito', 0)).toBe('#0072B2')
    expect(colourAt('okabe-ito', 8)).toBe(colourAt('okabe-ito', 0))
    expect(colourAt('okabe-ito', 0, 5, 'viridis')).toBe('#440154')
    expect(colourAt('default', 1)).toBe(PALETTES[0].colors.lab)
  })
  it('line styles and markers cycle when asked, and always with high contrast', () => {
    expect(seriesStyle('okabe-ito', 1)).toEqual({ colour: '#D55E00', dash: '', marker: 'circle' })
    expect(seriesStyle('okabe-ito', 1, 0, true)).toMatchObject({ dash: DASHES[1], marker: MARKERS[1] })
    expect(seriesStyle('contrast', 2).marker).toBe(MARKERS[2])
    const k = Array.from({ length: 8 }, (_, i) => seriesStyle('contrast', i)).map((s) => `${s.colour}|${s.dash}|${s.marker}`)
    expect(new Set(k).size).toBe(8)
  })
  it('applying a palette sets the status-dot colours and shapes, and the meaning colours', () => {
    const root = document.documentElement
    applyTones(paletteById('red-green')!)
    expect(root.style.getPropertyValue('--ct-status-discarded')).toBe('#dc267f')
    expect(root.style.getPropertyValue('--ct-status-completed')).toBe('#3366cc')
    expect(root.style.getPropertyValue('--ct-status-warning')).toBe('#ffb000')
    expect(root.style.getPropertyValue('--ct-status-did_not_work')).toBe('#ffb000')
    expect(root.style.getPropertyValue('--mantine-color-red-filled')).toBe('#dc267f')
    expect(root.dataset.statusShapes).toBe('on')
    applyTones(PALETTES[0])
    expect(root.style.getPropertyValue('--ct-status-discarded')).toBe('')
    expect(root.style.getPropertyValue('--mantine-color-red-filled')).toBe('')
    expect(root.dataset.statusShapes).toBeUndefined()
  })
  it('every marker draws', () => {
    for (const m of MARKERS) expect(markerSvg(m, 10, 10, 3, '#000000')).toMatch(/^<(circle|rect|path)/)
  })
  it('Plot draws the patterns and markers in the figure and its legend', () => {
    const x = Array.from({ length: 50 }, (_, i) => i)
    const traces = [0, 1, 2].map((i) => { const st = seriesStyle('contrast', i); return { id: `s${i}`, name: `S${i}`, x, y: x.map((v) => v * (i + 1)), colour: st.colour, pattern: st.dash, marker: st.marker } })
    const svg = chartSvg({ traces, xLabel: 'x', yLabel: 'y', style: { ...DEFAULT_STYLE, palette: 'contrast', shapes: true } })
    expect(svg).toContain('stroke-dasharray')
    expect(svg).toMatch(/<rect x="[\d.]+" y="[\d.]+" width="[\d.]+" height="[\d.]+" fill="#5A5A5A"/)
    expect(svg).toMatch(/<path d="M[^"]+Z" fill="#8C8C8C"/)
  })
})
