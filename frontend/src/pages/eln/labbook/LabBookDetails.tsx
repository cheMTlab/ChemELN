// "About this lab book" on a lab book's dashboard (also where /labbooks/<id> lands): entries, how many are signed,
// screening campaigns and the best yield; the description, who reads it (group or private) and archiving, editable by
// who manages the lab book.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'

import type { Notebook } from '../../../api/modules'
import { formatNumber } from '../../../eln/format'
import BlurField from '../experiment/BlurField'
import { messageOf, searchExperiments, updateNotebook } from './api'
import { useNotebooksChanged } from './context'

export interface BookStats {
  entries: number
  signed: number
  bestYield: number | null
}

/** Entries, signed entries and the best yield of a list of experiments */
export function bookStats(items: { signed?: boolean; signed_at?: string | null; yield_percent?: number | string | null }[]): BookStats {
  let best: number | null = null
  for (const e of items) {
    const y = e.yield_percent == null || e.yield_percent === '' ? null : Number(e.yield_percent)
    if (y != null && Number.isFinite(y) && (best == null || y > best)) best = y
  }
  return { entries: items.length, signed: items.filter((e) => e.signed || e.signed_at).length, bestYield: best }
}

export default function LabBookDetails({ book, onSaved }: { book: Notebook; onSaved?: (nb: Notebook) => void }) {
  const ids = useId()
  const qc = useQueryClient()
  const notebooksChanged = useNotebooksChanged()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const entries = useQuery({
    queryKey: ['experiments', 'book-stats', book.code],
    queryFn: ({ signal }) => searchExperiments({ notebook: book.code, page: 1, pageSize: 1000 }, { signal }),
    staleTime: 30_000,
  })
  const stats = entries.data ? bookStats(entries.data.items) : null
  const editable = Boolean(book.can_manage)
  const canArchive = Boolean(book.can_archive ?? book.can_manage)

  async function save(changes: Record<string, unknown>) {
    setBusy(true)
    setError(null)
    try {
      const saved = await updateNotebook(book.code, changes)
      onSaved?.(saved)
      notebooksChanged()
      void qc.invalidateQueries({ queryKey: ['notebooks'] })
      return true
    } catch (err) {
      setError(messageOf(err))
      return false
    } finally {
      setBusy(false)
    }
  }

  const pct = stats && stats.entries ? Math.round((100 * stats.signed) / stats.entries) : 0
  return (
    <section className="labbook-details" aria-label={`About lab book ${book.code}`}>
      <dl className="labbook-stats">
        <div><dt>Entries</dt><dd>{stats ? stats.entries : '…'}</dd></div>
        <div><dt>Signed</dt><dd>{stats ? (stats.entries ? `${pct} %` : '—') : '…'}</dd></div>
        <div><dt>Screening campaigns</dt><dd>{book.campaign_count ?? 0}</dd></div>
        <div><dt>Best yield</dt><dd>{stats ? (stats.bestYield == null ? '—' : `${formatNumber(stats.bestYield, 1)} %`) : '…'}</dd></div>
      </dl>
      <div className="labbook-details-fields">
        <label htmlFor={`${ids}-description`}>Description</label>
        {editable ? (
          <BlurField id={`${ids}-description`} label="Description" value={book.description ?? ''} multiline rows={3}
            placeholder="What this lab book is for" onSave={(description) => save({ description: description ?? '' })} />
        ) : (
          <p className="pre-wrap">{book.description || <span className="muted">No description.</span>}</p>
        )}
        <label htmlFor={`${ids}-visibility`}>Who reads it</label>
        {editable ? (
          <select id={`${ids}-visibility`} value={book.visibility ?? 'group'} disabled={busy}
            onChange={(e) => void save({ visibility: e.target.value })}>
            <option value="group">The group (PIs, PostDocs, PhDs)</option>
            <option value="private">Private: only the owner and the PIs</option>
          </select>
        ) : (
          <p>{book.visibility === 'private' ? 'Private: only the owner and the PIs' : 'The group'}</p>
        )}
        {canArchive && (
          <p>
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => void save({ archived: !book.archived })}
              title={book.archived ? 'Writable again' : 'Read-only from now on; it stays in the record'}>
              {book.archived ? 'Unarchive' : 'Archive this lab book'}
            </button>
          </p>
        )}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  )
}
