// The centre of the Experiment section (port of abspace ElnDashboard.jsx): the experiments of a scope as cards, one
// under the other (each with its status): a lab book (by default the user's own), every lab book, or a project
// across the lab books, narrowed by the quick filters of the side panel. Select all or some of them to print, make
// PDFs, export, assign a project or a type, delete drafts.
// actions: the page's create buttons, first in the one action bar (Export next, the selection on the right)
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'

import type { Experiment, ExperimentSummary, Notebook, Project } from '../../../api/modules'
import { ReactionScheme } from '../../../components/SmilesImage'
import { notifyOk } from '../../../components/pickers'
import { elnSettingsOf } from '../../../eln/elnSettings'
import { type ExperimentScope, projectViewUrl, scopeSearch } from '../../../eln/experimentScope'
import { formatDate, formatNumber } from '../../../eln/format'
import { statusLabel } from '../../../eln/labels'
import { NOTEBOOKS_VIEW, VIEW_PARAM } from '../../../eln/views'
import {
  deleteDraft, duplicateAsScreening, duplicateExperiment, EXPORT_FORMATS, EXPORT_MAX, experimentFieldValues,
  experimentsExportFormatsUrl, getExperiment, listProjects, messageOf, searchExperiments, updateExperiment,
} from './api'
import { useDraftDeleted, useElnAuth } from './context'
import { downloadPdf } from '../print/pdf'
import { SELECTIONS, selectionIds } from '../SelectMenu'
import LabBookDetails from './LabBookDetails'
import { PRINT_MAX, printUrl } from './ExperimentsPrint'
import Modal from './Modal'

// The yield and the other results of the product: "86.5 % · 92 % ee · 10:1 d.r."
export function resultsText(exp: Pick<ExperimentSummary, 'yield_percent' | 'outcomes'>) {
  return [
    exp.yield_percent == null || exp.yield_percent === '' ? null : `${formatNumber(exp.yield_percent, 1)} %`,
    ...(exp.outcomes ?? []).map((o) => `${o.value} ${o.label}`),
  ].filter(Boolean).join(' · ')
}

const signedTitle = (exp: ExperimentSummary) => (exp.signed_by_name ? `Signed by ${exp.signed_by_name}` : 'Signed')
const SHOW_ALL_KEY = 'ct-eln-show-all'

/** Every experiment of a scope, a page of 1000 at a time (Show all) */
async function loadAll(filters: Parameters<typeof searchExperiments>[0], signal: AbortSignal) {
  const items: ExperimentSummary[] = []
  let total = 0
  for (let p = 1; p <= 50; p += 1) {
    const result = await searchExperiments({ ...filters, page: p, pageSize: 1000, board: true, sort: 'code' }, { signal })
    total = result.total
    items.push(...result.items)
    if (result.items.length < 1000 || items.length >= total) break
  }
  return { items, total }
}

const isDraft = (exp: ExperimentSummary) => exp.status === 'draft' && !exp.signed

// One experiment as a card: reaction scheme on the left, code, status and fields on the right; under the fields
// Duplicate (who writes in the ELN) and Delete (only an unsigned draft: the other statuses have a fixed code)
function ExperimentCard({ exp, selected, onSelect, busy, onDuplicate, onTrash, onVariants }: {
  exp: ExperimentSummary
  selected: boolean
  onSelect: (id: string, on: boolean) => void
  busy: boolean
  onDuplicate: (exp: ExperimentSummary, asScreening?: boolean) => void
  onTrash: (exp: ExperimentSummary) => void
  onVariants: (exp: ExperimentSummary) => void
}) {
  const { can } = useElnAuth()
  const duplicable = can('edit_eln')
  const trashable = can('edit_eln') && isDraft(exp)
  const screening = exp.kind === 'screening'
  return (
    <article className={selected ? 'eln-card selected' : 'eln-card'}>
      <input type="checkbox" className="eln-card-check" checked={selected} aria-label={`Select ${exp.code}`}
        onChange={(e) => onSelect(exp.id, e.target.checked)} />
      <Link to={`/eln/${exp.id}`} className="eln-card-scheme" tabIndex={-1} aria-hidden="true">
        {exp.reaction_smiles && exp.reaction_smiles.includes('>') ? (
          <ReactionScheme smiles={exp.reaction_smiles} above={exp.scheme_above_text || undefined}
            below={exp.scheme_below_text || undefined} />
        ) : (
          <span className="muted">No scheme</span>
        )}
      </Link>
      <div className="eln-card-info">
        <Link to={`/eln/${exp.id}`} className="eln-card-code">{exp.code}</Link>
        <div>
          <span className={`badge badge-status-${exp.status}`}>{statusLabel(exp.status)}</span>
          {screening && <span className="badge badge-info">Screening</span>}
          {exp.exploratory && (
            <span className="badge badge-exploratory" title="Test reactions for an idea, not in a project yet">Exploratory</span>
          )}
          {exp.signed && <span className="badge badge-signed" title={signedTitle(exp)}>Signed</span>}
          {exp.is_final && <span className="badge badge-final">Final</span>}
        </div>
        {exp.title && <p className="eln-card-title">{exp.title}</p>}
        {exp.short_note && <p className="eln-card-note">{exp.short_note}</p>}
        <dl className="eln-card-fields">
          <dt>Project:</dt>
          <dd>
            {exp.project ? <Link to={projectViewUrl(exp.project)} className="eln-card-project">{exp.project_name}</Link> : ''}
          </dd>
          <dt>Type:</dt>
          <dd>{exp.experiment_type ?? ''}</dd>
          <dt>{screening && exp.best_variant ? 'Best:' : 'Yield:'}</dt>
          <dd>
            {screening && exp.best_variant && <span className="mono">{exp.best_variant} </span>}
            {resultsText(exp)}
          </dd>
          <dt>Started on:</dt>
          <dd>{formatDate(exp.started_on) ?? ''}</dd>
          <dt>Finished on:</dt>
          <dd>{formatDate(exp.finished_on) ?? ''}</dd>
        </dl>
        {(duplicable || trashable || screening) && (
          <div className="eln-card-actions">
            {screening && (
              <button type="button" className="btn-secondary btn-small" aria-haspopup="dialog"
                aria-label={`View variant table of ${exp.code}`} onClick={() => onVariants(exp)}>
                View variant table
              </button>
            )}
            {duplicable && (
              <button type="button" className="btn-secondary btn-small" disabled={busy} aria-label={`Duplicate ${exp.code}`}
                title="New experiment in your lab book with scheme, stoichiometry, solvents and conditions"
                onClick={() => onDuplicate(exp)}>
                Duplicate
              </button>
            )}
            {duplicable && !screening && (
              <button type="button" className="btn-secondary btn-small" disabled={busy}
                aria-label={`Duplicate ${exp.code} as screening`}
                title="New screening with the reactants, products, scheme, procedure, notes and reference"
                onClick={() => onDuplicate(exp, true)}>
                Duplicate as screening
              </button>
            )}
            {trashable && (
              <button type="button" className="btn-danger btn-small" disabled={busy}
                aria-label={`Delete ${exp.code}`} onClick={() => onTrash(exp)}>
                Delete
              </button>
            )}
          </div>
        )}
      </div>
    </article>
  )
}

// Delete a draft for good, after a window that says so (the browser's own confirm is not used: some browsers block it)
function TrashDialog({ exp, onClose, onDone }: { exp: ExperimentSummary; onClose: () => void; onDone: (exp: ExperimentSummary) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function confirm() {
    setBusy(true)
    setError(null)
    try {
      await deleteDraft(exp.id)
      onDone(exp)
    } catch (err) {
      setError(`Not deleted: ${messageOf(err)}`)
      setBusy(false)
    }
  }

  return (
    <Modal title={`Delete ${exp.code}`} onClose={onClose} busy={busy}>
      <p>
        The draft {exp.code} is deleted for good: it cannot be undone. Its code is freed and the later drafts of the
        lab book move down one number.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="modal-actions">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="button" className="btn-danger" onClick={confirm} disabled={busy}>
          {busy ? 'Deleting…' : 'Delete'}
        </button>
      </div>
    </Modal>
  )
}

// Several drafts deleted at once. drafts: the drafts to delete; others: the experiments chosen that are not drafts
// (they stay): the window says so and deletes only the drafts
function BulkTrashDialog({ drafts, others = [], onClose, onDone }: {
  drafts: ExperimentSummary[]
  others?: ExperimentSummary[]
  onClose: () => void
  onDone: (deleted: ExperimentSummary[], failedSome: boolean) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function confirm() {
    setBusy(true)
    setError(null)
    const deleted: ExperimentSummary[] = []
    const failed: string[] = []
    // the newest first (the highest code number): the codes of the older ones do not move while they wait
    for (const exp of [...drafts].sort((a, b) => codeNumber(b.code) - codeNumber(a.code))) {
      try {
        await deleteDraft(exp.id)
        deleted.push(exp)
      } catch (err) {
        failed.push(`${exp.code} (${messageOf(err)})`)
      }
    }
    if (failed.length) {
      setError(`Not deleted: ${failed.join(', ')}`)
      setBusy(false)
      if (deleted.length) onDone(deleted, true)
      return
    }
    onDone(deleted, false)
  }

  const codes = drafts.map((exp) => exp.code).join(', ')
  const plural = drafts.length === 1 ? '' : 's'
  return (
    <Modal title={others.length ? 'Only drafts can be deleted' : `Delete ${drafts.length} draft${plural}`}
      onClose={onClose} busy={busy}>
      {others.length > 0 && (
        <p className="error" role="alert">
          {others.map((exp) => exp.code).join(', ')} {others.length === 1 ? 'is' : 'are'} not a draft and cannot be
          deleted.{drafts.length ? ' Delete only the drafts among those selected?' : ''}
        </p>
      )}
      {drafts.length > 0 ? (
        <p>
          {drafts.length === 1 ? 'The draft' : `These ${drafts.length} drafts`} ({codes}) {drafts.length === 1 ? 'is' : 'are'} deleted
          for good: it cannot be undone. Their codes are freed and the later drafts of each lab book move down.
        </p>
      ) : (
        <p>There is no draft to delete.</p>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="modal-actions">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
        {drafts.length > 0 && (
          <button type="button" className="btn-danger" onClick={confirm} disabled={busy}>
            {busy ? 'Deleting…' : others.length ? `Delete the ${drafts.length} draft${plural}` : 'Delete'}
          </button>
        )}
      </div>
    </Modal>
  )
}

// abspace sorted by the numeric id (the newest first); ChemELN ids are UUIDs: the number of the code does the same
function codeNumber(code: string): number {
  const m = code.match(/(\d+)$/)
  return m ? Number(m[1]) : 0
}

// The variants of a screening, to read only: code, parameters, reagents, yield and result, the best marked
function VariantsDialog({ exp, onClose }: { exp: ExperimentSummary; onClose: () => void }) {
  const [detail, setDetail] = useState<Experiment | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    getExperiment(exp.id, { signal: controller.signal })
      .then(setDetail)
      .catch((err) => { if (!controller.signal.aborted) setError(`Variants not loaded: ${messageOf(err)}`) })
    return () => controller.abort()
  }, [exp.id])
  const variants = detail?.variants ?? []
  const columns = detail?.screening_columns ?? []
  const reagents = (detail?.screening_reagents ?? []).map((r) => (typeof r === 'string' ? r : r.name))
  const resultLabel = detail?.screening_result_label || 'Result'
  return (
    <Modal title={`Variants of ${exp.code}`} onClose={onClose} maxWidth="1100px">
      {error && <p className="error" role="alert">{error}</p>}
      {!detail && !error && <p className="status">Loading…</p>}
      {detail && (variants.length === 0 ? <p className="muted">No variants.</p> : (
        <div className="table-wrap">
          <table className="table" aria-label={`Variants of ${exp.code}`}>
            <thead>
              <tr>
                <th>Code</th>
                {reagents.map((name) => <th key={`r-${name}`}>{name}</th>)}
                {columns.map((name) => <th key={`c-${name}`}>{name}</th>)}
                <th className="num">Yield (%)</th>
                <th>{resultLabel}</th>
              </tr>
            </thead>
            <tbody>
              {variants.map((v) => (
                <tr key={v.id} className={v.is_best ? 'variant-best' : undefined}>
                  <td className="mono">{v.code}{v.is_best && <span className="badge badge-success"> best</span>}</td>
                  {reagents.map((name) => <td key={`r-${name}`}>{v.reagents?.[name]?.name ?? ''}</td>)}
                  {columns.map((name) => <td key={`c-${name}`}>{v.parameters?.[name] ?? ''}</td>)}
                  <td className="num">{v.yield_percent == null ? '' : formatNumber(v.yield_percent, 1)}</td>
                  <td>{v.result ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </Modal>
  )
}

type AssignField = 'project' | 'experiment_type'
const ASSIGN_FIELDS: Record<AssignField, string> = { project: 'Project', experiment_type: 'Type' }
// the project choice: a Project Organizer project, none, or exploratory (an idea test without a project yet)
const NONE = ''
const EXPLORATORY = '*exploratory'

// Assign ▾: the same project (of the Project Organizer) or type for all the chosen experiments, one save each (the
// server decides who can change which: the project also on signed experiments; experiments of others are left as
// they are and counted)
function AssignDialog({ field, experiments, onDone, onClose }: {
  field: AssignField
  experiments: ExperimentSummary[]
  onDone: (updated: Experiment[], failed: string[]) => void
  onClose: () => void
}) {
  const listId = useId()
  const [value, setValue] = useState('')
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [projects, setProjects] = useState<Project[] | null>(null)
  const [busy, setBusy] = useState(false)
  const label = ASSIGN_FIELDS[field]

  useEffect(() => {
    const controller = new AbortController()
    if (field === 'project') {
      listProjects({ signal: controller.signal })
        .then((list) => setProjects(list.filter((p) => p.status !== 'archived')))
        .catch(() => setProjects([]))
    } else {
      experimentFieldValues({ signal: controller.signal })
        .then((values) => setSuggestions(values.types ?? []))
        .catch(() => {})
    }
    return () => controller.abort()
  }, [field])

  function changes(): Record<string, unknown> {
    if (field === 'experiment_type') return { experiment_type: value.trim() || null }
    if (value === EXPLORATORY) return { project: null, exploratory: true }
    return { project: value || null }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    const updated: Experiment[] = []
    const failed: string[] = []
    for (const exp of experiments) {
      try {
        updated.push(await updateExperiment(exp.id, changes()))
      } catch (err) {
        failed.push(`${exp.code} (${messageOf(err)})`)
      }
    }
    onDone(updated, failed)
  }

  const target = experiments.length === 1 ? experiments[0].code : `${experiments.length} experiments`
  return (
    <Modal title={`Assign ${label.toLowerCase()}`} onClose={onClose} busy={busy}>
      <form onSubmit={handleSubmit} noValidate>
        <div className="form-group">
          {field === 'project' ? (
            <label>
              Project for {target}:
              <select value={value} data-autofocus onChange={(e) => setValue(e.target.value)} disabled={!projects}>
                <option value={NONE}>No project</option>
                <option value={EXPLORATORY}>Exploratory (idea test, no project yet)</option>
                {(projects ?? []).map((p) => (
                  <option key={p.id} value={p.id}>{p.name}{p.group_name ? ` · ${p.group_name}` : ''}</option>
                ))}
              </select>
            </label>
          ) : (
            <>
              <label>
                {label} for {target} (empty: none):
                <input type="text" list={listId} value={value} maxLength={100}
                  data-autofocus onChange={(e) => setValue(e.target.value)} />
              </label>
              <datalist id={listId}>{suggestions.map((s) => <option key={s} value={s} />)}</datalist>
            </>
          )}
        </div>
        {field === 'project' && (
          <p className="muted">Only projects of the Project Organizer. The project can be changed also on signed experiments.</p>
        )}
        <div className="modal-actions">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Assign'}</button>
        </div>
      </form>
    </Modal>
  )
}

const EXPORT_CHOICE_KEY = 'eln-export-formats'
const AVAILABLE_FORMATS = EXPORT_FORMATS.filter((f) => f.available).map((f) => f.key)

function savedExportFormats(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(EXPORT_CHOICE_KEY) ?? 'null')
    const valid = Array.isArray(saved) ? saved.filter((key) => AVAILABLE_FORMATS.includes(key)) : []
    if (valid.length) return valid
  } catch { /* no saved choice, or storage not available */ }
  return ['xlsx']
}

// Export: pick what to download (only the Excel table is made by this server for now: the others are shown greyed)
function ExportDialog({ experiments, selection, onClose }: { experiments: ExperimentSummary[]; selection: boolean; onClose: () => void }) {
  const [formats, setFormats] = useState(savedExportFormats)
  const picked = EXPORT_FORMATS.map((f) => f.key).filter((key) => formats.includes(key))
  const count = Math.min(experiments.length, EXPORT_MAX)

  function toggle(key: string, on: boolean) {
    setFormats((prev) => (on ? [...prev, key] : prev.filter((k) => k !== key)))
  }

  function handleDownload() {
    try { localStorage.setItem(EXPORT_CHOICE_KEY, JSON.stringify(picked)) } catch { /* not saved */ }
    // The browser starts the download from the link; the window closes after it
    setTimeout(onClose, 0)
  }

  return (
    <Modal title="Export" onClose={onClose}>
      <p>
        {selection ? 'Selected experiments' : 'Experiments shown'}: <strong>{count}</strong>
        {experiments.length > EXPORT_MAX && ` (the first ${EXPORT_MAX} are exported)`}.
      </p>
      <fieldset className="form-group">
        <legend>What to download</legend>
        {EXPORT_FORMATS.map((f) => (
          <label key={f.key} className="checkbox-row" title={f.available ? undefined : 'Not available on this server yet'}>
            <input type="checkbox" checked={formats.includes(f.key)} disabled={!f.available}
              onChange={(e) => toggle(f.key, e.target.checked)} />
            {' '}{f.label} <span className="muted">({f.hint})</span>
          </label>
        ))}
      </fieldset>
      <p className="muted">
        {picked.length === 1 && picked[0] === 'xlsx'
          ? 'One .xlsx file.'
          : 'One zip file: the tables at the top, a folder for each experiment with the other files.'}
      </p>
      <div className="modal-actions">
        <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
        {picked.length ? (
          <a className="btn-primary" download onClick={handleDownload}
            href={experimentsExportFormatsUrl(experiments.map((exp) => exp.id), picked)}>
            Download
          </a>
        ) : (
          <button type="button" className="btn-primary" disabled>Download</button>
        )}
      </div>
    </Modal>
  )
}

// A menu that closes with a click elsewhere or Escape
function useClosingMenu(open: boolean, setOpen: (open: boolean) => void) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return undefined
    const closeOutside = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const closeOnEscape = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('mousedown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open, setOpen])
  return ref
}

const MY_EXPERIMENTS: ExperimentScope = { kind: 'labbook', notebook: null, project: null, who: 'mine', exploratory: false, own: true }

export default function ElnDashboard({ scope = MY_EXPERIMENTS, title = null, notebookInfo = null, actions = null }: {
  scope?: ExperimentScope
  title?: string | null
  notebookInfo?: Notebook | null
  actions?: ReactNode
}) {
  const notebook = scope.kind === 'labbook' ? scope.notebook ?? '' : ''
  const filters = scopeSearch(scope)
  const filterKey = JSON.stringify(filters)
  const [items, setItems] = useState<ExperimentSummary[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [reloadKey, setReloadKey] = useState(0) // a draft deleted: the codes of the later drafts change
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [assigning, setAssigning] = useState<AssignField | null>(null)
  const [assignOpen, setAssignOpen] = useState(false)
  const [duplicating, setDuplicating] = useState(false)
  const [trashing, setTrashing] = useState<ExperimentSummary | null>(null)
  const [exporting, setExporting] = useState(false)
  const [bulkTrash, setBulkTrash] = useState<{ drafts: ExperimentSummary[]; others: ExperimentSummary[] } | null>(null)
  const [viewing, setViewing] = useState<ExperimentSummary | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const deleteRef = useClosingMenu(deleteOpen, setDeleteOpen)
  const assignRef = useClosingMenu(assignOpen, setAssignOpen)
  const [printOpen, setPrintOpen] = useState(false)
  const printRef = useClosingMenu(printOpen, setPrintOpen)
  const [pdfBusy, setPdfBusy] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)
  const [selectOpen, setSelectOpen] = useState(false)
  const selectRef = useClosingMenu(selectOpen, setSelectOpen)
  // Show all: every experiment of the scope at once (so the selections reach all of them), remembered
  const [showAll, setShowAll] = useState(() => {
    try {
      return localStorage.getItem(SHOW_ALL_KEY) === '1'
    } catch {
      return false
    }
  })
  function toggleShowAll(on: boolean) {
    setShowAll(on)
    setPage(1)
    try {
      localStorage.setItem(SHOW_ALL_KEY, on ? '1' : '0')
    } catch {
      // private mode: the choice lasts for this page only
    }
  }
  const { can, user, role } = useElnAuth()
  const size = elnSettingsOf({ eln_settings: user?.preferences?.eln_settings as Record<string, number> | undefined }).dashboard_size
  const navigate = useNavigate()
  const draftDeleted = useDraftDeleted()

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    const load = showAll ? loadAll(filters, controller.signal) : searchExperiments({ ...filters, page, pageSize: size, board: true, sort: 'code' }, { signal: controller.signal })
    load
      .then((result) => {
        setItems((prev) => (showAll || page === 1 ? result.items : [...prev, ...result.items.filter((exp) => !prev.some((p) => p.id === exp.id))]))
        setTotal(result.total)
        setLoading(false)
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        setLoading(false)
        setError(err?.status ? `Could not load experiments: ${messageOf(err)}` : 'Could not load experiments. Is the backend running?')
      })
    return () => controller.abort()
  }, [page, filterKey, size, reloadKey, showAll]) // eslint-disable-line react-hooks/exhaustive-deps

  const heading = title ?? (notebook || 'My experiments')
  const groups = notebook || items.length > 0 ? [{ key: heading, title: heading, items }] : []

  const subtitle = notebookInfo?.name && notebookInfo.name !== notebook ? notebookInfo.name : null
  const chosen = items.filter((exp) => selected.has(exp.id))
  // printouts and PDFs go oldest first, like a paper lab book
  const oldestFirst = (list: ExperimentSummary[]) => [...list].sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true })).map((exp) => exp.id)
  function serverPdf(kind: 'experiments' | 'notebooks', ids: string[]) {
    setPdfBusy(true)
    setError(null)
    downloadPdf(kind, ids)
      .catch((err) => setError(`PDF not made: ${messageOf(err)}`))
      .finally(() => setPdfBusy(false))
  }
  const allChosen = items.length > 0 && chosen.length === items.length
  const isMine = (exp: ExperimentSummary) => !!user?.id && exp.owner === String(user.id)
  const compareIds = oldestFirst(chosen)
  const exportList = chosen.length ? chosen : items // Export: the selection, else everything shown

  function select(id: string, on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  }

  // Duplicate: the copy (a new draft in the user's lab book) opens, as from the experiment's page
  async function handleDuplicate(exp: ExperimentSummary, asScreening = false) {
    if (duplicating) return
    setDuplicating(true)
    setError(null)
    try {
      const copy = await (asScreening ? duplicateAsScreening : duplicateExperiment)(exp.id)
      notifyOk(asScreening ? `Created the screening ${copy.code} from ${exp.code}` : `Created ${copy.code}, a copy of ${exp.code}`)
      navigate(`/eln/${copy.id}`)
    } catch (err) {
      setError(`${exp.code} not duplicated: ${messageOf(err)}`)
      setDuplicating(false)
    }
  }

  function handleTrashed(exp: ExperimentSummary) {
    setTrashing(null)
    setSelected(new Set())
    setPage(1)
    setReloadKey((k) => k + 1) // the later drafts have new codes
    draftDeleted(exp) // and so do the side panel and the open tabs; the tab of the draft closes
    notifyOk(`${exp.code} deleted`)
  }

  // The selection deleted, only if all of it is drafts; otherwise the window says which are not and offers to delete
  // the drafts among them
  function trashSelected() {
    setDeleteOpen(false)
    setBulkTrash({ drafts: chosen.filter(isDraft), others: chosen.filter((exp) => !isDraft(exp)) })
  }
  // Delete all the drafts: of this lab book (or all of yours), not only those loaded on the page
  async function trashAllDrafts() {
    setDeleteOpen(false)
    setError(null)
    try {
      const drafts: ExperimentSummary[] = []
      for (let p = 1; ; p += 1) {
        const result = await searchExperiments({ ...filters, status: 'draft', page: p, pageSize: 200 })
        drafts.push(...result.items.filter(isDraft))
        if (result.items.length < 200 || drafts.length >= result.total) break
      }
      setBulkTrash({ drafts, others: [] })
    } catch (err) {
      setError(`Drafts not read: ${messageOf(err)}`)
    }
  }
  function handleBulkTrashed(deleted: ExperimentSummary[], failedSome: boolean) {
    if (!failedSome) setBulkTrash(null)
    setSelected(new Set())
    setPage(1)
    setReloadKey((k) => k + 1)
    for (const exp of deleted) draftDeleted(exp)
    notifyOk(`${deleted.length} draft${deleted.length === 1 ? '' : 's'} deleted`)
  }

  function handleAssigned(updated: Experiment[], failed: string[]) {
    if (!assigning) return
    const label = ASSIGN_FIELDS[assigning]
    const fields = assigning === 'project' ? (['project', 'project_name', 'exploratory'] as const) : (['experiment_type'] as const)
    setItems((prev) => prev.map((exp) => {
      const saved = updated.find((u) => u.id === exp.id)
      return saved ? { ...exp, ...Object.fromEntries(fields.map((f) => [f, saved[f]])) } : exp
    }))
    setAssigning(null)
    notifyOk(failed.length
      ? `${label} set on ${updated.length} of ${updated.length + failed.length}; not changed: ${failed.join(', ')}`
      : `${label} set on ${updated.length} experiment${updated.length === 1 ? '' : 's'}`)
  }

  return (
    <div className="eln-board">
      {(actions || items.length > 0) && (
        <div className="eln-board-actions" role="toolbar" aria-label="Experiment actions">
          {actions}
          {items.length > 0 && (can('export') ? (
            <button type="button" className="btn-secondary" aria-haspopup="dialog" onClick={() => setExporting(true)}
              title={chosen.length ? 'Choose what to download for the selected experiments'
                : 'Choose what to download for the experiments shown (select some to export only those)'}>
              Export
            </button>
          ) : (
            <button type="button" className="btn-secondary" disabled title="Your role is not allowed to export">Export</button>
          ))}
          {/* Import a lab book exported from CheMTlab: administrator only (abspace: from the previous ELN) */}
          {role === 'admin' && (
            <Link className="btn-secondary" to={`/eln?${VIEW_PARAM}=${NOTEBOOKS_VIEW}&import=1`} title="Import a lab book exported from CheMTlab">Import</Link>
          )}
          {items.length > 0 && (
            <div className="eln-board-select">
              <button type="button" className="btn-secondary" disabled={allChosen}
                onClick={() => setSelected(new Set(items.map((exp) => exp.id)))}>
                Select All
              </button>
              <button type="button" className="btn-secondary" disabled={!chosen.length}
                onClick={() => setSelected(new Set())}>
                Deselect All
              </button>
              <div className="rich-menu-anchor" ref={selectRef}>
                <button type="button" className="btn-secondary" aria-haspopup="true" aria-expanded={selectOpen}
                  onClick={() => setSelectOpen(!selectOpen)}
                  title={showAll || items.length >= total ? 'Tick the experiments that are…' : `Acts on the ${items.length} shown: switch on Show all to reach all ${total}`}>
                  Select ▾
                </button>
                {selectOpen && (
                  <div className="rich-menu" role="menu" aria-label="Tick the experiments shown that are">
                    {SELECTIONS.map((sel) => {
                      const ids = selectionIds(items, sel.id, isMine)
                      return (
                        <button key={sel.id} type="button" role="menuitem" className="rich-menu-item eln-select-item" disabled={!ids.length}
                          onClick={() => { setSelectOpen(false); setSelected(new Set(ids)) }}>
                          {sel.dot ? <span className={`badge badge-status-${sel.dot} eln-select-dot`} aria-hidden="true" /> : null}
                          <span>{sel.label}</span>
                          <span className="muted eln-select-count">{ids.length}</span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
              <label className="checkbox-row eln-show-all" title="Load every experiment here at once, so Select reaches all of them">
                <input type="checkbox" checked={showAll} onChange={(e) => toggleShowAll(e.target.checked)} />
                Show all
              </label>
              {chosen.length > 0 && <span className="muted">{chosen.length} selected</span>}
              <button type="button" className="btn-secondary" disabled={chosen.length < 2 || chosen.length > 6}
                title={chosen.length < 2 || chosen.length > 6 ? 'Select 2 to 6 experiments to compare them side by side' : 'Compare the selected side by side'}
                onClick={() => navigate(`/eln/compare?ids=${compareIds.join(',')}`)}>
                Compare
              </button>
              {can('edit_eln') && (
                <div className="rich-menu-anchor" ref={assignRef}>
                  <button type="button" className="btn-secondary" disabled={!chosen.length} aria-haspopup="true"
                    aria-expanded={assignOpen} onClick={() => setAssignOpen(!assignOpen)}>
                    Assign ▾
                  </button>
                  {assignOpen && (
                    <div className="rich-menu" role="menu">
                      {(Object.entries(ASSIGN_FIELDS) as [AssignField, string][]).map(([field, label]) => (
                        <button key={field} type="button" role="menuitem" className="rich-menu-item"
                          onClick={() => { setAssignOpen(false); setAssigning(field) }}>
                          {label}…
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div className="rich-menu-anchor" ref={printRef}>
                <button type="button" className="btn-secondary" disabled={!chosen.length && !notebookInfo}
                  aria-haspopup="true" aria-expanded={printOpen} onClick={() => setPrintOpen(!printOpen)}
                  title="Print the selected experiments, or save them as PDF">
                  Print / PDF ▾
                </button>
                {printOpen && (
                  <div className="rich-menu menu-end" role="menu">
                    <button type="button" role="menuitem" className="rich-menu-item" disabled={!chosen.length}
                      title={chosen.length > PRINT_MAX ? `The first ${PRINT_MAX} are printed` : 'Print, or save as PDF from the print dialog'}
                      onClick={() => { setPrintOpen(false); navigate(printUrl(chosen.map((exp) => exp.id))) }}>
                      Print / PDF
                    </button>
                    <button type="button" role="menuitem" className="rich-menu-item" disabled={!chosen.length}
                      onClick={() => { setPrintOpen(false); navigate(printUrl(chosen.map((exp) => exp.id), 'short')) }}>
                      Print, short (2 pages at most each)
                    </button>
                    <button type="button" role="menuitem" className="rich-menu-item" disabled={!chosen.length}
                      onClick={() => { setPrintOpen(false); navigate(printUrl(chosen.map((exp) => exp.id), 'full')) }}>
                      Print, full record
                    </button>
                    <button type="button" role="menuitem" className="rich-menu-item" disabled={!chosen.length || pdfBusy}
                      onClick={() => { setPrintOpen(false); serverPdf('experiments', oldestFirst(chosen)) }}>
                      Download PDF of the selected (full record)
                    </button>
                    {notebookInfo && (
                      <button type="button" role="menuitem" className="rich-menu-item" disabled={pdfBusy}
                        onClick={() => { setPrintOpen(false); serverPdf('notebooks', [String(notebookInfo.id)]) }}>
                        Download the whole lab book {notebook} as PDF
                      </button>
                    )}
                  </div>
                )}
              </div>
              {can('edit_eln') && (
                <div className="rich-menu-anchor" ref={deleteRef}>
                  <button type="button" className="btn-danger" aria-haspopup="true" aria-expanded={deleteOpen}
                    onClick={() => setDeleteOpen(!deleteOpen)}>
                    Delete ▾
                  </button>
                  {deleteOpen && (
                    <div className="rich-menu menu-end" role="menu">
                      <button type="button" role="menuitem" className="rich-menu-item" disabled={!chosen.length}
                        onClick={trashSelected}>
                        Delete the selected drafts
                      </button>
                      <button type="button" role="menuitem" className="rich-menu-item" onClick={trashAllDrafts}>
                        Delete all the drafts
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {exporting && <ExportDialog experiments={exportList} selection={chosen.length > 0} onClose={() => setExporting(false)} />}
      {trashing && <TrashDialog exp={trashing} onClose={() => setTrashing(null)} onDone={handleTrashed} />}
      {bulkTrash && (
        <BulkTrashDialog drafts={bulkTrash.drafts} others={bulkTrash.others} onClose={() => setBulkTrash(null)}
          onDone={handleBulkTrashed} />
      )}
      {viewing && <VariantsDialog exp={viewing} onClose={() => setViewing(null)} />}
      {assigning && (
        <AssignDialog field={assigning} experiments={chosen} onDone={handleAssigned} onClose={() => setAssigning(null)} />
      )}
      {groups.map((group) => (
        <section key={group.key} className="eln-board-group"
          aria-label={scope.kind === 'labbook' && notebook && !scope.who && !scope.exploratory ? `Lab book ${notebook}` : group.title}>
          <h2 className="eln-board-title">
            {group.title}
            {notebook && subtitle && <span className="eln-board-subtitle">{subtitle}</span>}
            {notebook && notebookInfo?.archived && <span className="badge badge-archived">Archived</span>}
            {notebook && notebookInfo && (
              <button type="button" className="link-button eln-about-toggle no-print" aria-expanded={aboutOpen}
                onClick={() => setAboutOpen(!aboutOpen)}>
                {aboutOpen ? 'Hide details' : 'About this lab book'}
              </button>
            )}
          </h2>
          {notebook && notebookInfo && aboutOpen && <LabBookDetails book={notebookInfo} />}
          {group.items.map((exp) => (
            <ExperimentCard key={exp.id} exp={exp} selected={selected.has(exp.id)} onSelect={select} busy={duplicating}
              onDuplicate={handleDuplicate} onTrash={setTrashing} onVariants={setViewing} />
          ))}
        </section>
      ))}
      {!loading && !error && items.length === 0 && (
        <p>
          {scope.kind === 'project' ? 'No experiments in this project.'
            : scope.who === 'mine' && !notebook ? 'You have no experiments yet.'
              : scope.who || scope.exploratory ? 'No experiments match these filters.'
                : notebook ? 'No experiments in this lab book.' : 'No experiments.'}
        </p>
      )}
      {loading && <p className="status">Loading…</p>}
      {!loading && !showAll && items.length < total && (
        <button type="button" className="btn-secondary" onClick={() => setPage(page + 1)}>
          Show more ({total - items.length} left)
        </button>
      )}
    </div>
  )
}
