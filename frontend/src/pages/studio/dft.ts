/** ORCA and Gaussian inputs from any geometry, with the choices a computational chemist makes:
 * functional, basis, dispersion, task, solvent, open shell, resources. */
import { coords } from './xyz'

export type Program = 'orca' | 'gaussian'
export type Task = 'sp' | 'opt' | 'optfreq' | 'freq' | 'ts' | 'irc' | 'td' | 'nmr'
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
  { value: 'nmr', label: 'NMR shielding (GIAO)' },
]

/** Composite methods carry their own basis and dispersion. */
export const COMPOSITE = new Set(['r2SCAN-3c', 'B97-3c', 'PBEh-3c', 'wB97X-3c', 'HF-3c'])
export const METHODS: Record<Program, string[]> = {
  orca: ['r2SCAN-3c', 'wB97X-3c', 'B97-3c', 'PBEh-3c', 'B3LYP', 'PBE0', 'TPSSh', 'M06-2X', 'wB97X-D3', 'wB97M-V', 'CAM-B3LYP', 'DLPNO-CCSD(T)'],
  gaussian: ['B3LYP', 'M062X', 'wB97XD', 'PBE1PBE', 'CAM-B3LYP', 'TPSSTPSS', 'MN15', 'B2PLYPD3'],
}
export const BASES: Record<Program, string[]> = {
  orca: ['def2-SVP', 'def2-TZVP', 'def2-TZVPP', 'ma-def2-TZVP', 'def2-QZVPP', 'cc-pVTZ', 'aug-cc-pVTZ'],
  gaussian: ['def2SVP', 'def2TZVP', '6-31G(d)', '6-31+G(d,p)', '6-311+G(d,p)', 'cc-pVTZ', 'aug-cc-pVTZ'],
}

/** Dispersion that fits each functional (none where it is built in). */
export function dispersionFor(program: Program, method: string): string {
  const m = method.toUpperCase()
  if (program === 'orca') {
    if (COMPOSITE.has(method) || m.startsWith('WB97') || m.startsWith('DLPNO')) return ''
    return m.startsWith('M06') ? 'D3ZERO' : 'D3BJ'
  }
  if (m === 'WB97XD' || m === 'B2PLYPD3') return ''
  return m.startsWith('M06') || m === 'MN15' ? 'EmpiricalDispersion=GD3' : 'EmpiricalDispersion=GD3BJ'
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
  if (mult > 1) kw.push('UKS')
  if (dlpno) {
    const b = o.basis || 'cc-pVTZ'
    kw.push(o.method, b, `${b}/C`, 'TightPNO')
  } else {
    kw.push(o.method)
    if (!composite) {
      kw.push(o.basis || 'def2-TZVP')
      if (o.dispersion) { const d = dispersionFor('orca', o.method); if (d) kw.push(d) }
      kw.push('RIJCOSX', 'def2/J')
    }
  }
  const task = { sp: 'SP', opt: 'Opt', optfreq: 'Opt Freq', freq: 'Freq', ts: 'OptTS Freq', irc: 'Freq IRC', td: 'SP', nmr: 'NMR' }[o.task]
  kw.push(task, 'TightSCF')
  if (o.solvent) kw.push(`CPCM(${o.solvent})`)
  const blocks: string[] = [`%pal nprocs ${o.nprocs} end`, `%maxcore ${Math.round((o.memGb * 1024) / Math.max(1, o.nprocs) * 0.75)}`]
  if (o.task === 'ts') blocks.push('%geom\n  Calc_Hess true\n  Recalc_Hess 5\n  MaxIter 150\nend')
  if (o.task === 'irc') blocks.push('%irc\n  MaxIter 60\n  InitHess calc_anfreq\nend')
  if (o.task === 'td') blocks.push(`%tddft\n  nroots ${o.nroots}\n  triplets true\nend`)
  return `# ${title}\n# CheMTlab: check charge, multiplicity and method before running\n! ${kw.join(' ')}\n${blocks.join('\n')}\n\n* xyz ${charge} ${mult}\n${coords(xyz)}\n*\n`
}

function gaussian(o: DftOptions, xyz: string, charge: number, mult: number, title: string): string {
  const method = `${mult > 1 ? 'U' : ''}${o.method}`
  const route = [`#P ${method}/${o.basis || 'def2SVP'}`]
  if (o.dispersion) { const d = dispersionFor('gaussian', o.method); if (d) route.push(d) }
  const task = {
    sp: '', opt: 'opt', optfreq: 'opt freq', freq: 'freq', ts: 'opt=(ts,calcfc,noeigentest,maxcycles=150) freq',
    irc: 'irc=(calcfc,maxpoints=40,stepsize=10)', td: `td=(nstates=${o.nroots},50-50)`, nmr: 'nmr=giao',
  }[o.task]
  if (task) route.push(task)
  route.push('int=ultrafine')
  if (o.solvent) route.push(`scrf=(smd,solvent=${o.solvent})`)
  const safe = title.replace(/\n/g, ' ').slice(0, 70) || 'CheMTlab structure'
  const chk = safe.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'chemtlab'
  return `%nprocshared=${o.nprocs}\n%mem=${o.memGb}GB\n%chk=${chk}.chk\n${route.join(' ')}\n\n${safe}\n\n${charge} ${mult}\n${coords(xyz)}\n\n`
}
