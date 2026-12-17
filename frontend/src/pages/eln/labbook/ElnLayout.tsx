// Lab Book layout (port of abspace ElnLayout.jsx): the list or the experiment with the open experiments' tabs, and
// the light-grey Experiment panel on the left (quick filters, lab books, projects; not in the Lab books overview,
// the trash and the print page); on phones and tablets the list only (beside the experiment from 720 px).
import './eln.css'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useCallback, useState } from 'react'
import { Outlet, useLocation, useOutletContext } from 'react-router-dom'

import { api } from '../../../api/client'
import type { Experiment } from '../../../api/modules'
import type { AppContext } from '../../../components/context'
import { useLayout } from '../../../eln/device'
import { experimentIdOf, NOTEBOOKS_VIEW, TRASH_VIEW, VIEW_PARAM } from '../../../eln/views'
import {
  CreateSlotContext, type CurrentExperiment, CurrentExperimentContext, type DraftDeleted, DraftDeletedContext, ElnUserContext,
  NotebooksChangedContext, useCurrentExperiment,
} from './context'
import ExperimentPanel from './ExperimentPanel'
import { NOTEBOOKS_KEY, PROJECTS_KEY } from './lists'
import OpenExperimentTabs, { useOpenExperiments } from './OpenExperimentTabs'
import TouchExperimentList from './TouchExperimentList'

// The experiment open on the right, read from the same query as the experiment page (one request for both): the
// side panel opens its branch and follows its status, and it joins the open tabs. The page may also call
// useCurrentExperiment itself.
function OpenExperimentWatcher({ id }: { id: string }) {
  const exp = useQuery({ queryKey: ['experiment', id], queryFn: () => api<Experiment>(`/api/experiments/${id}/`) })
  useCurrentExperiment(exp.data ? { ...exp.data, id: String(exp.data.id) } : null)
  return null
}

export default function ElnLayout() {
  const outlet = useOutletContext<AppContext | undefined>()
  const me = outlet?.me
  const [current, setCurrent] = useState<CurrentExperiment | null>(null)
  const [createSlot, setCreateSlot] = useState<HTMLElement | null>(null)
  const openExperiments = useOpenExperiments(current, me?.id)
  const queryClient = useQueryClient()
  // lab books created, renamed, archived or deleted; drafts deleted: the panel's lists and counts load again
  const notebooksChanged = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: [NOTEBOOKS_KEY] })
  }, [queryClient])
  const { draftDeleted: closeDraft } = openExperiments
  // keepTab: a draft that left Draft took a new code and the drafts after it moved: the codes are read again, no tab
  // closes
  const draftDeleted = useCallback<DraftDeleted>((exp, { keepTab = false } = {}) => {
    closeDraft(keepTab ? null : exp.id, exp.notebook_code)
    void queryClient.invalidateQueries({ queryKey: [NOTEBOOKS_KEY] })
    void queryClient.invalidateQueries({ queryKey: [PROJECTS_KEY] })
  }, [closeDraft, queryClient])
  const { touch, split } = useLayout()
  const location = useLocation()
  const openId = experimentIdOf(location.pathname)
  const onEln = location.pathname.replace(/\/$/, '') === '/eln'
  const view = new URLSearchParams(location.search).get(VIEW_PARAM)
  const listWithRecord = openId != null || (onEln && !view)
  // the panel belongs to the Experiment section and to the experiments' pages
  const withPanel = openId != null || (onEln && view !== NOTEBOOKS_VIEW && view !== TRASH_VIEW)

  const providers = (children: ReactNode) => (
    <ElnUserContext.Provider value={me}>
      <CurrentExperimentContext.Provider value={setCurrent}>
        <NotebooksChangedContext.Provider value={notebooksChanged}>
          <DraftDeletedContext.Provider value={draftDeleted}>
            <CreateSlotContext.Provider value={createSlot}>
              {openId && <OpenExperimentWatcher id={openId} />}
              {children}
            </CreateSlotContext.Provider>
          </DraftDeletedContext.Provider>
        </NotebooksChangedContext.Provider>
      </CurrentExperimentContext.Provider>
    </ElnUserContext.Provider>
  )
  // The pages below read the app context (config, me) as everywhere else
  const page = <Outlet context={outlet} />

  // Phone and tablet: no side panel nor open tabs; on a tablet from 720 px the experiments beside the open one
  if (touch) {
    return providers(
      <div className="eln-layout eln-touch">
        <div className="eln-main">
          {split && listWithRecord ? (
            <div className="touch-split-view">
              <div className="touch-split-list"><TouchExperimentList /></div>
              <div className="touch-split-detail">{page}</div>
            </div>
          ) : page}
        </div>
      </div>,
    )
  }
  return providers(
    <div className="eln-layout">
      {withPanel && (
        <div className="eln-side">
          {/* New Experiment and New screening of the Experiment section come here, in blue, over the quick filters */}
          <div className="eln-create" ref={setCreateSlot} />
          <ExperimentPanel />
        </div>
      )}
      <div className="eln-main">
        <OpenExperimentTabs tabs={openExperiments.tabs} onClose={openExperiments.close} />
        {page}
      </div>
    </div>,
  )
}
