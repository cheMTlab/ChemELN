/** What each role sees first (docs/project-organizer.md §1): the PI an overview of every open
 * project; PostDocs and PhDs their day, projects, ideas and characterisation queue; students
 * a simple view of their day, tasks and training. */
import { Anchor, Badge, Box, Button, Card, Checkbox, Group, Modal, Progress, SimpleGrid, Stack, Text, Title } from '@mantine/core'
import { LineChart } from '@mantine/charts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'

import { api, post } from '../../api/client'
import type { CharRequest, Idea, OrganizerProject, Schemas, Task } from '../../api/generated'
import type { Page } from '../../api/types'
import { isStudentOnly, useApp } from '../../components/context'
import { copyRich } from '../eln/Characterisation'
import { fmtDate, notifyError } from '../../components/pickers'
import { TodayWidget } from './DailyWork'
import { HEALTH_COLOR } from './progress'

type Pending = { id: string; code: string; title: string; owner: string; project: string; project_name: string }
type TrainingStatus = Schemas['TrainingStatus']

/** The kind of home: 'pi' if PI anywhere, 'student' if only a student, else 'researcher'. */
export function homeKind(me: ReturnType<typeof useApp>['me']): 'pi' | 'student' | 'researcher' | null {
  if (!me) return null
  if (isStudentOnly(me)) return 'student'
  if (me.memberships.some((m) => m.role === 'pi')) return 'pi'
  if (me.memberships.some((m) => m.role === 'postdoc' || m.role === 'phd')) return 'researcher'
  return null
}

export function RoleHome() {
  const { me } = useApp()
  const kind = homeKind(me)
  if (kind === 'pi') return <PiHome />
  if (kind === 'student') return <StudentHome />
  if (kind === 'researcher') return <ResearcherHome />
  return null
}

function ProjectMini({ p }: { p: OrganizerProject }) {
  return (
    <Card component={Link} to={`/projects/${p.id}`} withBorder radius="lg" padding="sm" style={{ borderTop: `3px solid ${p.color || '#adb5bd'}` }}>
      <Group justify="space-between" wrap="nowrap">
        <Text fw={600} size="sm" truncate>{p.name}</Text>
        <Text fw={700}>{p.progress.percent}%</Text>
      </Group>
      <Progress value={p.progress.percent} size="xs" mt={4} color={p.color || 'blue'} />
      <Group gap={4} mt={6}>
        <Badge size="xs" variant="light" color={HEALTH_COLOR[p.progress.health.level]}>{p.progress.health.label}</Badge>
        {p.progress.signals.map((s) => <Badge key={s} size="xs" variant="outline" color="orange">{s}</Badge>)}
      </Group>
    </Card>
  )
}

function PendingApprovals() {
  const pending = useQuery({ queryKey: ['approvals', 'pending'], queryFn: () => api<Pending[]>('/api/organizer/approvals/pending/') })
  const qc = useQueryClient()
  const approve = useMutation({
    mutationFn: (id: string) => post('/api/organizer/approvals/', { experiment: id }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['approvals'] }),
    onError: notifyError,
  })
  if (!pending.data?.length) return null
  return (
    <Card withBorder radius="lg" padding="md">
      <Text fw={600} mb={6}>Procedures to approve</Text>
      <Stack gap={4}>
        {pending.data.map((e) => (
          <Group key={e.id} justify="space-between" wrap="nowrap">
            <Text size="sm" truncate>
              <Anchor component={Link} to={`/eln/${e.id}`} ff="ui-monospace, Menlo, monospace">{e.code}</Anchor> {e.title} · {e.owner} · {e.project_name}
            </Text>
            <Button size="compact-xs" onClick={() => approve.mutate(e.id)} loading={approve.isPending}>Approve</Button>
          </Group>
        ))}
      </Stack>
    </Card>
  )
}

function PiHome() {
  const list = useQuery({ queryKey: ['organizer-projects', 'active'], queryFn: () => api<Page<OrganizerProject>>('/api/organizer/projects/?status=active&page_size=100') })
  const ideas = useQuery({ queryKey: ['ideas', 'to_me', 'open'], queryFn: () => api<Page<Idea>>('/api/organizer/ideas/?box=to_me&status=proposed,discussing&page_size=1') })
  return (
    <Stack gap="md">
      <Group justify="space-between">
        <Text fz={22} fw={600}>Projects</Text>
        <Group gap="md">
          {!!ideas.data?.count && <Anchor component={Link} to="/projects/ideas">{ideas.data.count} idea{ideas.data.count > 1 ? 's' : ''} waiting for you</Anchor>}
          <Anchor component={Link} to="/projects">All projects →</Anchor>
        </Group>
      </Group>
      <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="md">
        {(list.data?.results ?? []).map((p) => <ProjectMini key={p.id} p={p} />)}
      </SimpleGrid>
      {list.data?.count === 0 && <Text c="dimmed">No active projects. <Anchor component={Link} to="/projects">Create one</Anchor>.</Text>}
      <PendingApprovals />
    </Stack>
  )
}

function ResearcherHome() {
  const list = useQuery({ queryKey: ['organizer-projects', 'mine'], queryFn: () => api<Page<OrganizerProject>>('/api/organizer/projects/?mine=1&status=active&page_size=50') })
  const ideas = useQuery({ queryKey: ['ideas', 'to_me', 'open'], queryFn: () => api<Page<Idea>>('/api/organizer/ideas/?box=to_me&status=proposed,discussing&page_size=1') })
  const queue = useQuery({ queryKey: ['char-requests', 'me', 'count'], queryFn: () => api<Page<CharRequest>>('/api/organizer/char-requests/?assignee=me&status=open,in_progress,file_received&page_size=1') })
  return (
    <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="md">
      <TodayWidget />
      <Stack gap="md">
        <Card withBorder radius="lg" padding="md">
          <Group justify="space-between" mb={6}>
            <Text fw={600}>My projects</Text>
            <Group gap="md">
              <Anchor component={Link} to="/projects/ideas" size="sm">Ideas{ideas.data?.count ? ` (${ideas.data.count} for me)` : ''}</Anchor>
              <Anchor component={Link} to="/projects/characterisation" size="sm">Characterisation{queue.data?.count ? ` (${queue.data.count})` : ''}</Anchor>
            </Group>
          </Group>
          <Stack gap={6}>
            {(list.data?.results ?? []).map((p) => <ProjectMini key={p.id} p={p} />)}
            {list.data?.count === 0 && <Text size="sm" c="dimmed">Your PI has not assigned you to a project yet.</Text>}
          </Stack>
        </Card>
        <PendingApprovals />
      </Stack>
    </SimpleGrid>
  )
}

function StudentHome() {
  const tasks = useQuery({ queryKey: ['tasks', 'mine'], queryFn: () => api<Page<Task>>('/api/organizer/tasks/?assignee=me&status=open,blocked&page_size=50') })
  return (
    <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="md">
      <Stack gap="md">
        <TodayWidget />
        <Card withBorder radius="lg" padding="md">
          <Text fw={600} mb={6}>My tasks</Text>
          <Stack gap={4}>
            {(tasks.data?.results ?? []).map((t) => (
              <Group key={t.id} justify="space-between" wrap="nowrap">
                <Box style={{ minWidth: 0 }}>
                  <Text size="sm" truncate>{t.title}</Text>
                  <Text size="xs" c="dimmed">{t.project_name}{t.due ? ` · due ${fmtDate(t.due)}` : ''}</Text>
                </Box>
                {t.experiment && <Anchor component={Link} to={`/eln/${t.experiment}`} size="xs">procedure {t.experiment_code}</Anchor>}
              </Group>
            ))}
            {tasks.data?.count === 0 && <Text size="sm" c="dimmed">No tasks for you right now.</Text>}
          </Stack>
        </Card>
      </Stack>
      <TrainingCard />
    </SimpleGrid>
  )
}

/** My training and safety checklist (students; others where the PI asked for it). */
export function TrainingCard() {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['training', 'mine'], queryFn: () => api<TrainingStatus[]>('/api/organizer/training/mine/') })
  const tick = useMutation({
    mutationFn: ({ id, done }: { id: string; done: boolean }) => post(`/api/organizer/training/${id}/done/`, { done }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['training'] }),
    onError: notifyError,
  })
  const rows = list.data ?? []
  if (!rows.length) return null
  const done = rows.filter((r) => r.done_on).length
  return (
    <Card withBorder radius="lg" padding="md">
      <Group justify="space-between" mb={6}>
        <Text fw={600}>Training and safety</Text>
        <Text size="sm" c="dimmed">{done} of {rows.length}</Text>
      </Group>
      <Progress value={(100 * done) / rows.length} size="sm" mb="sm" color="teal" />
      <Stack gap={6}>
        {rows.map((r) => (
          <Group key={r.item.id} justify="space-between" wrap="nowrap" align="start">
            <Checkbox
              checked={!!r.done_on}
              onChange={() => tick.mutate({ id: r.item.id, done: !r.done_on })}
              label={
                <Box>
                  <Text size="sm">{r.item.title} {r.item.kind === 'safety' && <Badge size="xs" color="red" variant="light">safety</Badge>}</Text>
                  {r.item.link && <Anchor href={r.item.link} target="_blank" rel="noreferrer" size="xs">open</Anchor>}
                </Box>
              }
            />
            <Text size="xs" c="dimmed">{r.done_on ? `${fmtDate(r.done_on)}${r.signed_off_by ? ` · signed ${r.signed_off_by}` : ''}` : ''}</Text>
          </Group>
        ))}
      </Stack>
    </Card>
  )
}

/** Project overview extras: trend, health signals, screening, weekly report. */
export function OverviewExtras({ project }: { project: OrganizerProject }) {
  const hist = useQuery({ queryKey: ['history', project.id], queryFn: () => api<{ date: string; percent: number }[]>(`/api/organizer/projects/${project.id}/history/`) })
  const screens = useQuery({ queryKey: ['screens', project.id], queryFn: () => api<Schemas['ScreenSummary'][]>(`/api/organizer/projects/${project.id}/screens/`) })
  const [report, setReport] = useState<string | null>(null)
  const loadReport = useMutation({
    mutationFn: () => api<{ markdown: string }>(`/api/organizer/projects/${project.id}/report/`),
    onSuccess: (r) => setReport(r.markdown),
    onError: notifyError,
  })
  const points = hist.data ?? []
  return (
    <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg">
      <Card padding="lg">
        <Group justify="space-between" mb="xs">
          <Text fw={600}>Trend</Text>
          <Button size="compact-sm" variant="default" onClick={() => loadReport.mutate()} loading={loadReport.isPending}>Weekly report</Button>
        </Group>
        {project.progress.signals.map((s) => <Badge key={s} variant="outline" color="orange" mr={4} mb={4}>{s}</Badge>)}
        {points.length > 1 ? (
          <LineChart h={160} data={points} dataKey="date" series={[{ name: 'percent', color: 'blue.6', label: '%' }]} yAxisProps={{ domain: [0, 100] }} curveType="monotone" withDots={false} />
        ) : (
          <Text size="sm" c="dimmed">The trend fills in day by day (one point a day).</Text>
        )}
      </Card>
      <Card padding="lg">
        <Text fw={600} mb="xs">Screening</Text>
        <Stack gap={6}>
          {(screens.data ?? []).map((s) => (
            <Box key={s.id}>
              <Anchor component={Link} to={`/screening/${s.id}`} size="sm">{s.title}</Anchor>
              <Text size="xs" c="dimmed">
                {s.done} of {s.runs} runs
                {s.best != null ? ` · best ${s.response} ${s.best} at ${Object.entries(s.best_factors).map(([k, v]) => `${k} ${String(v)}`).join(', ')}` : ''}
              </Text>
            </Box>
          ))}
          {screens.data?.length === 0 && <Text size="sm" c="dimmed">No screening campaigns in this project.</Text>}
        </Stack>
      </Card>
      <Modal opened={report !== null} onClose={() => setReport(null)} title="Weekly report" size="lg">
        <Stack>
          <Box component="pre" style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 14 }}>{report}</Box>
          <Group>
            <Button onClick={() => report && copyRich(report, `<pre>${report}</pre>`)}>Copy</Button>
          </Group>
        </Stack>
      </Modal>
    </SimpleGrid>
  )
}

export function TrainingPage() {
  return (
    <Stack gap="lg" maw={760}>
      <Title order={1} fz={32}>Training and safety</Title>
      <TrainingCard />
      <Text size="sm" c="dimmed">Your PI keeps this checklist; your supervisor signs off what you have done.</Text>
    </Stack>
  )
}
