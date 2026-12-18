// The /eln index (port of abspace ElnPage.jsx): the Experiment section (the cards of one lab book, by default the
// user's own, or of one project across the lab books; the side panel's quick filters narrow them), Search, the Lab
// books overview, the trash; on phones and tablets the touch list.
import { IconPaperclip } from '@tabler/icons-react'
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useLocation, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom'

import { post } from '../../../api/client'
import type { Notebook, Project } from '../../../api/modules'
import { type AppContext, contributorGroups } from '../../../components/context'
import { SmilesImage } from '../../../components/SmilesImage'
import StructureEditorModal from '../../../components/StructureEditorModal'
import { useLayout } from '../../../eln/device'
import { formatDate, todayLocalIso } from '../../../eln/format'
import { EXPERIMENT_STATUSES, STATUS_LABELS, statusLabel } from '../../../eln/labels'
import {
  NO_PROJECT, ownNotebookCode, scopeFromParams, scopeTitle, scopeUrl,
} from '../../../eln/experimentScope'
import { LIST_VIEW, NOTEBOOKS_VIEW, TRASH_VIEW, VIEW_PARAM } from '../../../eln/views'
import { createExperiment, createScreening, type ExperimentPage, messageOf, searchExperiments } from './api'
import { useCreateSlot, useElnAuth } from './context'
import ElnDashboard from './ElnDashboard'
import ExperimentTrash from './ExperimentTrash'
import LabBooks from './LabBooks'
import Modal from './Modal'
import { useNotebookList, useProjectList } from './lists'
import TouchExperimentList from './TouchExperimentList'

const PAGE_SIZE = 50
// Page number of the address: invalid values (e.g. ?page=abc) are 1
function parsePage(value: string | null): number {
  const page = Number.parseInt(value ?? '', 10)
  return Number.isInteger(page) && page > 0 ? page : 1
}

// Any of these in the address means the list (links and bookmarks made before the dashboard existed)
const LIST_PARAMS = ['q', 'notebook', 'status', 'signed', 'structure', 'substructure', 'sub_role', 'waiting', 'page', 'project']

const SUB_ROLES: Record<string, string> = { '': 'anywhere in the reaction', product: 'in a product', starting: 'in a starting material or reagent' }
const WAITING: Record<string, string> = {
  sign: 'Your finished experiments waiting for your signature',
  witness: "Colleagues' signed experiments waiting for your countersignature",
}

export default function ElnPage() {
  const [params, setParams] = useSearchParams()
  const { can } = useElnAuth()
  const { touch, split } = useLayout()
  // the Experiment section: the default page, a lab book's or a project's experiments
  const view = params.get(VIEW_PARAM)
  // Phone and tablet: the list (on a tablet it is already on the left); the other views as on the computer
  if (touch && !view && !params.get('new')) {
    return split ? <p className="muted touch-placeholder">Choose an experiment to read it.</p> : <TouchExperimentList />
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
  const createSlot = useCreateSlot()
  const editorKind = useOutletContext<AppContext | undefined>()?.config?.structure_editor ?? 'ketcher'
  const { user, role } = useElnAuth()
  const notebook = params.get('notebook') ?? ''
  const view = params.get(VIEW_PARAM)
  // Search: ?view=list, or an old link with its filters (/eln?q=…, /eln?notebook=…)
  const listView = view === LIST_VIEW || (!view && LIST_PARAMS.some((key) => params.get(key)))

  // Filters and page live in the address; unknown values (e.g. the old status=planned) are ignored
  const q = params.get('q') ?? ''
  const statusParam = params.get('status') ?? ''
  const status = (EXPERIMENT_STATUSES as readonly string[]).includes(statusParam) ? statusParam : ''
  const signedParam = params.get('signed') ?? ''
  const signed = signedParam === 'true' || signedParam === 'false' ? signedParam : ''
  const page = parsePage(params.get('page'))
  const project = params.get('project') ?? ''
  // Structure search (substructure): the SMILES of the drawing; ?substructure= is the older name (command palette)
  const structure = params.get('structure') ?? params.get('substructure') ?? ''
  const subRoleParam = params.get('sub_role') ?? ''
  const subRole = subRoleParam in SUB_ROLES ? subRoleParam : ''
  // Home "To sign" / "To witness": only what waits for this user
  const waitingParam = params.get('waiting') ?? ''
  const waiting = waitingParam in WAITING ? waitingParam : ''

  const [text, setText] = useState(q)
  const [drawing, setDrawing] = useState(false)
  const [data, setData] = useState<ExperimentPage | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const notebookList = useNotebookList()
  const notebooks: Notebook[] = notebookList.data ?? []
  const notebooksError = notebookList.isError ? `Lab book list unavailable: ${messageOf(notebookList.error)}` : null
  const projectList = useProjectList(!listView)
  const projects: Project[] = projectList.data ?? []
  // The user's own lab book (undefined while the list loads; null: they have none, or the list failed)
  const ownCode = notebookList.data ? ownNotebookCode(notebookList.data, user?.id) : notebookList.isError ? null : undefined
  const scope = scopeFromParams(params, role, ownCode)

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

  // ?substructure= (older links) becomes ?structure=, so the usual controls change and remove it
  const legacyStructure = params.get('substructure')
  useEffect(() => {
    if (legacyStructure && !params.get('structure')) update({ structure: legacyStructure, substructure: null })
  }, [legacyStructure]) // eslint-disable-line react-hooks/exhaustive-deps

  // Search 300 ms after the last letter; a filter chosen while typing is not lost
  useEffect(() => {
    if (text === q) return undefined
    const timer = setTimeout(() => update({ q: text, page: null }), 300)
    return () => clearTimeout(timer)
  }, [text, q, update])

  // The experiments of Search (the dashboard loads its own)
  useEffect(() => {
    if (!listView) return undefined
    const controller = new AbortController()
    setError(null)
    setLoading(true)
    searchExperiments({ q, notebook, project, status, signed, structure, subRole, waiting, page, pageSize: PAGE_SIZE }, { signal: controller.signal })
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
  }, [listView, q, notebook, project, status, signed, structure, subRole, waiting, page])

  // New Experiment from the centre: in the lab book shown if the user writes in it (else their own), in the project
  // shown, exploratory when only the exploratory ones are shown
  const shownBook = scope.kind === 'labbook' && scope.notebook ? notebooks.find((nb) => nb.code === scope.notebook) : null
  const newExperimentFields = (): Record<string, unknown> => ({
    ...(shownBook && !scope.own && shownBook.can_write && !shownBook.archived ? { notebook_code: shownBook.code } : {}),
    ...(scope.kind === 'project' && scope.project && scope.project !== NO_PROJECT ? { project: scope.project } : {}),
    ...(scope.exploratory && scope.kind !== 'project' ? { exploratory: true } : {}),
  })

  // People in several research groups choose the group of a new experiment (remembered for next time)
  const myGroups = contributorGroups(user)
  const [choosingGroup, setChoosingGroup] = useState<{ fromSection: boolean } | null>(null)
  async function createNow(fromSection = false, group: string | null = null) {
    if (creating) return
    // a lab book of someone else's (shown, writable): its group; their own lab book: they choose
    const bookOwner = shownBook ? String(shownBook.owner_user_id ?? shownBook.owner ?? '') : ''
    const inOthersBook = fromSection && 'notebook_code' in newExperimentFields() && bookOwner !== String(user?.id ?? '')
    if (!group && myGroups.length > 1 && !inOthersBook) {
      setChoosingGroup({ fromSection })
      return
    }
    setChoosingGroup(null)
    setCreating(true)
    setCreateError(null)
    try {
      const created = await createExperiment({
        started_on: todayLocalIso(), ...(fromSection ? newExperimentFields() : {}), ...(group ? { group } : {}),
      })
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
      <button type="button" className="btn-primary" onClick={() => void createNow(true)} disabled={creating}
        title="A new draft with the next code, in the lab book (or the project) shown, else in your lab book">
        {creating ? 'Creating…' : 'New Experiment'}
      </button>
      <button type="button" className="btn-primary" onClick={createScreeningNow} disabled={creating}
        title="A new screening in your lab book: one reaction and its variants A, B, C…">
        New screening
      </button>
    </>
  ) : null
  const searchButton = (
    <Link className="btn-secondary" to={`/eln?${VIEW_PARAM}=${LIST_VIEW}`} title="Search every experiment: text, structure, status">
      Search
    </Link>
  )
  const notebookInList = !notebook || notebooks.some((nb) => nb.code === notebook)
  const shownProject = scope.kind === 'project' && scope.project && scope.project !== NO_PROJECT
    ? projects.find((p) => p.id === scope.project) ?? null : null
  const waitingForOwn = scope.own && ownCode === undefined

  return (
    <section>
      <h1 className="visually-hidden">Lab Book (ELN)</h1>
      {createError && <p className="error" role="alert">{createError}</p>}
      {choosingGroup && (
        <GroupChoice groups={myGroups} busy={creating} onCancel={() => setChoosingGroup(null)}
          onChoose={(group) => void createNow(choosingGroup.fromSection, group)} />
      )}

      {!listView && (
        <>
          {createButtons && (createSlot ? createPortal(createButtons, createSlot)
            : <div className="eln-create-inline">{createButtons}</div>)}
          {notebooksError && <p className="error">{notebooksError}</p>}
          {waitingForOwn && <p className="status">Loading…</p>}
          {!waitingForOwn && scope.kind === 'project' && !scope.project && (
            <p className="muted">Choose a project in the side panel: its experiments from every lab book are listed here.</p>
          )}
          {!waitingForOwn && (scope.kind === 'labbook' || scope.project) && (
            <ElnDashboard key={scopeUrl(scope)} scope={scope} title={scopeTitle(scope, shownProject?.name)}
              notebookInfo={shownBook ?? null} actions={searchButton} />
          )}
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
            {waiting && (
              <p className="muted eln-waiting-filter">
                <strong>{WAITING[waiting]}</strong>{' '}
                <button type="button" className="link-button" onClick={() => update({ waiting: null, page: null })}>Show all</button>
              </p>
            )}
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
                  <label className="structure-role">
                    Where{' '}
                    <select className="select-filter" value={subRole} aria-label="Where the structure must be"
                      onChange={(e) => update({ sub_role: e.target.value || null, page: null })}>
                      {Object.entries(SUB_ROLES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </label>
                  <p className="muted">
                    In the reaction scheme molecules, in the stoichiometry SMILES and in the inventory compounds
                    linked to the rows. An "A" atom in the drawing matches any atom.
                  </p>
                  <p className="mono muted structure-filter-smiles">{structure}</p>
                  <button type="button" className="link-button" onClick={() => update({ structure: null, sub_role: null, page: null })}>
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
              {structure && ` containing this structure${subRole ? ` ${SUB_ROLES[subRole]}` : ''}`}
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
                                Signed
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

const LAST_GROUP_KEY = 'ct-eln-new-group'

/** Which research group a new experiment belongs to (only asked of people in more than one) */
function GroupChoice({ groups, busy, onChoose, onCancel }: {
  groups: { group_id: string; group_name: string }[]
  busy: boolean
  onChoose: (group: string) => void
  onCancel: () => void
}) {
  const [group, setGroup] = useState(() => {
    let last: string | null = null
    try {
      last = localStorage.getItem(LAST_GROUP_KEY)
    } catch {
      // private mode
    }
    return groups.some((g) => g.group_id === last) ? last! : groups[0].group_id
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    try {
      localStorage.setItem(LAST_GROUP_KEY, group)
    } catch {
      // private mode
    }
    onChoose(group)
  }
  return (
    <Modal title="New experiment" onClose={onCancel} busy={busy} maxWidth="420px">
      <form onSubmit={submit}>
        <fieldset className="subform eln-group-choice">
          <legend>Which group is it for?</legend>
          {groups.map((g, i) => (
            <label key={g.group_id} className="checkbox-row">
              <input type="radio" name="group" value={g.group_id} checked={group === g.group_id}
                data-autofocus={i === 0 ? true : undefined} onChange={() => setGroup(g.group_id)} />
              {g.group_name}
            </label>
          ))}
        </fieldset>
        <div className="button-row">
          <button type="button" className="btn-secondary" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Creating…' : 'Create'}</button>
        </div>
      </form>
    </Modal>
  )
}
