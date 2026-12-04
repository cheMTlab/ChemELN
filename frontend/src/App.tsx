import { Center, Loader } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { Navigate, Route, Routes } from 'react-router-dom'

import { isLoggedIn } from './api/auth'
import { api, type InstanceConfig } from './api/client'
import Layout from './components/Layout'
import Users from './pages/admin/Users'
import { PlateList, PlatePage } from './pages/bio/Plates'
import Registry from './pages/bio/Registry'
import ContainerDetail from './pages/ContainerDetail'
import Dashboard from './pages/Dashboard'
import ExperimentPage from './pages/eln/ExperimentPage'
import LabBooks, { LabBookPage } from './pages/eln/LabBooks'
import Notebook from './pages/eln/Notebook'
import Import from './pages/Import'
import Instruments from './pages/Instruments'
import Inventory from './pages/Inventory'
import Locations from './pages/Locations'
import Login from './pages/Login'
import NewContainer from './pages/NewContainer'
import Orders from './pages/orders/Orders'
import CampaignPage from './pages/screening/CampaignPage'
import Stocktake from './pages/Stocktake'
import Studio from './pages/Studio'
import StructureSearch from './pages/StructureSearch'
import Messages from './pages/Messages'
import LabMaps from './pages/LabMaps'
import Instance from './pages/Instance'
import Settings from './pages/Settings'
import Tools from './pages/Tools'
import Federation from './pages/Federation'
import CmrRecord from './pages/CmrRecord'
import Compare from './pages/eln/Compare'
import Campaigns from './pages/screening/Campaigns'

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
        <Route path="labbooks" element={<LabBooks />} />
        <Route path="labbooks/:id" element={<LabBookPage />} />
        <Route path="eln" element={<Notebook />} />
        <Route path="eln/compare" element={<Compare />} />
        <Route path="eln/:id" element={<ExperimentPage />} />
        <Route path="screening" element={<Campaigns />} />
        <Route path="screening/:id" element={<CampaignPage />} />
        <Route path="bio" element={<Registry />} />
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
        <Route path="settings" element={<Settings />} />
        <Route path="network" element={<Federation />} />
        <Route path="safety/cmr" element={<CmrRecord />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  )
}
