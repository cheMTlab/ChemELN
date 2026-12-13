/** Refine with DFT: the inputs a property needs, one per species, and the run scripts. */
import { type DftOptions, dftInput, type Task } from './dft'

export type RefineSpecies = {
  key: string; label: string; task: Task; charge: number; mult: number; solvent: string
  xyz: string; file: string; job: string; done: boolean
}
export type RefineValue = { key: string; label: string; unit: string; value?: number | null; original?: number | null; dft?: number | null }
export type RefineFile = { file: string; species?: string; label?: string; by?: string; error?: string; warning?: string; program?: string; route?: string; imaginary?: number }
export type RefineInfo = {
  property: string; title: string; note: string; original: string; temperature: number
  species: RefineSpecies[]; values: RefineValue[]
  files?: RefineFile[]; missing?: string[]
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
    text: dftInput({ ...o, task: s.task, solvent: sameSolvent ? dftSolvent(s.solvent) : o.solvent }, s.xyz, s.charge, s.mult, `${title}: ${s.label}`),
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
  const rows = info.species.filter((s) => s.done).map((s) => `  ${s.file}.${outExt(o)}  ←  ${s.label} (charge ${s.charge}, multiplicity ${s.mult}): ${TASK_LABEL[s.task] ?? s.task}`)
  return `${info.title}\nOriginal level: ${info.original}\n\nOutputs needed (drop them all at once on the "Refine with DFT" panel):\n${rows.join('\n')}\n\nAny file names work: outputs are matched by name first, else by charge, multiplicity and geometry.\nA single point at a higher level on an optimised geometry may be added next to its Opt + Freq output.\n`
}

/** Bar lengths for one value at two levels, on a scale of its own (units differ by row). */
export function barScale(a: number | null | undefined, b: number | null | undefined): { a: number; b: number } {
  const m = Math.max(Math.abs(a ?? 0), Math.abs(b ?? 0)) || 1
  return { a: Math.abs(a ?? 0) / m, b: Math.abs(b ?? 0) / m }
}
