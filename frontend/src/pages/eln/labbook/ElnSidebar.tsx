// Dark side panel of the Lab Book (port of abspace ElnSidebar.jsx): the experiments as a tree (by lab book, or by
// project and type) with a status dot, optionally only the user's own, those of one research group or of the
// people around the user. Choosing a lab book shows its experiments on the right too (its cards).
import { IconBook2, IconChevronDown, IconChevronLeft, IconChevronRight, IconHome, IconSearch, IconTrash } from '@tabler/icons-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'

import type { ExperimentSummary } from '../../../api/modules'
import { statusLabel } from '../../../eln/labels'
import { LIST_VIEW, NOTEBOOK_VIEW, NOTEBOOKS_VIEW, notebookViewUrl, TRASH_VIEW, VIEW_PARAM } from '../../../eln/views'
import {
  createNextStep, duplicateAsScreening, experimentGroups, listGroups, listNotebooks, messageOf, searchExperiments,
  type GroupChoice, type ScopeFilters,
} from './api'
import { type CurrentExperiment, useElnAuth } from './context'

const COLLAPSED_KEY = 'eln.sidebarCollapsed'
const TAB_KEY = 'eln.sidebarTab'
const GROUP_KEY = 'eln.sidebarGroup'
const MINE_KEY = 'eln.sidebarMine'
const PEOPLE_KEY = 'eln.sidebarPeople'
// Experiments listed under a branch; the others are one click away in Search
const NOTEBOOK_LIMIT = 200

type Tab = 'notebook' | 'project'
// The tree groups the experiments by lab book or by project (and, inside a project, by type)
const TABS: { id: Tab; label: string; none?: string }[] = [
  { id: 'notebook', label: 'Lab Book' },
  { id: 'project', label: 'Project', none: 'No project' },
]
const NO_TYPE = 'No type'

// The people around the user, by role (on top of Mine): a researcher's students and professors, a student's
// researchers and professors, a professor's researchers and students
const PEOPLE: Record<string, [string, string][]> = {
  researcher: [['students', 'My students'], ['professors', 'My professors']],
  student: [['researchers', 'My researchers'], ['professors', 'My professors']],
  manager: [['researchers', 'My researchers'], ['students', 'My students']],
}

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function store(key: string, value: string | null) {
  try {
    if (value == null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Browser storage unavailable: the panel simply opens with its defaults next time
  }
}

const contains = (text: string | null | undefined, needle: string) => (text ?? '').toLowerCase().includes(needle)

interface Branch {
  key: string
  label: string
  count: number
  archived?: boolean
  title?: string
  match: (string | null | undefined)[]
}
type Loaded<T> = { items: T[]; total?: number; error?: undefined } | { error: string; items?: undefined; total?: undefined }
type ExpList = Loaded<ExperimentSummary>

// "New ▾": New Experiment, Next step, New screening, Duplicate as screening; the Lab Book page does the first and
// the third. Next step only with an experiment open: it continues that one at once, from its product 1
function NewMenu({ onChoose, current = null }: { onChoose: (kind: string) => void; current?: CurrentExperiment | null }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return undefined
    const closeOutside = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const closeOnEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('mousedown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  function choose(kind: string) {
    setOpen(false)
    onChoose(kind)
  }

  return (
    <div className="eln-new-menu" ref={ref}>
      <button type="button" className="eln-new-button" aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen(!open)}>
        New <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <ul className="eln-new-list" role="menu">
          <li role="none">
            <button type="button" role="menuitem" onClick={() => choose('experiment')}>New Experiment</button>
          </li>
          <li role="none">
            <button type="button" role="menuitem" onClick={() => choose('next')} disabled={!current}
              title={current ? `A new experiment that continues ${current.code}, from its product 1`
                : 'Open an experiment first: the next step continues it'}>
              {current ? `Next step of ${current.code}` : 'Next step'}
            </button>
          </li>
          <li role="none">
            <button type="button" role="menuitem" onClick={() => choose('screening')}>New screening</button>
          </li>
          <li role="none">
            <button type="button" role="menuitem" onClick={() => choose('as-screening')}
              disabled={!current || current.kind === 'screening'}
              title={!current ? 'Open an experiment first: it is copied into a new screening'
                : current.kind === 'screening' ? 'This is already a screening: use Duplicate'
                  : `A new screening with the reactants, products, scheme, procedure and reference of ${current.code}`}>
              Duplicate as screening
            </button>
          </li>
        </ul>
      )}
    </div>
  )
}

// Research groups the user may pick from (administrator: all, professor: the ones they lead); the selector shows
// only with two or more
function useGroups(enabled: boolean, staff: boolean, led: GroupChoice[]) {
  const [groups, setGroups] = useState<GroupChoice[]>([])
  const ledKey = led.map((g) => g.id).join(',')
  useEffect(() => {
    if (!enabled) return undefined
    if (!staff) {
      setGroups(led)
      return undefined
    }
    const controller = new AbortController()
    listGroups({ signal: controller.signal })
      .then(setGroups)
      .catch(() => {}) // only a filter: without it the panel shows everything the user sees
    return () => controller.abort()
  }, [enabled, staff, ledKey]) // eslint-disable-line react-hooks/exhaustive-deps
  return groups
}

// The branch of the open experiment in the current tab ('' = no project)
function currentKey(tab: Tab, current: CurrentExperiment | null): string | null {
  if (!current) return null
  if (tab === 'notebook') return current.notebook_code ?? null
  return current.project_name?.trim() ?? ''
}

// Inside a project: the types, each a branch of its own ("projectKey\u0000typeKey"; '' = no type)
const typeBranch = (project: string, type: string) => `${project}\u0000${type}`

const Chevron = ({ open }: { open: boolean }) => (open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />)

// current: the experiment open on the right (its branch opens and its dot follows the page);
// notebooksVersion changes when a lab book is created, renamed, archived or deleted (the list reloads);
// experimentsVersion when a draft is deleted for good (every list reloads: the later drafts have new codes)
export default function ElnSidebar({ current, notebooksVersion = 0, experimentsVersion = 0 }: {
  current: CurrentExperiment | null
  notebooksVersion?: number
  experimentsVersion?: number
}) {
  const { can, user, role } = useElnAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [nextError, setNextError] = useState<string | null>(null)
  const listed = new URLSearchParams(location.search)
  const onEln = location.pathname.replace(/\/$/, '') === '/eln'
  // The lab book whose experiments the page shows (its cards), if any
  const shownNotebook = onEln && listed.get(VIEW_PARAM) === NOTEBOOK_VIEW ? listed.get('notebook') : null
  // The dashboard: /eln with nothing in the address
  const dashboardShown = onEln && listed.toString() === ''
  const [collapsed, setCollapsed] = useState(() => readStored(COLLAPSED_KEY) === '1')
  const [tab, setTab] = useState<Tab>(() => (TABS.find((t) => t.id === readStored(TAB_KEY))?.id ?? 'notebook'))
  const [groupId, setGroupId] = useState<string | null>(() => readStored(GROUP_KEY) || null)
  const [mine, setMine] = useState(() => readStored(MINE_KEY) === '1')
  const peopleChoices = PEOPLE[role ?? ''] ?? []
  const [peopleStored, setPeople] = useState(() => readStored(PEOPLE_KEY))
  // A stored choice that is not of this role filters nothing
  const people = peopleChoices.some(([value]) => value === peopleStored) ? peopleStored : null
  const led = (user?.memberships ?? []).filter((m) => m.role === 'pi').map((m) => ({ id: m.group_id, name: m.group_name }))
  const groups = useGroups(can('manage_group'), !!user?.is_staff, led)
  const [filter, setFilter] = useState('')
  const [branches, setBranches] = useState<Record<string, Loaded<Branch> | undefined>>({})
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [experiments, setExperiments] = useState<Record<string, ExpList>>({})
  const [types, setTypes] = useState<Record<string, Loaded<Branch>>>({})
  const [showArchived, setShowArchived] = useState(false)
  const requested = useRef(new Set<string>())
  const reloadedFor = useRef(new Set<string>())

  // A stored group that is no longer in the list (or a selector that does not show) filters nothing
  const group = groups.length > 1 && groups.some((g) => g.id === groupId) ? groupId : null
  const filters: ScopeFilters = { groupId: group, mine, people }
  const view = `${tab}|${group ?? ''}|${mine ? 1 : 0}|${people ?? ''}`
  const tabInfo = TABS.find((t) => t.id === tab)!

  useEffect(() => {
    if (branches[view]) return undefined
    const controller = new AbortController()
    const options = { signal: controller.signal }
    const load: Promise<Branch[]> = tab === 'notebook'
      ? listNotebooks(options, filters).then((list) => list.map((nb) => ({
        key: nb.code, label: nb.code, count: nb.experiment_count, archived: nb.archived,
        title: nb.name && nb.name !== nb.code ? nb.name : undefined, match: [nb.code, nb.name, nb.owner_name],
      })))
      : experimentGroups(tab, filters, options).then((list) => list.map((g) => ({
        key: g.value ?? '', label: g.value ?? tabInfo.none!, count: g.count, match: [g.value ?? tabInfo.none],
      })))
    load
      .then((items) => setBranches((prev) => ({ ...prev, [view]: { items } })))
      .catch((err) => {
        if (!controller.signal.aborted) setBranches((prev) => ({ ...prev, [view]: { error: messageOf(err) } }))
      })
    return () => controller.abort()
    // filters and tabInfo follow from view
  }, [view, branches]) // eslint-disable-line react-hooks/exhaustive-deps

  // Lab books changed elsewhere (Lab Books view, new lab book): the lab book lists load again
  const seenVersion = useRef(notebooksVersion)
  useEffect(() => {
    if (seenVersion.current === notebooksVersion) return
    seenVersion.current = notebooksVersion
    setBranches((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => !key.startsWith('notebook|'))))
  }, [notebooksVersion])

  const loadExperiments = useCallback((branchView: string, key: string, force = false) => {
    const cacheKey = `${branchView}:${key}`
    if (requested.current.has(cacheKey) && !force) return
    requested.current.add(cacheKey)
    const [branchTab, branchGroup, branchMine, branchPeople] = branchView.split('|')
    // A type inside a project: "project\u0000type"
    const [project, type] = key.split('\u0000')
    searchExperiments({
      pageSize: NOTEBOOK_LIMIT,
      sort: 'code', // the order of the dashboard: by the number of the code, highest first
      groupId: branchGroup || null,
      mine: branchMine === '1',
      people: branchPeople || null,
      ...(branchTab === 'notebook' ? { notebook: key } : { projectIs: project, ...(type !== undefined ? { typeIs: type } : {}) }),
    })
      .then((page) => setExperiments((prev) => ({ ...prev, [cacheKey]: { items: page.items, total: page.total } })))
      .catch((err) => {
        requested.current.delete(cacheKey)
        setExperiments((prev) => ({ ...prev, [cacheKey]: { error: messageOf(err) } }))
      })
  }, [])

  // The types of a project (opened in the Project tab); a project without types shows its experiments at once
  const loadTypes = useCallback((branchView: string, project: string) => {
    const cacheKey = `${branchView}:${project}`
    if (requested.current.has(`types:${cacheKey}`)) return
    requested.current.add(`types:${cacheKey}`)
    const [, branchGroup, branchMine, branchPeople] = branchView.split('|')
    experimentGroups('type', {
      groupId: branchGroup || null, mine: branchMine === '1', people: branchPeople || null, projectIs: project,
    })
      .then((list) => {
        const items = list.map((g) => ({ key: g.value ?? '', label: g.value ?? NO_TYPE, count: g.count, match: [] }))
        setTypes((prev) => ({ ...prev, [cacheKey]: { items } }))
        if (items.length === 1 && items[0].key === '') loadExperiments(branchView, typeBranch(project, ''))
      })
      .catch((err) => {
        requested.current.delete(`types:${cacheKey}`)
        setTypes((prev) => ({ ...prev, [cacheKey]: { error: messageOf(err) } }))
      })
  }, [loadExperiments])

  // A draft deleted: the lists and the counts are forgotten and the branches open in this view load again
  const seenExperiments = useRef(experimentsVersion)
  useEffect(() => {
    if (seenExperiments.current === experimentsVersion) return
    seenExperiments.current = experimentsVersion
    requested.current.clear()
    setBranches({})
    setTypes({})
    setExperiments({})
    for (const [key, open] of Object.entries(expanded)) {
      if (!open || !key.startsWith(`${tab}:`)) continue
      const branch = key.slice(tab.length + 1)
      if (tab === 'project' && !branch.includes('\u0000')) loadTypes(view, branch)
      else loadExperiments(view, branch)
    }
  }, [experimentsVersion]) // eslint-disable-line react-hooks/exhaustive-deps

  // The open experiment's branch is expanded; one created (or moved) after the first load reloads the branch, and
  // the branch list if the branch is new (once per experiment and view)
  const currentId = current?.id
  const currentBranch = currentKey(tab, current)
  const currentType = tab === 'project' && current ? (current.experiment_type?.trim() ?? '') : null
  const currentLeaf = currentBranch == null ? null
    : tab === 'project' ? typeBranch(currentBranch, currentType ?? '') : currentBranch
  const currentLoaded = currentLeaf != null ? experiments[`${view}:${currentLeaf}`] : null
  const branchList = branches[view]?.items
  const currentTypes = currentBranch != null && tab === 'project' ? types[`${view}:${currentBranch}`]?.items : null
  useEffect(() => {
    if (currentBranch == null || tab !== 'project') return
    loadTypes(view, currentBranch)
    const typeKey = `${tab}:${currentLeaf}`
    setExpanded((prev) => (prev[typeKey] ? prev : { ...prev, [typeKey]: true }))
    // A type new to the project (the experiment just changed): its types load again, once
    const once = `types:${view}:${currentId}`
    if (currentTypes && !currentTypes.some((t) => t.key === currentType) && !reloadedFor.current.has(once)) {
      reloadedFor.current.add(once)
      requested.current.delete(`types:${view}:${currentBranch}`)
      loadTypes(view, currentBranch)
    }
  }, [tab, view, currentId, currentBranch, currentLeaf, currentType, currentTypes, loadTypes])
  useEffect(() => {
    if (currentBranch == null || currentLeaf == null) return
    setExpanded((prev) => (prev[`${tab}:${currentBranch}`] ? prev : { ...prev, [`${tab}:${currentBranch}`]: true }))
    const once = `${view}:${currentId}`
    if (branchList && !branchList.some((b) => b.key === currentBranch) && !reloadedFor.current.has(`list:${once}`)) {
      reloadedFor.current.add(`list:${once}`)
      setBranches((prev) => ({ ...prev, [view]: undefined }))
    }
    if (!currentLoaded) {
      loadExperiments(view, currentLeaf)
    } else if (currentLoaded.items && !currentLoaded.items.some((exp) => exp.id === currentId)
      && !reloadedFor.current.has(once)) {
      reloadedFor.current.add(once)
      loadExperiments(view, currentLeaf, true)
    }
  }, [tab, view, currentId, currentBranch, currentLeaf, currentLoaded, branchList, loadExperiments])

  function toggleBranch(key: string, open: boolean) {
    // A lab book not shown yet: it opens and its experiments come up on the right; the one shown closes
    if (tab === 'notebook' && key && shownNotebook !== key) {
      setExpanded((prev) => ({ ...prev, [`${tab}:${key}`]: true }))
      loadExperiments(view, key)
      navigate(notebookViewUrl(key))
      return
    }
    setExpanded((prev) => ({ ...prev, [`${tab}:${key}`]: !open }))
    if (open) return
    if (tab === 'project' && !key.includes('\u0000')) loadTypes(view, key)
    else loadExperiments(view, key)
  }

  function toggleCollapsed() {
    setCollapsed(!collapsed)
    store(COLLAPSED_KEY, collapsed ? '0' : '1')
  }

  function chooseTab(id: Tab) {
    setTab(id)
    store(TAB_KEY, id)
  }

  function chooseGroup(value: string) {
    const id = value || null
    setGroupId(id)
    store(GROUP_KEY, id)
    // The dashboard and a lab book's cards would go on showing the previous group: the page stays empty until a
    // lab book is chosen here (an open experiment, Search and the other views stay as they are)
    if (shownNotebook || dashboardShown) navigate(`/eln?${VIEW_PARAM}=${NOTEBOOK_VIEW}`)
  }

  function toggleMine() {
    setMine(!mine)
    store(MINE_KEY, mine ? '0' : '1')
  }

  // One of My students / My researchers / My professors at a time; the one chosen again goes off
  function choosePeople(value: string) {
    const next = people === value ? null : value
    setPeople(next)
    store(PEOPLE_KEY, next)
  }

  if (collapsed) {
    return (
      <aside className="eln-sidebar eln-sidebar-collapsed" aria-label="Lab books">
        <button type="button" className="eln-side-icon" onClick={toggleCollapsed}
          aria-label="Show the lab book panel" title="Show the lab book panel">
          <IconChevronRight size={18} />
        </button>
      </aside>
    )
  }

  const needle = filter.trim().toLowerCase()
  const statusOf = (exp: ExperimentSummary) => (exp.id === currentId && current?.status ? current.status : exp.status)
  const loadedBranches = branches[view]
  // With a filter: branches whose name (or lab book name, owner) match, or with matching experiments already loaded
  const rows = (loadedBranches?.items ?? [])
    .map((branch) => {
      // A project's experiments are listed by type: those without a type when it has no other
      const loaded = experiments[`${view}:${tab === 'project' ? typeBranch(branch.key, '') : branch.key}`]
      const all = loaded?.items ?? []
      const open = Boolean(expanded[`${tab}:${branch.key}`])
      if (!needle) return { branch, loaded, items: all, open }
      const ownMatch = branch.match.some((text) => contains(text, needle))
      const hits = all.filter((exp) => contains(exp.code, needle) || contains(exp.title, needle))
      if (!ownMatch && hits.length === 0) return null
      return { branch, loaded, items: ownMatch ? all : hits, open: open || !ownMatch }
    })
    .filter((row): row is NonNullable<typeof row> => row != null)
  // Archived lab books (Lab Book tab only) stay closed at the bottom unless the filter or the open experiment needs them
  const activeRows = rows.filter((row) => !row.branch.archived)
  const archivedRows = rows.filter((row) => row.branch.archived)
  const archivedOpen = showArchived || Boolean(needle) || archivedRows.some((row) => row.branch.key === currentBranch)

  // "All N in Search": the list page filters by lab book and by project (by name), not by type
  function searchLink(branch: { key: string }) {
    if (tab === 'notebook') return `/eln?${VIEW_PARAM}=${LIST_VIEW}&notebook=${encodeURIComponent(branch.key)}`
    if (tab === 'project' && branch.key) return `/eln?${VIEW_PARAM}=${LIST_VIEW}&project=${encodeURIComponent(branch.key)}`
    return null
  }

  // The experiments of an open branch (a lab book, a project without types, a type of a project)
  function renderExperiments(loaded: ExpList | undefined, items: ExperimentSummary[], branch: { key: string }) {
    const more = searchLink(branch)
    return (
      <ul className="eln-tree-experiments">
        {!loaded && <li className="eln-side-note">Loading…</li>}
        {loaded?.error && <li className="eln-side-note eln-side-error">{loaded.error}</li>}
        {items.map((exp) => (
          <li key={exp.id}>
            <NavLink to={`/eln/${exp.id}`} className="eln-tree-experiment"
              title={exp.short_note ? `${exp.title} · ${exp.short_note}` : exp.title}>
              <span className="eln-tree-exp-code">{exp.code}</span>
              <span className={`status-dot status-dot-${statusOf(exp)}`} title={statusLabel(statusOf(exp))}>
                <span className="visually-hidden">{statusLabel(statusOf(exp))}</span>
              </span>
            </NavLink>
          </li>
        ))}
        {loaded?.items && items.length === 0 && <li className="eln-side-note">No experiments</li>}
        {loaded?.items && !needle && (loaded.total ?? 0) > loaded.items.length && (
          <li>
            {more ? (
              <Link className="eln-tree-more" to={more}>All {loaded.total} in Search</Link>
            ) : (
              <span className="eln-side-note">First {loaded.items.length} of {loaded.total}</span>
            )}
          </li>
        )}
      </ul>
    )
  }

  const typesOf = (branch: Branch) => types[`${view}:${branch.key}`]
  // A project whose experiments have no type: its experiments right under it, no "No type" level
  const onlyNoType = (branch: Branch) => {
    const list = typesOf(branch)?.items
    return Boolean(list) && list!.length === 1 && list![0].key === ''
  }

  function renderTypes(branch: Branch) {
    const loadedTypes = typesOf(branch)
    if (onlyNoType(branch)) return null
    return (
      <ul className="eln-tree-experiments eln-tree-types" aria-label={`Types of ${branch.label}`}>
        {!loadedTypes && <li className="eln-side-note">Loading…</li>}
        {loadedTypes?.error && <li className="eln-side-note eln-side-error">{loadedTypes.error}</li>}
        {(loadedTypes?.items ?? []).map((type) => {
          const key = typeBranch(branch.key, type.key)
          const open = Boolean(expanded[`${tab}:${key}`])
          const loaded = experiments[`${view}:${key}`]
          const all = loaded?.items ?? []
          const items = needle && !contains(type.label, needle) && !branch.match.some((t) => contains(t, needle))
            ? all.filter((exp) => contains(exp.code, needle) || contains(exp.title, needle)) : all
          return (
            <li key={key}>
              <button type="button" className={`eln-tree-notebook eln-tree-type${type.key ? '' : ' eln-tree-none'}`}
                aria-expanded={open} onClick={() => toggleBranch(key, open)}>
                <span className="eln-tree-code">{type.label}</span>
                <span className="eln-tree-count">{type.count}</span>
                <Chevron open={open} />
              </button>
              {open && renderExperiments(loaded, items, { key: branch.key })}
            </li>
          )
        })}
      </ul>
    )
  }

  function renderBranch({ branch, loaded, items, open }: { branch: Branch; loaded: ExpList | undefined; items: ExperimentSummary[]; open: boolean }) {
    return (
      <li key={branch.key}>
        <button
          type="button"
          className={['eln-tree-notebook', !branch.key && 'eln-tree-none',
            tab === 'notebook' && branch.key === shownNotebook && 'active'].filter(Boolean).join(' ')}
          aria-expanded={open}
          onClick={() => toggleBranch(branch.key, open)}
          title={branch.title}
        >
          <span className="eln-tree-code">{branch.label}</span>
          <span className="eln-tree-count">{branch.count}</span>
          <Chevron open={open} />
        </button>
        {open && tab === 'project' && renderTypes(branch)}
        {open && (tab !== 'project' || onlyNoType(branch)) && renderExperiments(loaded, items, branch)}
      </li>
    )
  }

  return (
    <aside className="eln-sidebar" aria-label="Lab books">
      <div className="eln-side-tools">
        <Link to="/eln" className="eln-side-icon" aria-label="Dashboard" title="Dashboard">
          <IconHome size={18} />
        </Link>
        <Link to={`/eln?${VIEW_PARAM}=${LIST_VIEW}`} className="eln-side-icon" aria-label="Search experiments" title="Search experiments">
          <IconSearch size={18} />
        </Link>
        <Link to={`/eln?${VIEW_PARAM}=${NOTEBOOKS_VIEW}`} className="eln-side-icon" aria-label="Lab books" title="Lab books">
          <IconBook2 size={18} />
        </Link>
        {can('delete_experiments') && (
          <Link to={`/eln?${VIEW_PARAM}=${TRASH_VIEW}`} className="eln-side-icon" aria-label="Trash" title="Trash">
            <IconTrash size={18} />
          </Link>
        )}
        {can('edit_eln') && (
          <NewMenu current={current} onChoose={(create) => {
            if (create !== 'next' && create !== 'as-screening') {
              navigate('/eln', { state: { create } })
              return
            }
            if (!current) return
            setNextError(null)
            const make = create === 'next' ? createNextStep : duplicateAsScreening
            make(current.id)
              .then((created) => navigate(`/eln/${created.id}`))
              .catch((err) => setNextError(`${create === 'next' ? 'Next step' : 'Screening'} not created: ${messageOf(err)}`))
          }} />
        )}
        <button type="button" className="eln-side-icon eln-side-collapse" onClick={toggleCollapsed}
          aria-label="Hide the lab book panel" title="Hide the lab book panel">
          <IconChevronLeft size={18} />
        </button>
      </div>
      {nextError && <p className="error" role="alert">{nextError}</p>}

      <div className="eln-side-scope">
        {groups.length > 1 && (
          <select className="eln-side-group" aria-label="Research group" value={group ?? ''}
            onChange={(e) => chooseGroup(e.target.value)}>
            <option value="">All groups</option>
            {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        )}
        <button type="button" className="eln-side-mine" aria-pressed={mine} onClick={toggleMine}
          title={mine ? 'Showing only my experiments' : 'Show only my experiments'}>
          Mine
        </button>
        {peopleChoices.map(([value, label]) => (
          <button key={value} type="button" className="eln-side-mine" aria-pressed={people === value}
            onClick={() => choosePeople(value)}
            title={people === value ? `Showing the experiments of ${label.toLowerCase()}${mine ? ' and mine' : ''}`
              : `Show only the experiments of ${label.toLowerCase()}`}>
            {label}
          </button>
        ))}
      </div>

      <input
        type="search"
        className="eln-side-filter"
        placeholder="Start typing to filter"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        aria-label="Filter lab books and experiments"
      />

      <div className="eln-side-tabs" role="tablist" aria-label="Group experiments by">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id}
            className={tab === t.id ? 'eln-side-tab active' : 'eln-side-tab'} onClick={() => chooseTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {loadedBranches?.error && (
        <p className="eln-side-note eln-side-error">
          {tab === 'notebook' ? 'Lab book list' : `${tabInfo.label} list`} unavailable: {loadedBranches.error}
        </p>
      )}
      {!loadedBranches && <p className="eln-side-note">Loading…</p>}
      {loadedBranches?.items && rows.length === 0 && (
        <p className="eln-side-note">
          {needle ? 'Nothing matches.' : tab === 'notebook' ? 'No lab books.' : 'No experiments.'}
        </p>
      )}

      <ul className="eln-tree" role="tabpanel" aria-label={`Experiments by ${tab === 'notebook' ? 'lab book' : 'project'}`}>
        {activeRows.map(renderBranch)}
      </ul>
      {archivedRows.length > 0 && (
        <>
          <button type="button" className="eln-tree-archived" aria-expanded={archivedOpen}
            onClick={() => setShowArchived(!archivedOpen)}>
            Archived <span className="eln-tree-count">{archivedRows.length}</span>
            <Chevron open={archivedOpen} />
          </button>
          {archivedOpen && (
            <ul className="eln-tree" aria-label="Archived lab books">
              {archivedRows.map(renderBranch)}
            </ul>
          )}
        </>
      )}

      {needle && (
        <Link className="eln-tree-more" to={`/eln?${VIEW_PARAM}=${LIST_VIEW}&q=${encodeURIComponent(filter.trim())}`}>
          Search all experiments for “{filter.trim()}”
        </Link>
      )}
    </aside>
  )
}
