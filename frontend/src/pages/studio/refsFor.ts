/** Which papers to cite for a choice of method: xtb levels and the DFT input's program, functional,
 * basis, dispersion, solvent model and task. */
import { COMPOSITE, dispersionFor, type DftOptions } from './dft'
import type { RefKey } from './references'

type Maybe = RefKey | false | null | undefined

const XTB_LEVEL: Record<string, RefKey> = { gfn2: 'gfn2', gfn1: 'gfn1', gfn0: 'gfn0', gfnff: 'gfnff' }

/** xtb at a GFN level, with ALPB when a solvent is set. */
export function xtbRefs(method = 'gfn2', solvent?: string | null): RefKey[] {
  if (method === 'gxtb') return ['gxtb']
  if (method === 'omnip3x') return ['omnip3x']
  if (!(method in XTB_LEVEL)) return clean(['xtb', !!solvent && 'alpb'])  // an added method cites its own paper
  return clean(['xtb', XTB_LEVEL[method] ?? 'gfn2', !!solvent && 'alpb'])
}

const FUNCTIONAL: Record<string, RefKey[]> = {
  'R2SCAN-3C': ['r2scan3c'], 'WB97X-3C': ['wb97x3c'], 'B97-3C': ['b973c'], 'PBEH-3C': ['pbeh3c'], 'HF-3C': ['hf3c'],
  B3LYP: ['b3lypB', 'b3lypLYP', 'b3lypS'], PBE0: ['pbe0'], PBE1PBE: ['pbe0'], TPSSH: ['tpssh'], TPSSTPSS: ['tpss'],
  M062X: ['m06'], 'WB97X-D3': ['wb97xd3'], WB97XD: ['wb97xd'], 'WB97M-V': ['wb97mv'], 'CAM-B3LYP': ['camb3lyp'],
  MN15: ['mn15'], B2PLYPD3: ['b2plyp', 'd3', 'd3bj'], 'DLPNO-CCSD(T)': ['dlpno', 'dlpnoT'],
}

export function functionalRefs(method: string): RefKey[] {
  return FUNCTIONAL[method.toUpperCase()] ?? []
}

export function basisRefs(basis: string): RefKey[] {
  const b = basis.toLowerCase()
  if (b.startsWith('ma-def2')) return ['def2', 'madef2']
  if (b.startsWith('def2')) return ['def2']
  if (b.startsWith('aug-cc')) return ['ccpvtz', 'augcc']
  if (b.startsWith('cc-')) return ['ccpvtz']
  const diffuse = b.includes('+')
  if (b.startsWith('6-311')) return clean(['pople6311', diffuse && 'diffuse'])
  if (b.startsWith('6-31')) return clean(['pople631', diffuse && 'diffuse'])
  return []
}

/** Every paper behind a DFT input as set up. */
export function dftRefs(o: DftOptions): RefKey[] {
  const orca = o.program === 'orca'
  const dlpno = o.method.startsWith('DLPNO')
  const disp = o.dispersion ? dispersionFor(o.program, o.method) : ''
  return clean([
    orca ? 'orca6' : 'gaussian',
    ...functionalRefs(o.method),
    ...(orca && COMPOSITE.has(o.method) ? [] : basisRefs(o.basis)),
    !!disp && 'd3',
    disp.endsWith('BJ') && 'd3bj',
    !!o.solvent && (orca ? 'cpcm' : 'smd'),
    !!o.solvent && orca && 'cpcmOrca',
    !dlpno && o.task === 'ts' && 'prfoBaker',
    !dlpno && o.task === 'irc' && 'irc',
    !dlpno && o.task === 'irc' && 'ircGS',
    !dlpno && (o.task === 'td' || o.task === 'tdopt') && 'tddft',
    !dlpno && o.task === 'td' && 'tddftImpl',
    !dlpno && o.task === 'td' && orca && 'tda',
    !dlpno && o.task === 'nmr' && 'giao',
  ])
}

/** Drops the gaps and repeats, keeping the order. */
export function clean(keys: Maybe[]): RefKey[] {
  return [...new Set(keys.filter((k): k is RefKey => !!k))]
}

/** Papers for a workflow step's method (beyond the xtb level). */
export const STEP_REFS: Record<string, RefKey[]> = {
  crest: ['crest', 'crest2020'],
  xtb_confs: ['etkdg', 'etkdg3', 'mmff'],
  uvvis: ['stda', 'stdaXtb'],
  xtb_fukui: ['fukui', 'fukuiCondensed'],
  xtb_ipea: ['ipea'],
  xtb_ts: ['prfoBaker', 'prfoBanerjee', 'bofill'],
}

/** The quasi-harmonic free energies (GoodVibes-style). */
export const QH_REFS: RefKey[] = ['qrrho', 'qrrhoH', 'goodvibes']
/** The xtb TS search: P-RFO with Bofill updates, then the quick-IRC check. */
export const TS_REFS: RefKey[] = ['prfoBaker', 'prfoBanerjee', 'bofill', 'irc', 'qrc']
/** Excited-state g-xTB (ΔSCF S1/T1). */
export const GXTB_REFS: RefKey[] = ['gxtb', 'gxtbES', 'mom']
