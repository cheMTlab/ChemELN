/** Tick experiments by what they are (draft, in progress, completed, discarded, signed…) instead of one by one;
 * manual ticks still work on top. Acts on the experiments shown (the lab-book dashboard's "Select ▾"). */
import type { ExperimentSummary } from '../../api/modules'

type Row = Pick<ExperimentSummary, 'id' | 'status' | 'outcome' | 'signed' | 'signed_at' | 'is_locked'> & { rating?: number | null }

export const SELECTIONS: { id: string; label: string; test: (e: Row, mine: boolean) => boolean; dot?: string }[] = [
  { id: 'all', label: 'Everything shown', test: () => true },
  { id: 'draft', label: 'Drafts', test: (e) => e.status === 'draft', dot: 'draft' },
  { id: 'in_progress', label: 'In progress', test: (e) => e.status === 'in_progress', dot: 'in_progress' },
  { id: 'finished', label: 'Finished (completed or discarded)', test: (e) => e.status === 'completed' || e.status === 'discarded' },
  { id: 'completed', label: 'Completed', test: (e) => e.status === 'completed', dot: 'completed' },
  { id: 'discarded', label: 'Discarded', test: (e) => e.status === 'discarded', dot: 'discarded' },
  { id: 'failed', label: 'Did not work', test: (e) => e.outcome === 'failed' },
  { id: 'signed', label: 'Signed', test: (e) => !!(e.signed || e.signed_at) },
  { id: 'not-signed', label: 'Not signed', test: (e) => !(e.signed || e.signed_at) },
  { id: 'to-sign', label: 'To sign (finished, not signed)', test: (e) => (e.status === 'completed' || e.status === 'discarded') && !(e.signed || e.signed_at) },
  { id: 'starred', label: 'Starred (any outcome rating)', test: (e) => !!e.rating },
  { id: 'rated-4', label: 'Rated ★★★★ or better', test: (e) => (e.rating ?? 0) >= 4 },
  { id: 'mine', label: 'Mine', test: (_e, mine) => mine },
  { id: 'my-drafts', label: 'My drafts (can be deleted)', test: (e, mine) => mine && e.status === 'draft' && !e.is_locked },
]

/** The ids of the rows a selection picks, in the order shown */
export function selectionIds<T extends Row>(rows: T[], id: string, isMine: (e: T) => boolean): string[] {
  const s = SELECTIONS.find((x) => x.id === id)
  return s ? rows.filter((e) => s.test(e, isMine(e))).map((e) => e.id) : []
}

export function selectionCount<T extends Row>(rows: T[], id: string, isMine: (e: T) => boolean): number {
  return selectionIds(rows, id, isMine).length
}
