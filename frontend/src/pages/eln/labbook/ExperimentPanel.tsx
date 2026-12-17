// The light-grey side panel of the Experiment section, on the left: quick filters by role (Mine, My PhDs, My
// students, My group…, Exploratory), then Lab books | Projects: one click shows every lab book or every project
// the user sees, to switch the centre between them. The create, print and delete buttons are in the centre, not here.
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react'
import { useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import {
  type ExperimentScope, NO_PROJECT, ownNotebookCode, quickFilters, scopeFromParams, scopeUrl, type Who,
} from '../../../eln/experimentScope'
import { useElnAuth } from './context'
import { useNotebookList, useProjectList } from './lists'

const COLLAPSED_KEY = 'eln.panelCollapsed'

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

function storeCollapsed(on: boolean) {
  try {
    localStorage.setItem(COLLAPSED_KEY, on ? '1' : '0')
  } catch {
    // no storage: the panel opens next time as by default
  }
}

type PanelList = 'labbooks' | 'projects'

const contains = (text: string | null | undefined, needle: string) => (text ?? '').toLowerCase().includes(needle)

export default function ExperimentPanel() {
  const { user, role } = useElnAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const [filter, setFilter] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  // Lab books | Projects: follows what the centre shows until clicked (the click holds while the centre stays on
  // the same kind of list)
  const [listChoice, setListChoice] = useState<{ list: PanelList, at: string } | null>(null)
  const all = useNotebookList()
  const ownCode = all.data ? ownNotebookCode(all.data, user?.id) : undefined
  const onEln = location.pathname.replace(/\/$/, '') === '/eln'
  const params = new URLSearchParams(location.search)
  // the scope shown in the centre (on an experiment's page: none, the lists only lead back to the section)
  const scope: ExperimentScope | null = onEln ? scopeFromParams(params, role, ownCode) : null
  // the default view (my own lab book, or my experiments when I have none) is not a quick filter
  const who = scope && !scope.own ? scope.who : null
  const exploratory = scope?.exploratory ?? false
  const filters = quickFilters(role)
  const books = useNotebookList({ mine: who === 'mine', people: who && who !== 'mine' ? who : null }, !collapsed)
  const projects = useProjectList(!collapsed)
  const shownKind = scope?.kind ?? 'labbook'
  const list: PanelList = listChoice && listChoice.at === shownKind ? listChoice.list : shownKind === 'project' ? 'projects' : 'labbooks'

  function toggleCollapsed() {
    setCollapsed(!collapsed)
    storeCollapsed(!collapsed)
  }

  if (collapsed) {
    return (
      <aside className="eln-panel eln-panel-collapsed" aria-label="Experiment panel">
        <button type="button" className="eln-panel-icon" onClick={toggleCollapsed}
          aria-label="Show the experiment panel" title="Show the experiment panel">
          <IconChevronRight size={18} />
        </button>
      </aside>
    )
  }

  // A quick filter keeps what the centre shows (a lab book or a project); from the default view (my own lab book)
  // it looks across every lab book
  function chooseWho(next: Who | null) {
    const base = scope ?? { kind: 'labbook' as const, notebook: null, project: null, own: false }
    const keepBook = base.kind === 'labbook' && !base.own ? base.notebook : null
    navigate(scopeUrl({ ...base, notebook: keepBook, own: false, who: next, exploratory }))
  }
  function toggleExploratory() {
    const base = scope ?? { kind: 'labbook' as const, notebook: null, project: null, own: false }
    const keepBook = base.kind === 'labbook' && !base.own ? base.notebook : null
    navigate(scopeUrl({ ...base, notebook: keepBook, own: false, who, exploratory: !exploratory }))
  }
  const openBook = (code: string) => navigate(scopeUrl({ kind: 'labbook', notebook: code, who, exploratory }))
  const openProject = (id: string) => navigate(scopeUrl({ kind: 'project', project: id, who, exploratory }))

  const needle = filter.trim().toLowerCase()
  const bookRows = (books.data ?? []).filter((nb) => !needle || [nb.code, nb.name, nb.owner_name].some((t) => contains(t, needle)))
  const activeBooks = bookRows.filter((nb) => !nb.archived)
  const archivedBooks = bookRows.filter((nb) => nb.archived)
  const shownBook = scope?.kind === 'labbook' ? scope.notebook : null
  const shownProject = scope?.kind === 'project' ? scope.project : null
  const archivedOpen = showArchived || !!needle || archivedBooks.some((nb) => nb.code === shownBook)
  const projectRows = (projects.data ?? [])
    .filter((p) => p.status !== 'archived' || p.id === shownProject)
    .filter((p) => !needle || [p.name, p.code, p.group_name].some((t) => contains(t, needle)))
  const severalGroups = new Set((projects.data ?? []).map((p) => p.group)).size > 1

  const bookButton = (nb: NonNullable<typeof books.data>[number]) => (
    <li key={nb.id}>
      <button type="button" className={nb.code === shownBook ? 'eln-panel-item active' : 'eln-panel-item'}
        aria-current={nb.code === shownBook ? 'true' : undefined} onClick={() => openBook(nb.code)}
        title={[nb.name !== nb.code ? nb.name : null, nb.owner_name].filter(Boolean).join(' · ') || undefined}>
        <span className="eln-panel-code">{nb.code}</span>
        <span className="eln-panel-sub">{nb.code === ownCode ? 'My lab book' : nb.owner_name || nb.name}</span>
        <span className="eln-panel-count">{nb.experiment_count}</span>
      </button>
    </li>
  )

  return (
    <aside className="eln-panel" aria-label="Experiment panel">
      <div className="eln-panel-head">
        <h2 className="eln-panel-title">Quick filters</h2>
        <button type="button" className="eln-panel-icon" onClick={toggleCollapsed}
          aria-label="Hide the experiment panel" title="Hide the experiment panel">
          <IconChevronLeft size={18} />
        </button>
      </div>
      <div className="eln-panel-chips" role="group" aria-label="Quick filters">
        <button type="button" className="eln-chip" aria-pressed={!who} onClick={() => chooseWho(null)}>Everyone</button>
        {filters.map((f) => (
          <button key={f.id} type="button" className="eln-chip" aria-pressed={who === f.id}
            onClick={() => chooseWho(who === f.id ? null : f.id)}>
            {f.label}
          </button>
        ))}
        <button type="button" className="eln-chip eln-chip-exploratory" aria-pressed={exploratory}
          title="Test reactions for an idea, not in a project yet" onClick={toggleExploratory}>
          Exploratory
        </button>
      </div>

      <div className="eln-panel-tabs" role="group" aria-label="Show in the panel">
        <button type="button" aria-pressed={list === 'labbooks'} onClick={() => setListChoice({ list: 'labbooks', at: shownKind })}>
          Lab books
        </button>
        <button type="button" aria-pressed={list === 'projects'} onClick={() => setListChoice({ list: 'projects', at: shownKind })}>
          Projects
        </button>
      </div>

      <input type="search" className="eln-panel-filter" value={filter} onChange={(e) => setFilter(e.target.value)}
        placeholder={list === 'labbooks' ? 'Filter lab books' : 'Filter projects'}
        aria-label={list === 'labbooks' ? 'Filter lab books' : 'Filter projects'} />

      {list === 'labbooks' && (
      <section aria-label="Lab books" className="eln-panel-section">
        {books.isError && <p className="eln-panel-note error">Lab book list unavailable</p>}
        {books.isPending && <p className="eln-panel-note">Loading…</p>}
        {books.data && bookRows.length === 0 && <p className="eln-panel-note">{needle ? 'Nothing matches.' : 'No lab books.'}</p>}
        <ul className="eln-panel-list">
          {books.data && (
            <li>
              <button type="button" className={scope?.kind === 'labbook' && !scope.notebook && !scope.own ? 'eln-panel-item active' : 'eln-panel-item'}
                onClick={() => navigate(scopeUrl({ kind: 'labbook', notebook: null, who, exploratory }))}>
                <span className="eln-panel-code">All lab books</span>
              </button>
            </li>
          )}
          {activeBooks.map(bookButton)}
        </ul>
        {archivedBooks.length > 0 && (
          <>
            <button type="button" className="eln-panel-archived" aria-expanded={archivedOpen}
              onClick={() => setShowArchived(!archivedOpen)}>
              Archived ({archivedBooks.length})
            </button>
            {archivedOpen && <ul className="eln-panel-list" aria-label="Archived lab books">{archivedBooks.map(bookButton)}</ul>}
          </>
        )}
      </section>
      )}

      {list === 'projects' && (
      <section aria-label="Projects" className="eln-panel-section">
        {projects.isError && <p className="eln-panel-note error">Project list unavailable</p>}
        {projects.isPending && <p className="eln-panel-note">Loading…</p>}
        <ul className="eln-panel-list">
          {projectRows.map((p) => (
            <li key={p.id}>
              <button type="button" className={p.id === shownProject ? 'eln-panel-item active' : 'eln-panel-item'}
                aria-current={p.id === shownProject ? 'true' : undefined} onClick={() => openProject(p.id)}
                title={p.description || undefined}>
                <span className="eln-panel-code eln-panel-name">{p.name}</span>
                {severalGroups && <span className="eln-panel-sub">{p.group_name}</span>}
                <span className="eln-panel-count">{p.experiment_count}</span>
              </button>
            </li>
          ))}
          {projects.data && (
            <li>
              <button type="button" className={shownProject === NO_PROJECT ? 'eln-panel-item eln-panel-none active' : 'eln-panel-item eln-panel-none'}
                onClick={() => openProject(NO_PROJECT)}>
                <span className="eln-panel-code">Not assigned to a project</span>
              </button>
            </li>
          )}
        </ul>
        {projects.data && projectRows.length === 0 && needle && <p className="eln-panel-note">No project matches.</p>}
      </section>
      )}
    </aside>
  )
}
