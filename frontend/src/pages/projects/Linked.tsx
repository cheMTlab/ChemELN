import { Anchor, Badge, Group, Text } from '@mantine/core'
import { IconListCheck } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'

import { api } from '../../api/client'
import type { Task } from '../../api/generated'
import type { Page } from '../../api/types'

const mono = 'ui-monospace, Menlo, monospace'
const words = (s?: string | null) => (s ? s.replace('_', ' ') : '')

/** What a task points at elsewhere: its experiment, screening campaign or calculation. */
export function Linked({ task: t, size = 'sm' }: { task: Task; size?: 'xs' | 'sm' }) {
  const draft = (t.compute_draft ?? {}) as { kind?: string; smiles?: string }
  return (
    <>
      {t.experiment && (
        <Text size={size}>
          Experiment <Anchor component={Link} to={`/eln/${t.experiment}`} ff={mono}>{t.experiment_code}</Anchor>
          {t.experiment_status ? ` (${words(t.experiment_status)})` : ''}
        </Text>
      )}
      {t.campaign && (
        <Text size={size}>
          Screening <Anchor component={Link} to={`/screening/${t.campaign}`}>{t.campaign_title}</Anchor>
          {t.campaign_status ? ` (${words(t.campaign_status)})` : ''}
        </Text>
      )}
      {t.compute_job && (
        <Text size={size}>
          Calculation in the <Anchor component={Link} to="/studio">Studio</Anchor> ({words(t.compute_status)})
        </Text>
      )}
      {!t.compute_job && draft.kind && (
        <Text size={size} c="dimmed">
          Calculation {draft.kind} drafted{draft.smiles ? ', not started' : ': no structure yet, set it up in the '}
          {!draft.smiles && <Anchor component={Link} to="/studio">Studio</Anchor>}
        </Text>
      )}
    </>
  )
}

/** On an experiment or a campaign: the project tasks (and ideas) it belongs to. */
export function TasksAbout({ experiment, campaign }: { experiment?: string; campaign?: string }) {
  const q = experiment ? `experiment=${experiment}` : `campaign=${campaign}`
  const tasks = useQuery({
    queryKey: ['tasks', 'about', q],
    queryFn: () => api<Page<Task>>(`/api/organizer/tasks/?${q}&page_size=20`),
    enabled: !!(experiment || campaign),
    retry: false,
  })
  const rows = tasks.data?.results ?? []
  if (!rows.length) return null
  return (
    <Group gap="xs" wrap="wrap">
      <IconListCheck size={16} color="var(--mantine-color-dimmed)" />
      {rows.map((t) => (
        <Group key={t.id} gap={4} wrap="nowrap">
          <Anchor component={Link} to={`/projects/${t.project}?tab=${t.idea ? 'ideas' : 'tasks'}${t.idea ? `&idea=${t.idea}` : ''}`} size="sm">
            {t.project_name}: {t.title}
          </Anchor>
          <Badge size="xs" variant="light" color={t.status === 'done' ? 'green' : 'blue'}>{t.assignee_name} · {words(t.status)}</Badge>
          {t.idea_title && <Text size="xs" c="dimmed">from an idea</Text>}
        </Group>
      ))}
    </Group>
  )
}
