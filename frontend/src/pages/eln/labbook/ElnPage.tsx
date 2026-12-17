// The /eln index (port of abspace ElnPage.jsx): dashboard, a lab book's cards, Search, Lab Books, the trash; on
// phones and tablets the touch list.
import { IconPaperclip } from '@tabler/icons-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom'

import { post } from '../../../api/client'
import type { Notebook } from '../../../api/modules'
import type { AppContext } from '../../../components/context'
import { SmilesImage } from '../../../components/SmilesImage'
import StructureEditorModal from '../../../components/StructureEditorModal'
import { useLayout } from '../../../eln/device'
import { formatDate, todayLocalIso } from '../../../eln/format'
import { EXPERIMENT_STATUSES, STATUS_LABELS, statusLabel } from '../../../eln/labels'
import { LIST_VIEW, NOTEBOOK_VIEW, NOTEBOOKS_VIEW, TRASH_VIEW, VIEW_PARAM } from '../../../eln/views'
import { createExperiment, createScreening, type ExperimentPage, listNotebooks, messageOf, searchExperiments } from './api'
import { useElnAuth } from './context'
import ElnDashboard from './ElnDashboard'
import ExperimentTrash from './ExperimentTrash'
import LabBooks from './LabBooks'
import TouchExperimentList from './TouchExperimentList'

const PAGE_SIZE = 50
// Page number of the address: invalid values (e.g. ?page=abc) are 1
function parsePage(value: string | null): number {
  const page = Number.parseInt(value ?? '', 10)
  return Number.isInteger(page) && page > 0 ? page : 1
}

// Any of these in the address means the list (links and bookmarks made before the dashboard existed)
const LIST_PARAMS = ['q', 'notebook', 'status', 'signed', 'structure', 'page', 'project']

export default function ElnPage() {
  const [params, setParams] = useSearchParams()
  const { can } = useElnAuth()
  const { touch, split } = useLayout()
  const view = params.get(VIEW_PARAM)
  // Phone and tablet: the list (on a tablet it is already on the left); the other views as on the computer
  if (touch && !view && !params.get('new')) {
    return split ? <p className="muted touch-placeholder">Choose an experiment to read it.</p> : <TouchExperimentList />
  }
  // The lab book view without a lab book (the research group was just changed in the side panel): empty until a
  // lab book is chosen in the panel. Phone and tablet have no panel: the dashboard, as before
  if (!touch && view === NOTEBOOK_VIEW && !params.get('notebook')) {
    return (
      <section>
        <h1 className="visually-hidden">Lab Book (ELN)</h1>
        <p className="muted eln-choose-notebook">Choose a lab book in the left column.</p>
      </section>
    )
  }
  if (view === TRASH_VIEW && can('delete_experiments')) {
    return <ExperimentTrash onBack={() => setParams(new URLSearchParams({ [VIEW_PARAM]: LIST_VIEW }))} />
  }
  if (view === NOTEBOOKS_VIEW) {
    return (
      <section>
        <h1 className="visually-hidden">Lab Book (ELN)</h1>
        <LabBooks />
      </section>
    )
  }
  return <ExperimentList />
}

function ExperimentList() {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const { can } = useElnAuth()
  const editorKind = useOutletContext<AppContext | undefined>()?.config?.structure_editor ?? 'ketcher'
  const notebook = params.get('notebook') ?? ''
  const notebookView = params.get(VIEW_PARAM) === NOTEBOOK_VIEW && notebook !== ''
  const listView = !notebookView && (params.get(VIEW_PARAM) === LIST_VIEW || LIST_PARAMS.some((key) => params.get(key)))

  // Filters and page live in the address; unknown values (e.g. the old status=planned) are ignored
  const q = params.get('q') ?? ''
  const statusParam = params.get('status') ?? ''
  const status = (EXPERIMENT_STATUSES as readonly string[]).includes(statusParam) ? statusParam : ''
  const signedParam = params.get('signed') ?? ''
  const signed = signedParam === 'true' || signedParam === 'false' ? signedParam : ''
  const page = parsePage(params.get('page'))
  const project = params.get('project') ?? ''
  // Structure search (substructure): the SMILES of the drawing
  const structure = params.get('structure') ?? ''

  const [text, setText] = useState(q)
  const [drawing, setDrawing] = useState(false)
  const [data, setData] = useState<ExperimentPage | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notebooks, setNotebooks] = useState<Notebook[]>([])
  const [notebooksError, setNotebooksError] = useState<string | null>(null)

  // New Experiment: created at once in the user's own lab book (draft, next code), then opened.
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const createdFor = useRef<string | null>(null) // the request already handled (StrictMode runs effects twice)

  // Functional update: always from the current parameters of the address
  const update = useCallback(
    (changes: Record<string, string | null>) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          for (const [key, value] of Object.entries(changes)) {
            if (value) next.set(key, value)
            else next.delete(key)
          }
          return next
        },
        { replace: true },
      )
    },
    [setParams],
  )

  useEffect(() => setText(q), [q])

  // Search 300 ms after the last letter; a filter chosen while typing is not lost
  useEffect(() => {
    if (text === q) return undefined
    const timer = setTimeout(() => update({ q: text, page: null }), 300)
    return () => clearTimeout(timer)
  }, [text, q, update])

  useEffect(() => {
    const controller = new AbortController()
    listNotebooks({ signal: controller.signal })
      .then((list) => {
        setNotebooks(list)
        setNotebooksError(null)
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        setNotebooksError(`Lab book list unavailable: ${messageOf(err)}`)
      })
    return () => controller.abort()
  }, [])

  // The experiments of Search (the dashboard loads its own)
  useEffect(() => {
    if (!listView) return undefined
    const controller = new AbortController()
    setError(null)
    setLoading(true)
    searchExperiments({ q, notebook, project, status, signed, structure, page, pageSize: PAGE_SIZE }, { signal: controller.signal })
      .then((result) => {
        setData(result)
        setLoading(false)
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        setData(null)
        setLoading(false)
        setError(err?.status ? `Could not load experiments: ${messageOf(err)}` : 'Could not load experiments. Is the backend running?')
      })
    return () => controller.abort()
  }, [listView, q, notebook, project, status, signed, structure, page])

  async function createNow() {
    if (creating) return
    setCreating(true)
    setCreateError(null)
    try {
      const created = await createExperiment({ started_on: todayLocalIso() })
      navigate(`/eln/${created.id}`)
    } catch (err) {
      setCreateError(`Experiment not created: ${messageOf(err)}`)
    } finally {
      setCreating(false)
    }
  }

  // New screening: created at once (a draft with the variant A), then opened
  async function createScreeningNow() {
    if (creating) return
    setCreating(true)
    setCreateError(null)
    try {
      const created = await createScreening()
      navigate(`/eln/${created.id}`)
    } catch (err) {
      setCreateError(`Screening not created: ${messageOf(err)}`)
    } finally {
      setCreating(false)
    }
  }

  // "New ▾" of the side panel (state.create), or an old link /eln?new=1 (the + menu, the command palette): created
  // at once, once per visit of the address
  const createRequest = (location.state as { create?: string } | null)?.create ?? (params.get('new') === '1' ? 'experiment' : null)
  useEffect(() => {
    if (!createRequest || createdFor.current === location.key) return
    createdFor.current = location.key
    const rest = new URLSearchParams(location.search)
    rest.delete('new')
    navigate(`${location.pathname}${rest.toString() ? `?${rest}` : ''}`, { replace: true, state: null })
    if (!can('edit_eln')) return
    if (createRequest === 'screening') createScreeningNow()
    else createNow()
  }, [createRequest]) // eslint-disable-line react-hooks/exhaustive-deps

  async function applyDrawing(molfile: string) {
    setDrawing(false)
    try {
      const info = await post<{ smiles: string }>('/api/chem/analyse/', { structure: molfile })
      if (info.smiles) update({ structure: info.smiles, page: null })
    } catch (err) {
      setError(`Structure not read: ${messageOf(err)}`)
    }
  }

  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1
  const createButtons = can('edit_eln') ? (
    <>
      <button type="button" className="btn-secondary" onClick={createNow} disabled={creating}
        title="A new draft in your lab book, with the next code">
        {creating ? 'Creating…' : 'New Experiment'}
      </button>
      <button type="button" className="btn-secondary" onClick={createScreeningNow} disabled={creating}
        title="A new screening in your lab book: one reaction and its variants A, B, C…">
        New screening
      </button>
    </>
  ) : null
  const notebookInList = !notebook || notebooks.some((nb) => nb.code === notebook)

  return (
    <section>
      <h1 className="visually-hidden">Lab Book (ELN)</h1>
      {createError && <p className="error" role="alert">{createError}</p>}

      {!listView && (
        <>
          {notebooksError && <p className="error">{notebooksError}</p>}
          <ElnDashboard key={notebookView ? notebook : ''} notebook={notebookView ? notebook : ''}
            notebookInfo={notebookView ? notebooks.find((nb) => nb.code === notebook) ?? null : null}
            actions={createButtons} />
        </>
      )}

      {listView && (
        <>
          <div className="eln-search-panel">
            <div className="toolbar">
              <input type="search" className="search" placeholder="Code, title, reactant, product, procedure…"
                value={text} onChange={(e) => setText(e.target.value)} aria-label="Search experiments" />
              <select className="select-filter" value={notebook} aria-label="Lab book filter"
                onChange={(e) => update({ notebook: e.target.value, page: null })}>
                <option value="">All lab books</option>
                {notebooks.map((nb) => (
                  <option key={nb.code} value={nb.code}>{nb.code} ({nb.experiment_count})</option>
                ))}
                {!notebookInList && <option value={notebook}>{notebook}</option>}
              </select>
              <select className="select-filter" value={status} aria-label="Status filter"
                onChange={(e) => update({ status: e.target.value, page: null })}>
                <option value="">All statuses</option>
                {EXPERIMENT_STATUSES.map((value) => <option key={value} value={value}>{STATUS_LABELS[value]}</option>)}
              </select>
              <select className="select-filter" value={signed} aria-label="Signature filter"
                onChange={(e) => update({ signed: e.target.value, page: null })}>
                <option value="">Signed and unsigned</option>
                <option value="true">Signed only</option>
                <option value="false">Unsigned only</option>
              </select>
              <button type="button" className="btn-secondary" onClick={() => setDrawing(true)}>
                {structure ? 'Edit structure' : 'Structure search'}
              </button>
            </div>
            {project && (
              <p className="muted">
                Project: <strong>{project}</strong>{' '}
                <button type="button" className="link-button" onClick={() => update({ project: null, page: null })}>Remove</button>
              </p>
            )}
            {structure && (
              <div className="structure-filter">
                <div className="structure structure-small" role="img" aria-label="Searched structure">
                  <SmilesImage smiles={structure} width={200} height={150} />
                </div>
                <div className="structure-filter-options">
                  <p><strong>Searched structure</strong>: experiments that contain it (substructure)</p>
                  <p className="muted">
                    In the reaction scheme molecules, in the stoichiometry SMILES and in the inventory compounds
                    linked to the rows. An "A" atom in the drawing matches any atom.
                  </p>
                  <p className="mono muted structure-filter-smiles">{structure}</p>
                  <button type="button" className="link-button" onClick={() => update({ structure: null, page: null })}>
                    Remove the structure from the search
                  </button>
                </div>
              </div>
            )}
          </div>

          {notebooksError && <p className="error">{notebooksError}</p>}
          {error && <p className="error" role="alert">{error}</p>}
          {loading && <p className="status">Loading…</p>}

          {data && !loading && (
            <p className="status">
              {data.total} {data.total === 1 ? 'experiment' : 'experiments'} found
              {structure && ' containing this structure'}
            </p>
          )}

          {data && (
            <>
              {data.items.length === 0 ? (
                !loading && <p>No experiments found with these criteria.</p>
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th style={{ width: '120px' }}>Code</th>
                        <th style={{ width: '90px' }}>Lab book</th>
                        <th>Title and Experiment</th>
                        <th style={{ width: '160px' }}>Project</th>
                        <th style={{ width: '100px' }}>Date</th>
                        <th style={{ width: '130px' }} className="num">Stoichiometry</th>
                        <th style={{ width: '130px' }}>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.items.map((exp) => (
                        <tr key={exp.id}>
                          <td><Link to={`/eln/${exp.id}`} className="eln-code-link">{exp.code}</Link></td>
                          <td><span className="badge badge-notebook">{exp.notebook_code}</span></td>
                          <td>
                            <Link to={`/eln/${exp.id}`} className="eln-title-link">{exp.title}</Link>
                            {exp.attachments_count > 0 && (
                              <span className="badge badge-info" title={`${exp.attachments_count} attachments`}>
                                <IconPaperclip size={12} /> {exp.attachments_count}
                                <span className="visually-hidden"> attachments</span>
                              </span>
                            )}
                          </td>
                          <td className="muted">{exp.project_name || '—'}</td>
                          <td className="muted">{formatDate(exp.started_on) ?? '—'}</td>
                          <td className="num">
                            <span title="Reactants">{exp.reactants_count} react.</span>
                            {' / '}
                            <span title="Products">{exp.products_count} prod.</span>
                          </td>
                          <td>
                            <span className={`badge badge-status-${exp.status}`}>{statusLabel(exp.status)}</span>
                            {exp.signed && (
                              <span className="badge badge-signed" title={exp.signed_by_name ? `Signed by ${exp.signed_by_name}` : 'Signed'}>
                                ✓ Signed
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {(pages > 1 || page > 1) && (
                <div className="pager">
                  <button type="button" className="link-button" disabled={page <= 1}
                    onClick={() => update({ page: page - 1 > 1 ? String(page - 1) : null })}>
                    ← Previous
                  </button>
                  <span>Page {page} of {pages}</span>
                  <button type="button" className="link-button" disabled={page >= pages}
                    onClick={() => update({ page: String(page + 1) })}>
                    Next →
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}

      {drawing && (
        <StructureEditorModal opened onClose={() => setDrawing(false)} onSubmit={applyDrawing} editorKind={editorKind}
          title="Structure search in experiments" submitLabel="Search" />
      )}
    </section>
  )
}
