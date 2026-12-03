/** Link a calculation (with its workflow and reaction) to an experiment in your lab book. */
import { ActionIcon, Anchor, Button, Group, Select, Text, Tooltip } from '@mantine/core'
import { IconNotebook, IconX } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'

import { api, post } from '../../api/client'
import type { ComputeJob, ExperimentSummary } from '../../api/modules'
import type { Page } from '../../api/types'
import { notifyError, notifyOk } from '../../components/pickers'

export default function LabBookLink({ job, compact = false }: { job: ComputeJob; compact?: boolean }) {
  const qc = useQueryClient()
  const [picking, setPicking] = useState(false)
  const [q, setQ] = useState('')
  const exps = useQuery({
    queryKey: ['my-experiments', q],
    queryFn: () => api<Page<ExperimentSummary>>(`/api/experiments/?mine=1&page_size=50${q ? `&q=${encodeURIComponent(q)}` : ''}`),
    enabled: picking,
  })
  const link = useMutation({
    mutationFn: (experiment: string | null) => post<{ linked: number; experiment_code: string | null }>(`/api/compute-jobs/${job.id}/link/`, { experiment }),
    onSuccess: (r) => {
      notifyOk(r.experiment_code ? `${r.linked} calculation${r.linked > 1 ? 's' : ''} linked to ${r.experiment_code}` : 'Unlinked from the lab book')
      setPicking(false)
      qc.invalidateQueries({ queryKey: ['compute-jobs'] })
    },
    onError: notifyError,
  })
  if (job.experiment && !picking) {
    return (
      <Group gap={6} wrap="nowrap">
        <IconNotebook size={14} color="#0071e3" />
        <Text size="xs">Lab book: <Anchor component={Link} to={`/eln/${job.experiment}`} size="xs" fw={600}>{job.experiment_code}</Anchor>{!compact && job.experiment_title ? ` · ${job.experiment_title}` : ''}</Text>
        <Tooltip label="Unlink"><ActionIcon size="xs" variant="subtle" color="gray" loading={link.isPending} onClick={() => link.mutate(null)} aria-label="Unlink from the lab book"><IconX size={12} /></ActionIcon></Tooltip>
      </Group>
    )
  }
  if (!picking) {
    return <Button size="compact-xs" variant="subtle" leftSection={<IconNotebook size={12} />} onClick={() => setPicking(true)} style={{ alignSelf: 'flex-start' }}>Add to lab book</Button>
  }
  return (
    <Group gap="xs" align="end" wrap="nowrap">
      <Select size="xs" style={{ flex: 1 }} label="Experiment in your lab book (with this whole workflow / reaction)" searchable autoFocus
        placeholder={exps.isLoading ? 'loading…' : 'type a code or title'} nothingFoundMessage="No experiment found"
        onSearchChange={setQ} filter={({ options }) => options}
        data={(exps.data?.results ?? []).map((e) => ({ value: e.id, label: `${e.code} · ${e.title}` }))}
        onChange={(v) => v && link.mutate(v)} />
      <Button size="xs" variant="subtle" color="gray" onClick={() => setPicking(false)}>Cancel</Button>
    </Group>
  )
}
