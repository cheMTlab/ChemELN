// Calls of the Lab Book navigation (port of the matching functions of abspace modules/eln/api.js) on ChemELN's API:
// lists come as DRF pages ({count, results}) and are returned as abspace's {items, total}.
import { api, del, patch, post } from '../../../api/client'
import type { ElnTrash, Experiment, ExperimentSummary, Notebook, Project } from '../../../api/modules'
import type { Page } from '../../../api/types'

type Options = { signal?: AbortSignal }

export interface ExperimentPage {
  items: ExperimentSummary[]
  total: number
}

/** The side panel's filters: one research group's members, mine, or the people around me */
export interface ScopeFilters {
  groupId?: string | null
  mine?: boolean
  people?: string | null
}

const pageOf = <T,>(page: Page<T> | T[]): { items: T[]; total: number } =>
  Array.isArray(page) ? { items: page, total: page.length } : { items: page.results ?? [], total: page.count ?? 0 }

export function listNotebooks(options: Options = {}, { groupId = null, mine = false, people = null }: ScopeFilters = {}) {
  const params = new URLSearchParams()
  if (groupId != null) params.set('group_id', groupId)
  if (mine) params.set('mine', 'true')
  if (people) params.set('people', people)
  params.set('page_size', '1000')
  return api<Page<Notebook> | Notebook[]>(`/api/notebooks/?${params}`, options).then((page) => pageOf(page).items)
}

export interface ExperimentGroup {
  /** by project: the project id; by type: the type; null = not set */
  value: string | null
  label?: string | null
  count: number
}

/** Projects (by = 'project') or types ('type') with their count; value null = not set. projectIs: the types of that
 * project only (its id; '' = no project) */
export function experimentGroups(by: string, { groupId = null, mine = false, people = null, projectIs = null }: ScopeFilters & { projectIs?: string | null } = {}, options: Options = {}) {
  const params = new URLSearchParams({ by })
  if (groupId != null) params.set('group_id', groupId)
  if (mine) params.set('mine', 'true')
  if (people) params.set('people', people)
  if (projectIs != null) params.set('project_is', projectIs)
  return api<ExperimentGroup[]>(`/api/eln/experiment-groups/?${params}`, options)
}

export const createNotebook = (payload: { code: string; name: string | null; owner_name: string | null; group?: string | null }) =>
  post<Notebook>('/api/notebooks/', payload)
export const updateNotebook = (code: string, changes: { name?: string; archived?: boolean; description?: string; visibility?: string }) =>
  patch<Notebook>(`/api/notebooks/${encodeURIComponent(code)}/`, changes)
export const getNotebook = (code: string, options: Options = {}) =>
  api<Notebook>(`/api/notebooks/${encodeURIComponent(code)}/`, options)
export const deleteNotebook = (code: string) => del(`/api/notebooks/${encodeURIComponent(code)}/`)

export interface SearchParams {
  exploratory?: boolean | null
  q?: string
  notebook?: string
  project?: string
  status?: string
  signed?: string
  structure?: string
  /** where the structure must be: 'product', 'starting' (starting materials, reagents, catalysts) or any */
  subRole?: string
  /** what waits for the user: 'sign' (their finished experiments) or 'witness' (colleagues' signed ones) */
  waiting?: string
  page?: number
  pageSize?: number
  projectIs?: string | null
  typeIs?: string | null
  groupId?: string | null
  mine?: boolean
  people?: string | null
  board?: boolean
  sort?: string
}

/** signed: '' (all), 'true' (signed only) or 'false' (unsigned only); projectIs / typeIs exact ('' = not set) */
export function searchExperiments(
  {
    q = '', notebook = '', project = '', status = '', signed = '', structure = '', subRole = '', waiting = '', page = 1, pageSize = 50,
    projectIs = null, typeIs = null, groupId = null, mine = false, people = null, board = false, sort = '',
    exploratory = null,
  }: SearchParams = {},
  options: Options = {},
): Promise<ExperimentPage> {
  const params = new URLSearchParams({ page: String(page), page_size: String(pageSize) })
  if (projectIs != null) params.set('project_is', projectIs)
  if (typeIs != null) params.set('type_is', typeIs)
  if (groupId != null) params.set('group_id', groupId)
  if (mine) params.set('mine', 'true')
  if (people) params.set('people', people)
  if (board) params.set('board', 'true')
  if (exploratory != null) params.set('exploratory', exploratory ? 'true' : 'false')
  if (sort) params.set('sort', sort)
  if (q.trim()) params.set('q', q.trim())
  if (notebook.trim()) params.set('notebook', notebook.trim())
  if (project.trim()) params.set('project', project.trim())
  if (status.trim()) params.set('status', status.trim())
  if (signed === 'true' || signed === 'false') params.set('signed', signed)
  if (structure.trim()) params.set('structure', structure.trim())
  if (structure.trim() && (subRole === 'product' || subRole === 'starting')) params.set('sub_role', subRole)
  if (waiting === 'sign' || waiting === 'witness') params.set('waiting', waiting)
  return api<Page<ExperimentSummary>>(`/api/experiments/?${params}`, options).then(pageOf)
}

export const getExperiment = (id: string, options: Options = {}) => api<Experiment>(`/api/experiments/${id}/`, options)
export const createExperiment = (payload: Record<string, unknown>) => post<Experiment>('/api/experiments/', payload)
export const createScreening = () => post<Experiment>('/api/eln/screenings/', {})
export const createNextStep = (id: string) => post<Experiment>(`/api/experiments/${id}/next-step/`, {})
export const duplicateExperiment = (id: string) => post<Experiment>(`/api/experiments/${id}/duplicate/`, {})
export const duplicateAsScreening = (id: string) => post<Experiment>(`/api/experiments/${id}/duplicate-as-screening/`, {})
export const updateExperiment = (id: string, changes: Record<string, unknown>) => patch<Experiment>(`/api/experiments/${id}/`, changes)
/** A draft deleted for good; the later drafts of its lab book move down one number */
export const deleteDraft = (id: string) => del(`/api/experiments/${id}/draft/`)
/** Permanent delete, from the trash (administrators) */
export const deleteExperiment = (id: string) => del(`/api/experiments/${id}/`)
export const restoreExperiment = (id: string) => post<Experiment>(`/api/experiments/${id}/restore/`, {})
export const listTrash = (options: Options = {}) => api<ElnTrash>('/api/eln/trash/', options)
export const experimentFieldValues = (options: Options = {}) =>
  api<{ projects: string[]; types: string[] }>('/api/eln/experiment-values/', options)

/** The Project Organizer projects the user sees (group: only that group's) */
export const listProjects = (options: Options = {}, group: string | null = null) =>
  api<Page<Project> | Project[]>(`/api/projects/?page_size=1000${group ? `&group=${encodeURIComponent(group)}` : ''}`, options)
    .then((page) => pageOf(page).items)

export interface GroupChoice {
  id: string
  name: string
}
/** Every research group (administrators) */
export const listGroups = (options: Options = {}) =>
  api<Page<{ id: string; name: string }> | { id: string; name: string }[]>('/api/groups/?page_size=1000', options)
    .then((page) => pageOf(page).items.map((g) => ({ id: g.id, name: g.name })))

export const EXPORT_MAX = 200 // experiments in one export (as the server)

/** What the export can contain (keys as abspace's; the order is the window's). Only the Excel table is made by this
 * server for now: the others are shown, not available */
export const EXPORT_FORMATS = [
  { key: 'xlsx', label: 'Excel table', hint: 'one row per experiment', available: true },
  { key: 'csv', label: 'CSV table', hint: 'one row per experiment, opens in Excel', available: false },
  { key: 'pdf', label: 'PDF of each experiment', hint: 'data, scheme, components, procedure', available: false },
  { key: 'scheme', label: 'Reaction scheme', hint: 'PNG image', available: false },
  { key: 'rxn', label: 'Reaction file', hint: 'RXN', available: false },
  { key: 'attachments', label: 'Attached files', hint: 'ChemDraw, spectra, images, original PDFs', available: false },
]

export function experimentsExportUrl(ids: string[]) {
  return `/api/experiments/export.xlsx/?ids=${ids.slice(0, EXPORT_MAX).join(',')}`
}

/** Only Excel: the .xlsx file alone; anything else (or more): one zip with a folder per experiment */
export function experimentsExportFormatsUrl(ids: string[], formats: string[]) {
  if (formats.length === 1 && formats[0] === 'xlsx') return experimentsExportUrl(ids)
  return `/api/experiments/export.zip/?ids=${ids.slice(0, EXPORT_MAX).join(',')}&formats=${formats.join(',')}`
}

/** The message of a failed call, as abspace's err.message (the server's detail) */
export { errorText as messageOf } from '../../../api/client'
