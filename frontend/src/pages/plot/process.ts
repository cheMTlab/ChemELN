/** Processing steps on a series (each listed and undoable) and the operations that make new
 * series (average, subtract). Every step is a pure function of the data before it. */
import { kindDefaults } from './recognise'
import type { Processed, Series, Step } from './types'

export const HC_EV_NM = 1239.84193 // eV·nm

/** Linear interpolation of (x, y) at xi; NaN outside the data. x may run either way. */
export function interp(x: number[], y: number[], xi: number): number {
  const n = x.length
  if (n < 2) return NaN
  const up = x[n - 1] > x[0]
  let lo = 0
  let hi = n - 1
  if ((up && (xi < x[0] || xi > x[n - 1])) || (!up && (xi > x[0] || xi < x[n - 1]))) return NaN
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1
    if ((x[m] <= xi) === up) lo = m
    else hi = m
  }
  const t = x[hi] === x[lo] ? 0 : (xi - x[lo]) / (x[hi] - x[lo])
  return y[lo] + t * (y[hi] - y[lo])
}

/** Area under y between lo and hi (trapezoids; any order of x). */
export function integrate(x: number[], y: number[], lo = -Infinity, hi = Infinity): number {
  const [a, b] = lo < hi ? [lo, hi] : [hi, lo]
  let s = 0
  for (let i = 1; i < x.length; i++) {
    const x0 = Math.max(Math.min(x[i - 1], x[i]), a)
    const x1 = Math.min(Math.max(x[i - 1], x[i]), b)
    if (x1 <= x0) continue
    s += (x1 - x0) * (interp([x[i - 1], x[i]], [y[i - 1], y[i]], x0) + interp([x[i - 1], x[i]], [y[i - 1], y[i]], x1)) / 2
  }
  return s
}

const inRange = (v: number, a: number, b: number) => v >= Math.min(a, b) && v <= Math.max(a, b)
const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / (v.length || 1)

/** Savitzky–Golay smoothing (polynomial of `order` over an odd `window` of points). */
export function savgol(y: number[], window: number, order = 2): number[] {
  const w = Math.max(3, window | 1)
  const h = (w - 1) >> 1
  const p = Math.min(order, w - 1)
  // coefficients of the central point: least-squares fit of a polynomial, value at 0
  const A: number[][] = []
  for (let i = -h; i <= h; i++) A.push(Array.from({ length: p + 1 }, (_, k) => i ** k))
  const AtA = Array.from({ length: p + 1 }, (_, r) => Array.from({ length: p + 1 }, (_, c) => A.reduce((s, row) => s + row[r] * row[c], 0)))
  const inv = invert(AtA)
  const coef = A.map((row) => row.reduce((s, v, k) => s + inv[0][k] * v, 0))
  return y.map((_, i) => {
    let s = 0
    for (let j = -h; j <= h; j++) s += coef[j + h] * y[Math.min(y.length - 1, Math.max(0, i + j))]
    return s
  })
}

export function invert(M: number[][]): number[][] {
  const n = M.length
  const a = M.map((r, i) => [...r, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))])
  for (let c = 0; c < n; c++) {
    let piv = c
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[piv][c])) piv = r
    ;[a[c], a[piv]] = [a[piv], a[c]]
    const d = a[c][c] || 1e-300
    for (let k = 0; k < 2 * n; k++) a[c][k] /= d
    for (let r = 0; r < n; r++) {
      if (r === c) continue
      const f = a[r][c]
      if (f) for (let k = 0; k < 2 * n; k++) a[r][k] -= f * a[c][k]
    }
  }
  return a.map((r) => r.slice(n))
}

/** x in one unit → another: nm, cm⁻¹, eV (all wavelength-like axes). */
export function convertX(v: number, from: string, to: string): number {
  if (from === to) return v
  const nm = from === 'nm' ? v : from === 'cm⁻¹' ? 1e7 / v : from === 'eV' ? HC_EV_NM / v : NaN
  return to === 'nm' ? nm : to === 'cm⁻¹' ? 1e7 / nm : to === 'eV' ? HC_EV_NM / nm : NaN
}
const X_LABEL: Record<string, string> = { nm: 'Wavelength', 'cm⁻¹': 'Wavenumber', eV: 'Energy' }

/** One step on processed data. */
export function applyStep(d: Processed, s: Step): Processed {
  const P = s.params
  const x = d.x
  let y = d.y
  const num = (k: string, def = 0) => (P[k] === undefined || P[k] === '' ? def : Number(P[k]))
  switch (s.op) {
    case 'normalise': {
      const mode = String(P.mode ?? 'max')
      if (mode === 'max') { const m = Math.max(...y.map(Math.abs)); return { ...d, y: y.map((v) => v / (m || 1)), yLabel: `${d.yLabel} (norm.)`, yUnit: '' } }
      if (mode === 'minmax') { const lo = Math.min(...y); const hi = Math.max(...y); return { ...d, y: y.map((v) => (v - lo) / (hi - lo || 1)), yLabel: `${d.yLabel} (norm.)`, yUnit: '' } }
      if (mode === 'area') { const a = Math.abs(integrate(x, y)); return { ...d, y: y.map((v) => v / (a || 1)), yLabel: `${d.yLabel} (area-norm.)`, yUnit: '' } }
      if (mode === 'at') { const v0 = interp(x, y, num('at')); return { ...d, y: y.map((v) => v / (v0 || 1)), yLabel: `${d.yLabel} (norm. at ${num('at')})`, yUnit: '' } }
      return d
    }
    case 'baseline': {
      const a1 = num('from1', x[0]); const a2 = num('to1', x[Math.min(10, x.length - 1)])
      const r1 = x.map((v, i) => [v, y[i]]).filter(([v]) => inRange(v, a1, a2))
      if (String(P.mode ?? 'constant') === 'linear') {
        const b1 = num('from2', x[x.length - 11] ?? x[0]); const b2 = num('to2', x[x.length - 1])
        const r2 = x.map((v, i) => [v, y[i]]).filter(([v]) => inRange(v, b1, b2))
        const [xa, ya] = [mean(r1.map((p) => p[0])), mean(r1.map((p) => p[1]))]
        const [xb, yb] = [mean(r2.map((p) => p[0])), mean(r2.map((p) => p[1]))]
        const m = xb === xa ? 0 : (yb - ya) / (xb - xa)
        y = y.map((v, i) => v - (ya + m * (x[i] - xa)))
      } else {
        const c = r1.length ? mean(r1.map((p) => p[1])) : Math.min(...y)
        y = y.map((v) => v - c)
      }
      return { ...d, y }
    }
    case 'smooth':
      return { ...d, y: String(P.mode ?? 'sg') === 'mean' ? movingMean(y, num('window', 5)) : savgol(y, num('window', 9), num('order', 2)) }
    case 'crop': {
      const lo = num('min', -Infinity); const hi = num('max', Infinity)
      const keep = x.map((v) => inRange(v, lo, hi))
      return { ...d, x: x.filter((_, i) => keep[i]), y: y.filter((_, i) => keep[i]) }
    }
    case 'derivative': {
      let yy = y
      for (let k = 0; k < (num('order', 1) === 2 ? 2 : 1); k++) yy = yy.map((_, i) => { const a = Math.max(0, i - 1); const b = Math.min(yy.length - 1, i + 1); return (yy[b] - yy[a]) / (x[b] - x[a] || 1) })
      return { ...d, y: yy, yLabel: `d${num('order', 1) === 2 ? '²' : ''}${d.yLabel}/d${d.xLabel}${num('order', 1) === 2 ? '²' : ''}`, yUnit: '' }
    }
    case 'scale':
      return { ...d, y: y.map((v) => v * num('factor', 1) + num('offset', 0)) }
    case 'shiftx':
      // NMR referencing: move every point by `by` (a peak at p set to q: by = q − p)
      return { ...d, x: x.map((v) => v + num('by')) }
    case 'scalex':
      // channels to time, or minutes to seconds
      return { ...d, x: x.map((v) => v * num('factor', 1)), xUnit: String(P.unit ?? d.xUnit), xLabel: String(P.label ?? d.xLabel) }
    case 'convertx': {
      const to = String(P.to)
      const from = d.xUnit
      if (!['nm', 'cm⁻¹', 'eV'].includes(from) || from === to) return d
      const nx = x.map((v) => convertX(v, from, to))
      // an intensity per unit wavelength becomes one per unit energy: × λ² (Jacobian)
      if (P.jacobian) {
        const lam = x.map((v) => convertX(v, from, 'nm'))
        const yy = y.map((v, i) => v * lam[i] ** 2)
        const m = Math.max(...y.map(Math.abs)) / Math.max(...yy.map(Math.abs))
        y = yy.map((v) => v * m)
      }
      return { ...d, x: nx, y, xUnit: to, xLabel: X_LABEL[to] }
    }
    case 'toabsorbance': {
      const pct = d.yUnit === '%T' || Math.max(...y) > 2
      return { ...d, y: y.map((v) => -Math.log10(Math.max(1e-6, pct ? v / 100 : v))), yLabel: 'Absorbance', yUnit: '' }
    }
    case 'totransmittance':
      return { ...d, y: y.map((v) => 100 * 10 ** -v), yLabel: 'Transmittance', yUnit: '%T' }
    case 'todeltaeps': {
      // Δε (M⁻¹ cm⁻¹) = θ (mdeg) / (32980 · c (M) · l (cm))
      const c = num('conc', 1e-5); const l = num('path', 1)
      return { ...d, y: y.map((v) => v / (32980 * c * l)), yLabel: 'Δε', yUnit: 'M⁻¹ cm⁻¹' }
    }
    case 'toepsilon': {
      const c = num('conc', 1e-5); const l = num('path', 1)
      return { ...d, y: y.map((v) => v / (c * l)), yLabel: 'ε', yUnit: 'M⁻¹ cm⁻¹' }
    }
    default:
      return d
  }
}

function movingMean(y: number[], w: number) {
  const h = Math.max(1, Math.floor(w / 2))
  return y.map((_, i) => mean(y.slice(Math.max(0, i - h), Math.min(y.length, i + h + 1))))
}

/** The series with all its steps applied. */
export function processed(s: Series, upTo = s.steps.length): Processed {
  let d: Processed = { x: s.x, y: s.y, xLabel: s.xLabel, xUnit: s.xUnit, yLabel: s.yLabel, yUnit: s.yUnit, kind: s.kind }
  for (const st of s.steps.slice(0, upTo)) d = applyStep(d, st)
  return d
}

/** Plain words for a step, for the list shown with each series. */
export function describeStep(s: Step): string {
  const P = s.params
  switch (s.op) {
    case 'normalise': return P.mode === 'area' ? 'Normalised to area' : P.mode === 'at' ? `Normalised at ${P.at}` : P.mode === 'minmax' ? 'Scaled to 0–1' : 'Normalised to maximum'
    case 'baseline': return P.mode === 'linear' ? `Linear baseline (${P.from1}–${P.to1} and ${P.from2}–${P.to2})` : `Baseline subtracted (mean of ${P.from1}–${P.to1})`
    case 'smooth': return P.mode === 'mean' ? `Moving average (${P.window} points)` : `Savitzky–Golay (${P.window} points, order ${P.order})`
    case 'crop': return `Cropped to ${P.min}–${P.max}`
    case 'derivative': return Number(P.order) === 2 ? 'Second derivative' : 'First derivative'
    case 'scale': return `y × ${P.factor}${Number(P.offset) ? ` + ${P.offset}` : ''}`
    case 'shiftx': return `x shifted by ${Number(P.by) > 0 ? '+' : ''}${Number(P.by).toFixed(4)} (referenced)`
    case 'scalex': return `x × ${P.factor}${P.unit ? ` (now ${P.unit})` : ''}`
    case 'convertx': return `x in ${P.to}${P.jacobian ? ' (Jacobian applied)' : ''}`
    case 'toabsorbance': return '%T → absorbance'
    case 'totransmittance': return 'Absorbance → %T'
    case 'todeltaeps': return `mdeg → Δε (c = ${P.conc} M, l = ${P.path} cm)`
    case 'toepsilon': return `A → ε (c = ${P.conc} M, l = ${P.path} cm)`
    default: return s.op
  }
}

/** A new series on the first one's x: the mean of all (or the first minus the second). */
export function combine(list: Series[], op: 'average' | 'subtract', id: string): Series {
  const ds = list.map((s) => processed(s))
  const base = ds[0]
  const y = base.x.map((xi, i) => {
    if (op === 'subtract') return base.y[i] - interp(ds[1].x, ds[1].y, xi)
    const vals = ds.map((d, k) => (k === 0 ? base.y[i] : interp(d.x, d.y, xi)))
    return mean(vals)
  })
  const keep = y.map(Number.isFinite)
  const name = op === 'subtract' ? `${list[0].name} − ${list[1].name}` : `Mean of ${list.length}`
  return {
    id, name, file: 'computed', format: op === 'subtract' ? 'Difference' : 'Average', kind: list[0].kind, reason: op === 'subtract' ? 'a difference of two series' : 'the mean of several series',
    x: base.x.filter((_, i) => keep[i]), y: y.filter((_, i) => keep[i]), xLabel: base.xLabel, xUnit: base.xUnit,
    yLabel: base.yLabel, yUnit: base.yUnit, meta: { from: list.map((s) => s.name).join(', ') }, steps: [],
  }
}

/** Is this axis drawn high to low by default (ppm, cm⁻¹ for IR)? */
export const reversedByDefault = (d: Processed) => d.xUnit === 'ppm' || (d.xUnit === 'cm⁻¹' && ['ir', 'vcd'].includes(d.kind)) || !!kindDefaults(d.kind).reverse && d.xUnit === kindDefaults(d.kind).x[1]
