/** Fits: a Levenberg–Marquardt least-squares solver for non-linear models, weighted linear
 * regression, and the models chemists use (lifetimes, Michaelis–Menten, Stern–Volmer,
 * kinetics, Eyring, Arrhenius, 1:1 binding, calibration, relative quantum yield). */
import { integrate, invert } from './process'

export type FitResult = {
  p: number[]
  se: number[]
  chi2: number
  chi2red: number
  dof: number
  residuals: number[]
  /** weighted residuals (residual / σ) when weights were given */
  wres: number[]
  fit: number[]
  iterations: number
  converged: boolean
}

type Model = (p: number[], x: number[]) => number[]

/** Levenberg–Marquardt. `w` are 1/σ² (absolute: the errors then come straight from the
 * covariance) or omitted (the errors are scaled by χ²ᵣ). Parameters listed in `fixed` stay. */
export function lm(model: Model, x: number[], y: number[], p0: number[], opts: { w?: number[]; fixed?: boolean[]; lower?: number[]; upper?: number[]; maxIter?: number } = {}): FitResult {
  const n = y.length
  const w = opts.w ?? y.map(() => 1)
  const free = p0.map((_, k) => !opts.fixed?.[k])
  const idx = free.flatMap((f, k) => (f ? [k] : []))
  const clamp = (p: number[]) => p.map((v, k) => Math.min(opts.upper?.[k] ?? Infinity, Math.max(opts.lower?.[k] ?? -Infinity, v)))
  let p = clamp([...p0])
  let f = model(p, x)
  const cost = (ff: number[]) => ff.reduce((s, v, i) => s + w[i] * (y[i] - v) ** 2, 0)
  let c = cost(f)
  let lambda = 1e-3
  let it = 0
  let converged = false
  const jac = (pp: number[], ff: number[]) => idx.map((k) => {
    const h = Math.abs(pp[k]) * 1e-6 + 1e-10
    const q = [...pp]
    q[k] += h
    const g = model(q, x)
    return g.map((v, i) => (v - ff[i]) / h)
  })
  for (; it < (opts.maxIter ?? 200); it++) {
    const J = jac(p, f)
    const m = idx.length
    const A = Array.from({ length: m }, (_, a) => Array.from({ length: m }, (_, b) => { let s = 0; for (let i = 0; i < n; i++) s += w[i] * J[a][i] * J[b][i]; return s }))
    const g = Array.from({ length: m }, (_, a) => { let s = 0; for (let i = 0; i < n; i++) s += w[i] * J[a][i] * (y[i] - f[i]); return s })
    let improved = false
    for (let tries = 0; tries < 12; tries++) {
      const Ad = A.map((r, a) => r.map((v, b) => (a === b ? v * (1 + lambda) + 1e-300 : v)))
      const inv = invert(Ad)
      const dp = inv.map((r) => r.reduce((s, v, b) => s + v * g[b], 0))
      const q = [...p]
      idx.forEach((k, a) => { q[k] += dp[a] })
      const qc = clamp(q)
      const fq = model(qc, x)
      const cq = cost(fq)
      if (Number.isFinite(cq) && cq < c) {
        const rel = (c - cq) / (c || 1)
        p = qc; f = fq; c = cq
        lambda = Math.max(lambda / 10, 1e-12)
        improved = true
        if (rel < 1e-10) converged = true
        break
      }
      lambda *= 10
    }
    if (!improved || converged) { converged = true; break }
  }
  const dof = Math.max(1, n - idx.length)
  const J = jac(p, f)
  const m = idx.length
  const A = Array.from({ length: m }, (_, a) => Array.from({ length: m }, (_, b) => { let s = 0; for (let i = 0; i < n; i++) s += w[i] * J[a][i] * J[b][i]; return s }))
  const cov = invert(A)
  const chi2red = c / dof
  const scale = opts.w ? 1 : chi2red
  const se = p.map(() => 0)
  idx.forEach((k, a) => { se[k] = Math.sqrt(Math.max(0, cov[a][a] * scale)) })
  const residuals = y.map((v, i) => v - f[i])
  return { p, se, chi2: c, chi2red, dof, residuals, wres: residuals.map((r, i) => r * Math.sqrt(w[i])), fit: f, iterations: it, converged }
}

export type LinFit = { slope: number; intercept: number; seSlope: number; seIntercept: number; r2: number; sres: number; n: number }

/** Weighted least-squares straight line; `intercept` fixes it (e.g. 1 for Stern–Volmer). */
export function linreg(x: number[], y: number[], opts: { w?: number[]; intercept?: number } = {}): LinFit {
  const n = x.length
  const w = opts.w ?? x.map(() => 1)
  let slope: number
  let intercept: number
  let seSlope: number
  let seIntercept = 0
  const sw = w.reduce((a, b) => a + b, 0)
  if (opts.intercept !== undefined) {
    intercept = opts.intercept
    const sxx = x.reduce((s, v, i) => s + w[i] * v * v, 0)
    slope = x.reduce((s, v, i) => s + w[i] * v * (y[i] - intercept), 0) / sxx
    const ss = y.reduce((s, v, i) => s + w[i] * (v - intercept - slope * x[i]) ** 2, 0)
    seSlope = Math.sqrt(ss / Math.max(1, n - 1) / sxx)
  } else {
    const mx = x.reduce((s, v, i) => s + w[i] * v, 0) / sw
    const my = y.reduce((s, v, i) => s + w[i] * v, 0) / sw
    const sxx = x.reduce((s, v, i) => s + w[i] * (v - mx) ** 2, 0)
    slope = x.reduce((s, v, i) => s + w[i] * (v - mx) * (y[i] - my), 0) / sxx
    intercept = my - slope * mx
    const ss = y.reduce((s, v, i) => s + w[i] * (v - intercept - slope * x[i]) ** 2, 0)
    const s2 = ss / Math.max(1, n - 2)
    seSlope = Math.sqrt(s2 / sxx)
    seIntercept = Math.sqrt(s2 * (1 / sw + (mx * mx) / sxx))
  }
  const my = y.reduce((s, v) => s + v, 0) / n
  const ssr = y.reduce((s, v, i) => s + (v - intercept - slope * x[i]) ** 2, 0)
  const sst = y.reduce((s, v) => s + (v - my) ** 2, 0)
  return { slope, intercept, seSlope, seIntercept, r2: 1 - ssr / (sst || 1), sres: Math.sqrt(ssr / Math.max(1, n - (opts.intercept === undefined ? 2 : 1))), n }
}

// --- lifetimes ------------------------------------------------------------------------------

export type DecayFit = {
  method: 'tail' | 'reconvolution'
  n: number
  tau: number[]
  seTau: number[]
  amp: number[]
  /** fractional intensities a·τ / Σ a·τ */
  frac: number[]
  tauAmp: number
  tauInt: number
  shift?: number
  background: number
  chi2red: number
  t: number[]
  fit: number[]
  wres: number[]
  range: [number, number]
}

/** Starting lifetime from the log-linear slope of the tail. */
function tailTau(t: number[], y: number[], i0: number, bg: number): number {
  const pts: [number, number][] = []
  const top = y[i0] - bg
  for (let i = i0; i < y.length; i++) {
    const v = y[i] - bg
    if (v < top * 0.02) break
    if (v > 0) pts.push([t[i], Math.log(v)])
  }
  if (pts.length < 3) return (t[t.length - 1] - t[i0]) / 5
  const l = linreg(pts.map((p) => p[0]), pts.map((p) => p[1]))
  return l.slope < 0 ? -1 / l.slope : (t[t.length - 1] - t[i0]) / 5
}

const startTaus = (tau: number, n: number) => (n === 1 ? [tau] : n === 2 ? [tau / 4, tau * 1.3] : [tau / 10, tau / 2, tau * 1.5])

/** The background: the median of the counts before the rise. */
export function preBackground(y: number[]): number {
  const i0 = y.indexOf(Math.max(...y))
  const pre = y.slice(0, Math.max(3, Math.floor(i0 * 0.6))).slice().sort((a, b) => a - b)
  return pre[Math.floor(pre.length / 2)] ?? 0
}

/** Tail fit: Σ aᵢ exp(−(t − t₀)/τᵢ) + b on the decay after its maximum (plus `skip`). */
export function fitTail(t: number[], y: number[], n: number, opts: { skip?: number; end?: number } = {}): DecayFit {
  const i0 = y.indexOf(Math.max(...y))
  const t0 = t[i0] + (opts.skip ?? 0)
  const sel = t.map((v, i) => (v >= t0 && v <= (opts.end ?? Infinity) ? i : -1)).filter((i) => i >= 0)
  const tt = sel.map((i) => t[i])
  const yy = sel.map((i) => y[i])
  const bg = preBackground(y)
  const tau0 = tailTau(t, y, i0, bg)
  const taus = startTaus(tau0, n)
  const p0 = [...taus.flatMap((tau) => [(yy[0] - bg) / n, tau]), bg]
  const model: Model = (p, x) => x.map((v) => { let s = p[2 * n]; for (let k = 0; k < n; k++) s += p[2 * k] * Math.exp(-(v - t0) / p[2 * k + 1]); return s })
  const lower = p0.map((_, k) => (k === 2 * n ? 0 : k % 2 === 1 ? 1e-4 : 0))
  const r = lm(model, tt, yy, p0, { w: yy.map((v) => 1 / Math.max(v, 1)), lower })
  return decayResult('tail', n, r, tt, [t0, tt[tt.length - 1]])
}

/** Shift a sampled curve by s (in units of t, interpolated): IRF(t − s). */
function shifted(irf: number[], dt: number, s: number): number[] {
  const k = s / dt
  return irf.map((_, i) => {
    const j = i - k
    const a = Math.floor(j)
    const f = j - a
    const v0 = irf[a] ?? 0
    const v1 = irf[a + 1] ?? 0
    return a < 0 ? (a === -1 ? f * v1 : 0) : v0 * (1 - f) + v1 * f
  })
}

/** Reconvolution fit: IRF(t − δ) ⊗ Σ aᵢ exp(−t/τᵢ) + b, on a uniform time axis. The IRF is
 * background-subtracted and normalised to area 1; the convolution of each exponential runs
 * as a recursion (exact for a piecewise-linear IRF), so it stays fast for long decays. */
export function fitReconvolution(t: number[], y: number[], irfRaw: number[], n: number, opts: { from?: number; end?: number } = {}): DecayFit {
  const dt = (t[t.length - 1] - t[0]) / (t.length - 1)
  const ib = preBackground(irfRaw)
  let irf = irfRaw.map((v) => v - ib)
  {
    // keep only the IRF itself: the stretch around its peak above the counting noise (the
    // noisy floor, clamped at zero, would add a flat bias to the whole model)
    const pk = irf.indexOf(Math.max(...irf))
    const lim = Math.max(3 * Math.sqrt(Math.max(ib, 1)), irf[pk] * 1e-4)
    let a = pk
    while (a > 0 && irf[a - 1] > lim) a--
    let b = pk
    while (b < irf.length - 1 && irf[b + 1] > lim) b++
    irf = irf.map((v, i) => (i >= a && i <= b ? Math.max(0, v) : 0))
  }
  const area = irf.reduce((s, v) => s + v, 0) || 1
  irf = irf.map((v) => v / area)
  const iPk = irf.indexOf(Math.max(...irf))
  const yPk = y.indexOf(Math.max(...y))
  // the fit range: from where the IRF has risen (or `from`) to `end`
  let i0 = 0
  while (i0 < iPk && irf[i0] < irf[iPk] * 0.01) i0++
  if (opts.from !== undefined) i0 = Math.max(0, t.findIndex((v) => v >= opts.from!))
  const iEnd = opts.end !== undefined ? Math.max(i0 + 5, t.findIndex((v) => v >= opts.end!)) : t.length
  const bg = preBackground(y)
  const tau0 = tailTau(t, y, yPk, bg)
  const taus = startTaus(tau0, n)
  const conv = (tau: number, src: number[]) => {
    const e = Math.exp(-dt / tau)
    const out = new Array<number>(src.length)
    let acc = 0
    for (let i = 0; i < src.length; i++) { acc = acc * e + src[i]; out[i] = acc }
    return out
  }
  const full: Model = (p) => {
    const sh = shifted(irf, dt, p[2 * n])
    const out = new Array<number>(t.length).fill(p[2 * n + 1])
    for (let k = 0; k < n; k++) { const c = conv(p[2 * k + 1], sh); for (let i = 0; i < t.length; i++) out[i] += p[2 * k] * c[i] }
    return out
  }
  const sel = Array.from({ length: iEnd - i0 }, (_, k) => i0 + k)
  const model: Model = (p) => { const f = full(p, t); return sel.map((i) => f[i]) }
  const yy = sel.map((i) => y[i])
  // amplitudes: the peak height shared out, so the model starts near the data
  const probe = full([...taus.flatMap((tau) => [1 / n, tau]), 0, 0], t)
  const scale = (y[yPk] - bg) / Math.max(...probe)
  const p0 = [...taus.flatMap((tau) => [scale / n, tau]), (t[yPk] - t[iPk]) * 0.2, bg]
  const lower = p0.map((_, k) => (k === 2 * n ? -5 * dt * 50 : k === 2 * n + 1 ? 0 : k % 2 === 1 ? dt / 10 : 0))
  const upper = p0.map((_, k) => (k === 2 * n ? 5 * dt * 50 : Infinity))
  const r = lm(model, sel.map((i) => t[i]), yy, p0, { w: yy.map((v) => 1 / Math.max(v, 1)), lower, upper, maxIter: 300 })
  const res = decayResult('reconvolution', n, { ...r, p: [...r.p.slice(0, 2 * n), r.p[2 * n + 1]], se: [...r.se.slice(0, 2 * n), r.se[2 * n + 1]] }, sel.map((i) => t[i]), [t[i0], t[iEnd - 1]])
  res.shift = r.p[2 * n]
  return res
}

function decayResult(method: DecayFit['method'], n: number, r: FitResult, t: number[], range: [number, number]): DecayFit {
  const comps = Array.from({ length: n }, (_, k) => ({ a: r.p[2 * k], tau: r.p[2 * k + 1], se: r.se[2 * k + 1] })).sort((a, b) => a.tau - b.tau)
  const sa = comps.reduce((s, c) => s + c.a, 0) || 1
  const sat = comps.reduce((s, c) => s + c.a * c.tau, 0) || 1
  return {
    method, n, tau: comps.map((c) => c.tau), seTau: comps.map((c) => c.se), amp: comps.map((c) => c.a / sa),
    frac: comps.map((c) => (c.a * c.tau) / sat), tauAmp: sat / sa, tauInt: comps.reduce((s, c) => s + c.a * c.tau * c.tau, 0) / sat,
    background: r.p[2 * n], chi2red: r.chi2red, t, fit: r.fit, wres: r.wres, range,
  }
}

// --- enzyme, quenching, kinetics, thermodynamics -------------------------------------------

export type ParamTable = { name: string; value: number; se?: number; unit?: string }[]

export function michaelisMenten(S: number[], v: number[], enzyme?: number) {
  const vmax0 = Math.max(...v) * 1.2
  const half = S[v.findIndex((x) => x >= Math.max(...v) / 2)] ?? S[Math.floor(S.length / 2)]
  const r = lm((p, x) => x.map((s) => (p[0] * s) / (p[1] + s)), S, v, [vmax0, half || 1], { lower: [0, 1e-12] })
  const [Vmax, Km] = r.p
  const lb = linreg(S.map((s) => 1 / s), v.map((x) => 1 / x))
  return { Vmax, Km, seVmax: r.se[0], seKm: r.se[1], kcat: enzyme ? Vmax / enzyme : undefined, seKcat: enzyme ? r.se[0] / enzyme : undefined, fit: r, lineweaverBurk: { slope: lb.slope, intercept: lb.intercept, Vmax: 1 / lb.intercept, Km: lb.slope / lb.intercept } }
}

export function sternVolmer(Q: number[], ratio: number[], tau0?: number, freeIntercept = false) {
  const l = linreg(Q, ratio, freeIntercept ? {} : { intercept: 1 })
  return { Ksv: l.slope, seKsv: l.seSlope, kq: tau0 ? l.slope / tau0 : undefined, seKq: tau0 ? l.seSlope / tau0 : undefined, intercept: l.intercept, r2: l.r2 }
}

/** y = y∞ + (y₀ − y∞)·exp(−k t) */
export function firstOrder(t: number[], y: number[]) {
  const yinf0 = y[y.length - 1]
  const y00 = y[0]
  const half = t[y.findIndex((v) => Math.abs(v - yinf0) <= Math.abs(y00 - yinf0) / 2)] || t[Math.floor(t.length / 2)]
  const r = lm((p, x) => x.map((v) => p[1] + (p[0] - p[1]) * Math.exp(-p[2] * v)), t, y, [y00, yinf0, Math.LN2 / (half - t[0] || 1)])
  return { y0: r.p[0], yinf: r.p[1], k: r.p[2], seK: r.se[2], half: Math.LN2 / r.p[2], fit: r }
}

/** Second order (2A → P or A + B at equal concentrations): y = y∞ + (y₀ − y∞)/(1 + k′t), k′ = k[A]₀. */
export function secondOrder(t: number[], y: number[], a0?: number) {
  const fo = firstOrder(t, y)
  const r = lm((p, x) => x.map((v) => p[1] + (p[0] - p[1]) / (1 + p[2] * v)), t, y, [fo.y0, fo.yinf, fo.k])
  return { y0: r.p[0], yinf: r.p[1], kp: r.p[2], seKp: r.se[2], k: a0 ? r.p[2] / a0 : undefined, half: 1 / r.p[2], fit: r }
}

const R = 8.314462618
const KB_H = 1.380649e-23 / 6.62607015e-34

/** Eyring: ln(k/T) = −ΔH‡/(R T) + ln(kB/h) + ΔS‡/R. */
export function eyring(T: number[], k: number[]) {
  const l = linreg(T.map((v) => 1 / v), k.map((v, i) => Math.log(v / T[i])))
  const dH = -l.slope * R
  const dS = R * (l.intercept - Math.log(KB_H))
  return { dH, seDH: l.seSlope * R, dS, seDS: l.seIntercept * R, dG298: dH - 298.15 * dS, r2: l.r2, line: l }
}

/** Arrhenius: ln k = ln A − Ea/(R T). */
export function arrhenius(T: number[], k: number[]) {
  const l = linreg(T.map((v) => 1 / v), k.map(Math.log))
  return { Ea: -l.slope * R, seEa: l.seSlope * R, A: Math.exp(l.intercept), lnA: l.intercept, seLnA: l.seIntercept, r2: l.r2, line: l }
}

/** 1:1 binding: the host (H₀) is titrated with a guest (G); the signal changes as the
 * fraction of host bound, from the exact quadratic. Fits log₁₀ Ka, the limiting change and y₀. */
export function binding11(G: number[], y: number[], H0: number) {
  const bound = (Ka: number, g: number) => { const kd = 1 / Ka; const b = H0 + g + kd; return (b - Math.sqrt(Math.max(0, b * b - 4 * H0 * g))) / 2 }
  const model: Model = (p, x) => x.map((g) => p[2] + p[1] * (bound(10 ** p[0], g) / H0))
  const dy = y[y.length - 1] - y[0]
  // start from Kd ~ the guest concentration at half the change
  const halfG = G[y.findIndex((v) => Math.abs(v - y[0]) >= Math.abs(dy) / 2)] || G[Math.floor(G.length / 2)] || 1e-4
  const r = lm(model, G, y, [Math.log10(1 / Math.max(halfG - H0 / 2, halfG / 10)), dy * 1.2, y[0]])
  const Ka = 10 ** r.p[0]
  return { Ka, seLogKa: r.se[0], Kd: 1 / Ka, dYmax: r.p[1], y0: r.p[2], fit: r }
}

export function calibration(c: number[], y: number[]) {
  const l = linreg(c, y)
  return { ...l, lod: (3.3 * l.sres) / Math.abs(l.slope), loq: (10 * l.sres) / Math.abs(l.slope), predict: (signal: number) => (signal - l.intercept) / l.slope }
}

/** Relative quantum yield, gradient method: integrated emission against absorbance at the
 * excitation wavelength, for the sample and the reference. */
export function quantumYield(sample: { A: number[]; F: number[]; n: number }, ref: { A: number[]; F: number[]; n: number; phi: number }) {
  const gs = linreg(sample.A, sample.F, { intercept: 0 })
  const gr = linreg(ref.A, ref.F, { intercept: 0 })
  const phi = ref.phi * (gs.slope / gr.slope) * (sample.n ** 2 / ref.n ** 2)
  const rel = Math.hypot(gs.seSlope / gs.slope, gr.seSlope / gr.slope)
  return { phi, sePhi: phi * rel, gradSample: gs.slope, gradRef: gr.slope, r2Sample: gs.r2, r2Ref: gr.r2 }
}

/** Integrated emission of a spectrum (optionally within a range): for quantum yields. */
export const integratedEmission = (x: number[], y: number[], lo?: number, hi?: number) => Math.abs(integrate(x, y, lo, hi))
