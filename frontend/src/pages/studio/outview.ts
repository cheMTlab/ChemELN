/** View outputs: what the browser reads itself (cubes, .xyz), spectra, and the tables' CSV.
 *
 * ORCA, Gaussian, xtb, .hess, .engrad, .fchk and .molden files go to /api/chem/view-outputs/,
 * which parses them in memory and keeps nothing (backend outview.py). Cube and .xyz files never
 * leave the browser.
 */
import type { NormalMode } from './xyz'

export type Param = { key: string; label: string; value: string | number; unit?: string }
export type Step = { xyz: string; e: number | null }
export type Excitation = {
  n: number; ev: number; nm: number; f: number; r?: number; label?: string; mult?: number | null
  transitions: { from: string; to: string; weight: number }[]
}
export type Frontier = { homo?: number; lumo?: number | null; homo_ev?: number; lumo_ev?: number; gap_ev?: number; levels: { index: number; ev: number; occ: number }[] }
export type OutputResult = {
  name: string
  kind: string
  program: string
  version: string
  ok: boolean | null
  params: Param[]
  xyz: string
  symbols: string[]
  steps: Step[]
  modes: NormalMode[]
  excitations: Excitation[]
  ecd: boolean
  nmr: { atom: number; element: string; iso: number; aniso: number }[]
  charges: Record<string, number[]>
  orbitals: Frontier | null
  warnings: string[]
}
export type CubeData = {
  name: string; kind: 'cube'; title: string; xyz: string; cube: string
  natoms: number; points: [number, number, number]; spacing: number; min: number; max: number; signed: boolean
}
export type Loaded = { id: string; name: string; size: number } & (
  | { status: 'loading' }
  | { status: 'error'; error: string }
  | { status: 'output'; result: OutputResult }
  | { status: 'cube'; cube: CubeData }
)

const BOHR = 0.529177210903
const SYM = 'X H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn'.split(' ')

/** The files the browser reads itself. */
export const readsInBrowser = (name: string) => /\.(cube|cub|xyz|trj)$/i.test(name)
export const ACCEPT = '.out,.log,.txt,.hess,.engrad,.fchk,.fch,.molden,.mold,.molf,.xyz,.trj,.cube,.cub'

/** A Gaussian cube file: its atoms as XYZ (Å), its grid and the range of values. */
export function readCube(name: string, text: string): CubeData {
  const lines = text.replace(/\r/g, '').split('\n')
  const head = lines[2]?.trim().split(/\s+/) ?? []
  let natoms = parseInt(head[0], 10)
  if (!Number.isFinite(natoms)) throw new Error('Not a cube file: no atom count on line 3.')
  const withMo = natoms < 0 // negative: an orbital-number line follows the atoms
  natoms = Math.abs(natoms)
  const axes = [3, 4, 5].map((i) => lines[i]?.trim().split(/\s+/).map(Number) ?? [])
  if (axes.some((a) => a.length < 4 || !Number.isFinite(a[0]))) throw new Error('Not a cube file: the grid lines are missing.')
  const points = axes.map((a) => Math.abs(a[0])) as [number, number, number]
  const inAngstrom = axes[0][0] < 0
  const step = Math.hypot(axes[0][1], axes[0][2], axes[0][3])
  const spacing = inAngstrom ? step : step * BOHR
  const atoms: string[] = []
  for (let i = 0; i < natoms; i++) {
    const p = lines[6 + i]?.trim().split(/\s+/).map(Number)
    if (!p || p.length < 5) throw new Error('Not a cube file: fewer atoms than it says.')
    const f = inAngstrom ? 1 : BOHR
    atoms.push(`${SYM[p[0]] ?? 'X'} ${(p[2] * f).toFixed(6)} ${(p[3] * f).toFixed(6)} ${(p[4] * f).toFixed(6)}`)
  }
  let min = Infinity, max = -Infinity
  const first = 6 + natoms + (withMo ? 1 : 0)
  for (let i = first; i < lines.length; i++) {
    const ln = lines[i]
    let j = 0
    while (j < ln.length) {
      while (j < ln.length && ln.charCodeAt(j) <= 32) j++
      let k = j
      while (k < ln.length && ln.charCodeAt(k) > 32) k++
      if (k > j) {
        const v = +ln.slice(j, k)
        if (v < min) min = v
        if (v > max) max = v
      }
      j = k
    }
  }
  if (!Number.isFinite(min)) throw new Error('Not a cube file: no grid values.')
  const title = [lines[0], lines[1]].map((s) => s.trim()).filter(Boolean).join(' · ')
  return {
    name, kind: 'cube', title, cube: text, natoms, points, spacing, min, max, signed: min < 0 && max > 0,
    xyz: `${natoms}\n${name}\n${atoms.join('\n')}\n`,
  }
}

/** A sensible first isovalue: orbitals 0.05 (or a quarter of the largest value when smaller),
 * densities 0.02. */
export function defaultIso(c: CubeData): number {
  const top = Math.max(Math.abs(c.min), Math.abs(c.max))
  const guess = c.signed ? 0.05 : 0.02
  return +Math.min(guess, top / 4 || guess).toPrecision(2)
}

/** Every structure in an .xyz (one, or a trajectory), with the energy in the comment line when
 * there is one ("energy: -7.71" from xtb, or a bare number). */
export function readXyz(name: string, text: string): OutputResult {
  const lines = text.replace(/\r/g, '').split('\n')
  const steps: Step[] = []
  let i = 0
  while (i < lines.length) {
    const s = lines[i].trim()
    if (!s) { i++; continue }
    const n = parseInt(s, 10)
    if (!Number.isFinite(n) || String(n) !== s.split(/\s+/)[0]) break
    const comment = lines[i + 1] ?? ''
    const atoms = lines.slice(i + 2, i + 2 + n)
    if (atoms.length < n || atoms.some((a) => a.trim().split(/\s+/).length < 4)) throw new Error(`Structure ${steps.length + 1} is cut short.`)
    const m = /energy:?\s*(-?\d+\.\d+)/i.exec(comment) ?? /^\s*(-?\d+\.\d+)\s*$/.exec(comment)
    steps.push({ xyz: `${n}\n${comment.trim()}\n${atoms.map((a) => a.trim()).join('\n')}\n`, e: m ? parseFloat(m[1]) : null })
    i += 2 + n
  }
  if (!steps.length) throw new Error('No structures in this .xyz file.')
  const last = steps[steps.length - 1]
  const params: Param[] = [{ key: 'frames', label: 'Structures', value: steps.length }]
  if (last.e != null) params.push({ key: 'energy', label: 'Last energy', value: last.e, unit: 'Eh' })
  return {
    name, kind: 'xyz', program: '', version: '', ok: true, params, xyz: last.xyz,
    symbols: last.xyz.split('\n').slice(2).filter((l) => l.trim()).map((l) => l.trim().split(/\s+/)[0]),
    steps: steps.length > 1 ? steps : [], modes: [], excitations: [], ecd: false, nmr: [], charges: {}, orbitals: null, warnings: [],
  }
}

// --- spectra ---------------------------------------------------------------------------------

export const EV_NM = 1239.84193

/** UV-Vis (oscillator strengths) or ECD (rotatory strengths) broadened with Gaussians of
 * half-width σ (eV), sampled on a wavelength grid (nm). */
export function broadenEv(lines: { ev: number; y: number }[], sigma: number, nm: [number, number], n = 400): { x: number; y: number }[] {
  return Array.from({ length: n }, (_, i) => {
    const x = nm[0] + ((nm[1] - nm[0]) * i) / Math.max(1, n - 1)
    const e = EV_NM / x
    return { x, y: lines.reduce((s, l) => s + l.y * Math.exp(-((e - l.ev) ** 2) / (2 * sigma ** 2)), 0) }
  })
}

/** IR: Lorentzians of full width `fwhm` (cm⁻¹) on a wavenumber grid. */
export function broadenIr(lines: { x: number; y: number }[], fwhm: number, range: [number, number], n = 600): { x: number; y: number }[] {
  const g = fwhm / 2
  return Array.from({ length: n }, (_, i) => {
    const x = range[0] + ((range[1] - range[0]) * i) / Math.max(1, n - 1)
    return { x, y: lines.reduce((s, l) => s + l.y * (g * g) / ((x - l.x) ** 2 + g * g), 0) }
  })
}

/** The wavelength window that shows every excitation, rounded out to 50 nm. */
export function nmWindow(ex: { nm: number }[]): [number, number] {
  if (!ex.length) return [200, 800]
  const lo = Math.min(...ex.map((e) => e.nm)), hi = Math.max(...ex.map((e) => e.nm))
  return [Math.max(100, Math.floor((lo - 40) / 50) * 50), Math.ceil((hi + 60) / 50) * 50]
}

// --- tables ----------------------------------------------------------------------------------

export const KCAL = 627.509474

export function paramRows(r: OutputResult): unknown[][] {
  return [['Quantity', 'Value', 'Unit'], ...r.params.map((p) => [p.label, p.value, p.unit ?? ''])]
}

/** One row per quantity, one column per file: what the compare table shows and exports. */
export function compareRows(rs: OutputResult[]): unknown[][] {
  const keys: { key: string; label: string; unit: string }[] = []
  for (const r of rs) for (const p of r.params) if (!keys.some((k) => k.key === p.key)) keys.push({ key: p.key, label: p.label, unit: p.unit ?? '' })
  return [
    ['Quantity', 'Unit', ...rs.map((r) => r.name)],
    ...keys.map((k) => [k.label, k.unit, ...rs.map((r) => r.params.find((p) => p.key === k.key)?.value ?? '')]),
  ]
}

/** Energies relative to the lowest of the files that have one (kcal/mol), in file order; all
 * null unless those files have the same atoms and the same method (else ΔE means nothing). */
export function relativeEnergies(rs: OutputResult[], key = 'energy'): (number | null)[] {
  const e = rs.map((r) => { const v = r.params.find((p) => p.key === key)?.value; return typeof v === 'number' ? v : null })
  const withE = rs.filter((_, i) => e[i] != null)
  const sig = (r: OutputResult) => `${[...r.symbols].sort().join(' ')}|${r.params.find((p) => p.key === 'method')?.value ?? ''}`
  if (withE.some((r) => sig(r) !== sig(withE[0]))) return rs.map(() => null)
  const lo = Math.min(...e.filter((v): v is number => v != null))
  return e.map((v) => (v == null || !Number.isFinite(lo) ? null : (v - lo) * KCAL))
}

export function stepRows(steps: Step[]): unknown[][] {
  const last = steps[steps.length - 1]?.e
  return [['Step', 'E (Eh)', 'E − E(last) (kcal/mol)'], ...steps.map((s, i) => [i + 1, s.e ?? '', s.e != null && last != null ? +((s.e - last) * KCAL).toFixed(4) : ''])]
}

export function modeRows(modes: NormalMode[]): unknown[][] {
  return [['Mode', 'Frequency (cm-1)', 'IR intensity (km/mol)'], ...modes.map((m, i) => [i + 1, m.freq, m.ir ?? ''])]
}

export function excitationRows(ex: Excitation[], ecd: boolean): unknown[][] {
  return [
    ['State', 'Label', 'E (eV)', 'Wavelength (nm)', 'f', ...(ecd ? ['R (1e-40 cgs)'] : []), 'Main transitions (weight)'],
    ...ex.map((e) => [e.n, e.label ?? (e.mult ? `mult ${e.mult}` : ''), e.ev, e.nm, e.f, ...(ecd ? [e.r ?? ''] : []), e.transitions.map((t) => `${t.from}→${t.to} (${t.weight.toFixed(2)})`).join('; ')]),
  ]
}

export const CHARGE_LABEL: Record<string, string> = { mulliken: 'Mulliken', loewdin: 'Löwdin', hirshfeld: 'Hirshfeld', cm5: 'CM5', xtb: 'xtb (EEQ/GFN)' }

export function chargeRows(r: OutputResult): unknown[][] {
  const kinds = Object.keys(r.charges)
  const n = Math.max(0, ...kinds.map((k) => r.charges[k].length))
  return [
    ['Atom', 'Element', ...kinds.map((k) => CHARGE_LABEL[k] ?? k)],
    ...Array.from({ length: n }, (_, i) => [i + 1, r.symbols[i] ?? '', ...kinds.map((k) => r.charges[k][i] ?? '')]),
  ]
}

export function nmrRows(r: OutputResult): unknown[][] {
  return [['Atom', 'Element', 'Isotropic shielding (ppm)', 'Anisotropy (ppm)'], ...r.nmr.map((x) => [x.atom, x.element, x.iso, x.aniso])]
}

export const baseName = (name: string) => name.replace(/\.[^.]+$/, '')
