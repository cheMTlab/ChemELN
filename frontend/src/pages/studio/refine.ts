/** Refine with DFT: the inputs a property needs, one per species, and the run scripts. */
import { type DftOptions, dftInput, type Task } from './dft'
import { type EnergyChoice, type EnergyKind, SYMBOL } from './energy'

export type RefineSpecies = {
  key: string; code?: string; label: string; task: Task; charge: number; mult: number; solvent: string
  xyz: string; file: string; job: string; done: boolean
}
/** Every energy of one species at one level (Eh): E, ZPE, H and G (quasi-harmonic and RRHO). */
export type LevelEnergies = { e: number | null; zpe: number | null; h_qh: number | null; h_rrho: number | null; g_qh: number | null; g_rrho: number | null; imaginary: number | null }
/** One species' row of the DFT energies CSV: the DFT energies and the xtb ones side by side. */
export type EnergyTableRow = {
  code: string; key: string; label: string; file: string; expected_file: string; program: string; method: string; basis: string
  charge: number; mult: number; dft: LevelEnergies; original: LevelEnergies
}
export type RefineValue = { key: string; label: string; unit: string; value?: number | null; original?: number | null; dft?: number | null }
export type RefineFile = { file: string; species?: string; label?: string; by?: string; error?: string; warning?: string; program?: string; route?: string; imaginary?: number }
/** Which energies a level has: ΔE always, the others only with frequencies for every species. */
export type RefineAvailable = Record<EnergyKind, boolean> & { reason: string }
/** The energy behind every number: each species' chosen energy (Eh) at both levels. */
export type RefineEnergy = { key: string; label: string; original: number | null; dft: number | null }
export type RefineInfo = {
  property: string; title: string; note: string; original: string; temperature: number
  cutoff?: number; concentration?: string; energy?: EnergyKind; qh?: boolean
  species: RefineSpecies[]; values: RefineValue[]
  energies?: RefineEnergy[]; energy_table?: EnergyTableRow[]; available?: { original: RefineAvailable; dft?: RefineAvailable }
  files?: RefineFile[]; missing?: string[]
}

/** The Studio's energy choice as the refine endpoint's query: both levels use it. */
export const energyQuery = (c: EnergyChoice) => `energy=${c.kind}&qh=${c.qh ? 1 : 0}`

/** Kinds a level can't give (no frequencies somewhere), with the reason, for the chooser. */
export function unavailable(info: RefineInfo | undefined): { kinds: EnergyKind[]; reason: string } {
  const kinds = new Set<EnergyKind>()
  const why: string[] = []
  for (const [who, a] of [['original', info?.available?.original], ['DFT', info?.available?.dft]] as const) {
    if (!a) continue
    const off = (['zpe', 'h', 'g'] as EnergyKind[]).filter((k) => !a[k])
    off.forEach((k) => kinds.add(k))
    if (off.length && a.reason) why.push(`${who === 'original' ? info?.original ?? 'original' : 'DFT'}: ${a.reason}`)
  }
  return { kinds: [...kinds], reason: why.join(' ') }
}

/** Which energy both levels use, with this property's temperature, standard state and cutoff. */
export function refineEnergyLabel(c: EnergyChoice, info: Pick<RefineInfo, 'temperature' | 'concentration' | 'cutoff'>): string {
  if (c.kind === 'e') return 'ΔE (electronic)'
  if (c.kind === 'zpe') return 'ΔE + ZPE (0 K)'
  const how = c.qh ? `quasi-harmonic, cutoff ${info.cutoff ?? 100} cm⁻¹` : 'harmonic RRHO'
  const state = info.concentration === '1atm' ? '1 atm' : '1 mol/L'
  return `${SYMBOL[c.kind]} (${how}, ${info.temperature} K${c.kind === 'g' ? `, ${state}` : ''})`
}

/** The comparison as a table, following the energy choice: the values, then the energies used. */
export function comparisonTable(info: RefineInfo, c: EnergyChoice): unknown[][] {
  const what = refineEnergyLabel(c, info)
  return [
    ['property', 'unit', `${info.original}`, 'DFT', 'energy'],
    ...info.values.map((v) => [v.label, v.unit, v.original ?? v.value ?? null, v.dft ?? null, what]),
    [],
    ['species', 'energy (Eh)', info.original, 'DFT'],
    ...(info.energies ?? []).map((e) => [e.label, what, e.original, e.dft]),
  ]
}

export const TASK_LABEL: Record<string, string> = {
  optfreq: 'Opt + Freq', ts: 'TS: OptTS + Freq', opt: 'Opt', tdopt: 'Opt of S₁ (TD-DFT, root 1)', sp: 'Single point', freq: 'Freq',
}

// xtb / ALPB solvent names → the DFT programs' names
const SOLVENT_ALIAS: Record<string, string> = { ch2cl2: 'dichloromethane', chcl3: 'chloroform', h2o: 'water' }
export const dftSolvent = (s: string) => SOLVENT_ALIAS[s] ?? s

export const ext = (o: DftOptions) => (o.program === 'orca' ? 'inp' : 'gjf')
export const outExt = (o: DftOptions) => (o.program === 'orca' ? 'out' : 'log')

/** One input per species with a geometry, named so the outputs match back by name. */
export function refineInputs(species: RefineSpecies[], o: DftOptions, title: string, sameSolvent: boolean): { name: string; text: string }[] {
  return species.filter((s) => s.done && s.xyz).map((s) => ({
    name: `${s.file}.${ext(o)}`,
    text: dftInput({ ...o, task: s.task, solvent: sameSolvent ? dftSolvent(s.solvent) : o.solvent }, s.xyz, s.charge, s.mult, `${s.code ? `${s.code} ` : ''}${title}: ${s.label}`),
  }))
}

/** run_all.sh (one after another, here) and submit_slurm.sh (one SLURM job each). */
export function runScripts(o: DftOptions, names: string[]): { name: string; text: string }[] {
  const inputs = names.join(' ')
  const run = o.program === 'orca'
    ? `# ORCA needs its full path for parallel runs\nORCA=\${ORCA:-$(command -v orca)}\nfor f in ${inputs}; do\n  "$ORCA" "$f" > "\${f%.inp}.out"\ndone\n`
    : `for f in ${inputs}; do\n  g16 < "$f" > "\${f%.gjf}.log"\ndone\n`
  const cmd = o.program === 'orca' ? '"$(command -v orca)" "$f" > "${f%.inp}.out"' : 'g16 < "$f" > "${f%.gjf}.log"'
  const mod = o.program === 'orca' ? 'orca' : 'gaussian'
  const slurm = `#!/bin/bash\n# One SLURM job per input: ${o.nprocs} cores, ${o.memGb} GB (as in the inputs). Adapt the partition and the module.\nfor f in ${inputs}; do\n  sbatch --job-name="\${f%.*}" --nodes=1 --ntasks=1 --cpus-per-task=${o.nprocs} --mem=${Math.ceil(o.memGb * 1.1)}G \\\n    --wrap="module load ${mod}; ${cmd.replace(/"/g, '\\"')}"\ndone\n`
  return [
    { name: 'run_all.sh', text: `#!/bin/bash\n# Run every input here, one after another.\nset -e\n${run}` },
    { name: 'submit_slurm.sh', text: slurm },
  ]
}

export function readme(info: RefineInfo, o: DftOptions): string {
  const rows = info.species.filter((s) => s.done).map((s) => `  ${s.file}.${outExt(o)}  ←  ${s.code ? `${s.code}, ` : ''}${s.label} (charge ${s.charge}, multiplicity ${s.mult}): ${TASK_LABEL[s.task] ?? s.task}`)
  return `${info.title}\nOriginal level: ${info.original}\n\nOutputs needed (drop them all at once on the "Refine with DFT" panel):\n${rows.join('\n')}\n\nAny file names work: outputs are matched by name first, else by charge, multiplicity and geometry.\nA single point at a higher level on an optimised geometry may be added next to its Opt + Freq output.\n`
}

/** The calculation's code without the structure (NM-3 from NM-3-gs1), to name its files. */
export const calcPrefix = (info: Pick<RefineInfo, 'species'>) => {
  const c = info.species.find((s) => s.code)?.code ?? ''
  return c.replace(/-[^-]*$/, '')
}

/** The zip of all inputs: NM-3-redox-dft-inputs.zip. */
export const zipName = (info: Pick<RefineInfo, 'species' | 'property'>) =>
  `${[calcPrefix(info), info.property].filter(Boolean).join('-')}-dft-inputs.zip`

const LEVEL_COLS = ['E (Eh)', 'ZPE (Eh)', 'H quasi-harmonic (Eh)', 'H RRHO (Eh)', 'G quasi-harmonic (Eh)', 'G RRHO (Eh)', 'imaginary frequencies'] as const
const levelRow = (x: LevelEnergies | undefined) => (x ? [x.e, x.zpe, x.h_qh, x.h_rrho, x.g_qh, x.g_rrho, x.imaginary] : LEVEL_COLS.map(() => null))

/** The DFT energies CSV: one row per species, every energy read from its DFT output (E, ZPE, H
 * and G, quasi-harmonic and RRHO, imaginary frequencies), with the original method's in the same
 * row. Absolute energies, whatever energy the comparison uses. */
export function dftEnergiesTable(info: Pick<RefineInfo, 'energy_table' | 'original' | 'temperature' | 'cutoff' | 'concentration'>): unknown[][] {
  const who = info.original || 'original'
  const head = [
    'code', 'species', 'file', 'program', 'method', 'basis set', 'charge', 'multiplicity',
    ...LEVEL_COLS.map((c) => `DFT ${c}`), ...LEVEL_COLS.map((c) => `${who} ${c}`),
  ]
  const note = `T ${info.temperature} K, ${info.concentration === '1atm' ? '1 atm' : '1 mol/L'}, quasi-harmonic cutoff ${info.cutoff ?? 100} cm⁻¹; ZPE, H and G from CheMTlab's thermochemistry at both levels; ZPE is the correction alone`
  return [
    head,
    ...(info.energy_table ?? []).map((r) => [r.code, r.label, r.file, r.program, r.method, r.basis, r.charge, r.mult, ...levelRow(r.dft), ...levelRow(r.original)]),
    [],
    [note],
  ]
}

/** Bar lengths for one value at two levels, on a scale of its own (units differ by row). */
export function barScale(a: number | null | undefined, b: number | null | undefined): { a: number; b: number } {
  const m = Math.max(Math.abs(a ?? 0), Math.abs(b ?? 0)) || 1
  return { a: Math.abs(a ?? 0) / m, b: Math.abs(b ?? 0) / m }
}
