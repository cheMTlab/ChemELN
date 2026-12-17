import { ActionIcon, Anchor, Badge, Box, Button, Card, Checkbox, Group, MultiSelect, NumberInput, Select, Stack, Text, TextInput } from '@mantine/core'
import { IconStar, IconStarFilled } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'

import { api, post } from '../../api/client'
import type { ActivityKind, OrganizerProject, ProjectPerson, Task } from '../../api/generated'
import type { Page } from '../../api/types'
import { ROLE_LABELS, useApp } from '../../components/context'
import { fmtDate, notifyError } from '../../components/pickers'
import { todayIso } from './dayRules'
import { Linked } from './Linked'

const OPENS: Record<string, string> = {
  experiment: 'Open in my lab book',
  campaign: 'Open a screening campaign',
  calculation: 'Start in the Studio',
}

const PRIORITY = { 1: 'High', 2: 'Medium', 3: 'Low' } as const

/** The project's tasks: quick add (the kind is guessed from the title), tick off, star. */
export function TaskList({ project }: { project: OrganizerProject }) {
  const { me } = useApp()
  const qc = useQueryClient()
  const tasks = useQuery({
    queryKey: ['tasks', project.id],
    queryFn: () => api<Page<Task>>(`/api/organizer/tasks/?project=${project.id}&page_size=500`),
  })
  const people = useQuery({
    queryKey: ['project-people', project.id],
    queryFn: () => api<ProjectPerson[]>(`/api/organizer/projects/${project.id}/people/`),
    enabled: project.my_access !== 'read',
  })
  const kinds = useQuery({
    queryKey: ['kinds', project.group],
    queryFn: () => api<ActivityKind[]>(`/api/organizer/kinds/?group=${project.group}`),
    enabled: project.my_access !== 'read',
  })
  const [v, setV] = useState({ title: '', assignee: null as string | null, kind: null as string | null, hours: '' as number | '', due: '', priority: '2', depends_on: [] as string[], smiles: '', open_linked: true })
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['tasks'] })
    qc.invalidateQueries({ queryKey: ['today'] })
  }
  const add = useMutation({
    mutationFn: () =>
      post('/api/organizer/tasks/', {
        project: project.id,
        title: v.title,
        assignee: v.assignee,
        kind: v.kind,
        hours: v.hours === '' ? null : v.hours,
        due: v.due || null,
        priority: Number(v.priority),
        depends_on: v.depends_on,
        smiles: v.smiles.trim(),
        open_linked: v.open_linked,
      }),
    onSuccess: () => {
      setV({ ...v, title: '', hours: '', due: '', depends_on: [], smiles: '' })
      refresh()
    },
    onError: notifyError,
  })
  const done = useMutation({ mutationFn: (t: Task) => post(`/api/organizer/tasks/${t.id}/done/`, { done: t.status !== 'done' }), onSuccess: refresh, onError: notifyError })
  const openIt = useMutation({ mutationFn: (t: Task) => post(`/api/organizer/tasks/${t.id}/open/`, {}), onSuccess: refresh, onError: notifyError })
  const star = useMutation({ mutationFn: (t: Task) => post(`/api/organizer/tasks/${t.id}/star/`), onSuccess: refresh, onError: notifyError })
  const all = tasks.data?.results ?? []
  const open = all.filter((t) => t.status === 'open' || t.status === 'blocked')
  const closed = all.filter((t) => t.status === 'done' || t.status === 'cancelled')
  const assignable = (people.data ?? []).filter((p) => p.can_assign)
  const today = todayIso()
  const row = (t: Task) => {
    const mine = t.assignee === me?.id
    const late = t.due && t.status !== 'done' && t.due < today
    return (
      <Group key={t.id} justify="space-between" wrap="nowrap" py={4}>
        <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
          <Checkbox checked={t.status === 'done'} disabled={!mine && project.my_access !== 'manage' && t.assigned_by !== me?.id} onChange={() => done.mutate(t)} aria-label={`Done: ${t.title}`} />
          <Box style={{ minWidth: 0 }}>
            <Text size="sm" td={t.status === 'done' ? 'line-through' : undefined} truncate>{t.title}</Text>
            <Group gap={6}>
              <Text size="xs" c="dimmed">{t.assignee_name} · ~{t.estimated_hours} h{t.kind_name ? ` · ${t.kind_name}` : ''}</Text>
              {t.due && <Text size="xs" c={late ? 'red' : 'dimmed'}>due {fmtDate(t.due)}</Text>}
              {t.priority === 1 && <Badge size="xs" color="red" variant="light">High</Badge>}
              {(t.depends_on ?? []).length > 0 && t.status !== 'done' && <Badge size="xs" color="gray" variant="outline">waits for {(t.depends_on ?? []).length}</Badge>}
              {t.idea_title && <Text size="xs" c="dimmed">from an idea</Text>}
            </Group>
            <Linked task={t} size="xs" />
            {t.opens && !t.experiment && !t.campaign && !t.compute_job && !Object.keys(t.compute_draft ?? {}).length && t.status !== 'done' && (mine || t.assigned_by === me?.id) && (
              <Button size="compact-xs" variant="light" mt={2} onClick={() => openIt.mutate(t)} loading={openIt.isPending && openIt.variables?.id === t.id}>
                {OPENS[t.opens] ?? 'Open'}
              </Button>
            )}
          </Box>
        </Group>
        {mine && t.status !== 'done' && (
          <ActionIcon variant="subtle" color="yellow" aria-label="Must do today" onClick={() => star.mutate(t)}>
            {t.must_today === today ? <IconStarFilled size={16} /> : <IconStar size={16} />}
          </ActionIcon>
        )}
      </Group>
    )
  }
  return (
    <Stack>
      {project.my_access !== 'read' && (
        <Card padding="md">
          <Stack gap="xs">
            <Group align="end" wrap="wrap">
              <TextInput label="New task" placeholder="e.g. Column of crude 3" style={{ flex: 2, minWidth: 220 }} value={v.title} onChange={(e) => setV({ ...v, title: e.currentTarget.value })} onKeyDown={(e) => e.key === 'Enter' && v.title.trim() && add.mutate()} />
              <Select
                label="For"
                placeholder="Me"
                clearable
                w={190}
                data={assignable.filter((p) => p.id !== me?.id).map((p) => ({ value: p.id, label: `${p.name} (${ROLE_LABELS[p.role]})` }))}
                value={v.assignee}
                onChange={(a) => setV({ ...v, assignee: a })}
              />
              <Select label="Kind" placeholder="Guess from title" clearable w={190} data={(kinds.data ?? []).map((k) => ({ value: k.id, label: `${k.name} (${k.default_hours} h)` }))} value={v.kind} onChange={(k) => setV({ ...v, kind: k })} />
              <NumberInput label="Hours" placeholder="Kind's" min={0.25} step={0.25} w={90} value={v.hours} onChange={(n) => setV({ ...v, hours: n === '' ? '' : Number(n) })} />
              <TextInput label="Due" type="date" w={150} value={v.due} onChange={(e) => setV({ ...v, due: e.currentTarget.value })} />
              <Select label="Priority" w={110} data={Object.entries(PRIORITY).map(([value, label]) => ({ value, label }))} value={v.priority} onChange={(p) => p && setV({ ...v, priority: p })} />
            </Group>
            <Group align="end">
              <TextInput
                label="Structure"
                description="Optional: product of the experiment, molecule of the calculation"
                placeholder="SMILES"
                w={260}
                value={v.smiles}
                onChange={(e) => setV({ ...v, smiles: e.currentTarget.value })}
              />
              <Checkbox
                mb={8}
                label="Synthesis, Screening, Computation: open it in the lab book, screening or Studio"
                checked={v.open_linked}
                onChange={(e) => setV({ ...v, open_linked: e.currentTarget.checked })}
              />
            </Group>
            <Group align="end">
              <MultiSelect label="After" placeholder="Tasks it waits for" style={{ flex: 1 }} data={open.map((t) => ({ value: t.id, label: t.title }))} value={v.depends_on} onChange={(d) => setV({ ...v, depends_on: d })} clearable />
              <Button onClick={() => add.mutate()} disabled={!v.title.trim()} loading={add.isPending}>Add</Button>
            </Group>
          </Stack>
        </Card>
      )}
      <Card padding="md">
        <Group justify="space-between" mb="xs">
          <Text fw={600}>Open ({open.length})</Text>
          <Anchor component={Link} to="/projects/today" size="sm">Plan my day →</Anchor>
        </Group>
        {open.map(row)}
        {open.length === 0 && <Text size="sm" c="dimmed">No open tasks.</Text>}
      </Card>
      {closed.length > 0 && (
        <Card padding="md">
          <Text fw={600} mb="xs">Done ({closed.length})</Text>
          {closed.map(row)}
        </Card>
      )}
    </Stack>
  )
}
