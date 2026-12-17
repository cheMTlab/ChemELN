// Contexts of the Lab Book layout (port of abspace ElnLayout.jsx): the experiment open on the right, lab books
// changed, drafts deleted; and the signed-in user with abspace's permissions.
import { createContext, useContext, useEffect } from 'react'

import type { Me } from '../../../api/client'
import { elnCan, elnRole, type ElnPermission } from '../../../eln/permissions'

export interface CurrentExperiment {
  id: string
  notebook_code?: string | null
  code: string
  title?: string | null
  status?: string | null
  project_name?: string | null
  experiment_type?: string | null
  kind: string
}

export interface ExperimentLike {
  id?: string | null
  notebook_code?: string | null
  code?: string | null
  title?: string | null
  status?: string | null
  project_name?: string | null
  experiment_type?: string | null
  kind?: string | null
}

export const CurrentExperimentContext = createContext<((exp: CurrentExperiment | null) => void) | null>(null)
export const NotebooksChangedContext = createContext<() => void>(() => {})
export type DraftDeleted = (exp: { id: string; notebook_code?: string | null }, options?: { keepTab?: boolean }) => void
export const DraftDeletedContext = createContext<DraftDeleted>(() => {})
// The place above the side panel where the Experiment section puts New Experiment and New screening (null: no panel,
// the page keeps them in its own bar)
export const CreateSlotContext = createContext<HTMLElement | null>(null)
export const useCreateSlot = () => useContext(CreateSlotContext)
export const ElnUserContext = createContext<Me | undefined>(undefined)

/** The detail page (or the layout for it) tells the side panel and the tabs which experiment is open */
export function useCurrentExperiment(exp: ExperimentLike | null | undefined) {
  const setCurrent = useContext(CurrentExperimentContext)
  const id = exp?.id
  const notebookCode = exp?.notebook_code
  const code = exp?.code
  const title = exp?.title
  const status = exp?.status
  const project = exp?.project_name
  const type = exp?.experiment_type
  const kind = exp?.kind ?? 'experiment'
  useEffect(() => {
    if (!setCurrent || id == null || !code) return undefined
    setCurrent({ id, notebook_code: notebookCode, code, title, status, project_name: project, experiment_type: type, kind })
    return () => setCurrent(null)
  }, [setCurrent, id, notebookCode, code, title, status, project, type, kind])
}

export const useNotebooksChanged = () => useContext(NotebooksChangedContext)
export const useDraftDeleted = () => useContext(DraftDeletedContext)

/** The signed-in user and what they may do in the Lab Book */
export function useElnAuth() {
  const user = useContext(ElnUserContext)
  return { user, role: elnRole(user), can: (permission: ElnPermission) => elnCan(user, permission) }
}
