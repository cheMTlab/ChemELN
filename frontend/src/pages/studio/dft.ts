/** ORCA and Gaussian inputs from any geometry, with the choices a computational chemist makes:
 * functional, basis, dispersion, task, solvent, open shell, resources. */
import { coords } from './xyz'

export type Program = 'orca' | 'gaussian'
export type Task = 'sp' | 'opt' | 'optfreq' | 'freq' | 'ts' | 'irc' | 'td' | 'tdopt' | 'nmr'
export type DftOptions = {
  program: Program; method: string; basis: string; task: Task; solvent: string
  dispersion: boolean; nprocs: number; memGb: number; nroots: number
}

export const TASKS: { value: Task; label: string }[] = [
  { value: 'optfreq', label: 'Minimum: Opt + Freq' },
  { value: 'ts', label: 'Transition state: OptTS + Freq' },
  { value: 'irc', label: 'IRC from a TS' },
  { value: 'sp', label: 'Single point' },
  { value: 'opt', label: 'Optimisation' },
  { value: 'freq', label: 'Frequencies' },
  { value: 'td', label: 'Excited states (TD-DFT)' },
  { value: 'tdopt', label: 'Optimise S₁ (TD-DFT, root 1)' },
  { value: 'nmr', label: 'NMR shielding (GIAO)' },
]

/** Composite methods carry their own basis and dispersion. */
export const COMPOSITE = new Set(['r2SCAN-3c', 'B97-3c', 'PBEh-3c', 'wB97X-3c', 'HF-3c'])
export const METHODS: Record<Program, string[]> = {
  orca: ['r2SCAN-3c', 'wB97X-3c', 'B97-3c', 'PBEh-3c', 'B3LYP', 'PBE0', 'TPSSh', 'M062X', 'wB97X-D3', 'wB97M-V', 'CAM-B3LYP', 'DLPNO-CCSD(T)'],
  gaussian: ['B3LYP', 'M062X', 'wB97XD', 'PBE1PBE', 'CAM-B3LYP', 'TPSSTPSS', 'MN15', 'B2PLYPD3'],
}
export const BASES: Record<Program, string[]> = {
  orca: ['def2-SVP', 'def2-TZVP', 'def2-TZVPP', 'ma-def2-TZVP', 'def2-QZVPP', 'cc-pVTZ', 'aug-cc-pVTZ'],
  gaussian: ['def2SVP', 'def2TZVP', '6-31G(d)', '6-31+G(d,p)', '6-311+G(d,p)', 'cc-pVTZ', 'aug-cc-pVTZ'],
}

/** Minnesota functionals (M06-2X, MN15…) need a finer DFT grid, above all for frequencies. */
const minnesota = (method: string) => /^M0|^MN1/i.test(method.replace(/^U/, ''))

/** Gaussian's SMD names where they differ from the short ones offered here. */
const GAUSSIAN_SOLVENT: Record<string, string> = { hexane: 'n-Hexane' }

/** One line, safe as a comment or a title (a line break would end it). */
const oneLine = (title: string) => title.replace(/[\r\n]+/g, ' ').trim()

const ELEMENTS = ('H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr '
  + 'Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu '
  + 'Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn').split(' ')

/** Electrons of the structure for a charge (null if an atom is not recognised). */
export function electronCount(xyz: string, charge: number): number | null {
  let n = 0
  for (const line of coords(xyz).split('\n')) {
    const sym = line.trim().split(/\s+/)[0]?.replace(/[^A-Za-z]/g, '')
    const z = ELEMENTS.indexOf(sym ? sym[0].toUpperCase() + sym.slice(1).toLowerCase() : '') + 1
    if (z === 0) return null
    n += z
  }
  return n - charge
}

/** Memory per core ORCA is given (MB): 75% of the memory, shared by the cores. */
export const maxcoreOf = (o: DftOptions) => Math.round((o.memGb * 1024) / Math.max(1, o.nprocs) * 0.75)

/** What to check before running this input. */
export function dftWarnings(o: DftOptions, xyz: string, charge: number, mult: number): string[] {
  const w: string[] = []
  const ne = electronCount(xyz, charge)
  if (ne !== null && (ne % 2 === 0) === (mult % 2 === 0)) {
    w.push(`${ne} electrons cannot have multiplicity ${mult}: an ${ne % 2 ? 'odd' : 'even'} number of electrons needs an ${ne % 2 ? 'even (2, 4…)' : 'odd (1, 3…)'} multiplicity. Check the charge and the multiplicity.`)
  }
  const heavy = o.task === 'freq' || o.task === 'optfreq' || o.task === 'ts' || o.task === 'irc' || o.method.startsWith('DLPNO')
  if (o.program === 'orca' && maxcoreOf(o) < (heavy ? 1500 : 800)) {
    w.push(`Only ${maxcoreOf(o)} MB per core (%maxcore): too little${heavy ? ' for frequencies or coupled cluster' : ''}; ORCA may stop or crawl. Give the job more memory or fewer cores (aim for 2000–4000 MB per core).`)
  }
  if (o.program === 'gaussian' && o.memGb / Math.max(1, o.nprocs) < 0.5) {
    w.push('Less than 0.5 GB per core: give Gaussian more memory or fewer cores.')
  }
  if (o.method.startsWith('DLPNO') && o.task !== 'sp') w.push('DLPNO-CCSD(T) has no gradients in ORCA: the input is a single point. Optimise the structure with DFT first.')
  if (o.task === 'tdopt' && mult > 1) w.push('This follows S₁ of a closed-shell molecule: use multiplicity 1. For T₁, optimise the ground state at multiplicity 3.')
  if (o.task === 'td' && mult > 1) w.push('Open shell: TD-DFT gives doublet (or higher) excited states only; no singlet/triplet split.')
  return w
}

/** Dispersion that fits each functional (none where it is built in). */
export function dispersionFor(program: Program, method: string): string {
  const m = method.toUpperCase()
  if (program === 'orca') {
    if (COMPOSITE.has(method) || m.startsWith('WB97') || m.startsWith('DLPNO')) return ''
    return m.startsWith('M06') ? 'D3ZERO' : 'D3BJ'
  }
  // MN15 has its dispersion built in: Gaussian has no GD3 parameters for it
  if (m === 'WB97XD' || m === 'B2PLYPD3' || m === 'MN15') return ''
  return m.startsWith('M06') ? 'EmpiricalDispersion=GD3' : 'EmpiricalDispersion=GD3BJ'
}

export function defaultTask(kind: string, imaginary?: number): Task {
  if (kind === 'xtb_ts' || kind === 'xtb_scan' || imaginary === 1) return 'ts'
  if (kind === 'uvvis') return 'td'
  return 'optfreq'
}

export function dftInput(o: DftOptions, xyz: string, charge: number, mult: number, title: string): string {
  return o.program === 'orca' ? orca(o, xyz, charge, mult, title) : gaussian(o, xyz, charge, mult, title)
}

function orca(o: DftOptions, xyz: string, charge: number, mult: number, title: string): string {
  const composite = COMPOSITE.has(o.method)
  const dlpno = o.method.startsWith('DLPNO')
  const kw: string[] = []
  // a wavefunction method is unrestricted Hartree–Fock underneath, a functional Kohn–Sham
  if (mult > 1) kw.push(dlpno ? 'UHF' : 'UKS')
  if (dlpno) {
    const b = o.basis || 'cc-pVTZ'
    // minimally augmented def2 sets have no /C partner of their own: ORCA builds one
    kw.push(o.method, b, b.startsWith('ma-') ? 'AutoAux' : `${b}/C`, 'TightPNO')
  } else {
    kw.push(o.method)
    if (!composite) {
      kw.push(o.basis || 'def2-TZVP')
      if (o.dispersion) { const d = dispersionFor('orca', o.method); if (d) kw.push(d) }
      kw.push('RIJCOSX', 'def2/J')
    }
    if (minnesota(o.method)) kw.push('DefGrid3')
  }
  // DLPNO-CCSD(T) has no analytic gradients: always a single point
  const task = dlpno ? 'SP' : { sp: 'SP', opt: 'Opt', optfreq: 'Opt Freq', freq: 'Freq', ts: 'OptTS Freq', irc: 'IRC', td: 'SP', tdopt: 'Opt', nmr: 'NMR' }[o.task]
  kw.push(task, 'TightSCF')
  if (o.solvent) kw.push(`CPCM(${o.solvent})`)
  const blocks: string[] = [`%pal nprocs ${Math.max(1, Math.round(o.nprocs))} end`, `%maxcore ${maxcoreOf(o)}`]
  if (o.task === 'ts' && !dlpno) blocks.push('%geom\n  Calc_Hess true\n  Recalc_Hess 5\n  MaxIter 150\nend')
  if (o.task === 'irc' && !dlpno) blocks.push('%irc\n  MaxIter 60\n  InitHess calc_anfreq\nend')
  // triplets only from a closed-shell (singlet) reference
  // the excited state's own minimum: follow root 1 (S1 of a closed shell) through the optimisation
  if (o.task === 'tdopt' && !dlpno) blocks.push(`%tddft\n  nroots ${Math.min(o.nroots, 5)}\n  iroot 1\nend`)
  if (o.task === 'td' && !dlpno) blocks.push(`%tddft\n  nroots ${o.nroots}${mult === 1 ? '\n  triplets true' : ''}\nend`)
  return `# ${oneLine(title)}\n# CheMTlab: check charge, multiplicity and method before running\n! ${kw.join(' ')}\n${blocks.join('\n')}\n\n* xyz ${charge} ${mult}\n${coords(xyz)}\n*\n`
}

function gaussian(o: DftOptions, xyz: string, charge: number, mult: number, title: string): string {
  const method = `${mult > 1 ? 'U' : ''}${o.method}`
  const route = [`#P ${method}/${o.basis || 'def2SVP'}`]
  if (o.dispersion) { const d = dispersionFor('gaussian', o.method); if (d) route.push(d) }
  const task = {
    sp: '', opt: 'opt', optfreq: 'opt freq', freq: 'freq', ts: 'opt=(ts,calcfc,noeigentest,maxcycles=150) freq',
    irc: 'irc=(calcfc,maxpoints=40,stepsize=10)', tdopt: `opt td=(nstates=${Math.min(o.nroots, 5)},root=1)`, td: `td=(nstates=${o.nroots}${mult === 1 ? ',50-50' : ''})`, nmr: 'nmr=giao',
  }[o.task]
  if (task) route.push(task)
  route.push('int=ultrafine')
  if (o.solvent) route.push(`scrf=(smd,solvent=${GAUSSIAN_SOLVENT[o.solvent] ?? o.solvent})`)
  const safe = oneLine(title).slice(0, 70) || 'CheMTlab structure'
  const chk = safe.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'chemtlab'
  return `%nprocshared=${o.nprocs}\n%mem=${Math.max(256, Math.floor(o.memGb * 1024 * 0.85))}MB\n%chk=${chk}.chk\n${route.join(' ')}\n\n${safe}\n\n${charge} ${mult}\n${coords(xyz)}\n\n`
}
