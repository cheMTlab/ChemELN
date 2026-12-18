/** The views of Plot: for each, which series it draws, how, and what it computes. Pure: series
 * and options in, a chart spec and tables of results out. */
import { chromPeaks, gFactor, nmrIntegrals, pickPeaks, stokes } from './analysis'
import { seriesStyle } from '../../components/chartPalette'
import { type ChartSpec, type Marker, type Region, type Style, type Trace } from './Chart'
import type { ParamRow } from './exports'
import { arrhenius, binding11, calibration, eyring, firstOrder, fitReconvolution, fitTail, michaelisMenten, quantumYield, secondOrder, sternVolmer } from './fit'
import { integrate, interp, processed } from './process'
import { kindDefaults } from './recognise'
import type { Kind, Processed, Series } from './types'

export type ViewId = 'overlay' | 'absem' | 'cd' | 'decay' | 'sv' | 'mm' | 'kinetics' | 'eyring' | 'arrhenius' | 'binding' | 'calibration' | 'qy'

export const VIEWS: { id: ViewId; label: string; hint: string; group: 'Spectra and traces' | 'Fits and plots' }[] = [
  { id: 'overlay', label: 'Overlay', hint: 'Any number of spectra, traces or chromatograms, overlaid or offset; peaks, NMR integrals and chromatogram peak areas.', group: 'Spectra and traces' },
  { id: 'absem', label: 'Absorption + emission', hint: 'Absorption on the left axis, emission, excitation or phosphorescence on the right, with the Stokes shift.', group: 'Spectra and traces' },
  { id: 'cd', label: 'CD / VCD + absorption', hint: 'CD (mdeg or Δε) with the absorption on a second axis, or the g-factor.', group: 'Spectra and traces' },
  { id: 'decay', label: 'Lifetime decay', hint: 'Log counts with the IRF; 1–3 exponential tail or reconvolution fits, χ²ᵣ and residuals.', group: 'Spectra and traces' },
  { id: 'sv', label: 'Stern–Volmer', hint: 'I₀/I or τ₀/τ against quencher concentration, or integrated emission spectra: K_SV and kq.', group: 'Fits and plots' },
  { id: 'mm', label: 'Michaelis–Menten', hint: 'Rate against substrate: Km, Vmax and kcat by a non-linear fit; Lineweaver–Burk to look at.', group: 'Fits and plots' },
  { id: 'kinetics', label: 'Kinetics (1st / 2nd order)', hint: 'A signal against time: rate constant and half-life.', group: 'Fits and plots' },
  { id: 'eyring', label: 'Eyring', hint: 'k against T: ΔH‡, ΔS‡ and ΔG‡.', group: 'Fits and plots' },
  { id: 'arrhenius', label: 'Arrhenius', hint: 'k against T: Ea and A.', group: 'Fits and plots' },
  { id: 'binding', label: 'Binding isotherm (1:1)', hint: 'Signal against guest concentration: Ka from the exact 1:1 equation.', group: 'Fits and plots' },
  { id: 'calibration', label: 'Calibration line', hint: 'Signal against concentration: slope, R², LOD, LOQ and unknowns read back.', group: 'Fits and plots' },
  { id: 'qy', label: 'Relative quantum yield', hint: 'Integrated emission against absorbance for a sample and a reference (gradient method).', group: 'Fits and plots' },
]

/** The view a set of series suggests. */
export function suggestView(kinds: Kind[]): ViewId {
  const has = (k: Kind) => kinds.includes(k)
  if (has('decay')) return 'decay'
  if ((has('cd') || has('vcd')) && has('absorbance')) return 'cd'
  if (has('absorbance') && (has('emission') || has('excitation') || has('phosphorescence'))) return 'absem'
  return 'overlay'
}

export type ViewOpts = {
  // overlay
  offset?: number
  stack?: 'none' | 'offset'
  peaks?: boolean
  peakThreshold?: number
  integrals?: string
  refH?: number
  areas?: boolean
  reverseX?: 'auto' | 'yes' | 'no'
  logY?: boolean
  xMin?: number | ''
  xMax?: number | ''
  // abs/em
  normalise?: boolean
  absFrom?: number | ''
  absTo?: number | ''
  // cd
  gfactor?: boolean
  // decay
  method?: 'tail' | 'reconvolution'
  nExp?: number
  skip?: number
  fitFrom?: number | ''
  fitTo?: number | ''
  irf?: string
  decayLinear?: boolean
  // the analyses
  source?: string
  svMode?: 'ratio' | 'intensity' | 'lifetime' | 'spectra'
  tau0?: number | ''
  q?: Record<string, number | ''>
  enzyme?: number | ''
  order?: 1 | 2
  a0?: number | ''
  tempC?: boolean
  H0?: number | ''
  unknown?: string
  qySample?: string
  qyRef?: string
  qyPhi?: number | ''
  qyNs?: number | ''
  qyNr?: number | ''
  lb?: boolean
}

export const DEFAULT_OPTS: ViewOpts = {
  offset: 0, stack: 'none', peaks: false, peakThreshold: 5, integrals: '', refH: 1, areas: false, reverseX: 'auto', logY: false, xMin: '', xMax: '',
  normalise: true, absFrom: '', absTo: '', gfactor: false, method: 'reconvolution', nExp: 2, skip: 0, fitFrom: '', fitTo: '', irf: '',
  source: '', svMode: 'ratio', tau0: '', q: {}, enzyme: '', order: 1, a0: '', tempC: false, H0: '', unknown: '', qySample: '', qyRef: '', qyPhi: '', qyNs: 1.333, qyNr: 1.333, lb: false,
}

export type Table = { title: string; columns: string[]; rows: (string | number)[][] }
export type Built = { spec: ChartSpec; params: ParamRow[]; tables: Table[]; notes: string[]; data: { name: string; d: Processed }[] }

const ax = (label: string, unit: string) => (unit ? `${label} (${unit})` : label)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const SPECTRAL = new Set<Kind>(['emission', 'excitation', 'phosphorescence'])

/** Colour, line pattern and marker of a series: from the chosen palette, in the order of the
 * list (a colour set by hand wins). */
export function styleOf(all: Series[], s: Series, palette: string, shapes = false, sequence: Style['sequence'] = 'palette') {
  const st = seriesStyle(palette, Math.max(0, all.indexOf(s)), all.length, shapes, sequence)
  return { ...st, colour: s.colour || st.colour }
}

export const colourOf = (all: Series[], s: Series, style: Pick<Style, 'palette' | 'sequence'>) => styleOf(all, s, style.palette, false, style.sequence).colour

/** Numbers in free text: "0.1, 0.2; 0.5" → [0.1, 0.2, 0.5]. */
export const numbers = (s: string) => (s.match(/[-+]?\d*[.,]?\d+(?:[eE][-+]?\d+)?/g) ?? []).map((v) => Number(v.replace(',', '.')))

/** Regions "1.4-1.0, 3.9-3.5" (any dash, any order). */
export function parseRegions(s: string): [number, number][] {
  return s.split(/[;,\n]+/).map((p) => p.trim().match(/^([-+]?\d*\.?\d+)\s*(?:-|–|—|to|\.\.)\s*([-+]?\d*\.?\d+)$/)).filter((m): m is RegExpMatchArray => !!m).map((m) => [Number(m[1]), Number(m[2])])
}

/** A smooth curve of a fitted model over the data's x range. */
function curve(xs: number[], f: (x: number) => number, n = 300, log = false): { x: number[]; y: number[] } {
  const lo = Math.min(...xs)
  const hi = Math.max(...xs)
  const x = Array.from({ length: n }, (_, i) => (log ? lo * (hi / lo) ** (i / (n - 1)) : lo + ((hi - lo) * i) / (n - 1)))
  return { x, y: x.map(f) }
}

export function buildView(view: ViewId, all: Series[], o: ViewOpts, style: Style): Built {
  const b = buildInner(view, all, o, style)
  // each series' line pattern and marker go with its colour (fits and helper lines keep theirs)
  const byId = new Map(all.map((s) => [s.id, styleOf(all, s, style.palette, style.shapes, style.sequence)]))
  const traces = b.spec.traces.map((t) => {
    const st = byId.get(t.id)
    return st && !t.dash ? { ...t, pattern: st.dash, marker: st.marker } : t
  })
  return { ...b, spec: { ...b.spec, traces } }
}

function buildInner(view: ViewId, all: Series[], o: ViewOpts, style: Style): Built {
  const vis = all.filter((s) => !s.hidden)
  // the palette's first two colours: data and fit in the fit views
  const pc = (i: number) => seriesStyle(style.palette, i).colour
  const P = vis.map((s) => ({ s, d: processed(s), colour: colourOf(all, s, style) }))
  const params: ParamRow[] = []
  const tables: Table[] = []
  const notes: string[] = []
  const base = { style, xLabel: '', yLabel: '' }
  const data = P.map((p) => ({ name: p.s.name, d: p.d }))
  const source = () => {
    const s = all.find((x) => x.id === o.source) ?? vis[0]
    return s ? { s, d: processed(s) } : undefined
  }
  const empty = (msg: string): Built => ({ spec: { ...base, traces: [] }, params, tables, notes: [msg], data })

  switch (view) {
    case 'overlay': {
      if (!P.length) return empty('Drop files, or show a series, to see it here.')
      const first = P[0].d
      const mixed = new Set(P.map((p) => p.d.xUnit)).size > 1
      if (mixed) notes.push('These series have different x units; convert them (Processing) to compare them on one axis.')
      const auto = kindDefaults(first.kind).reverse && (first.xUnit === 'ppm' || first.xUnit === 'cm⁻¹')
      const reverseX = o.reverseX === 'yes' || (o.reverseX !== 'no' && !!auto)
      const span = Math.max(...P.map((p) => Math.max(...p.d.y) - Math.min(0, ...p.d.y))) || 1
      const off = o.stack === 'offset' ? (o.offset || 0.2) * span : 0
      const traces: Trace[] = P.map((p, i) => ({ id: p.s.id, name: p.s.name, x: p.d.x, y: off ? p.d.y.map((v) => v + i * off) : p.d.y, colour: p.colour }))
      const markers: Marker[] = []
      let regions: Region[] | undefined
      if (o.peaks) {
        P.forEach((p, i) => {
          const minSep = Math.abs(p.d.x[p.d.x.length - 1] - p.d.x[0]) / 150
          const pk = pickPeaks(p.d.x, p.d.y, (o.peakThreshold ?? 5) / 100, minSep).slice(0, 40)
          const dig = p.d.xUnit === 'ppm' ? 2 : p.d.xUnit === 'cm⁻¹' || p.d.xUnit === 'nm' ? 0 : 2
          for (const k of pk) markers.push({ x: k.x, y: k.y + i * off, label: k.x.toFixed(dig), colour: p.colour })
          tables.push({ title: `Peaks: ${p.s.name}`, columns: [ax(p.d.xLabel, p.d.xUnit), 'Height'], rows: pk.map((k) => [+k.x.toFixed(dig + 2), +k.y.toPrecision(5)]) })
        })
      }
      const regs = o.integrals ? parseRegions(o.integrals) : []
      if (regs.length) {
        const first = P[0]
        const ints = nmrIntegrals(first.d.x, first.d.y, regs, 0, o.refH || 1)
        regions = ints.map((r) => ({ from: r.from, to: r.to, label: r.value.toFixed(2) }))
        for (const p of P) {
          const vals = nmrIntegrals(p.d.x, p.d.y, regs, 0, o.refH || 1)
          tables.push({ title: `Integrals: ${p.s.name} (first region = ${o.refH || 1})`, columns: ['From', 'To', 'Integral', 'Area'], rows: vals.map((v) => [v.from, v.to, +v.value.toFixed(3), +v.area.toPrecision(5)]) })
          vals.forEach((v, k) => params.push({ group: p.s.name, name: `Integral ${v.from}–${v.to}`, value: +v.value.toFixed(4), unit: k === 0 ? 'reference' : '' }))
        }
      }
      if (o.areas) {
        for (const p of P) {
          const pk = chromPeaks(p.d.x, p.d.y)
          tables.push({ title: `Peak areas: ${p.s.name}`, columns: [ax('Time', p.d.xUnit), 'Height', 'Area', 'Area %', 'Width (½ h)'], rows: pk.map((k) => [+k.rt.toFixed(3), +k.height.toPrecision(4), +k.area.toPrecision(5), +k.areaPct.toFixed(2), +k.width.toFixed(4)]) })
          pk.forEach((k) => markers.push({ x: k.rt, y: interp(p.d.x, p.d.y, k.rt), label: k.rt.toFixed(2), colour: p.colour }))
          pk.forEach((k) => params.push({ group: p.s.name, name: `Peak at ${k.rt.toFixed(3)}`, value: +k.area.toPrecision(6), unit: `area (${k.areaPct.toFixed(1)} %)` }))
        }
      }
      const xr: [number, number] | undefined = isNum(o.xMin) && isNum(o.xMax) ? [Math.min(o.xMin, o.xMax), Math.max(o.xMin, o.xMax)] : undefined
      return {
        spec: { ...base, traces, markers, regions, reverseX, logY: !!o.logY, xRange: xr, xLabel: ax(first.xLabel, first.xUnit), yLabel: off ? `${first.yLabel} (offset)` : ax(first.yLabel, first.yUnit) },
        params, tables, notes, data,
      }
    }

    case 'absem': {
      const abs = P.filter((p) => p.d.kind === 'absorbance' || p.d.kind === 'transmittance')
      const em = P.filter((p) => SPECTRAL.has(p.d.kind))
      if (!abs.length && !em.length) return empty('Show an absorption and an emission (or excitation) spectrum.')
      const norm = (y: number[]) => { const m = Math.max(...y); return o.normalise ? y.map((v) => v / (m || 1)) : y }
      const traces: Trace[] = [
        ...abs.map((p) => ({ id: p.s.id, name: p.s.name, x: p.d.x, y: norm(p.d.y), colour: p.colour })),
        ...em.map((p) => ({ id: p.s.id, name: p.s.name, x: p.d.x, y: norm(p.d.y), colour: p.colour, axis: 'y2' as const, dash: p.d.kind !== 'emission' })),
      ]
      const range: [number, number] | undefined = isNum(o.absFrom) && isNum(o.absTo) ? [o.absFrom, o.absTo] : undefined
      if (abs.length && em.length) {
        for (const e of em) {
          const st = stokes(abs[0].d, e.d, range)
          tables.push({ title: `${abs[0].s.name} → ${e.s.name}`, columns: ['Quantity', 'Value'], rows: [
            ['Absorption maximum (nm)', +st.absMax.toFixed(1)], [`${e.d.kind === 'emission' ? 'Emission' : 'Band'} maximum (nm)`, +st.emMax.toFixed(1)],
            ['Stokes shift (nm)', +st.shiftNm.toFixed(1)], ['Stokes shift (cm⁻¹)', Math.round(st.shiftCm)],
            ['Crossing of normalised spectra (nm)', st.cross ? +st.cross.toFixed(1) : '—'], ['E₀,₀ estimate (eV)', st.e00 ? +st.e00.toFixed(3) : '—'],
          ] })
          params.push({ group: e.s.name, name: 'Stokes shift', value: Math.round(st.shiftCm), unit: 'cm⁻¹' }, { group: e.s.name, name: 'λmax abs', value: st.absMax, unit: 'nm' }, { group: e.s.name, name: 'λmax em', value: st.emMax, unit: 'nm' })
          if (st.e00) params.push({ group: e.s.name, name: 'E0,0 (crossing)', value: +st.e00.toFixed(3), unit: 'eV' })
        }
        if (abs[0].d.xUnit !== 'nm') notes.push('The Stokes shift is worked out on a wavelength axis (nm).')
      }
      const x0 = (abs[0] ?? em[0]).d
      return {
        spec: { ...base, traces, xLabel: ax(x0.xLabel, x0.xUnit), yLabel: o.normalise ? 'Normalised absorbance' : ax(abs[0]?.d.yLabel ?? 'Absorbance', abs[0]?.d.yUnit ?? ''), y2Label: em.length ? (o.normalise ? 'Normalised intensity' : ax(em[0].d.yLabel, em[0].d.yUnit)) : undefined },
        params, tables, notes, data,
      }
    }

    case 'cd': {
      const cd = P.filter((p) => p.d.kind === 'cd' || p.d.kind === 'vcd')
      const abs = P.filter((p) => p.d.kind === 'absorbance')
      if (!cd.length) return empty('Show a CD or VCD spectrum (and its absorption, for the g-factor).')
      const first = cd[0].d
      if (o.gfactor) {
        if (!abs.length) return empty('The g-factor needs the absorption spectrum too (Jasco files hold it in the third column).')
        const traces: Trace[] = cd.map((p) => { const g = gFactor(p.d, abs[0].d, p.d.yUnit === 'mdeg'); return { id: p.s.id, name: p.s.name, x: g.x, y: g.y, colour: p.colour } })
        cd.forEach((p, i) => {
          const g = traces[i]
          const k = g.y.reduce((b, v, j) => (Math.abs(v) > Math.abs(g.y[b]) ? j : b), 0)
          if (g.y.length) params.push({ group: p.s.name, name: '|g| max', value: +g.y[k].toExponential(3), unit: `at ${g.x[k]} ${first.xUnit}` })
        })
        if (first.yUnit !== 'mdeg') notes.push('g = Δε/ε needs CD in mdeg (or Δε and ε); the values here divide the CD by the absorbance as they are.')
        return { spec: { ...base, traces, xLabel: ax(first.xLabel, first.xUnit), yLabel: 'g-factor', reverseX: first.kind === 'vcd' }, params, tables, notes, data }
      }
      const traces: Trace[] = [
        ...cd.map((p) => ({ id: p.s.id, name: p.s.name, x: p.d.x, y: p.d.y, colour: p.colour })),
        ...abs.map((p) => ({ id: p.s.id, name: p.s.name, x: p.d.x, y: p.d.y, colour: p.colour, axis: 'y2' as const, dash: true })),
        { id: 'zero', name: '', x: [Math.min(...first.x), Math.max(...first.x)], y: [0, 0], colour: '#888888', width: 0.8, legend: false },
      ]
      return { spec: { ...base, traces, xLabel: ax(first.xLabel, first.xUnit), yLabel: ax(first.yLabel, first.yUnit), y2Label: abs.length ? ax(abs[0].d.yLabel, abs[0].d.yUnit) : undefined, reverseX: first.kind === 'vcd' }, params, tables, notes, data }
    }

    case 'decay': {
      const decays = P.filter((p) => p.d.kind === 'decay')
      const irf = all.find((s) => s.id === o.irf) ?? all.find((s) => s.kind === 'irf')
      if (!decays.length) return empty('Show a lifetime decay (and its IRF, for a reconvolution fit).')
      const traces: Trace[] = []
      const residuals: Trace[] = []
      if (irf) { const d = processed(irf); traces.push({ id: irf.id, name: irf.name, x: d.x, y: d.y, colour: '#999999', width: 1 }) }
      const n = Math.min(3, Math.max(1, o.nExp ?? 2))
      for (const p of decays) {
        traces.push({ id: p.s.id, name: p.s.name, x: p.d.x, y: p.d.y, colour: p.colour, mode: 'points', width: 1 })
        let fit
        try {
          if (o.method === 'reconvolution' && irf) {
            const di = processed(irf)
            const sameAxis = di.x.length === p.d.x.length && Math.abs(di.x[1] - di.x[0] - (p.d.x[1] - p.d.x[0])) < 1e-9
            const irfY = sameAxis ? di.y : p.d.x.map((t) => Math.max(0, interp(di.x, di.y, t) || 0))
            fit = fitReconvolution(p.d.x, p.d.y, irfY, n, { from: isNum(o.fitFrom) ? o.fitFrom : undefined, end: isNum(o.fitTo) ? o.fitTo : undefined })
          } else {
            if (o.method === 'reconvolution') notes.push('No IRF shown: a tail fit is used instead. Add the IRF file (or mark a series as IRF) to fit by reconvolution.')
            fit = fitTail(p.d.x, p.d.y, n, { skip: o.skip ?? 0, end: isNum(o.fitTo) ? o.fitTo : undefined })
          }
        } catch {
          notes.push(`${p.s.name}: the fit did not run.`)
          continue
        }
        traces.push({ id: `${p.s.id}-fit`, name: `${n}-exp. fit`, x: fit.t, y: fit.fit, colour: '#000000', width: 1.6 })
        residuals.push({ id: `${p.s.id}-res`, name: '', x: fit.t, y: fit.wres, colour: p.colour })
        const u = p.d.xUnit || 'ns'
        fit.tau.forEach((t, k) => {
          params.push({ group: p.s.name, name: `τ${k + 1}`, value: +t.toPrecision(4), se: +fit.seTau[k].toPrecision(2), unit: u })
          if (n > 1) params.push({ group: p.s.name, name: `a${k + 1} (amplitude)`, value: +fit.amp[k].toFixed(3) }, { group: p.s.name, name: `f${k + 1} (intensity fraction)`, value: +fit.frac[k].toFixed(3) })
        })
        if (n > 1) params.push({ group: p.s.name, name: 'τ average (amplitude)', value: +fit.tauAmp.toPrecision(4), unit: u }, { group: p.s.name, name: 'τ average (intensity)', value: +fit.tauInt.toPrecision(4), unit: u })
        if (fit.shift !== undefined) params.push({ group: p.s.name, name: 'IRF shift', value: +fit.shift.toPrecision(3), unit: u })
        params.push({ group: p.s.name, name: 'Background', value: +fit.background.toPrecision(4) }, { group: p.s.name, name: 'χ²ᵣ', value: +fit.chi2red.toFixed(3) }, { group: p.s.name, name: 'Method', value: fit.method === 'tail' ? 'tail fit' : 'reconvolution' })
        if (fit.chi2red > 1.3) notes.push(`${p.s.name}: χ²ᵣ = ${fit.chi2red.toFixed(2)}: the model misses part of the decay; try one more exponential or a reconvolution fit.`)
      }
      const d0 = decays[0].d
      return { spec: { ...base, traces, residuals, residualLabel: 'Res.', logY: !o.decayLinear, xLabel: ax(d0.xLabel, d0.xUnit), yLabel: ax(d0.yLabel || 'Counts', d0.yUnit) }, params, tables, notes, data }
    }

    case 'sv': {
      let Q: number[] = []
      let r: number[] = []
      if (o.svMode === 'spectra') {
        const em = P.filter((p) => SPECTRAL.has(p.d.kind) || p.d.kind === 'generic')
        const pts = em.map((p) => ({ q: o.q?.[p.s.id], I: Math.abs(integrate(p.d.x, p.d.y)) })).filter((v): v is { q: number; I: number } => isNum(v.q))
        const zero = pts.find((v) => v.q === 0)
        if (!zero) return empty('Give each spectrum its quencher concentration below; one of them must be 0 (no quencher).')
        Q = pts.map((v) => v.q)
        r = pts.map((v) => zero.I / v.I)
        tables.push({ title: 'Integrated emission', columns: ['Series', '[Q] (M)', 'Integral', 'I₀/I'], rows: em.map((p) => { const q = o.q?.[p.s.id]; const I = Math.abs(integrate(p.d.x, p.d.y)); return [p.s.name, isNum(q) ? q : '—', +I.toPrecision(5), isNum(q) ? +(zero.I / I).toFixed(4) : '—'] }) })
      } else {
        const src = source()
        if (!src) return empty('Pick the series with [Q] as x and I₀/I, I or τ as y.')
        Q = src.d.x
        const i0 = Q.indexOf(Math.min(...Q))
        r = o.svMode === 'intensity' || o.svMode === 'lifetime' ? src.d.y.map((v) => src.d.y[i0] / v) : src.d.y
        if (o.svMode !== 'ratio' && Q[i0] !== 0) notes.push('The lowest concentration is not 0: it is taken as the reference (I₀ or τ₀).')
      }
      if (Q.length < 2) return empty('At least two points are needed.')
      const tau0 = isNum(o.tau0) ? o.tau0 * 1e-9 : undefined
      const sv = sternVolmer(Q, r, tau0)
      params.push({ name: 'K_SV', value: +sv.Ksv.toPrecision(5), se: +sv.seKsv.toPrecision(2), unit: 'M⁻¹' }, { name: 'R²', value: +sv.r2.toFixed(5) })
      if (sv.kq !== undefined) params.push({ name: 'kq', value: +sv.kq.toPrecision(4), se: +(sv.seKq ?? 0).toPrecision(2), unit: 'M⁻¹ s⁻¹' })
      if (sv.kq !== undefined && sv.kq > 2e10) notes.push('kq is above the diffusion limit (~10¹⁰ M⁻¹ s⁻¹): static quenching or binding may contribute.')
      const c = curve([0, ...Q], (q) => 1 + sv.Ksv * q, 2)
      const yl = o.svMode === 'lifetime' ? 'τ₀/τ' : 'I₀/I'
      return { spec: { ...base, traces: [{ id: 'pts', name: 'Data', x: Q, y: r, colour: pc(0), mode: 'points' }, { id: 'fit', name: `K_SV = ${sv.Ksv.toPrecision(4)} M⁻¹`, x: c.x, y: c.y, colour: pc(1) }], xLabel: '[Q] (M)', yLabel: yl }, params, tables, notes, data }
    }

    case 'mm': {
      const src = source()
      if (!src || src.d.x.length < 3) return empty('Pick the series with [S] as x and the rate as y (at least three points).')
      const E = isNum(o.enzyme) ? o.enzyme : undefined
      const m = michaelisMenten(src.d.x, src.d.y, E)
      const xu = src.d.xUnit || 'conc.'
      const yu = src.d.yUnit || 'rate'
      params.push({ name: 'Km', value: +m.Km.toPrecision(4), se: +m.seKm.toPrecision(2), unit: xu }, { name: 'Vmax', value: +m.Vmax.toPrecision(4), se: +m.seVmax.toPrecision(2), unit: yu })
      if (m.kcat !== undefined) params.push({ name: 'kcat', value: +m.kcat.toPrecision(4), se: +(m.seKcat ?? 0).toPrecision(2), unit: `${yu} per enzyme unit` }, { name: 'kcat/Km', value: +(m.kcat / m.Km).toPrecision(4) })
      params.push({ name: 'Km (Lineweaver–Burk, for comparison)', value: +m.lineweaverBurk.Km.toPrecision(4), unit: xu }, { name: 'Vmax (Lineweaver–Burk, for comparison)', value: +m.lineweaverBurk.Vmax.toPrecision(4), unit: yu })
      if (o.lb) {
        const x = src.d.x.map((v) => 1 / v)
        const y = src.d.y.map((v) => 1 / v)
        const c = curve([0, ...x], (v) => (m.Km / m.Vmax) * v + 1 / m.Vmax, 2)
        notes.push('Lineweaver–Burk is shown to look at: Km and Vmax come from the non-linear fit (the double-reciprocal line overweights low [S]).')
        return { spec: { ...base, traces: [{ id: 'pts', name: 'Data', x, y, colour: pc(0), mode: 'points' }, { id: 'fit', name: 'From the non-linear fit', x: c.x, y: c.y, colour: pc(1) }], xLabel: `1/[S] (1/${xu})`, yLabel: `1/v (1/${yu})` }, params, tables, notes, data }
      }
      const c = curve([0, ...src.d.x], (s) => (m.Vmax * s) / (m.Km + s))
      return { spec: { ...base, traces: [{ id: 'pts', name: 'Data', x: src.d.x, y: src.d.y, colour: pc(0), mode: 'points' }, { id: 'fit', name: 'Michaelis–Menten fit', x: c.x, y: c.y, colour: pc(1) }], xLabel: ax(src.d.xLabel === 'x' ? '[S]' : src.d.xLabel, src.d.xUnit), yLabel: ax(src.d.yLabel === 'y' ? 'v' : src.d.yLabel, src.d.yUnit) }, params, tables, notes, data }
    }

    case 'kinetics': {
      const src = source()
      if (!src || src.d.x.length < 4) return empty('Pick a kinetics trace (signal against time).')
      const tu = src.d.xUnit || 't'
      let c
      if (o.order === 2) {
        const a0 = isNum(o.a0) ? o.a0 : undefined
        const k = secondOrder(src.d.x, src.d.y, a0)
        params.push({ name: "k' = k[A]₀", value: +k.kp.toPrecision(4), se: +k.seKp.toPrecision(2), unit: `${tu}⁻¹` }, { name: 'First half-life', value: +k.half.toPrecision(4), unit: tu })
        if (k.k !== undefined) params.push({ name: 'k', value: +k.k.toPrecision(4), unit: `M⁻¹ ${tu}⁻¹` })
        params.push({ name: 'χ²ᵣ', value: +k.fit.chi2red.toPrecision(3) })
        c = curve(src.d.x, (t) => k.yinf + (k.y0 - k.yinf) / (1 + k.kp * t))
      } else {
        const k = firstOrder(src.d.x, src.d.y)
        params.push({ name: 'k', value: +k.k.toPrecision(4), se: +k.seK.toPrecision(2), unit: `${tu}⁻¹` }, { name: 'Half-life', value: +k.half.toPrecision(4), unit: tu }, { name: 'y₀', value: +k.y0.toPrecision(4) }, { name: 'y∞', value: +k.yinf.toPrecision(4) })
        c = curve(src.d.x, (t) => k.yinf + (k.y0 - k.yinf) * Math.exp(-k.k * t))
      }
      return { spec: { ...base, traces: [{ id: 'pts', name: src.s.name, x: src.d.x, y: src.d.y, colour: pc(0), mode: src.d.x.length > 200 ? 'line' : 'points' }, { id: 'fit', name: o.order === 2 ? 'Second-order fit' : 'First-order fit', x: c.x, y: c.y, colour: pc(1) }], xLabel: ax(src.d.xLabel, src.d.xUnit), yLabel: ax(src.d.yLabel, src.d.yUnit) }, params, tables, notes, data }
    }

    case 'eyring':
    case 'arrhenius': {
      const src = source()
      if (!src || src.d.x.length < 3) return empty('Pick a series with the temperature as x and the rate constant as y (three or more points).')
      const T = src.d.x.map((v) => (o.tempC ? v + 273.15 : v))
      const k = src.d.y
      if (Math.min(...T) < 150) notes.push('These temperatures look like °C: tick "x in °C".')
      const ix = T.map((v) => 1 / v)
      if (view === 'eyring') {
        const e = eyring(T, k)
        params.push({ name: 'ΔH‡', value: +(e.dH / 1000).toPrecision(4), se: +(e.seDH / 1000).toPrecision(2), unit: 'kJ mol⁻¹' }, { name: 'ΔS‡', value: +e.dS.toPrecision(4), se: +e.seDS.toPrecision(2), unit: 'J mol⁻¹ K⁻¹' }, { name: 'ΔG‡ (298.15 K)', value: +(e.dG298 / 1000).toPrecision(4), unit: 'kJ mol⁻¹' }, { name: 'R²', value: +e.r2.toFixed(5) })
        const c = curve(ix, (v) => e.line.intercept + e.line.slope * v, 2)
        return { spec: { ...base, traces: [{ id: 'pts', name: 'Data', x: ix, y: k.map((v, i) => Math.log(v / T[i])), colour: pc(0), mode: 'points' }, { id: 'fit', name: 'Eyring line', x: c.x, y: c.y, colour: pc(1) }], xLabel: '1/T (K⁻¹)', yLabel: 'ln(k/T)' }, params, tables, notes, data }
      }
      const a = arrhenius(T, k)
      params.push({ name: 'Ea', value: +(a.Ea / 1000).toPrecision(4), se: +(a.seEa / 1000).toPrecision(2), unit: 'kJ mol⁻¹' }, { name: 'A', value: +a.A.toPrecision(4), unit: `as k (${src.d.yUnit || 'units of k'})` }, { name: 'ln A', value: +a.lnA.toPrecision(4), se: +a.seLnA.toPrecision(2) }, { name: 'R²', value: +a.r2.toFixed(5) })
      const c = curve(ix, (v) => a.line.intercept + a.line.slope * v, 2)
      return { spec: { ...base, traces: [{ id: 'pts', name: 'Data', x: ix, y: k.map(Math.log), colour: pc(0), mode: 'points' }, { id: 'fit', name: 'Arrhenius line', x: c.x, y: c.y, colour: pc(1) }], xLabel: '1/T (K⁻¹)', yLabel: 'ln k' }, params, tables, notes, data }
    }

    case 'binding': {
      const src = source()
      if (!src || src.d.x.length < 4) return empty('Pick a titration: guest concentration (M) as x, the signal as y.')
      if (!isNum(o.H0) || o.H0 <= 0) return empty('Give the host concentration [H]₀ (M).')
      const b = binding11(src.d.x, src.d.y, o.H0)
      params.push({ name: 'Ka', value: +b.Ka.toPrecision(4), unit: 'M⁻¹' }, { name: 'log Ka', value: +Math.log10(b.Ka).toFixed(3), se: +b.seLogKa.toPrecision(2) }, { name: 'Kd', value: +b.Kd.toPrecision(4), unit: 'M' }, { name: 'Δy max', value: +b.dYmax.toPrecision(4) }, { name: 'y₀', value: +b.y0.toPrecision(4) })
      const H0 = o.H0
      const c = curve(src.d.x, (g) => { const kd = 1 / b.Ka; const s = H0 + g + kd; return b.y0 + b.dYmax * ((s - Math.sqrt(Math.max(0, s * s - 4 * H0 * g))) / 2 / H0) })
      if (b.Ka * H0 > 1000) notes.push('Ka × [H]₀ is above 1000: the curve is nearly a sharp break and Ka is poorly defined; titrate at a lower concentration.')
      if (b.Ka * H0 < 0.1) notes.push('Ka × [H]₀ is below 0.1: little of the host binds and Ka is poorly defined; titrate at a higher concentration.')
      return { spec: { ...base, traces: [{ id: 'pts', name: 'Data', x: src.d.x, y: src.d.y, colour: pc(0), mode: 'points' }, { id: 'fit', name: '1:1 fit', x: c.x, y: c.y, colour: pc(1) }], xLabel: ax(src.d.xLabel === 'x' ? '[G]' : src.d.xLabel, src.d.xUnit || 'M'), yLabel: ax(src.d.yLabel, src.d.yUnit) }, params, tables, notes, data }
    }

    case 'calibration': {
      const src = source()
      if (!src || src.d.x.length < 3) return empty('Pick the standards: concentration as x, signal as y.')
      const c = calibration(src.d.x, src.d.y)
      params.push({ name: 'Slope', value: +c.slope.toPrecision(5), se: +c.seSlope.toPrecision(2) }, { name: 'Intercept', value: +c.intercept.toPrecision(5), se: +c.seIntercept.toPrecision(2) }, { name: 'R²', value: +c.r2.toFixed(5) }, { name: 'LOD (3.3 s/slope)', value: +c.lod.toPrecision(3), unit: src.d.xUnit }, { name: 'LOQ (10 s/slope)', value: +c.loq.toPrecision(3), unit: src.d.xUnit })
      const unknowns = numbers(o.unknown ?? '')
      if (unknowns.length) tables.push({ title: 'Unknowns', columns: ['Signal', ax('Concentration', src.d.xUnit)], rows: unknowns.map((u) => [u, +c.predict(u).toPrecision(4)]) })
      unknowns.forEach((u) => params.push({ name: `Unknown (signal ${u})`, value: +c.predict(u).toPrecision(4), unit: src.d.xUnit }))
      const line = curve(src.d.x, (v) => c.intercept + c.slope * v, 2)
      return { spec: { ...base, traces: [{ id: 'pts', name: 'Standards', x: src.d.x, y: src.d.y, colour: pc(0), mode: 'points' }, { id: 'fit', name: `y = ${c.slope.toPrecision(4)}x ${c.intercept < 0 ? '−' : '+'} ${Math.abs(c.intercept).toPrecision(3)}`, x: line.x, y: line.y, colour: pc(1) }], xLabel: ax(src.d.xLabel, src.d.xUnit), yLabel: ax(src.d.yLabel, src.d.yUnit) }, params, tables, notes, data }
    }

    case 'qy': {
      const pairs = (s: string) => s.split(/\n|;/).map(numbers).filter((v) => v.length >= 2)
      const S = pairs(o.qySample ?? '')
      const Rf = pairs(o.qyRef ?? '')
      const em = P.filter((p) => SPECTRAL.has(p.d.kind))
      if (em.length) tables.push({ title: 'Integrated emission of the shown spectra (to copy into the lists)', columns: ['Series', 'Integral'], rows: em.map((p) => [p.s.name, +Math.abs(integrate(p.d.x, p.d.y)).toPrecision(6)]) })
      if (S.length < 2 || Rf.length < 2 || !isNum(o.qyPhi)) return empty('Enter at least two "absorbance, integrated emission" lines for the sample and the reference, and the reference quantum yield.')
      const q = quantumYield({ A: S.map((v) => v[0]), F: S.map((v) => v[1]), n: isNum(o.qyNs) ? o.qyNs : 1.333 }, { A: Rf.map((v) => v[0]), F: Rf.map((v) => v[1]), n: isNum(o.qyNr) ? o.qyNr : 1.333, phi: o.qyPhi })
      params.push({ name: 'Φ (sample)', value: +q.phi.toPrecision(3), se: +q.sePhi.toPrecision(2) }, { name: 'Gradient, sample', value: +q.gradSample.toPrecision(4) }, { name: 'Gradient, reference', value: +q.gradRef.toPrecision(4) }, { name: 'R², sample', value: +q.r2Sample.toFixed(4) }, { name: 'R², reference', value: +q.r2Ref.toFixed(4) })
      if (Math.max(...S.map((v) => v[0]), ...Rf.map((v) => v[0])) > 0.1) notes.push('Some absorbances are above 0.1: inner-filter effects bend the line; keep A < 0.1 at the excitation wavelength.')
      const ls = curve([0, ...S.map((v) => v[0])], (a) => q.gradSample * a, 2)
      const lr = curve([0, ...Rf.map((v) => v[0])], (a) => q.gradRef * a, 2)
      return {
        spec: { ...base, traces: [
          { id: 's', name: 'Sample', x: S.map((v) => v[0]), y: S.map((v) => v[1]), colour: pc(0), mode: 'points' }, { id: 'sl', name: '', x: ls.x, y: ls.y, colour: pc(0), legend: false },
          { id: 'r', name: 'Reference', x: Rf.map((v) => v[0]), y: Rf.map((v) => v[1]), colour: pc(1), mode: 'points' }, { id: 'rl', name: '', x: lr.x, y: lr.y, colour: pc(1), legend: false },
        ], xLabel: 'Absorbance at the excitation wavelength', yLabel: 'Integrated emission' },
        params, tables, notes, data,
      }
    }
  }
}
