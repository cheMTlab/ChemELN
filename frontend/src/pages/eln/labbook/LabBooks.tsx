// Lab books section (/eln?view=labbooks; port of abspace LabBooks.jsx): an overview of every lab book the user sees
// (code, name, owner, experiments, last activity), the archived ones apart; new shared lab book for who may create
// one (professors and administrators). Each action shows only to who may do it, as the server says per lab book:
// rename (can_manage; the code stays: it is in the experiment codes), archive (can_archive), delete (can_manage,
// only while empty).
// ChemELN keeps its own extras here: a new lab book for a person (onboarding), import and export (JSON).
import { type FormEvent, useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'

import type { Notebook } from '../../../api/modules'
import { can as hasCapability } from '../../../components/context'
import { emptyToNull, formatDate } from '../../../eln/format'
import { notebookViewUrl } from '../../../eln/views'
import { downloadPdf } from '../print/pdf'
import { createNotebook, deleteNotebook, listNotebooks, messageOf, updateNotebook } from './api'
import { useElnAuth, useNotebooksChanged } from './context'
import { booksPrintUrl } from './ExperimentsPrint'
import { BlurField, matchesText, SearchBox } from './fields'
import { ImportBook, Onboard } from './LabBookExtras'

const CODE_PATTERN = /^[A-Za-z0-9_-]+$/
const EMPTY_FORM = { code: '', name: '', owner_name: '', group: '' }
// Archiving: only researchers, supervising professors and administrators (the server checks it too)
const ARCHIVER_ROLES = ['admin', 'manager', 'researcher']

const byCode = (a: Notebook, b: Notebook) => a.code.localeCompare(b.code)

interface RowHandlers {
  picked: Set<string>
  onPick: (code: string, on: boolean) => void
  onSaved: (saved: Notebook) => void
  onDeleted: (code: string) => void
  onError: (message: string | null) => void
}

function LabBookRow({ nb, picked, onPick, onSaved, onDeleted, onError }: { nb: Notebook } & RowHandlers) {
  const { role } = useElnAuth()
  const canArchive = nb.can_archive ?? (!!nb.can_manage && ARCHIVER_ROLES.includes(role ?? ''))
  const [busy, setBusy] = useState(false)

  async function save(changes: { name?: string; archived?: boolean }) {
    onError(null)
    try {
      onSaved(await updateNotebook(nb.code, changes))
      return true
    } catch (err) {
      onError(`${nb.code}: ${messageOf(err)}`)
      return false
    }
  }

  async function toggleArchived() {
    setBusy(true)
    await save({ archived: !nb.archived })
    setBusy(false)
  }

  async function remove() {
    if (!window.confirm(`Delete the empty lab book ${nb.code}?`)) return
    setBusy(true)
    onError(null)
    try {
      await deleteNotebook(nb.code)
      onDeleted(nb.code)
    } catch (err) {
      onError(`${nb.code}: ${messageOf(err)}`)
      setBusy(false)
    }
  }

  return (
    <tr className={picked.has(nb.code) ? 'selected' : undefined}>
      <td>
        <input type="checkbox" checked={picked.has(nb.code)} aria-label={`Select lab book ${nb.code}`}
          onChange={(e) => onPick(nb.code, e.target.checked)} />
      </td>
      <td className="mono labbook-code">{nb.code}</td>
      <td>
        {nb.can_manage ? (
          <BlurField className="labbook-name" value={nb.name} required maxLength={200}
            label={`Name of lab book ${nb.code}`} onSave={(name) => save({ name: name ?? '' })} />
        ) : (
          nb.name
        )}
      </td>
      <td className="muted">{nb.owner_name || (nb.owner_user_id ? '—' : <em>Shared</em>)}</td>
      <td className="num">{nb.experiment_count}</td>
      <td className="muted">{formatDate(nb.last_entry) ?? '—'}</td>
      <td>
        <div className="labbook-actions">
          <Link to={notebookViewUrl(nb.code)}>Open</Link>
          <a href={`/api/notebooks/${nb.id}/export/`} title="Download the lab book as a file another CheMTlab can import">Export (JSON)</a>
          {canArchive && (
            <button type="button" className="link-button" disabled={busy} onClick={toggleArchived}>
              {nb.archived ? 'Unarchive' : 'Archive'}
            </button>
          )}
          {nb.can_manage && nb.experiment_count === 0 && (
            <button type="button" className="link-button link-danger" disabled={busy} onClick={remove}
              aria-label={`Delete lab book ${nb.code}`} title="Delete this empty lab book">
              ✕
            </button>
          )}
        </div>
      </td>
    </tr>
  )
}

function LabBookTable({ label, rows, ...handlers }: { label: string; rows: Notebook[] } & RowHandlers) {
  return (
    <div className="table-wrap">
      <table className="table labbook-table" aria-label={label}>
        <thead>
          <tr>
            <th style={{ width: '32px' }}><span className="visually-hidden">Select</span></th>
            <th style={{ width: '80px' }}>Code</th>
            <th>Name</th>
            <th>Owner</th>
            <th style={{ width: '100px' }} className="num">Experiments</th>
            <th style={{ width: '110px' }}>Last activity</th>
            <th><span className="visually-hidden">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((nb) => <LabBookRow key={nb.id} nb={nb} {...handlers} />)}
        </tbody>
      </table>
    </div>
  )
}

export default function LabBooks() {
  const { can, user } = useElnAuth()
  const notebooksChanged = useNotebooksChanged()
  const [params, setParams] = useSearchParams()
  const [notebooks, setNotebooks] = useState<Notebook[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [form, setForm] = useState<typeof EMPTY_FORM | null>(null) // null: the form is closed
  const [creating, setCreating] = useState(false)
  const [query, setQuery] = useState('') // code, name or owner
  const [reloadKey, setReloadKey] = useState(0)
  const [onboarding, setOnboarding] = useState(false)
  const importing = params.get('import') === '1'
  const setImporting = (on: boolean) => setParams((prev) => {
    const next = new URLSearchParams(prev)
    if (on) next.set('import', '1')
    else next.delete('import')
    return next
  }, { replace: true })
  // ChemELN: a PI (or a user manager) sets up a person's own lab book, creating the account if needed
  const onboards = can('others_experiments') || hasCapability(user, 'user_manager')

  useEffect(() => {
    const controller = new AbortController()
    listNotebooks({ signal: controller.signal })
      .then(setNotebooks)
      .catch((err) => {
        if (!controller.signal.aborted) setLoadError(`Lab book list unavailable: ${messageOf(err)}`)
      })
    return () => controller.abort()
  }, [reloadKey])

  // Lab books ticked to print or download as one PDF
  const [picked, setPicked] = useState<Set<string>>(() => new Set())
  const [printOpen, setPrintOpen] = useState(false)
  const [pdfBusy, setPdfBusy] = useState(false)
  const navigate = useNavigate()
  const pickedBooks = (notebooks ?? []).filter((nb) => picked.has(nb.code)).sort(byCode)
  function downloadBooks() {
    setPdfBusy(true)
    setError(null)
    downloadPdf('notebooks', pickedBooks.map((nb) => String(nb.id)))
      .catch((err) => setError(`PDF not made: ${messageOf(err)}`))
      .finally(() => setPdfBusy(false))
  }
  const handlers: RowHandlers = {
    picked,
    onPick: (code, on) => setPicked((prev) => {
      const next = new Set(prev)
      if (on) next.add(code)
      else next.delete(code)
      return next
    }),
    onSaved: (saved) => {
      setNotebooks((prev) => (prev ?? []).map((nb) => (nb.id === saved.id ? saved : nb)))
      notebooksChanged()
    },
    onDeleted: (code) => {
      setNotebooks((prev) => (prev ?? []).filter((nb) => nb.code !== code))
      notebooksChanged()
    },
    onError: setError,
  }

  async function create(e: FormEvent) {
    e.preventDefault()
    if (creating || !form) return
    const code = form.code.trim()
    if (!CODE_PATTERN.test(code)) {
      setError('The lab book code can only contain letters, digits, "_" and "-" (no spaces).')
      return
    }
    setCreating(true)
    setError(null)
    try {
      const created = await createNotebook({
        code,
        name: emptyToNull(form.name),
        owner_name: emptyToNull(form.owner_name),
        ...(form.group ? { group: form.group } : {}),
      })
      setNotebooks((prev) => [...(prev ?? []).filter((nb) => nb.code !== created.code), created].sort(byCode))
      setForm(null)
      notebooksChanged()
    } catch (err) {
      setError(messageOf(err) || 'Error while creating the lab book')
    } finally {
      setCreating(false)
    }
  }

  function added() {
    setReloadKey((k) => k + 1)
    notebooksChanged()
  }

  // A PI of several groups (or an administrator in several) chooses the group of a new lab book
  const bookGroups = (user?.memberships ?? []).filter((m) => user?.is_staff || m.role === 'pi')
  const found = (notebooks ?? []).filter((nb) => matchesText(query, [nb.code, nb.name, nb.owner_name]))
  const active = found.filter((nb) => !nb.archived)
  const archived = found.filter((nb) => nb.archived)
  const field = (key: keyof typeof EMPTY_FORM) => ({
    value: form?.[key] ?? '',
    onChange: (e: { target: { value: string } }) => setForm((prev) => ({ ...(prev ?? EMPTY_FORM), [key]: e.target.value })),
  })

  return (
    <div className="labbooks">
      <h2 className="eln-board-title">Lab books</h2>
      {!!notebooks?.length && (
        <p className="muted labbook-summary">
          {notebooks.filter((nb) => !nb.archived).length} active, {notebooks.filter((nb) => nb.archived).length} archived,{' '}
          {notebooks.reduce((n, nb) => n + (nb.experiment_count ?? 0), 0)} experiments you can read.
        </p>
      )}
      {!form && (
        <div className="button-row eln-actions">
          {can('others_experiments') && (
            <button type="button" className="btn-secondary" onClick={() => { setError(null); setForm(EMPTY_FORM) }}>
              Add new lab book
            </button>
          )}
          {onboards && (
            <button type="button" className="btn-secondary" onClick={() => setOnboarding(true)}
              title="A person's own lab book: creates the account if needed and adds them to the group">
              New lab book for a person
            </button>
          )}
          {can('edit_eln') && (
            <button type="button" className="btn-secondary" onClick={() => setImporting(true)}
              title="A lab book exported with Export (JSON) from any CheMTlab">
              Import a lab book
            </button>
          )}
        </div>
      )}
      {form && (
        <form className="labbook-form" onSubmit={create}>
          <fieldset className="subform">
            <legend>New lab book</legend>
            <div className="form-row">
              <label>
                Lab book code:
                <input type="text" required maxLength={64} placeholder="e.g. MM" {...field('code')} />
              </label>
              <label>
                Name (optional):
                <input type="text" maxLength={200} {...field('name')} />
              </label>
              <label>
                Owner (optional):
                <input type="text" maxLength={100} {...field('owner_name')} />
              </label>
              {bookGroups.length > 1 && (
                <label>
                  Group:
                  <select required {...field('group')}>
                    <option value="">Choose the group…</option>
                    {bookGroups.map((g) => <option key={g.group_id} value={g.group_id}>{g.group_name}</option>)}
                  </select>
                </label>
              )}
            </div>
            <div className="button-row">
              <button type="button" className="btn-secondary" onClick={() => setForm(null)} disabled={creating}>
                Cancel
              </button>
              <button type="submit" className="btn-primary" disabled={creating || !form.code.trim()}>
                {creating ? 'Creating...' : 'Create lab book'}
              </button>
            </div>
          </fieldset>
        </form>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {loadError && <p className="error" role="alert">{loadError}</p>}
      {!notebooks && !loadError && <p className="status">Loading…</p>}
      {notebooks?.length === 0 && <p>No lab books yet.</p>}
      {!!notebooks?.length && (
        <SearchBox value={query} onChange={setQuery} label="Search lab books" placeholder="Code, name or owner" />
      )}
      {!!notebooks?.length && found.length === 0 && <p className="muted">No lab book matches “{query.trim()}”.</p>}

      {!!notebooks?.length && (
        <div className="labbook-select-bar" role="toolbar" aria-label="Selected lab books">
          <button type="button" className="btn-secondary" disabled={!found.length}
            onClick={() => setPicked(picked.size === found.length ? new Set() : new Set(found.map((nb) => nb.code)))}>
            {picked.size && picked.size === found.length ? 'Deselect All' : 'Select All'}
          </button>
          {picked.size > 0 ? <span className="muted">{picked.size} lab book{picked.size === 1 ? '' : 's'} selected</span>
            : <span className="muted">Tick lab books to print them or download them as one PDF.</span>}
          <div className="rich-menu-anchor">
            <button type="button" className="btn-secondary" disabled={!picked.size} aria-haspopup="true" aria-expanded={printOpen}
              onClick={() => setPrintOpen(!printOpen)}>
              Print ▾
            </button>
            {printOpen && (
              <div className="rich-menu" role="menu">
                <button type="button" role="menuitem" className="rich-menu-item"
                  onClick={() => { setPrintOpen(false); navigate(booksPrintUrl(pickedBooks.map((nb) => nb.code), 'short')) }}>
                  Print, short (2 pages at most per entry)
                </button>
                <button type="button" role="menuitem" className="rich-menu-item"
                  onClick={() => { setPrintOpen(false); navigate(booksPrintUrl(pickedBooks.map((nb) => nb.code), 'full')) }}>
                  Print, full record
                </button>
              </div>
            )}
          </div>
          <button type="button" className="btn-secondary" disabled={!picked.size || pdfBusy} onClick={downloadBooks}
            title="The full record of every entry, each book after a cover page, as one PDF made by the server">
            {pdfBusy ? 'Making the PDF…' : 'Download PDF'}
          </button>
        </div>
      )}
      {active.length > 0 && <LabBookTable label="Lab books" rows={active} {...handlers} />}
      {archived.length > 0 && (
        <>
          <h3 className="labbook-archived-title">Archived</h3>
          <p className="muted">
            Hidden in the side panel and closed to new experiments; their experiments can still be opened and
            searched.
          </p>
          <LabBookTable label="Archived lab books" rows={archived} {...handlers} />
        </>
      )}
      {onboarding && <Onboard onClose={() => setOnboarding(false)} onDone={added} />}
      {importing && <ImportBook onClose={() => setImporting(false)} onDone={added} />}
    </div>
  )
}
