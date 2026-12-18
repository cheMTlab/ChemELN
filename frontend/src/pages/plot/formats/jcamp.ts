/** JCAMP-DX 4.24 / 5.x: AFFN and compressed ASDF (SQZ, DIF, DUP) data, XYDATA, XYPOINTS,
 * PEAKTABLE and NTUPLES (the real part of an NMR spectrum); NMR in Hz becomes ppm. */
import type { Kind, Table } from '../types'

const SQZ: Record<string, number> = {}
'@ABCDEFGHI'.split('').forEach((c, i) => { SQZ[c] = i })
'abcdefghi'.split('').forEach((c, i) => { SQZ[c] = -(i + 1) })
const DIF: Record<string, number> = { '%': 0 }
'JKLMNOPQR'.split('').forEach((c, i) => { DIF[c] = i + 1 })
'jklmnopqr'.split('').forEach((c, i) => { DIF[c] = -(i + 1) })
const DUP: Record<string, number> = { s: 9 }
'STUVWXYZ'.split('').forEach((c, i) => { DUP[c] = i + 1 })
const TOKEN = /[@A-Ia-i%J-Rj-rS-Zs]\d*|[+-]?\d*\.?\d+(?:[eE][+-]\d+)?/g

/** One ASDF/AFFN line → its numbers (the abscissa first, then the ordinates). */
export function decodeLine(line: string): number[] {
  const v: number[] = []
  let lastDif = false
  for (const tok of line.replace(/,/g, ' ').match(TOKEN) ?? []) {
    const c = tok[0]
    const rest = tok.slice(1)
    if (c in SQZ) {
      const d = SQZ[c]
      v.push(d >= 0 ? Number(`${d}${rest}`) : -Number(`${-d}${rest}`))
      lastDif = false
    } else if (c in DIF) {
      const d = DIF[c]
      const n = c === '%' ? Number(`0${rest}`) : Number(`${Math.abs(d)}${rest}`)
      v.push(v[v.length - 1] + (d >= 0 ? n : -n))
      lastDif = true
    } else if (c in DUP) {
      const n = Number(`${DUP[c]}${rest}`)
      const step = lastDif && v.length > 1 ? v[v.length - 1] - v[v.length - 2] : 0
      for (let i = 0; i < n - 1; i++) v.push(lastDif ? v[v.length - 1] + step : v[v.length - 1])
    } else {
      v.push(Number(tok))
      lastDif = false
    }
  }
  return v
}

const clean = (k: string) => k.trim().toUpperCase().replace(/[\s\-_/]/g, '')

export function parseJcamp(text: string, name: string): Table[] {
  const labels: Record<string, string> = {}
  const out: Table[] = []
  let mode: string | null = null
  let data: string[] = []
  let pages = 0
  const flush = () => {
    if (mode && data.length && (pages === 0 || out.length === 0)) {
      const t = build(labels, mode, data, name)
      if (t) out.push(t)
    }
    data = []
    mode = null
  }
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.split('$$')[0].trimEnd()
    if (line.startsWith('##')) {
      const eq = line.indexOf('=')
      const key = clean(line.slice(2, eq < 0 ? undefined : eq))
      const val = eq < 0 ? '' : line.slice(eq + 1).trim()
      if (mode) flush()
      if (key === 'PAGE') pages++
      if (['XYDATA', 'XYPOINTS', 'PEAKTABLE', 'DATATABLE'].includes(key)) mode = `${key}=${val}`
      else if (key === 'END' && pages === 0) { /* a block or the file ends */ } else labels[key] = val
    } else if (mode && line.trim()) data.push(line)
  }
  flush()
  return out
}

const list = (s?: string) => (s ? s.split(',').map((x) => x.trim()) : [])

function build(L: Record<string, string>, mode: string, lines: string[], name: string): Table | null {
  const [kind, form] = [mode.split('=')[0], mode.slice(mode.indexOf('=') + 1)]
  const nt = !!L.NTUPLES
  // NTUPLES: the first and factor of each column come as lists
  const xf = Number(nt ? list(L.FACTOR)[0] : L.XFACTOR) || 1
  const yf = Number(nt ? list(L.FACTOR)[1] : L.YFACTOR) || 1
  const firstx = Number(nt ? list(L.FIRST)[0] : L.FIRSTX)
  const lastx = Number(nt ? list(L.LAST)[0] : L.LASTX)
  const npts = Number(nt ? list(L.VARDIM)[0] : L.NPOINTS)
  let x: number[] = []
  let y: number[] = []
  if (/\(X\+\+\((Y|R|I)\.\.(Y|R|I)\)\)/i.test(form)) {
    // equally spaced: each line starts with its abscissa; a DIF line repeats the last ordinate
    // of the line before as a check value, which is dropped
    let prevLastDif = false
    for (const l of lines) {
      const v = decodeLine(l)
      if (!v.length) continue
      let ys = v.slice(1)
      // the y check value: the last ordinate of the line before, repeated (DIF form)
      if ((prevLastDif || /[%J-Rj-r]/.test(l)) && y.length && ys.length && Math.abs(ys[0] - y[y.length - 1]) <= 1e-9 * Math.max(1, Math.abs(ys[0]))) ys = ys.slice(1)
      prevLastDif = /[%J-Rj-r]\d*([S-Zs]\d*)?\s*$/.test(l.trim())
      y.push(...ys)
    }
    const n = y.length
    const fx = Number.isFinite(firstx) ? firstx : 0
    const lx = Number.isFinite(lastx) ? lastx : n - 1
    if (Number.isFinite(npts) && npts > 0 && npts < n) y = y.slice(0, npts)
    const m = y.length
    x = y.map((_, i) => (m > 1 ? fx + ((lx - fx) * i) / (m - 1) : fx))
    if (!Number.isFinite(firstx)) x = x.map((v) => v * xf)
    y = y.map((v) => v * yf)
  } else {
    // (XY..XY): pairs
    const v = lines.flatMap((l) => l.split(/[;\s]+/).filter(Boolean).flatMap((p) => p.split(',').map(Number)))
    for (let i = 0; i + 1 < v.length; i += 2) {
      x.push(v[i] * xf)
      y.push(v[i + 1] * yf)
    }
  }
  if (!y.length) return null
  const type = `${L.DATATYPE ?? ''} ${L.DATACLASS ?? ''}`
  let xUnit = (nt ? list(L.UNITS)[0] : L.XUNITS) ?? ''
  let yUnit = (nt ? list(L.UNITS)[1] : L.YUNITS) ?? ''
  let xLabel = 'x'
  let reverse = false
  let hint: Kind | undefined
  // NMR in Hz: ppm from the observe frequency
  const sf = Number(L['.OBSERVEFREQUENCY'] ?? L.OBSERVEFREQUENCY ?? L['$SF'] ?? L['$BF1'])
  if (/NMR/i.test(type) || L['.OBSERVENUCLEUS']) {
    hint = 'nmr'
    reverse = true
    if (/HZ/i.test(xUnit) && sf > 0) {
      x = x.map((v) => v / sf)
      xUnit = 'ppm'
    }
    xLabel = 'δ'
    xUnit = /ppm/i.test(xUnit) ? 'ppm' : xUnit
    yUnit = ''
  } else if (/INFRARED|IR SPECTRUM/i.test(type)) { hint = 'ir'; reverse = true; xLabel = 'Wavenumber' } else if (/RAMAN/i.test(type)) { hint = 'raman'; xLabel = 'Raman shift' } else if (/UV|VIS/i.test(type)) { hint = 'absorbance'; xLabel = 'Wavelength' } else if (/FLUOR|EMISSION/i.test(type)) { hint = 'emission'; xLabel = 'Wavelength' } else if (/CHROMATOGRAM/i.test(type)) { hint = 'chromatogram'; xLabel = 'Time' }
  if (/1\/CM/i.test(xUnit)) { xUnit = 'cm⁻¹'; if (!hint) { hint = 'ir'; reverse = true } }
  if (/NANOMETERS/i.test(xUnit)) xUnit = 'nm'
  if (/^TRANSMITTANCE$/i.test(yUnit)) { yUnit = '%T'; if (hint === 'ir') hint = 'ir' }
  const yLabel = /ABSORBANCE/i.test(yUnit) ? 'Absorbance' : /TRANSMITTANCE|%T/i.test(yUnit) ? 'Transmittance' : 'Intensity'
  if (/ABSORBANCE/i.test(yUnit)) yUnit = ''
  const meta: Record<string, string> = {}
  for (const k of ['TITLE', 'DATATYPE', 'ORIGIN', 'OWNER', 'DATE', 'SPECTROMETERDATASYSTEM', '.OBSERVENUCLEUS', '.SOLVENTNAME', 'SAMPLEDESCRIPTION', 'MOLFORM']) if (L[k]) meta[k] = L[k]
  return {
    name, format: `JCAMP-DX ${L.JCAMPDX ?? ''}`.trim() + (kind === 'PEAKTABLE' ? ' (peak table)' : ''),
    headers: [xLabel, L.TITLE || yLabel], units: [xUnit, yUnit], columns: [x, y], meta,
    hint: { kind: hint, xLabel, yLabel, xUnit, yUnit, reverseX: reverse },
  }
}
