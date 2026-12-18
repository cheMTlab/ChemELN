/** Charts in the site palette (sectionColors.ts: the palette chosen on the account page). Every
 * chart (Plot, the Studio's energy profiles, scans, rotation curves and spectra, 2D maps, the TS
 * finder's 3D highlights) takes its series colours, tones and colour scale from there, so a
 * colour-blind safe palette makes them all safe at once. Line styles and markers can cycle with
 * the colours (always with High contrast), so series stay apart without colour. */
import { QueryClient, QueryClientContext, useQuery } from '@tanstack/react-query'
import { useCallback, useContext } from 'react'

import { api, type Me, patch } from '../api/client'
import { type Palette, PALETTES, paletteById, paletteOf } from './sectionColors'

/** Sequential scales: a map's colours, or series in order (a titration, a temperature run). */
export const RAMPS: Record<'viridis' | 'cividis' | 'greys', string[]> = {
  viridis: ['#440154', '#482878', '#3E4A89', '#31688E', '#26828E', '#1F9E89', '#35B779', '#6DCD59', '#B4DE2C', '#FDE725'],
  cividis: ['#00204D', '#00336F', '#39486B', '#575C6D', '#707173', '#8A8779', '#A69D75', '#C4B56C', '#E4CF5B', '#FFEA46'],
  greys: ['#000000', '#262626', '#404040', '#595959', '#737373', '#8C8C8C', '#A6A6A6', '#BFBFBF', '#D9D9D9', '#EDEDED'],
}
export type RampId = keyof typeof RAMPS
export const isRamp = (v: unknown): v is RampId => typeof v === 'string' && v in RAMPS

const hex = (h: string) => h.match(/\w\w/g)!.map((x) => parseInt(x, 16))
const toHex = (v: number[]) => `#${v.map((x) => Math.round(x).toString(16).padStart(2, '0')).join('')}`.toUpperCase()

/** A point along a sequential scale, t from 0 (dark) to 1 (light). */
export function ramp(id: RampId, t: number): string {
  const cs = RAMPS[id] ?? RAMPS.viridis
  const x = Math.min(1, Math.max(0, t)) * (cs.length - 1)
  const k = Math.min(cs.length - 2, Math.floor(x))
  const f = x - k
  const a = hex(cs[k])
  const b = hex(cs[k + 1])
  return toHex(a.map((v, i) => v + (b[i] - v) * f))
}

const pal = (p: Palette | string): Palette => (typeof p === 'string' ? paletteById(p) ?? PALETTES[0] : p)

/** The colour of series i of n: the palette's series in turn, or spread along a sequential scale
 * (stopping at 85 %, where viridis and cividis get too light to see on white). */
export function colourAt(p: Palette | string, i: number, n = 0, sequence?: RampId | 'palette'): string {
  if (sequence && sequence !== 'palette') return n > 1 ? ramp(sequence, (i / (n - 1)) * 0.85) : ramp(sequence, 0.3)
  const cs = pal(p).series
  return cs[i % cs.length]
}

/** Line patterns (SVG stroke-dasharray, in units of the line width) and marker shapes. */
export const DASHES = ['', '6 3', '1.5 2.5', '8 3 1.5 3', '3 3', '10 3 1.5 3 1.5 3']
export const MARKERS = ['circle', 'square', 'triangle', 'diamond', 'down', 'cross'] as const
export type Marker = (typeof MARKERS)[number]
export type SeriesStyle = { colour: string; dash: string; marker: Marker }

/** Colour, line pattern and marker of series i of n. Without shapes every line is solid and every
 * marker a circle; with them (always for High contrast) both cycle with the colour. */
export function seriesStyle(p: Palette | string, i: number, n = 0, shapes = false, sequence?: RampId | 'palette'): SeriesStyle {
  const on = shapes || !!pal(p).shapes
  return { colour: colourAt(p, i, n, sequence), dash: on ? DASHES[i % DASHES.length] : '', marker: on ? MARKERS[i % MARKERS.length] : 'circle' }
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

const STANDALONE = new QueryClient()

/** The signed-in person's palette for charts: its series, tones and scale, whether line styles
 * and markers vary (`chart_shapes`, always on for High contrast), and a setter for that. Works
 * outside the app too (a test, an export): the default palette then. */
export function useChartPalette() {
  const ctx = useContext(QueryClientContext)
  const qc = ctx ?? STANDALONE
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/api/me/'), staleTime: 60_000, enabled: !!ctx }, qc)
  const palette = paletteOf(me.data)
  const shapes = me.data?.preferences?.chart_shapes === true || !!palette.shapes
  const setShapes = useCallback(async (on: boolean) => {
    const cur = qc.getQueryData<Me>(['me'])
    if (cur) qc.setQueryData<Me>(['me'], { ...cur, preferences: { ...(cur.preferences ?? {}), chart_shapes: on } })
    if (ctx) qc.setQueryData(['me'], await patch<Me>('/api/me/', { preferences: { chart_shapes: on } }))
  }, [qc, ctx])
  return {
    palette,
    tones: palette.tones,
    shapes,
    setShapes,
    style: (i: number, n = 0) => seriesStyle(palette, i, n, shapes),
    colour: (i: number) => colourAt(palette, i),
  }
}
