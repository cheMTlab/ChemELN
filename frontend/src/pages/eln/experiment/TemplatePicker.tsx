// "Start from a template" on a new (draft, still empty) experiment: the template fills the title, procedure and
// reagent rows (POST /api/experiments/<id>/apply-template/), then the page shows the filled experiment.
import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'

import { api, post } from '../../../api/client'
import type { Page } from '../../../api/types'
import { messageOf } from './ui'

type Template = { id: string; name: string; description?: string }

export const TEMPLATES_KEY = 'experiment-templates'

export default function TemplatePicker({ experimentId, onApplied }: {
  experimentId: string
  onApplied: () => void
}) {
  const id = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const templates = useQuery({
    queryKey: [TEMPLATES_KEY],
    queryFn: ({ signal }) => api<Page<Template> | Template[]>('/api/experiment-templates/?page_size=200', { signal }),
    staleTime: 60_000,
  })
  const list = Array.isArray(templates.data) ? templates.data : templates.data?.results ?? []
  if (!list.length) return null

  async function apply(template: string) {
    if (!template || busy) return
    setBusy(true)
    setError(null)
    try {
      await post(`/api/experiments/${experimentId}/apply-template/`, { template })
      onApplied()
    } catch (err) {
      setError(`Template not applied: ${messageOf(err)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <p className="experiment-template no-print">
      <label htmlFor={`${id}-template`}>Start from a template:</label>{' '}
      <select id={`${id}-template`} value="" disabled={busy} onChange={(e) => void apply(e.target.value)}
        title="Fills the title, procedure and reagent rows of this empty experiment">
        <option value="">{busy ? 'Applying…' : 'Choose a template…'}</option>
        {list.map((t) => <option key={t.id} value={t.id} title={t.description}>{t.name}</option>)}
      </select>
      {error && <span className="error" role="alert"> {error}</span>}
    </p>
  )
}
