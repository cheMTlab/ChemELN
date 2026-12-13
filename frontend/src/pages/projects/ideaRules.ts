import type { Idea, IdeaKind, IdeaStatus } from '../../api/generated'

export const KIND_LABEL: Record<IdeaKind, string> = {
  synthesis: 'Synthesis',
  screening: 'Screening',
  computational: 'Computational',
  characterisation: 'Characterisation',
  analysis: 'Analysis',
  literature: 'Literature',
  other: 'Other',
}

export const KIND_COLOR: Record<IdeaKind, string> = {
  synthesis: 'blue',
  screening: 'indigo',
  computational: 'grape',
  characterisation: 'teal',
  analysis: 'cyan',
  literature: 'orange',
  other: 'gray',
}

export const STATUS_LABEL: Record<IdeaStatus, string> = {
  proposed: 'Proposed',
  discussing: 'Discussing',
  accepted: 'Accepted',
  parked: 'Parked',
  rejected: 'Rejected',
  in_progress: 'In progress',
  done: 'Done',
  failed: 'Failed',
}

export const STATUS_COLOR: Record<IdeaStatus, string> = {
  proposed: 'blue',
  discussing: 'indigo',
  accepted: 'teal',
  parked: 'gray',
  rejected: 'red',
  in_progress: 'yellow',
  done: 'green',
  failed: 'orange',
}

/** Board columns, left to right. Closed ideas (done, failed, rejected, parked) stay visible:
 * negative results are worth keeping. */
export const COLUMNS: { key: string; title: string; statuses: IdeaStatus[] }[] = [
  { key: 'new', title: 'New & under discussion', statuses: ['proposed', 'discussing'] },
  { key: 'work', title: 'Accepted & in progress', statuses: ['accepted', 'in_progress'] },
  { key: 'closed', title: 'Done, failed, parked, rejected', statuses: ['done', 'failed', 'parked', 'rejected'] },
]

/** Ideas split into the board's columns; inside a column by priority (high first, none last),
 * then newest first. */
export function toColumns(ideas: Idea[]): Record<string, Idea[]> {
  const out: Record<string, Idea[]> = Object.fromEntries(COLUMNS.map((c) => [c.key, []]))
  for (const i of ideas) {
    const col = COLUMNS.find((c) => c.statuses.includes(i.status))
    if (col) out[col.key].push(i)
  }
  for (const k of Object.keys(out)) {
    out[k].sort((a, b) => (a.priority ?? 9) - (b.priority ?? 9) || b.created_at.localeCompare(a.created_at))
  }
  return out
}

/** Button text for a move, from the point of view of the person clicking. */
export const MOVE_LABEL: Record<IdeaStatus, string> = {
  proposed: 'Propose',
  discussing: 'Discuss',
  accepted: 'Accept',
  parked: 'Park',
  rejected: 'Reject',
  in_progress: 'Start',
  done: 'Done',
  failed: 'Failed',
}

/** What a move asks for before it can be sent. */
export function moveNeeds(to: IdeaStatus): 'reason' | 'outcome' | null {
  if (to === 'rejected' || to === 'parked') return 'reason'
  if (to === 'done' || to === 'failed') return 'outcome'
  return null
}

/** Clean a list of DOIs typed or pasted by the user (links, "doi:" prefixes, duplicates). */
export function cleanDois(raw: string[]): string[] {
  const out: string[] = []
  for (const r of raw) {
    const d = r.trim().replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/i, '')
    if (d && !out.includes(d)) out.push(d)
  }
  return out
}

/** Calculations an idea can ask for (ComputeJob kinds of the studio). */
export const COMPUTE_KINDS = [
  { value: 'xtb_opt', label: 'xtb optimisation' },
  { value: 'xtb_hess', label: 'xtb optimisation + frequencies' },
  { value: 'xtb_sp', label: 'xtb single point' },
  { value: 'xtb_confs', label: 'Conformer search (RDKit + xtb)' },
  { value: 'crest', label: 'CREST conformer search' },
  { value: 'xtb_fukui', label: 'Fukui indices (reactive sites)' },
  { value: 'uvvis', label: 'UV-Vis spectrum (sTDA-xTB)' },
]

export const TECHNIQUES = ['¹H NMR', '¹³C{¹H} NMR', '¹⁹F NMR', '³¹P NMR', 'HRMS', 'IR', '[α]D', 'Chiral HPLC', 'X-ray', 'Elemental analysis', 'UV-Vis']
