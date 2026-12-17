// The Experiment section (/eln): what its centre lists, read from the address and written back to it.
// - one lab book (/eln?view=labbook&notebook=ABS), every lab book (/eln?view=labbook), or by default (/eln) the
//   user's own lab book;
// - or one project of the Project Organizer, across the lab books (/eln?view=project&project=<id>; 'none' = the
//   experiments without a project).
// The quick filters of the side panel narrow either one: who wrote them (by role) and the exploratory flag.
import type { ElnRole } from './permissions'
import { NOTEBOOK_VIEW, VIEW_PARAM } from './views'

export const PROJECT_VIEW = 'project'
export const NO_PROJECT = 'none'

/** Who wrote the experiments: mine, or the people around me (by my role) */
export type Who = 'mine' | 'phds' | 'postdocs' | 'students' | 'group'
export const WHO_LABELS: Record<Who, string> = {
  mine: 'Mine',
  phds: 'My PhDs',
  postdocs: 'My PostDocs',
  students: 'My students',
  group: 'My group',
}
const WHO_BY_ROLE: Record<ElnRole, Who[]> = {
  // administrators see everyone: Mine is the only narrowing that means something
  admin: ['mine'],
  manager: ['mine', 'phds', 'postdocs', 'students', 'group'],
  researcher: ['mine', 'students', 'group'],
  student: ['mine', 'group'],
}

/** The quick filters a role is offered, in order */
export function quickFilters(role: ElnRole | null | undefined): { id: Who; label: string }[] {
  return (role ? WHO_BY_ROLE[role] : []).map((id) => ({ id, label: WHO_LABELS[id] }))
}

export const isWho = (value: string | null | undefined): value is Who => !!value && value in WHO_LABELS

export interface ExperimentScope {
  kind: 'labbook' | 'project'
  /** lab book code; null: every lab book */
  notebook: string | null
  /** project id, NO_PROJECT, or null (none chosen yet) */
  project: string | null
  who: Who | null
  exploratory: boolean
  /** the default view (/eln): the user's own lab book */
  own: boolean
}

/** The scope in the address. ownCode: the user's own lab book (undefined: not known yet, null: they have none) */
export function scopeFromParams(params: URLSearchParams, role: ElnRole | null, ownCode?: string | null): ExperimentScope {
  const whoParam = params.get('who')
  const who = isWho(whoParam) && quickFilters(role).some((f) => f.id === whoParam) ? whoParam : null
  const exploratory = params.get('exploratory') === '1'
  const view = params.get(VIEW_PARAM)
  if (view === PROJECT_VIEW) {
    return { kind: 'project', notebook: null, project: params.get('project') || null, who, exploratory, own: false }
  }
  if (view === NOTEBOOK_VIEW) {
    return { kind: 'labbook', notebook: params.get('notebook') || null, project: null, who, exploratory, own: false }
  }
  // /eln: the user's own lab book; with a quick filter, or without a lab book of their own: every lab book (and
  // without a lab book of their own, their experiments wherever they are)
  if (who || exploratory) return { kind: 'labbook', notebook: null, project: null, who, exploratory, own: false }
  if (ownCode) return { kind: 'labbook', notebook: ownCode, project: null, who: null, exploratory: false, own: true }
  return { kind: 'labbook', notebook: null, project: null, who: ownCode === null ? 'mine' : null, exploratory: false, own: true }
}

/** The address of a scope (the own lab book is plain /eln) */
export function scopeUrl(scope: Partial<ExperimentScope> & { kind: ExperimentScope['kind'] }): string {
  const params = new URLSearchParams()
  if (scope.kind === 'project') {
    params.set(VIEW_PARAM, PROJECT_VIEW)
    if (scope.project) params.set('project', scope.project)
  } else if (!scope.own) {
    params.set(VIEW_PARAM, NOTEBOOK_VIEW)
    if (scope.notebook) params.set('notebook', scope.notebook)
  }
  if (scope.who && !(scope.own && scope.kind === 'labbook')) params.set('who', scope.who)
  if (scope.exploratory && !(scope.own && scope.kind === 'labbook')) params.set('exploratory', '1')
  const query = params.toString()
  return query ? `/eln?${query}` : '/eln'
}

export const projectViewUrl = (id: string) => scopeUrl({ kind: 'project', project: id })

/** The filters of /api/experiments/ for a scope */
export function scopeSearch(scope: ExperimentScope): {
  notebook?: string
  project?: string
  mine?: boolean
  people?: string | null
  exploratory?: boolean | null
} {
  return {
    ...(scope.kind === 'labbook' && scope.notebook ? { notebook: scope.notebook } : {}),
    ...(scope.kind === 'project' && scope.project ? { project: scope.project } : {}),
    mine: scope.who === 'mine',
    people: scope.who && scope.who !== 'mine' ? scope.who : null,
    exploratory: scope.exploratory ? true : null,
  }
}

/** The heading of the centre list */
export function scopeTitle(scope: ExperimentScope, projectName?: string | null): string {
  const who = scope.who ? WHO_LABELS[scope.who] : null
  let title: string
  if (scope.kind === 'project') {
    title = scope.project === NO_PROJECT ? 'Not assigned to a project' : projectName ?? 'Project'
  } else if (scope.notebook) {
    title = scope.notebook
  } else {
    title = scope.who === 'mine' ? 'My experiments' : 'All lab books'
  }
  const parts = [title]
  if (who && !(scope.kind === 'labbook' && !scope.notebook && scope.who === 'mine')) parts.push(who)
  if (scope.exploratory) parts.push('Exploratory')
  return parts.join(' · ')
}

/** The code of the user's own lab book (not archived first), or null */
export function ownNotebookCode(
  notebooks: { code: string; owner_user_id?: string | null; archived?: boolean }[],
  userId: string | null | undefined,
): string | null {
  if (!userId) return null
  const own = notebooks.filter((nb) => nb.owner_user_id === userId)
  return (own.find((nb) => !nb.archived) ?? own[0])?.code ?? null
}
