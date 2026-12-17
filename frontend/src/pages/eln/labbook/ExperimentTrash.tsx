// The Lab Book trash (/eln?view=trash), administrators only (port of abspace ExperimentTrash.jsx): experiments in
// the trash are restored or deleted permanently; below, the latest permanent deletions.
import { type FormEvent, useEffect, useId, useState } from 'react'
import { Link } from 'react-router-dom'

import type { ElnTrash, ExperimentSummary } from '../../../api/modules'
import { notifyOk } from '../../../components/pickers'
import { formatDate } from '../../../eln/format'
import { statusLabel } from '../../../eln/labels'
import { deleteExperiment, listTrash, messageOf, restoreExperiment } from './api'
import { matchesText, SearchBox } from './fields'
import Modal from './Modal'

// Permanent deletion: confirmed by typing the experiment's code
function DeleteDialog({ experiment, onDeleted, onClose }: {
  experiment: ExperimentSummary
  onDeleted: (exp: ExperimentSummary) => void
  onClose: () => void
}) {
  const inputId = useId()
  const [typed, setTyped] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const matches = typed.trim() === experiment.code

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (deleting || !matches) return
    setDeleting(true)
    setError(null)
    try {
      await deleteExperiment(experiment.id)
      onDeleted(experiment)
    } catch (err) {
      setError(`Experiment not deleted: ${messageOf(err)}`)
      setDeleting(false)
    }
  }

  return (
    <Modal title={`Delete permanently ${experiment.code}`} onClose={onClose} busy={deleting}>
      <p>
        <strong>{experiment.code}</strong> · {experiment.title}
      </p>
      <p>
        The experiment will be deleted together with its stoichiometry, scheme, recorded attachments and change history,
        and <strong>it cannot be recovered</strong>. Only a record of the deletion remains (code, title, who and
        when) and the code becomes free again.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      <form onSubmit={handleSubmit}>
        <div className="form-group">
          <label htmlFor={inputId}>
            To confirm, type the code <span className="mono">{experiment.code}</span>:
          </label>
          <input id={inputId} type="text" className="mono" autoComplete="off" value={typed}
            onChange={(e) => setTyped(e.target.value)} data-autofocus />
        </div>
        <div className="modal-actions">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={deleting}>
            Cancel
          </button>
          <button type="submit" className="btn-danger" disabled={deleting || !matches}>
            {deleting ? 'Deleting…' : 'Delete permanently'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export default function ExperimentTrash({ onBack }: { onBack: () => void }) {
  const [data, setData] = useState<ElnTrash | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [restoringId, setRestoringId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<ExperimentSummary | null>(null)
  const [query, setQuery] = useState('') // code, title, lab book, author or who deleted it

  useEffect(() => {
    const controller = new AbortController()
    setError(null)
    listTrash({ signal: controller.signal })
      .then(setData)
      .catch((err) => {
        if (!controller.signal.aborted) setError(`Trash unavailable: ${messageOf(err)}`)
      })
    return () => controller.abort()
  }, [reloadKey])

  async function handleRestore(exp: ExperimentSummary) {
    if (restoringId !== null) return
    setRestoringId(exp.id)
    setActionError(null)
    try {
      await restoreExperiment(exp.id)
      setData((prev) => (prev ? { ...prev, items: prev.items.filter((e) => e.id !== exp.id) } : prev))
      notifyOk(`${exp.code} restored`)
    } catch (err) {
      setActionError(`${exp.code} not restored: ${messageOf(err)}`)
    } finally {
      setRestoringId(null)
    }
  }

  // The row goes at once (even if reading the trash again fails); then it reloads, so the deletion shows among the
  // latest ones
  function handleDeleted(exp: ExperimentSummary) {
    setDeleting(null)
    setActionError(null)
    setData((prev) => (prev ? { ...prev, items: prev.items.filter((e) => e.id !== exp.id) } : prev))
    notifyOk(`${exp.code} deleted permanently`)
    setReloadKey((k) => k + 1)
  }

  const all = data?.items ?? []
  const items = all.filter((exp) => matchesText(query, [
    exp.code, exp.title, exp.notebook_code, exp.created_by_name, exp.deleted_by_name,
  ]))
  const deleted = data?.deleted ?? []

  return (
    <section>
      <div className="page-header">
        <h1>Experiment trash</h1>
        <button type="button" className="btn-secondary" onClick={onBack}>
          ← Back to experiments
        </button>
      </div>
      <p className="muted">
        Experiments in the trash do not appear in the list or in searches and other users cannot see them; their
        code stays taken until you delete them permanently.
      </p>

      {error && <p className="error" role="alert">{error}</p>}
      {actionError && <p className="error" role="alert">{actionError}</p>}
      {!data && !error && <p className="status">Loading…</p>}

      {data && all.length === 0 && <p>The trash is empty.</p>}
      {all.length > 0 && (
        <SearchBox value={query} onChange={setQuery} label="Search the trash" placeholder="Code, title, lab book or author" />
      )}
      {all.length > 0 && items.length === 0 && <p className="muted">No experiment in the trash matches “{query.trim()}”.</p>}
      {items.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th style={{ width: '120px' }}>Code</th>
                <th>Title</th>
                <th style={{ width: '90px' }}>Lab book</th>
                <th>Author</th>
                <th>In trash</th>
                <th><span className="visually-hidden">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((exp) => (
                <tr key={exp.id}>
                  <td>
                    <Link to={`/eln/${exp.id}`} className="mono" style={{ fontWeight: 600 }}>{exp.code}</Link>
                  </td>
                  <td>
                    {exp.title}{' '}
                    <span className={`badge badge-status-${exp.status}`}>{statusLabel(exp.status)}</span>
                  </td>
                  <td><span className="badge badge-notebook">{exp.notebook_code}</span></td>
                  <td className="muted">{exp.created_by_name || '—'}</td>
                  <td className="muted">
                    since {formatDate(exp.deleted_at)}
                    {exp.deleted_by_name && <>, by {exp.deleted_by_name}</>}
                  </td>
                  <td>
                    <div className="button-row" style={{ flexWrap: 'nowrap', justifyContent: 'flex-end' }}>
                      <button type="button" className="btn-secondary" onClick={() => handleRestore(exp)}
                        disabled={restoringId !== null} aria-label={`Restore ${exp.code}`}>
                        {restoringId === exp.id ? 'Restoring…' : 'Restore'}
                      </button>
                      <button type="button" className="btn-danger" onClick={() => setDeleting(exp)}
                        disabled={restoringId !== null} aria-label={`Delete permanently ${exp.code}`}>
                        Delete permanently
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {deleted.length > 0 && (
        <section className="section-card">
          <h3>Recently deleted permanently</h3>
          <ul className="history-list">
            {deleted.map((d) => (
              <li key={`${d.code}-${d.deleted_at}`}>
                <span className="mono">{d.code}</span>
                {d.title && <> · {d.title}</>}{' '}
                <span className="muted">— by {d.user_name} on {formatDate(d.deleted_at)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {deleting && <DeleteDialog experiment={deleting} onDeleted={handleDeleted} onClose={() => setDeleting(null)} />}
    </section>
  )
}
