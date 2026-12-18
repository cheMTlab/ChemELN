import { describe, expect, it, vi } from 'vitest'

import { chartSvg, DEFAULT_STYLE } from '../pages/plot/Chart'
import { chartChoice, colourAt, DASHES, MARKERS, markerSvg, PALETTE_IDS, PALETTES, ramp, seriesStyle } from './chartPalette'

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
/** The closest two of the first n colours, as seen with a colour-vision deficiency. */
function closest(colours: string[], n: number, m?: number[][]) {
  const cs = colours.slice(0, n).map((c) => seen(c, m))
  let min = Infinity
  for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) min = Math.min(min, dE(cs[i], cs[j]))
  return min
}

describe('colour-blind safe palettes', () => {
  it('the first five colours stay apart with protanopia, deuteranopia and tritanopia', () => {
    for (const id of ['okabe-ito', 'tol-bright', 'tol-vibrant', 'tol-muted'] as const) {
      for (const [name, m] of Object.entries(SIM)) expect(closest(PALETTES[id].colours, 5, m), `${id}, ${name}`).toBeGreaterThan(9)
    }
  })
  it('the classic palette does not: its red and green merge for a deuteranope', () => {
    expect(closest(PALETTES.classic.colours, 5, SIM.deuteranopia)).toBeLessThan(closest(PALETTES['okabe-ito'].colours, 5, SIM.deuteranopia))
    expect(PALETTES.classic.safe).toBe(false)
  })
  it('sequential palettes get lighter all along, for every kind of colour vision', () => {
    for (const id of ['viridis', 'cividis'] as const) {
      for (const m of [undefined, ...Object.values(SIM)]) {
        const L = Array.from({ length: 11 }, (_, k) => seen(ramp(id, k / 10), m)[0])
        L.slice(1).forEach((v, k) => expect(v).toBeGreaterThan(L[k]))
      }
    }
  })
  it('greyscale prints as distinct greys', () => {
    expect(closest(PALETTES.greys.colours, 4)).toBeGreaterThan(9)
  })
})

describe('series styles', () => {
  it('a qualitative palette cycles; a sequential one spreads over the series', () => {
    expect(colourAt('okabe-ito', 0)).toBe('#0072B2')
    expect(colourAt('okabe-ito', 8)).toBe(colourAt('okabe-ito', 0))
    expect(colourAt('viridis', 0, 5)).toBe('#440154')
    expect(colourAt('viridis', 4, 5)).not.toBe(colourAt('viridis', 3, 5))
  })
  it('line styles and markers cycle only when asked, and always for greyscale', () => {
    expect(seriesStyle('okabe-ito', 1)).toEqual({ colour: '#D55E00', dash: '', marker: 'circle' })
    expect(seriesStyle('okabe-ito', 1, 0, true)).toMatchObject({ dash: DASHES[1], marker: MARKERS[1] })
    expect(seriesStyle('greys', 2).marker).toBe(MARKERS[2])
    // no two of the first eight series share colour, pattern and marker
    const k = Array.from({ length: 8 }, (_, i) => seriesStyle('greys', i)).map((s) => `${s.colour}|${s.dash}|${s.marker}`)
    expect(new Set(k).size).toBe(8)
  })
  it('every marker draws', () => {
    for (const m of MARKERS) expect(markerSvg(m, 10, 10, 3, '#000000')).toMatch(/^<(circle|rect|path)/)
  })
  it('the account wins, then this browser, then the default', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) })
    localStorage.setItem('chemtlab.chart', JSON.stringify({ palette: 'cividis', shapes: true }))
    expect(chartChoice(undefined)).toEqual({ palette: 'cividis', shapes: true })
    expect(chartChoice({ preferences: { chart_palette: 'tol-bright', chart_shapes: false } } as never)).toEqual({ palette: 'tol-bright', shapes: false })
    expect(chartChoice({ preferences: { chart_palette: 'rainbow' } } as never).palette).toBe('cividis')
    localStorage.removeItem('chemtlab.chart')
    expect(chartChoice(undefined)).toEqual({ palette: 'okabe-ito', shapes: false })
    expect(PALETTE_IDS).toContain('okabe-ito')
    vi.unstubAllGlobals()
  })
  it('Plot draws the patterns and markers in the figure and its legend', () => {
    const x = Array.from({ length: 50 }, (_, i) => i)
    const traces = [0, 1, 2].map((i) => { const st = seriesStyle('greys', i); return { id: `s${i}`, name: `S${i}`, x, y: x.map((v) => v * (i + 1)), colour: st.colour, pattern: st.dash, marker: st.marker } })
    const svg = chartSvg({ traces, xLabel: 'x', yLabel: 'y', style: { ...DEFAULT_STYLE, palette: 'greys', shapes: true } })
    expect(svg).toContain('stroke-dasharray')
    expect(svg).toMatch(/<rect x="[\d.]+" y="[\d.]+" width="[\d.]+" height="[\d.]+" fill="#5A5A5A"/)
    expect(svg).toMatch(/<path d="M[^"]+Z" fill="#8C8C8C"/)
  })
})
