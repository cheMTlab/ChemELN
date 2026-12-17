// Lab Book layout (port of abspace ElnLayout.jsx): dark side panel on the left, list or experiment on the right
// with the open experiments' tabs; on phones and tablets the list only (beside the experiment from 720 px).
import './eln.css'

import { useQuery } from '@tanstack/react-query'
import { type ReactNode, useCallback, useState } from 'react'
import { Outlet, useLocation, useOutletContext } from 'react-router-dom'

import { api } from '../../../api/client'
import type { Experiment } from '../../../api/modules'
import type { AppContext } from '../../../components/context'
import { useLayout } from '../../../eln/device'
import { experimentIdOf, VIEW_PARAM } from '../../../eln/views'
import {
  type CurrentExperiment, CurrentExperimentContext, type DraftDeleted, DraftDeletedContext, ElnUserContext,
  NotebooksChangedContext, useCurrentExperiment,
} from './context'
import ElnSidebar from './ElnSidebar'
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
  const openExperiments = useOpenExperiments(current, me?.id)
  const [notebooksVersion, setNotebooksVersion] = useState(0)
  const notebooksChanged = useCallback(() => setNotebooksVersion((version) => version + 1), [])
  const [experimentsVersion, setExperimentsVersion] = useState(0)
  const { draftDeleted: closeDraft } = openExperiments
  // keepTab: a draft that left Draft took a new code and the drafts after it moved: the codes are read again, no tab
  // closes
  const draftDeleted = useCallback<DraftDeleted>((exp, { keepTab = false } = {}) => {
    closeDraft(keepTab ? null : exp.id, exp.notebook_code)
    setExperimentsVersion((version) => version + 1)
  }, [closeDraft])
  const { touch, split } = useLayout()
  const location = useLocation()
  const openId = experimentIdOf(location.pathname)
  const listWithRecord = openId != null
    || (location.pathname.replace(/\/$/, '') === '/eln' && !new URLSearchParams(location.search).get(VIEW_PARAM))

  const providers = (children: ReactNode) => (
    <ElnUserContext.Provider value={me}>
      <CurrentExperimentContext.Provider value={setCurrent}>
        <NotebooksChangedContext.Provider value={notebooksChanged}>
          <DraftDeletedContext.Provider value={draftDeleted}>
            {openId && <OpenExperimentWatcher id={openId} />}
            {children}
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
      <ElnSidebar current={current} notebooksVersion={notebooksVersion} experimentsVersion={experimentsVersion} />
      <div className="eln-main">
        <OpenExperimentTabs tabs={openExperiments.tabs} onClose={openExperiments.close} />
        {page}
      </div>
    </div>,
  )
}
