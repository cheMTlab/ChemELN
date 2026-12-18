/** Tables → series: which columns are x and y, the units, and what kind of data each series
 * is. Each guess carries its reason; the user can change the kind and the columns. */
import type { Kind, Series, Table } from './types'

/** Units written the usual ways → one spelling. */
export function canonUnit(u: string): string {
  const t = u.trim().replace(/\.$/, '')
  if (/^(cm-1|1\/cm|cm\^-1|cm⁻¹|wavenumbers?|cm-¹)$/i.test(t)) return 'cm⁻¹'
  if (/^nanometers?$/i.test(t)) return 'nm'
  if (/^(us|µs|μs|microseconds?)$/i.test(t)) return 'µs'
  if (/^(ns|nanoseconds?)$/i.test(t)) return 'ns'
  if (/^(ps|picoseconds?)$/i.test(t)) return 'ps'
  if (/^(min|minutes?|mins)$/i.test(t)) return 'min'
  if (/^(s|sec|seconds?)$/i.test(t)) return 's'
  if (/^(um|µm|μm)$/i.test(t)) return t.replace(/^[uμ]/, 'µ')
  if (/^%\s*t$|^%transmittance$/i.test(t)) return '%T'
  if (/^(a\.?u\.?|arb\.? ?units?)$/i.test(t)) return 'a.u.'
  if (/^m?deg$/i.test(t)) return t.toLowerCase()
  if (/^mau$/i.test(t)) return 'mAU'
  if (/^mv$/i.test(t)) return 'mV'
  if (/^ev$/i.test(t)) return 'eV'
  return t
}

const TIME_SHORT = /^(ns|ps|µs|fs)$/
const DEFAULTS: Record<Kind, { x: [string, string]; y: [string, string]; reverse?: boolean; log?: boolean }> = {
  absorbance: { x: ['Wavelength', 'nm'], y: ['Absorbance', ''] },
  transmittance: { x: ['Wavelength', 'nm'], y: ['Transmittance', '%T'] },
  emission: { x: ['Wavelength', 'nm'], y: ['Intensity', 'a.u.'] },
  excitation: { x: ['Wavelength', 'nm'], y: ['Intensity', 'a.u.'] },
  phosphorescence: { x: ['Wavelength', 'nm'], y: ['Intensity', 'a.u.'] },
  ir: { x: ['Wavenumber', 'cm⁻¹'], y: ['Transmittance', '%T'], reverse: true },
  raman: { x: ['Raman shift', 'cm⁻¹'], y: ['Intensity', 'a.u.'] },
  nmr: { x: ['δ', 'ppm'], y: ['Intensity', ''], reverse: true },
  cd: { x: ['Wavelength', 'nm'], y: ['CD', 'mdeg'] },
  vcd: { x: ['Wavenumber', 'cm⁻¹'], y: ['ΔA', ''], reverse: true },
  chromatogram: { x: ['Time', 'min'], y: ['Signal', 'mAU'] },
  decay: { x: ['Time', 'ns'], y: ['Counts', ''], log: true },
  irf: { x: ['Time', 'ns'], y: ['Counts', ''], log: true },
  titration: { x: ['Equivalents', ''], y: ['Signal', ''] },
  kinetics: { x: ['Time', 's'], y: ['Signal', ''] },
  generic: { x: ['x', ''], y: ['y', ''] },
}
export const kindDefaults = (k: Kind) => DEFAULTS[k]

type Guess = { kind: Kind; reason: string }

/** The kind of one y column against its x column. */
export function guessKind(xh: string, xu: string, yh: string, yu: string, meta: string, x: number[], y: number[]): Guess {
  const X = `${xh} ${xu}`.toLowerCase()
  const Y = `${yh} ${yu}`.toLowerCase()
  const M = meta.toLowerCase()
  const xunit = canonUnit(xu)
  const timeX = TIME_SHORT.test(xunit) || /\btime\b.*\b(ns|ps)\b/.test(X)
  if (/\b(irf|prompt|lamp|instrument response|scatter(er)?|ludox)\b/.test(Y)) return { kind: 'irf', reason: `the column is called “${yh}”` }
  if (timeX && /count|decay|intens|photon|signal|^\s*$/.test(Y)) return { kind: 'decay', reason: `time in ${xunit} against counts` }
  if (/ppm|δ|chemical shift/.test(X)) return { kind: 'nmr', reason: 'x is a chemical shift (ppm)' }
  if (xunit === 'cm⁻¹' || /wavenumber|raman shift/.test(X)) {
    if (/raman/.test(X + Y + M)) return { kind: 'raman', reason: 'Raman shift (cm⁻¹)' }
    if (/vcd|Δa|delta ?a\b/.test(Y + M)) return { kind: 'vcd', reason: 'ΔA against wavenumber' }
    return { kind: 'ir', reason: 'x in cm⁻¹' + (/%t|transmit/.test(Y) ? ', y in %T' : '') }
  }
  if (/mdeg|ellipt|\bcd\b|Δε|delta ?eps|θ/.test(Y)) return { kind: 'cd', reason: `the signal is “${yh || yu}”` }
  if (/\b(min|retention|rt)\b/.test(X) || (/time/.test(X) && /mau|mv|\bpa\b|dad|tic|detector|signal|\bvwd|\bfld/.test(Y))) {
    if (!/\b(s|sec|h)\b/.test(xunit)) return { kind: 'chromatogram', reason: 'retention time against a detector signal' }
  }
  if (/equiv|eq\.|\[q\]|conc|guest|titrant|added/.test(X)) return { kind: 'titration', reason: `x is “${xh}”` }
  if (/^(s|min|h)$/.test(xunit) || /\btime\b/.test(X)) {
    if (/abs|conc|signal|intens|od|yield|conversion/.test(Y) || !Y.trim()) return { kind: 'kinetics', reason: 'a signal against time' }
  }
  const wl = xunit === 'nm' || /wavelength|λ/.test(X)
  if (wl) {
    if (/excit/.test(Y + M)) return { kind: 'excitation', reason: 'an excitation scan' }
    if (/phosph|gated|delay/.test(Y + M)) return { kind: 'phosphorescence', reason: 'a delayed (gated) emission' }
    if (/\babs|absorbance|\bod\b|optical density|extinction/.test(Y)) return { kind: 'absorbance', reason: 'absorbance against wavelength' }
    if (/%t|transmit/.test(Y)) return { kind: 'transmittance', reason: 'transmittance against wavelength' }
    if (/emiss|fluor|\bem\b|\bpl\b|cps|count|intens/.test(Y + M)) return { kind: 'emission', reason: 'intensity against wavelength' }
    return byValues(y, 'against wavelength')
  }
  return byShape(x, y)
}

function byValues(y: number[], what: string): Guess {
  const max = Math.max(...y.filter(Number.isFinite))
  return max <= 5 ? { kind: 'absorbance', reason: `values up to ${max.toFixed(2)} ${what}: absorbance` } : { kind: 'emission', reason: `values up to ${max.toPrecision(3)} ${what}: an emission` }
}

/** No units or headers that say it: the range and shape of the numbers. */
function byShape(x: number[], y: number[]): Guess {
  const fx = x.filter(Number.isFinite)
  const fy = y.filter(Number.isFinite)
  if (fx.length < 3) return { kind: 'generic', reason: 'too few points to tell' }
  const lo = Math.min(...fx)
  const hi = Math.max(...fx)
  const step = Math.abs(fx[fx.length - 1] - fx[0]) / (fx.length - 1)
  const decreasing = fx[0] > fx[fx.length - 1]
  if (decreasing && hi < 250 && lo > -50 && fx.length > 500) return { kind: 'nmr', reason: 'a long, decreasing axis within −50…250: ppm' }
  if (lo >= 300 && hi <= 4500 && hi - lo > 1000 && step < 16) {
    const ymax = Math.max(...fy)
    return { kind: 'ir', reason: `x from ${lo.toFixed(0)} to ${hi.toFixed(0)}: wavenumbers` + (ymax > 20 && ymax <= 110 ? ' (y like %T)' : '') }
  }
  if (lo >= 150 && hi <= 1700 && step <= 10) return byValues(fy, `with x ${lo.toFixed(0)}–${hi.toFixed(0)} (nm)`)
  // a decay: counts that rise fast, then fall to a small fraction
  const iMax = fy.indexOf(Math.max(...fy))
  const integers = fy.slice(0, 200).every((v) => Math.abs(v - Math.round(v)) < 1e-6 && v >= 0)
  if (integers && iMax < fy.length * 0.4 && fy[fy.length - 1] < 0.15 * fy[iMax] && fy.length > 50) return { kind: 'decay', reason: 'counts that rise fast and decay' }
  if (lo >= 0 && lo < 2 && hi <= 200 && fx.length > 200) return { kind: 'chromatogram', reason: 'a long trace starting at 0: a chromatogram (time in min)' }
  return { kind: 'generic', reason: 'not recognised: set the kind by hand' }
}

let counter = 0
export const newId = () => `s${Date.now().toString(36)}${(counter++).toString(36)}`

/** One table → its series. */
export function recognise(t: Table): Series[] {
  const metaText = Object.entries(t.meta).map(([k, v]) => `${k} ${v}`).join(' ')
  const pairs = t.pairs ?? t.columns.slice(1).map((_, k) => ({ x: 0, y: k + 1, name: '' }))
  const out: Series[] = []
  for (const p of pairs) {
    const xs = t.columns[p.x]
    const ys = t.columns[p.y]
    if (!xs || !ys) continue
    // rows where both are numbers
    const x: number[] = []
    const y: number[] = []
    for (let i = 0; i < Math.min(xs.length, ys.length); i++) if (Number.isFinite(xs[i]) && Number.isFinite(ys[i])) { x.push(xs[i]); y.push(ys[i]) }
    if (x.length < 2) continue
    const xh = t.headers[p.x] ?? ''
    const yh = t.headers[p.y] ?? ''
    const g: Guess = t.hint?.kind ? { kind: t.hint.kind, reason: `the file says so (${t.format})` } : guessKind(xh, t.units[p.x] ?? '', yh, t.units[p.y] ?? '', metaText, x, y)
    // a time-resolved table: an IRF column next to a decay keeps its own kind
    if (g.kind === 'decay' && /\b(irf|prompt|lamp|instrument response|scatter)\b/i.test(yh)) { g.kind = 'irf'; g.reason = `the column is called “${yh}”` }
    const d = DEFAULTS[g.kind]
    let xUnit = canonUnit(t.hint?.xUnit ?? t.units[p.x] ?? '') || (xh ? '' : d.x[1])
    if (!xUnit && (g.kind !== 'generic')) xUnit = d.x[1]
    if (/^channel/i.test(xh)) xUnit = ''
    let yUnit = canonUnit(t.hint?.yUnit ?? t.units[p.y] ?? '')
    if (!yUnit && g.kind === 'ir' && Math.max(...y) > 3) yUnit = '%T'
    if (!yUnit && ['emission', 'excitation', 'phosphorescence', 'raman'].includes(g.kind)) yUnit = 'a.u.'
    const looksName = (s: string) => s && !/^(abs|absorbance|intensity|counts|signal|y|cps|%t|cd|ht|mau)$/i.test(s.trim())
    const name = p.name || (looksName(yh) ? yh : '') || t.meta.Title || t.meta.TITLE || t.meta.title || t.name.replace(/\.[^.]+$/, '')
    const sname = pairs.length > 1 && !p.name && !looksName(yh) ? `${name} (${yh || `column ${p.y + 1}`})` : name
    out.push({
      id: newId(), name: sname, file: t.name, format: t.format, kind: g.kind, reason: g.reason, x, y,
      xLabel: t.hint?.xLabel ?? (xh && !/^(x|channel)$/i.test(xh) ? xh : d.x[0]), xUnit,
      yLabel: t.hint?.yLabel ?? (yh && !looksName(yh) ? yh : d.y[0]), yUnit,
      meta: t.meta, steps: [],
    })
  }
  // Jasco CD files: HT (detector voltage) is a check column, hidden by default
  for (const s of out) if (/^ht$/i.test(s.yLabel) || /^ht\b/i.test(s.name.split('(').pop() ?? '')) s.hidden = true
  return out
}

/** Change a series' kind by hand: the labels follow when they were the defaults. */
export function setKind(s: Series, kind: Kind): Series {
  const old = DEFAULTS[s.kind]
  const d = DEFAULTS[kind]
  return {
    ...s, kind, reason: 'set by hand',
    xLabel: s.xLabel === old.x[0] || !s.xLabel ? d.x[0] : s.xLabel,
    xUnit: s.xUnit === old.x[1] || !s.xUnit ? d.x[1] : s.xUnit,
    yLabel: s.yLabel === old.y[0] || !s.yLabel ? d.y[0] : s.yLabel,
    yUnit: s.yUnit === old.y[1] || !s.yUnit ? d.y[1] : s.yUnit,
  }
}
