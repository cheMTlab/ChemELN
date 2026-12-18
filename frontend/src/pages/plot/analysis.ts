/** Peaks and spectrum quantities: peak picking, chromatogram peak areas, NMR integrals,
 * the Stokes shift and the CD g-factor. */
import { convertX, integrate, interp } from './process'

export type Peak = { x: number; y: number; i: number }

/** Local maxima above `threshold` × the largest value, at least `minSep` (in x) apart. */
export function pickPeaks(x: number[], y: number[], threshold = 0.05, minSep = 0): Peak[] {
  const max = Math.max(...y)
  const lim = max * threshold
  const out: Peak[] = []
  for (let i = 1; i < y.length - 1; i++) {
    if (y[i] >= lim && y[i] > y[i - 1] && y[i] >= y[i + 1]) out.push({ x: x[i], y: y[i], i })
  }
  out.sort((a, b) => b.y - a.y)
  const kept: Peak[] = []
  for (const p of out) if (!kept.some((k) => Math.abs(k.x - p.x) < minSep)) kept.push(p)
  return kept.sort((a, b) => a.x - b.x)
}

export type ChromPeak = { rt: number; height: number; area: number; areaPct: number; width: number; start: number; end: number }

/** Chromatogram peaks: maxima well above the noise, each integrated between the valleys (or
 * baseline returns) on either side, above a straight baseline drawn between those points. */
export function chromPeaks(t: number[], y: number[], opts: { threshold?: number } = {}): ChromPeak[] {
  // baseline and noise from the lower half of the signal
  const sorted = [...y].sort((a, b) => a - b)
  const base = sorted[Math.floor(sorted.length * 0.25)]
  const noise = Math.max(1e-12, sorted[Math.floor(sorted.length * 0.5)] - sorted[Math.floor(sorted.length * 0.1)])
  const lim = Math.max(base + 10 * noise, base + (opts.threshold ?? 0.01) * (sorted[sorted.length - 1] - base))
  const peaks: ChromPeak[] = []
  let i = 1
  while (i < y.length - 1) {
    if (y[i] < lim) { i++; continue }
    // the top of this excursion above the limit
    let j = i
    let top = i
    while (j < y.length && y[j] >= lim) { if (y[j] > y[top]) top = j; j++ }
    // walk out to the baseline (within the noise) or a valley
    let a = top
    while (a > 0 && y[a - 1] < y[a] + noise && y[a] > base + 2 * noise) a--
    let b = top
    while (b < y.length - 1 && y[b + 1] < y[b] + noise && y[b] > base + 2 * noise) b++
    const ya = y[a]
    const yb = y[b]
    const xs = t.slice(a, b + 1)
    const ys = y.slice(a, b + 1).map((v, k) => v - (ya + ((yb - ya) * (xs[k] - t[a])) / (t[b] - t[a] || 1)))
    const h = ys[top - a]
    // width at half height
    let l = top - a
    while (l > 0 && ys[l] > h / 2) l--
    let r = top - a
    while (r < ys.length - 1 && ys[r] > h / 2) r++
    const xl = interp([ys[l], ys[l + 1]], [xs[l], xs[l + 1]], h / 2)
    const xr = interp([ys[r], ys[r - 1]], [xs[r], xs[r - 1]], h / 2)
    peaks.push({ rt: t[top], height: h, area: integrate(xs, ys), areaPct: 0, width: Number.isFinite(xr - xl) ? xr - xl : NaN, start: t[a], end: t[b] })
    i = Math.max(j, b) + 1
  }
  const total = peaks.reduce((s, p) => s + p.area, 0) || 1
  for (const p of peaks) p.areaPct = (100 * p.area) / total
  return peaks
}

export type Integral = { from: number; to: number; area: number; value: number }

/** NMR integrals over regions, scaled so the reference region (`refIndex`) counts `refH`. */
export function nmrIntegrals(x: number[], y: number[], regions: [number, number][], refIndex = 0, refH = 1): Integral[] {
  const areas = regions.map(([a, b]) => integrate(x, y, a, b))
  const k = areas[refIndex] ? refH / areas[refIndex] : 1
  return regions.map(([a, b], i) => ({ from: Math.max(a, b), to: Math.min(a, b), area: areas[i], value: areas[i] * k }))
}

/** Absorption and emission maxima, the Stokes shift and the crossing of the normalised spectra
 * (between the two maxima): an estimate of the 0–0 energy. x in nm. */
export function stokes(abs: { x: number[]; y: number[] }, em: { x: number[]; y: number[] }, absRange?: [number, number]) {
  const ie = em.y.indexOf(Math.max(...em.y))
  let ia = -1
  if (absRange) {
    const inR = (v: number) => v >= Math.min(...absRange) && v <= Math.max(...absRange)
    for (let i = 0; i < abs.x.length; i++) if (inR(abs.x[i]) && (ia < 0 || abs.y[i] > abs.y[ia])) ia = i
  } else {
    // the emitting state is the lowest one: the longest-wavelength band below the emission
    // maximum (at least 15 % of the tallest), not a stronger UV band
    const bands = pickPeaks(abs.x, abs.y, 0.15).filter((p) => p.x < em.x[ie])
    if (bands.length) ia = bands.reduce((b, p) => (p.x > b.x ? p : b)).i
    else ia = abs.y.indexOf(Math.max(...abs.y))
  }
  const la = abs.x[ia]
  const le = em.x[ie]
  const shiftCm = convertX(la, 'nm', 'cm⁻¹') - convertX(le, 'nm', 'cm⁻¹')
  // crossing of the two normalised curves between the maxima
  const na = abs.y[ia]
  const ne = em.y[ie]
  let cross: number | undefined
  const lo = Math.min(la, le)
  const hi = Math.max(la, le)
  let prev: number | undefined
  for (let k = 0; k <= 400; k++) {
    const xv = lo + ((hi - lo) * k) / 400
    const d = interp(abs.x, abs.y, xv) / na - interp(em.x, em.y, xv) / ne
    if (prev !== undefined && Number.isFinite(d) && Math.sign(d) !== Math.sign(prev)) { cross = xv; break }
    if (Number.isFinite(d)) prev = d
  }
  return { absMax: la, emMax: le, shiftNm: le - la, shiftCm, cross, e00: cross ? convertX(cross, 'nm', 'eV') : undefined }
}

/** g-factor g = Δε/ε = θ(mdeg) / (32980 · A), at the points of the CD spectrum. */
export function gFactor(cd: { x: number[]; y: number[] }, abs: { x: number[]; y: number[] }, mdeg = true): { x: number[]; y: number[] } {
  const xs: number[] = []
  const gs: number[] = []
  const amax = Math.max(...abs.y)
  cd.x.forEach((xv, i) => {
    const a = interp(abs.x, abs.y, xv)
    if (Number.isFinite(a) && a > amax * 0.02) { xs.push(xv); gs.push(mdeg ? cd.y[i] / (32980 * a) : cd.y[i] / a) }
  })
  return { x: xs, y: gs }
}
