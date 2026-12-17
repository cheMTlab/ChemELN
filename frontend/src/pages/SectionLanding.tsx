import { Navigate, useParams } from 'react-router-dom'

import { useApp } from '../components/context'
import { sectionHome, visibleSections } from '../components/nav'

/** Old section links (/section/:id) open the section's home page: its pages are the tiles under the top bar. */
export default function SectionLanding() {
  const { id } = useParams()
  const { config, me } = useApp()
  if (!me) return null
  const section = visibleSections(config, me).find((s) => s.id === id)
  return <Navigate to={section ? sectionHome(section) : '/'} replace />
}
