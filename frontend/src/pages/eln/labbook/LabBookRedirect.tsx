// Old links to a lab book (/labbooks/<id>) open its cards in the Lab Book (/eln?view=labbook&notebook=CODE)
import { Center, Loader, Text } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { Navigate, useParams } from 'react-router-dom'

import { api } from '../../../api/client'
import type { Notebook } from '../../../api/modules'
import { NOTEBOOKS_VIEW, notebookViewUrl, VIEW_PARAM } from '../../../eln/views'

export default function LabBookRedirect() {
  const { id } = useParams()
  const nb = useQuery({ queryKey: ['notebook', id], queryFn: () => api<Notebook>(`/api/notebooks/${id}/`), retry: false })
  if (nb.data) return <Navigate to={notebookViewUrl(nb.data.code || nb.data.prefix)} replace />
  if (nb.isError) return <Navigate to={`/eln?${VIEW_PARAM}=${NOTEBOOKS_VIEW}`} replace />
  return <Center py="xl">{nb.isPending ? <Loader size="sm" /> : <Text>Lab book not found</Text>}</Center>
}
