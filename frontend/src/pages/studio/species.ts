/** What a calculation is in its reaction: separated reactant, reaction complex, TS, product… */
import type { ComputeJob } from '../../api/modules'

export type SpeciesKey = 'reactant' | 'scan' | 'rc' | 'ts_rejected' | 'ts' | 'irc' | 'pc' | 'gs'

export const SPECIES: Record<SpeciesKey, { label: string; short: string; color: string; order: number; help: string }> = {
  reactant: { label: 'Separated reactant', short: 'Reactant', color: 'blue', order: 0, help: 'Each reactant optimised alone (infinite separation): the zero of the profile.' },
  scan: { label: 'Scan (TS search)', short: 'Scan', color: 'gray', order: 1, help: 'Relaxed scan along the reaction coordinate; its maximum is the TS guess.' },
  rc: { label: 'Reaction complex', short: 'Reaction complex', color: 'cyan', order: 2, help: 'Pre-reactive complex: both partners together, before the TS.' },
  gs: { label: 'Ground state', short: 'Ground state', color: 'cyan', order: 2, help: 'Minimum re-optimised from a scan point.' },
  ts_rejected: { label: 'Rejected TS guess', short: 'TS rejected', color: 'gray', order: 3, help: 'Not the reaction TS (wrong number of imaginary modes, or the mode does not move the forming bond).' },
  ts: { label: 'Transition state', short: 'TS', color: 'red', order: 4, help: 'First-order saddle point (one imaginary mode).' },
  irc: { label: 'IRC side', short: 'IRC side', color: 'violet', order: 5, help: 'Optimised downhill from the TS; assigned to reaction complex or product when both sides finish.' },
  pc: { label: 'Product', short: 'Product', color: 'green', order: 6, help: 'Product (complex) reached from the TS.' },
}

/** IRC sides of runs made before they were labelled: the TS remembers which is which. */
export function withIrcSides(jobs: ComputeJob[]): ComputeJob[] {
  const side = new Map<string, SpeciesKey>()
  for (const j of jobs) {
    const r = (j.results ?? {}) as Record<string, unknown>
    if (typeof r.irc_rc === 'string') side.set(r.irc_rc, 'rc')
    if (typeof r.irc_pc === 'string') side.set(r.irc_pc, 'pc')
  }
  return jobs.map((j) => (side.has(j.id) && !j.options?.species ? { ...j, options: { ...j.options, species: side.get(j.id) } } : j))
}

export function speciesOf(job: ComputeJob): SpeciesKey | null {
  const o = (job.options ?? {}) as Record<string, unknown>
  const s = String(o.species ?? '')
  if (s in SPECIES) return s as SpeciesKey
  const role = String(o.role ?? '')
  if (role === 'reactant') return 'reactant'
  if (role === 'ts_rejected') return 'ts_rejected'
  if (role === 'irc_plus' || role === 'irc_minus') return 'irc'
  if (role === 'scan' || (o.reaction && job.kind === 'xtb_scan')) return 'scan'
  if (role === 'ts') return 'ts'
  if (role === 'gs') return 'gs'
  return null
}

/** The part of the title after "Reaction: " (e.g. "reactant A", "diene"). */
export function shortName(job: ComputeJob): string {
  const t = job.title || ''
  const i = t.lastIndexOf(': ')
  return i >= 0 ? t.slice(i + 2) : ''
}

export function speciesLabel(job: ComputeJob): string {
  const k = speciesOf(job)
  if (!k) return ''
  const o = (job.options ?? {}) as Record<string, unknown>
  if (k === 'reactant') {
    const n = shortName(job)
    return n && !/^reactant/i.test(n) ? `Reactant · ${n}` : (n ? n.replace(/^r/, 'R') : 'Reactant')
  }
  if ((k === 'gs' || k === 'ts') && o.frame != null && !o.reaction && !o.finder) return `${SPECIES[k].short} (point ${Number(o.frame) + 1})`
  return SPECIES[k].short
}

const REACTION_COLORS = ['grape', 'indigo', 'orange', 'pink', 'teal', 'lime', 'violet', 'cyan']

/** A stable colour per reaction, so its calculations are recognisable at a glance. */
export function reactionColor(id: string): string {
  let h = 0
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return REACTION_COLORS[h % REACTION_COLORS.length]
}

export function reactionOf(job: ComputeJob): string | null {
  const o = (job.options ?? {}) as Record<string, unknown>
  return (o.reaction as string) || (o.finder as string) || null
}

/** Order a reaction's calculations along the profile: reactants → scan → RC → TS → product. */
export function byProfile(a: ComputeJob, b: ComputeJob): number {
  const oa = SPECIES[speciesOf(a) ?? 'scan'].order
  const ob = SPECIES[speciesOf(b) ?? 'scan'].order
  return oa - ob || a.created_at.localeCompare(b.created_at)
}
