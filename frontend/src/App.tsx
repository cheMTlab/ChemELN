import { Center, Loader } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { lazy } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'

import { isLoggedIn } from './api/auth'
import { api, type InstanceConfig } from './api/client'
import Layout from './components/Layout'
import Dashboard from './pages/Dashboard'
import Login from './pages/Login'

// pages load when first opened: a much smaller first download, and a smoother start
const Users = lazy(() => import('./pages/admin/Users'))
const PlateList = lazy(() => import('./pages/bio/Plates').then((m) => ({ default: m.PlateList })))
const PlatePage = lazy(() => import('./pages/bio/Plates').then((m) => ({ default: m.PlatePage })))
const Registry = lazy(() => import('./pages/bio/Registry'))
const SequenceBench = lazy(() => import('./pages/bio/SequenceBench'))
const ContainerDetail = lazy(() => import('./pages/ContainerDetail'))
const ExperimentPage = lazy(() => import('./pages/eln/experiment/ExperimentPage'))
const PathwayPage = lazy(() => import('./pages/eln/experiment/ExperimentPathway'))
const PickRound = lazy(() => import('./pages/eln/PickRound'))
const PhoneHome = lazy(() => import('./pages/PhoneHome'))
const ElnLayout = lazy(() => import('./pages/eln/labbook/ElnLayout'))
const ElnPage = lazy(() => import('./pages/eln/labbook/ElnPage'))
const ExperimentsPrint = lazy(() => import('./pages/eln/labbook/ExperimentsPrint'))
const LabBookRedirect = lazy(() => import('./pages/eln/labbook/LabBookRedirect'))
const Projects = lazy(() => import('./pages/projects/Projects'))
const TrainingPage = lazy(() => import('./pages/projects/RoleHome').then((m) => ({ default: m.TrainingPage })))
const CharacterisationQueue = lazy(() => import('./pages/projects/Compounds').then((m) => ({ default: m.CharacterisationQueue })))
const DailyWork = lazy(() => import('./pages/projects/DailyWork'))
const IdeasPage = lazy(() => import('./pages/projects/Ideas').then((m) => ({ default: m.IdeasPage })))
const ProjectPage = lazy(() => import('./pages/projects/Projects').then((m) => ({ default: m.ProjectPage })))
const Import = lazy(() => import('./pages/Import'))
const Instruments = lazy(() => import('./pages/Instruments'))
const Inventory = lazy(() => import('./pages/Inventory'))
const Locations = lazy(() => import('./pages/Locations'))
const NewContainer = lazy(() => import('./pages/NewContainer'))
const Orders = lazy(() => import('./pages/orders/Orders'))
const CampaignPage = lazy(() => import('./pages/screening/CampaignPage'))
const Stocktake = lazy(() => import('./pages/Stocktake'))
const Studio = lazy(() => import('./pages/Studio'))
const StructureSearch = lazy(() => import('./pages/StructureSearch'))
const Messages = lazy(() => import('./pages/Messages'))
const LabMaps = lazy(() => import('./pages/LabMaps'))
const Instance = lazy(() => import('./pages/Instance'))
const Settings = lazy(() => import('./pages/Settings'))
const Account = lazy(() => import('./pages/Account'))
const Tools = lazy(() => import('./pages/Tools'))
const MoleculeViewer = lazy(() => import('./pages/MoleculeViewer'))
const Federation = lazy(() => import('./pages/Federation'))
const Backups = lazy(() => import('./pages/Backups'))
const CmrRecord = lazy(() => import('./pages/CmrRecord'))
const Compare = lazy(() => import('./pages/eln/Compare'))
const Campaigns = lazy(() => import('./pages/screening/Campaigns'))
const SectionLanding = lazy(() => import('./pages/SectionLanding'))

export default function App() {
  // Fetching config first also sets the CSRF cookie needed for login.
  const config = useQuery({
    queryKey: ['config'],
    queryFn: () => api<InstanceConfig>('/api/config/'),
  })
  const session = useQuery({ queryKey: ['session'], queryFn: isLoggedIn, enabled: config.isSuccess })

  if (config.isPending || (config.isSuccess && session.isPending)) {
    return (
      <Center h="100vh">
        <Loader />
      </Center>
    )
  }
  if (config.isError) {
    return <Center h="100vh">Cannot reach the CheMTlab server.</Center>
  }

  const loggedIn = session.data === true
  return (
    <Routes>
      <Route
        path="/login"
        element={loggedIn ? <Navigate to="/" replace /> : <Login config={config.data} />}
      />
      <Route
        element={loggedIn ? <Layout config={config.data} /> : <Navigate to="/login" replace />}
      >
        <Route index element={<Dashboard />} />
        <Route path="section/:id" element={<SectionLanding />} />
        <Route path="projects" element={<Projects />} />
        <Route path="projects/ideas" element={<IdeasPage />} />
        <Route path="projects/today" element={<DailyWork />} />
        <Route path="projects/characterisation" element={<CharacterisationQueue />} />
        <Route path="projects/training" element={<TrainingPage />} />
        <Route path="projects/:id" element={<ProjectPage />} />
        {/* The lab books: abspace's navigation (side panel, open tabs, dashboard, Search, Lab Books, trash) */}
        <Route path="labbooks" element={<Navigate to="/eln?view=labbooks" replace />} />
        <Route path="labbooks/:id" element={<LabBookRedirect />} />
        <Route path="eln" element={<ElnLayout />}>
          <Route index element={<ElnPage />} />
          <Route path="print" element={<ExperimentsPrint />} />
          <Route path="settings" element={<Navigate to="/eln" replace />} />
          <Route path="compare" element={<Compare />} />
          <Route path="pathway/:id" element={<PathwayPage />} />
          <Route path=":id" element={<ExperimentPage />} />
        </Route>
        <Route path="pick/:id" element={<PickRound />} />
        <Route path="phone" element={<PhoneHome />} />
        <Route path="screening" element={<Campaigns />} />
        <Route path="screening/:id" element={<CampaignPage />} />
        <Route path="bio" element={<Registry />} />
        <Route path="bio/sequence" element={<SequenceBench />} />
        <Route path="plates" element={<PlateList />} />
        <Route path="plates/:id" element={<PlatePage />} />
        <Route path="inventory" element={<Inventory />} />
        <Route path="inventory/new" element={<NewContainer />} />
        <Route path="containers/:id" element={<ContainerDetail />} />
        <Route path="locations" element={<Locations />} />
        <Route path="import" element={<Import />} />
        <Route path="orders" element={<Orders />} />
        <Route path="people" element={<Users />} />
        <Route path="stocktake" element={<Stocktake />} />
        <Route path="instruments" element={<Instruments />} />
        <Route path="studio" element={<Studio />} />
        <Route path="search" element={<StructureSearch />} />
        <Route path="messages" element={<Messages />} />
        <Route path="labs" element={<LabMaps />} />
        <Route path="instance" element={<Instance />} />
        <Route path="tools" element={<Tools />} />
        <Route path="viewer" element={<MoleculeViewer />} />
        <Route path="settings" element={<Settings />} />
        <Route path="account" element={<Account />} />
        <Route path="network" element={<Federation />} />
        <Route path="backups" element={<Backups />} />
        <Route path="safety/cmr" element={<CmrRecord />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  )
}
