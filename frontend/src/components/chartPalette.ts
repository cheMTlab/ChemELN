/** Chart colours for everyone, colour-blind people included: one setting for every chart (Plot,
 * the Studio's energy profiles, scans, rotation curves and spectra), kept with the user's
 * preferences (`chart_palette`, `chart_shapes`), with the browser as a fallback.
 *
 * The qualitative palettes are Okabe & Ito's (the default) and Paul Tol's bright, muted and
 * vibrant sets, all distinguishable with the common colour-vision deficiencies; viridis and
 * cividis are sequential (series in order, a map's colour scale), and greyscale is for print.
 * Line styles and markers can cycle with the colour, so series stay apart without colour. */
import { QueryClient, QueryClientContext, useQuery } from '@tanstack/react-query'
import { useCallback, useContext } from 'react'

import { api, type Me, patch } from '../api/client'

export type PaletteId = 'okabe-ito' | 'tol-bright' | 'tol-muted' | 'tol-vibrant' | 'viridis' | 'cividis' | 'greys' | 'classic'

export type Palette = { label: string; kind: 'qualitative' | 'sequential' | 'print'; safe: boolean; colours: string[]; note: string }

export const PALETTES: Record<PaletteId, Palette> = {
  'okabe-ito': { label: 'Okabe–Ito', kind: 'qualitative', safe: true, note: 'Colour-blind safe, the default', colours: ['#0072B2', '#D55E00', '#009E73', '#CC79A7', '#E69F00', '#56B4E9', '#000000', '#F0E442'] },
  'tol-bright': { label: 'Paul Tol bright', kind: 'qualitative', safe: true, note: 'Colour-blind safe', colours: ['#4477AA', '#EE6677', '#228833', '#CCBB44', '#66CCEE', '#AA3377', '#BBBBBB'] },
  'tol-muted': { label: 'Paul Tol muted', kind: 'qualitative', safe: true, note: 'Colour-blind safe, up to nine series', colours: ['#332288', '#CC6677', '#117733', '#DDCC77', '#88CCEE', '#882255', '#44AA99', '#999933', '#AA4499'] },
  'tol-vibrant': { label: 'Paul Tol vibrant', kind: 'qualitative', safe: true, note: 'Colour-blind safe, strong colours', colours: ['#0077BB', '#EE7733', '#009988', '#CC3311', '#33BBEE', '#EE3377', '#BBBBBB'] },
  viridis: { label: 'Viridis (sequential)', kind: 'sequential', safe: true, note: 'For series in order (a titration, a temperature series)', colours: ['#440154', '#482878', '#3E4A89', '#31688E', '#26828E', '#1F9E89', '#35B779', '#6DCD59', '#B4DE2C', '#FDE725'] },
  cividis: { label: 'Cividis (sequential)', kind: 'sequential', safe: true, note: 'Sequential, made for colour-vision deficiency', colours: ['#00204D', '#00336F', '#39486B', '#575C6D', '#707173', '#8A8779', '#A69D75', '#C4B56C', '#E4CF5B', '#FFEA46'] },
  greys: { label: 'Greyscale (print)', kind: 'print', safe: true, note: 'Black and greys, with line styles and markers', colours: ['#000000', '#5A5A5A', '#8C8C8C', '#B4B4B4'] },
  classic: { label: 'Classic (not colour-blind safe)', kind: 'qualitative', safe: false, note: 'Red and green side by side', colours: ['#1f77b4', '#d62728', '#2ca02c', '#ff7f0e', '#9467bd', '#8c564b', '#e377c2', '#7f7f7f'] },
}

export const PALETTE_IDS = Object.keys(PALETTES) as PaletteId[]
export const DEFAULT_PALETTE: PaletteId = 'okabe-ito'
export const isPalette = (v: unknown): v is PaletteId => typeof v === 'string' && v in PALETTES

const hex = (h: string) => h.match(/\w\w/g)!.map((x) => parseInt(x, 16))
const toHex = (v: number[]) => `#${v.map((x) => Math.round(x).toString(16).padStart(2, '0')).join('')}`.toUpperCase()

/** A point along a sequential palette, t from 0 to 1 (a map's colour scale). */
export function ramp(id: PaletteId, t: number): string {
  const cs = PALETTES[id].kind === 'qualitative' ? PALETTES.viridis.colours : PALETTES[id].colours
  const x = Math.min(1, Math.max(0, t)) * (cs.length - 1)
  const k = Math.min(cs.length - 2, Math.floor(x))
  const f = x - k
  const a = hex(cs[k])
  const b = hex(cs[k + 1])
  return toHex(a.map((v, i) => v + (b[i] - v) * f))
}

/** The colour of series i of n: in turn for a qualitative palette, spread along a sequential
 * one (so ten titration points run from one end to the other). */
export function colourAt(id: PaletteId, i: number, n = 0): string {
  const p = PALETTES[id] ?? PALETTES[DEFAULT_PALETTE]
  if (p.kind === 'sequential') {
    // the light end of viridis/cividis is hard to see on white: stop at 85 %
    return n > 1 ? ramp(id, (i / (n - 1)) * 0.85) : p.colours[Math.min(3, p.colours.length - 1)]
  }
  return p.colours[i % p.colours.length]
}

/** Line patterns (SVG stroke-dasharray, in units of the line width) and marker shapes. */
export const DASHES = ['', '6 3', '1.5 2.5', '8 3 1.5 3', '3 3', '10 3 1.5 3 1.5 3']
export const MARKERS = ['circle', 'square', 'triangle', 'diamond', 'down', 'cross'] as const
export type Marker = (typeof MARKERS)[number]

export type SeriesStyle = { colour: string; dash: string; marker: Marker }

/** Colour, line pattern and marker of series i of n. Without shapes every line is solid and
 * every marker a circle; with them (always for greyscale) both cycle, offset from the colour
 * cycle so two series never share all three. */
export function seriesStyle(id: PaletteId, i: number, n = 0, shapes = false): SeriesStyle {
  const p = PALETTES[id] ?? PALETTES[DEFAULT_PALETTE]
  const on = shapes || p.kind === 'print'
  return {
    colour: colourAt(id, i, n),
    dash: on ? DASHES[i % DASHES.length] : '',
    marker: on ? MARKERS[i % MARKERS.length] : 'circle',
  }
}

/** A dash pattern scaled to the line width, for stroke-dasharray ("" = solid). */
export const dashArray = (dash: string, width: number) => (dash ? dash.split(' ').map((v) => +(Number(v) * Math.max(1, width)).toFixed(2)).join(' ') : '')

/** SVG markup of a marker centred at (x, y), radius r. */
export function markerSvg(shape: Marker, x: number, y: number, r: number, colour: string): string {
  const f = (v: number) => v.toFixed(2)
  switch (shape) {
    case 'square': return `<rect x="${f(x - r * 0.85)}" y="${f(y - r * 0.85)}" width="${f(r * 1.7)}" height="${f(r * 1.7)}" fill="${colour}"/>`
    case 'triangle': return `<path d="M${f(x)},${f(y - r * 1.1)}L${f(x + r)},${f(y + r * 0.75)}L${f(x - r)},${f(y + r * 0.75)}Z" fill="${colour}"/>`
    case 'down': return `<path d="M${f(x)},${f(y + r * 1.1)}L${f(x + r)},${f(y - r * 0.75)}L${f(x - r)},${f(y - r * 0.75)}Z" fill="${colour}"/>`
    case 'diamond': return `<path d="M${f(x)},${f(y - r * 1.2)}L${f(x + r)},${f(y)}L${f(x)},${f(y + r * 1.2)}L${f(x - r)},${f(y)}Z" fill="${colour}"/>`
    case 'cross': return `<path d="M${f(x - r)},${f(y - r)}L${f(x + r)},${f(y + r)}M${f(x - r)},${f(y + r)}L${f(x + r)},${f(y - r)}" stroke="${colour}" stroke-width="${f(Math.max(1.2, r * 0.45))}" fill="none"/>`
    default: return `<circle cx="${f(x)}" cy="${f(y)}" r="${f(r)}" fill="${colour}"/>`
  }
}

// --- the user's choice -------------------------------------------------------------------------

const LS = 'chemtlab.chart'
const STANDALONE = new QueryClient()
type Saved = { palette: PaletteId; shapes: boolean }

function local(): Partial<Saved> {
  try {
    return JSON.parse(localStorage.getItem(LS) ?? '{}') as Partial<Saved>
  } catch {
    return {}
  }
}

/** The palette and shapes chosen, from the account (else this browser, else the default). */
export function chartChoice(me: Me | undefined | null): Saved {
  const p = me?.preferences ?? {}
  const l = local()
  const palette = isPalette(p.chart_palette) ? p.chart_palette : isPalette(l.palette) ? l.palette : DEFAULT_PALETTE
  const shapes = typeof p.chart_shapes === 'boolean' ? p.chart_shapes : typeof l.shapes === 'boolean' ? l.shapes : false
  return { palette, shapes }
}

/** The chart colours of the signed-in person, and a setter that saves them with the account
 * (and in this browser, so a page that cannot reach the server still keeps them). */
export function useChartPalette() {
  // a chart drawn outside the app (a test, an export) has no query client: this browser's
  // choice then, nothing fetched
  const ctx = useContext(QueryClientContext)
  const qc = ctx ?? STANDALONE
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/api/me/'), staleTime: 60_000, enabled: !!ctx }, qc)
  const choice = chartChoice(me.data)
  const save = useCallback(async (next: Partial<Saved>) => {
    const merged = { ...chartChoice(qc.getQueryData<Me>(['me'])), ...next }
    try {
      localStorage.setItem(LS, JSON.stringify(merged))
    } catch {
      // private browsing: the account still keeps it
    }
    const cur = qc.getQueryData<Me>(['me'])
    if (cur) qc.setQueryData<Me>(['me'], { ...cur, preferences: { ...(cur.preferences ?? {}), chart_palette: merged.palette, chart_shapes: merged.shapes } })
    if (!ctx) return
    try {
      const m = await patch<Me>('/api/me/', { preferences: { chart_palette: merged.palette, chart_shapes: merged.shapes } })
      qc.setQueryData(['me'], m)
    } catch {
      // kept in this browser; the account is updated next time
    }
  }, [qc, ctx])
  // greyscale always varies line styles and markers
  return { ...choice, shapes: choice.shapes || PALETTES[choice.palette].kind === 'print', setPalette: (palette: PaletteId) => save({ palette }), setShapes: (shapes: boolean) => save({ shapes }), style: (i: number, n = 0) => seriesStyle(choice.palette, i, n, choice.shapes) }
}
