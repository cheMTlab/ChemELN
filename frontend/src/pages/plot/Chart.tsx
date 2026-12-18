/** The Plot chart: a standalone SVG (literal colours and fonts, so the exported file looks the
 * same anywhere) with reversed and log axes, a second y axis, an optional residuals panel,
 * peak labels and shaded regions. Long traces are thinned to a min/max pair per pixel. */
import { forwardRef } from 'react'

import { dashArray, type Marker as Shape, markerSvg, type RampId } from '../../components/chartPalette'

export type Trace = {
  id: string
  name: string
  x: number[]
  y: number[]
  colour: string
  axis?: 'y2'
  mode?: 'line' | 'points' | 'both'
  dash?: boolean
  /** a line pattern (chartPalette DASHES) and a marker, so series differ without colour */
  pattern?: string
  marker?: Shape
  width?: number
  legend?: boolean
}
export type Marker = { x: number; y: number; label: string; colour?: string; axis?: 'y2' }
export type Region = { from: number; to: number; label?: string }

export type Style = {
  width: number
  height: number
  font: number
  fontFamily: string
  line: number
  legend: 'tr' | 'tl' | 'br' | 'bl' | 'off'
  grid: boolean
  frame: 'box' | 'axes'
  ticksIn: boolean
  hideYValues: boolean
  title: string
  /** the site palette's id (the account's choice), and how series take its colours */
  palette: string
  sequence: RampId | 'palette'
  /** vary line patterns and markers from series to series */
  shapes: boolean
}

export const DEFAULT_STYLE: Style = {
  width: 900, height: 560, font: 15, fontFamily: 'Arial, Helvetica, sans-serif', line: 1.6,
  legend: 'tr', grid: false, frame: 'box', ticksIn: false, hideYValues: false, title: '', palette: 'default', sequence: 'palette', shapes: false,
}


export type ChartSpec = {
  traces: Trace[]
  xLabel: string
  yLabel: string
  y2Label?: string
  reverseX?: boolean
  logY?: boolean
  logX?: boolean
  xRange?: [number, number]
  yRange?: [number, number]
  markers?: Marker[]
  regions?: Region[]
  residuals?: Trace[]
  residualLabel?: string
  style: Style
}

// --- scales and ticks ---------------------------------------------------------------------

export function niceTicks(lo: number, hi: number, n = 6): number[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return []
  if (lo === hi) { lo -= 1; hi += 1 }
  const span = hi - lo
  const raw = span / n
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= n) ?? 10 * mag
  const out: number[] = []
  for (let k = Math.ceil(lo / step); k * step <= hi + step * 1e-9; k++) out.push(k === 0 ? 0 : +(k * step).toPrecision(12))
  return out
}

function logTicks(lo: number, hi: number): number[] {
  const out: number[] = []
  for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++) if (10 ** e >= lo * 0.999 && 10 ** e <= hi * 1.001) out.push(10 ** e)
  return out
}

export function fmtTick(v: number, step: number): string {
  if (v === 0) return '0'
  const a = Math.abs(v)
  if (a >= 1e5 || a < 1e-3) {
    const e = Math.floor(Math.log10(a))
    const m = v / 10 ** e
    return `${Math.abs(m - 1) < 1e-9 ? '' : `${+m.toFixed(2)}×`}10${sup(e)}`
  }
  const d = Math.max(0, Math.min(6, -Math.floor(Math.log10(step) + 1e-9)))
  return v.toFixed(d).replace('-', '−')
}
const SUP: Record<string, string> = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' }
const sup = (n: number) => String(n).split('').map((c) => SUP[c] ?? c).join('')

/** At most two points (the min and the max, in order) per pixel column. */
export function decimate(x: number[], y: number[], px: (v: number) => number, cols: number): [number[], number[]] {
  if (x.length <= cols * 4) return [x, y]
  const ox: number[] = []
  const oy: number[] = []
  let col = NaN
  let iMin = -1
  let iMax = -1
  const flush = () => {
    if (iMin < 0) return
    const [a, b] = iMin < iMax ? [iMin, iMax] : [iMax, iMin]
    ox.push(x[a]); oy.push(y[a])
    if (b !== a) { ox.push(x[b]); oy.push(y[b]) }
  }
  for (let i = 0; i < x.length; i++) {
    if (!Number.isFinite(y[i])) continue
    const c = Math.floor(px(x[i]))
    if (c !== col) { flush(); col = c; iMin = i; iMax = i; continue }
    if (y[i] < y[iMin]) iMin = i
    if (y[i] > y[iMax]) iMax = i
  }
  flush()
  return [ox, oy]
}

function extent(traces: Trace[], key: 'x' | 'y', log: boolean, within?: [number, number]): [number, number] {
  let lo = Infinity
  let hi = -Infinity
  for (const t of traces) {
    for (let i = 0; i < t.x.length; i++) {
      const v = t[key][i]
      if (!Number.isFinite(v) || (log && v <= 0)) continue
      if (within && (t.x[i] < Math.min(...within) || t.x[i] > Math.max(...within))) continue
      if (v < lo) lo = v
      if (v > hi) hi = v
    }
  }
  if (lo === Infinity) return [0, 1]
  return [lo, hi]
}

const safeColour = (c: string) => (/^#[0-9a-f]{3,8}$/i.test(c) ? c : '#000000')
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The chart as SVG markup: the page shows it and the exports write it, so they match. */
export function chartSvg(spec: ChartSpec): string {
  const S = spec.style
  const W = S.width
  const H = S.height
  const f = S.font
  const traces = spec.traces.filter((t) => t.x.length).map((t) => ({ ...t, colour: safeColour(t.colour) }))
  const left = traces.filter((t) => t.axis !== 'y2')
  const right = traces.filter((t) => t.axis === 'y2')
  // ranges
  let [x0, x1] = spec.xRange ?? extent(traces, 'x', !!spec.logX)
  if (!spec.xRange && !spec.logX) { const pad = 0; x0 -= pad; x1 += pad }
  const yr = (ts: Trace[], fixed?: [number, number]): [number, number] => {
    if (fixed) return fixed
    let [a, b] = extent(ts, 'y', !!spec.logY, [x0, x1])
    if (spec.logY) return [a / 1.5, b * 1.5]
    const pad = (b - a || Math.abs(b) || 1) * 0.05
    a -= pad; b += pad
    return [a, b]
  }
  const [y0, y1] = yr(left, spec.yRange)
  const [z0, z1] = right.length ? yr(right) : [0, 1]
  const xt = spec.logX ? logTicks(x0, x1) : niceTicks(x0, x1, Math.max(3, Math.round(W / 130)))
  const yt = spec.logY ? logTicks(y0, y1) : niceTicks(y0, y1, Math.max(3, Math.round(H / 90)))
  const zt = niceTicks(z0, z1, Math.max(3, Math.round(H / 90)))
  const xStep = xt[1] - xt[0] || 1
  const yStep = yt[1] - yt[0] || 1
  const zStep = zt[1] - zt[0] || 1
  const yLab = yt.map((v) => (spec.logY ? fmtTick(v, v) : fmtTick(v, yStep)))
  const zLab = zt.map((v) => fmtTick(v, zStep))
  const cw = f * 0.56
  const mL = S.hideYValues ? f * 2.2 : Math.max(...yLab.map((s) => s.length), 2) * cw + f * 2.6
  const mR = right.length ? Math.max(...zLab.map((s) => s.length), 2) * cw + f * 2.6 : f * 1.2
  const mT = S.title ? f * 2.4 : f * 0.9
  const mB = f * 3.4
  const resH = spec.residuals?.length ? Math.round((H - mT - mB) * 0.22) : 0
  const gap = resH ? f * 0.8 : 0
  const pw = W - mL - mR
  const ph = H - mT - mB - resH - gap
  const lx = (v: number) => (spec.logX ? Math.log10(v) : v)
  const X = (v: number) => {
    const t = (lx(v) - lx(x0)) / (lx(x1) - lx(x0) || 1)
    return mL + (spec.reverseX ? 1 - t : t) * pw
  }
  const ly = (v: number) => (spec.logY ? Math.log10(Math.max(v, 1e-300)) : v)
  const Y = (v: number) => mT + ph - ((ly(v) - ly(y0)) / (ly(y1) - ly(y0) || 1)) * ph
  const Z = (v: number) => mT + ph - ((v - z0) / (z1 - z0 || 1)) * ph
  const tick = S.ticksIn ? -6 : 6
  const out: string[] = []
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${esc(S.fontFamily)}" font-size="${f}">`)
  out.push(`<rect width="${W}" height="${H}" fill="#ffffff"/>`)
  out.push(`<defs><clipPath id="plotclip"><rect x="${mL}" y="${mT}" width="${pw}" height="${ph}"/></clipPath><clipPath id="resclip"><rect x="${mL}" y="${mT + ph + gap}" width="${pw}" height="${resH}"/></clipPath></defs>`)
  if (S.title) out.push(`<text x="${mL + pw / 2}" y="${f * 1.5}" text-anchor="middle" font-weight="bold">${esc(S.title)}</text>`)
  // regions (integrals)
  for (const r of spec.regions ?? []) {
    const a = X(r.from)
    const b = X(r.to)
    out.push(`<rect x="${Math.min(a, b)}" y="${mT}" width="${Math.abs(b - a)}" height="${ph}" fill="#0072B2" fill-opacity="0.08" clip-path="url(#plotclip)"/>`)
    if (r.label) out.push(`<text x="${(a + b) / 2}" y="${mT + ph - 4}" text-anchor="middle" font-size="${f * 0.8}" fill="#0b4f80">${esc(r.label)}</text>`)
  }
  // grid and ticks
  const inX = (v: number) => v >= Math.min(x0, x1) - 1e-12 && v <= Math.max(x0, x1) + 1e-12
  for (const v of xt.filter(inX)) {
    const px = X(v)
    if (S.grid) out.push(`<line x1="${px}" x2="${px}" y1="${mT}" y2="${mT + ph}" stroke="#e5e5e5"/>`)
    const yb = mT + ph + gap + resH
    out.push(`<line x1="${px}" x2="${px}" y1="${yb}" y2="${yb + tick}" stroke="#000"/>`)
    out.push(`<text x="${px}" y="${yb + Math.max(tick, 0) + f * 1.15}" text-anchor="middle">${spec.logX ? fmtTick(v, v) : fmtTick(v, xStep)}</text>`)
  }
  yt.forEach((v, i) => {
    if (v < Math.min(y0, y1) || v > Math.max(y0, y1)) return
    const py = Y(v)
    if (S.grid) out.push(`<line x1="${mL}" x2="${mL + pw}" y1="${py}" y2="${py}" stroke="#e5e5e5"/>`)
    if (S.hideYValues) return
    out.push(`<line x1="${mL}" x2="${mL - tick}" y1="${py}" y2="${py}" stroke="#000"/>`)
    out.push(`<text x="${mL - Math.max(tick, 0) - 4}" y="${py + f * 0.35}" text-anchor="end">${yLab[i]}</text>`)
  })
  if (right.length) zt.forEach((v, i) => {
    if (v < z0 || v > z1) return
    const py = Z(v)
    out.push(`<line x1="${mL + pw}" x2="${mL + pw + tick}" y1="${py}" y2="${py}" stroke="#000"/>`)
    out.push(`<text x="${mL + pw + Math.max(tick, 0) + 4}" y="${py + f * 0.35}">${zLab[i]}</text>`)
  })
  // frame
  if (S.frame === 'box') out.push(`<rect x="${mL}" y="${mT}" width="${pw}" height="${ph}" fill="none" stroke="#000" stroke-width="1.2"/>`)
  else {
    out.push(`<line x1="${mL}" x2="${mL + pw}" y1="${mT + ph}" y2="${mT + ph}" stroke="#000" stroke-width="1.2"/>`)
    if (!S.hideYValues) out.push(`<line x1="${mL}" x2="${mL}" y1="${mT}" y2="${mT + ph}" stroke="#000" stroke-width="1.2"/>`)
    if (right.length) out.push(`<line x1="${mL + pw}" x2="${mL + pw}" y1="${mT}" y2="${mT + ph}" stroke="#000" stroke-width="1.2"/>`)
  }
  // axis titles
  const yb = mT + ph + gap + resH
  out.push(`<text x="${mL + pw / 2}" y="${yb + f * 2.75}" text-anchor="middle">${esc(spec.xLabel)}</text>`)
  out.push(`<text transform="translate(${f * 1.05},${mT + ph / 2}) rotate(-90)" text-anchor="middle">${esc(spec.yLabel)}</text>`)
  if (right.length && spec.y2Label) out.push(`<text transform="translate(${W - f * 0.6},${mT + ph / 2}) rotate(90)" text-anchor="middle">${esc(spec.y2Label)}</text>`)
  // traces
  const path = (t: Trace, sy: (v: number) => number) => {
    const [dx, dy] = decimate(t.x, t.y, X, pw)
    let d = ''
    let pen = false
    for (let i = 0; i < dx.length; i++) {
      const ok = Number.isFinite(dy[i]) && (!spec.logY || dy[i] > 0) && (!spec.logX || dx[i] > 0)
      if (!ok) { pen = false; continue }
      d += `${pen ? 'L' : 'M'}${X(dx[i]).toFixed(2)},${sy(dy[i]).toFixed(2)}`
      pen = true
    }
    return d
  }
  const draw = (t: Trace, sy: (v: number) => number, clip: string) => {
    const w = t.width ?? S.line
    const mode = t.mode ?? 'line'
    const da = dashArray(t.pattern ?? (t.dash ? '4 3' : ''), w)
    if (mode !== 'points') out.push(`<path d="${path(t, sy)}" fill="none" stroke="${t.colour}" stroke-width="${w}" stroke-linejoin="round"${da ? ` stroke-dasharray="${da}"` : ''} clip-path="url(#${clip})"/>`)
    const ok = (i: number) => Number.isFinite(t.y[i]) && (!spec.logY || t.y[i] > 0) && X(t.x[i]) >= mL && X(t.x[i]) <= mL + pw
    const dot = (i: number) => `<g clip-path="url(#${clip})">${markerSvg(t.marker ?? 'circle', X(t.x[i]), sy(t.y[i]), f * 0.28, t.colour)}</g>`
    if (mode !== 'line') {
      for (let i = 0; i < t.x.length; i++) if (ok(i)) out.push(dot(i))
    } else if (S.shapes && t.marker && t.legend !== false) {
      // a line with its marker every so often, offset per series so markers do not pile up
      const inView = t.x.map((_, i) => i).filter(ok)
      const every = Math.max(1, Math.floor(inView.length / 9))
      const start = Math.floor(every * (((t.marker.length * 7) % 10) / 10))
      for (let k = start; k < inView.length; k += every) out.push(dot(inView[k]))
    }
  }
  for (const t of left) draw(t, Y, 'plotclip')
  for (const t of right) draw(t, Z, 'plotclip')
  // markers (peak labels)
  for (const m of spec.markers ?? []) {
    const px = X(m.x)
    const py = (m.axis === 'y2' ? Z : Y)(m.y)
    if (px < mL || px > mL + pw) continue
    out.push(`<line x1="${px}" x2="${px}" y1="${py - 4}" y2="${py - 12}" stroke="${m.colour ?? '#444'}"/>`)
    out.push(`<text transform="translate(${px + f * 0.3},${py - 15}) rotate(-90)" font-size="${f * 0.72}" fill="${m.colour ?? '#222'}">${esc(m.label)}</text>`)
  }
  // residuals panel
  if (resH && spec.residuals) {
    const rt = spec.residuals
    const [r0, r1] = extent(rt, 'y', false, [x0, x1])
    const m = Math.max(Math.abs(r0), Math.abs(r1)) || 1
    const top = mT + ph + gap
    const R = (v: number) => top + resH / 2 - (v / m) * (resH / 2)
    out.push(`<rect x="${mL}" y="${top}" width="${pw}" height="${resH}" fill="none" stroke="#000" stroke-width="1.2"/>`)
    out.push(`<line x1="${mL}" x2="${mL + pw}" y1="${R(0)}" y2="${R(0)}" stroke="#999"/>`)
    const rTicks = [-m, 0, m].map((v) => +v.toPrecision(2))
    for (const v of rTicks) out.push(`<text x="${mL - 4}" y="${R(v) + f * 0.3}" text-anchor="end" font-size="${f * 0.8}">${fmtTick(v, Math.abs(v) || 1)}</text>`)
    if (spec.residualLabel) out.push(`<text transform="translate(${f * 1.05},${top + resH / 2}) rotate(-90)" text-anchor="middle" font-size="${f * 0.8}">${esc(spec.residualLabel)}</text>`)
    for (const t of rt) {
      const [dx, dy] = decimate(t.x, t.y, X, pw)
      out.push(`<path d="${dx.map((v, i) => `${i ? 'L' : 'M'}${X(v).toFixed(2)},${R(dy[i]).toFixed(2)}`).join('')}" fill="none" stroke="${t.colour}" stroke-width="0.8" clip-path="url(#resclip)"/>`)
    }
  }
  // legend
  const named = traces.filter((t) => t.legend !== false && t.name)
  if (S.legend !== 'off' && named.length) {
    const lw = Math.min(pw * 0.6, Math.max(...named.map((t) => t.name.length)) * cw * 0.95 + f * 3)
    const lh = named.length * f * 1.35 + f * 0.5
    const lxp = S.legend.endsWith('r') ? mL + pw - lw - 8 : mL + 8
    const lyp = S.legend.startsWith('t') ? mT + 8 : mT + ph - lh - 8
    out.push(`<rect x="${lxp}" y="${lyp}" width="${lw}" height="${lh}" fill="#ffffff" fill-opacity="0.85" stroke="#cccccc"/>`)
    named.forEach((t, i) => {
      const yy = lyp + f * 0.95 + i * f * 1.35
      const lwid = Math.max(2, t.width ?? S.line)
      const lda = dashArray(t.pattern ?? (t.dash ? '4 3' : ''), Math.min(lwid, 2))
      if ((t.mode ?? 'line') !== 'points') out.push(`<line x1="${lxp + f * 0.4}" x2="${lxp + f * 1.9}" y1="${yy - f * 0.3}" y2="${yy - f * 0.3}" stroke="${t.colour}" stroke-width="${lwid}"${lda ? ` stroke-dasharray="${lda}"` : ''}/>`)
      if ((t.mode ?? 'line') !== 'line' || (S.shapes && t.marker)) out.push(markerSvg(t.marker ?? 'circle', lxp + f * 1.15, yy - f * 0.3, f * 0.28, t.colour))
      out.push(`<text x="${lxp + f * 2.4}" y="${yy}" font-size="${f * 0.85}">${esc(t.name.length > 60 ? `${t.name.slice(0, 58)}…` : t.name)}</text>`)
    })
  }
  out.push('</svg>')
  return out.join('')
}

/** The chart on the page: the same markup the exports write, scaled to fit its box. */
export const Chart = forwardRef<HTMLDivElement, { spec: ChartSpec }>(function Chart({ spec }, ref) {
  return (
    <div
      ref={ref}
      style={{ width: '100%', aspectRatio: `${spec.style.width} / ${spec.style.height}`, border: '1px solid var(--mantine-color-gray-3)', borderRadius: 4, overflow: 'hidden', background: '#fff' }}
      // the markup is built here from numbers and escaped text, never from raw file content
      dangerouslySetInnerHTML={{ __html: chartSvg(spec).replace('<svg ', '<svg style="width:100%;height:100%;display:block" ') }}
    />
  )
})
