// The lab books and the projects shared by the Experiment section's side panel and centre (one request each)
import { useQuery } from '@tanstack/react-query'

import { listNotebooks, listProjects, type ScopeFilters } from './api'

export const NOTEBOOKS_KEY = 'eln-notebooks'
export const PROJECTS_KEY = 'eln-projects'

/** The lab books the user sees; with filters (mine, people): those of these authors, with their counts */
export function useNotebookList(filters: ScopeFilters = {}, enabled = true) {
  const key = { mine: !!filters.mine, people: filters.people ?? null, groupId: filters.groupId ?? null }
  return useQuery({
    queryKey: [NOTEBOOKS_KEY, key],
    queryFn: ({ signal }) => listNotebooks({ signal }, key),
    enabled,
    staleTime: 30_000,
  })
}

/** The Project Organizer projects the user sees */
export function useProjectList(enabled = true) {
  return useQuery({
    queryKey: [PROJECTS_KEY],
    queryFn: ({ signal }) => listProjects({ signal }),
    enabled,
    staleTime: 30_000,
  })
}
