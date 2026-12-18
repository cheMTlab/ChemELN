import {
  ActionIcon,
  Alert,
  Anchor,
  Avatar,
  Badge,
  Box,
  Button,
  Card,
  ColorInput,
  Group,
  Modal,
  NumberInput,
  Progress,
  RingProgress,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Table,
  Tabs,
  Text,
  TextInput,
  Textarea,
  Title,
  Tooltip,
} from '@mantine/core'
import { IconFolders, IconPlus, IconSettings, IconTrash } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'

import { api, del, patch, post } from '../../api/client'
import type { OrganizerProject, ProjectMember, ProjectProfilePatch } from '../../api/generated'
import type { ExperimentSummary, Member } from '../../api/modules'
import type { Page } from '../../api/types'
import { isPi, isPiAnywhere, ROLE_LABELS, useApp } from '../../components/context'
import { fmtDate, notifyError, notifyOk, StatusBadge } from '../../components/pickers'
import { IdeaBoard } from './Ideas'
import { ImportLabOrganizer } from './ImportLabOrganizer'
import { TaskList } from './Tasks'
import { CompoundBoard, ScopeView } from './CompoundBoard'
import { LiteraturePanel } from './Extras'
import { SubmissionPanel } from './Submission'
import { OverviewExtras } from './RoleHome'
import { daysLeft, HEALTH_COLOR, sortProjects, STATUS_LABEL } from './progress'

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()

function HealthBadge({ p }: { p: OrganizerProject }) {
  const h = p.progress.health
  return (
    <Badge variant="light" color={HEALTH_COLOR[h.level]}>
      {h.label}
    </Badge>
  )
}

function DeadlineText({ deadline }: { deadline: string | null }) {
  const d = daysLeft(deadline)
  if (d === null) return null
  return (
    <Text size="xs" c={d < 0 ? 'red' : 'dimmed'}>
      {d < 0 ? `${-d} d past deadline` : d === 0 ? 'deadline today' : `${d} d to deadline`} ({fmtDate(deadline)})
    </Text>
  )
}

/** /projects: every project the user can see, with progress and health. */
export default function Projects() {
  const { me } = useApp()
  const nav = useNavigate()
  const [scope, setScope] = useState('active')
  const [creating, setCreating] = useState(false)
  const [importing, setImporting] = useState(false)
  const list = useQuery({
    queryKey: ['organizer-projects', scope],
    queryFn: () =>
      api<Page<OrganizerProject>>(
        `/api/organizer/projects/?page_size=200${scope === 'active' ? '&status=active' : ''}${scope === 'mine' ? '&mine=1' : ''}`,
      ),
  })
  const projects = sortProjects(list.data?.results ?? [])
  return (
    <Stack gap="xl">
      <Group justify="space-between" align="end">
        <div>
          <Title order={1} fz={32}>Dashboard project</Title>
          <Text c="dimmed">How far along each research project is, and who works on it.</Text>
        </div>
        <Group>
          <SegmentedControl
            value={scope}
            onChange={setScope}
            data={[
              { value: 'active', label: 'Active' },
              { value: 'mine', label: 'Mine' },
              { value: 'all', label: 'All' },
            ]}
          />
          <Button variant="default" onClick={() => setImporting(true)}>Import from Lab Organizer</Button>
          {isPiAnywhere(me) && (
            <Button leftSection={<IconPlus size={16} />} onClick={() => setCreating(true)}>
              New project
            </Button>
          )}
        </Group>
      </Group>
      <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="lg">
        {projects.map((p) => (
          <Card
            key={p.id}
            component={Link}
            to={`/projects/${p.id}`}
            padding="lg"
            style={{ borderTop: `4px solid ${p.color || '#adb5bd'}`, opacity: p.status === 'archived' ? 0.7 : 1 }}
          >
            <Group justify="space-between" align="start" wrap="nowrap">
              <div style={{ minWidth: 0 }}>
                <Text fw={600} truncate>{p.name}</Text>
                <Text size="xs" c="dimmed">
                  {[p.code, p.group_name].filter(Boolean).join(' · ')}
                </Text>
              </div>
              <Text fz={26} fw={700} lh={1}>{p.progress.percent}%</Text>
            </Group>
            <Progress value={p.progress.percent} color={p.color || 'blue'} mt="sm" size="sm" />
            <Group mt="md" justify="space-between" align="center">
              <Group gap={6}>
                <HealthBadge p={p} />
                {p.status === 'on_hold' && p.progress.health.level !== 'muted' && <Badge variant="outline" color="gray">{STATUS_LABEL[p.status]}</Badge>}
              </Group>
              <Avatar.Group spacing="xs">
                {p.members.slice(0, 4).map((m) => (
                  <Tooltip key={m.id} label={m.user_name}>
                    <Avatar size="sm" radius="xl" color="apple">{initials(m.user_name)}</Avatar>
                  </Tooltip>
                ))}
                {p.members.length > 4 && <Avatar size="sm" radius="xl">+{p.members.length - 4}</Avatar>}
              </Avatar.Group>
            </Group>
            <Group mt="xs" justify="space-between">
              <Text size="xs" c="dimmed">{p.experiment_count} experiments</Text>
              <DeadlineText deadline={p.deadline} />
            </Group>
          </Card>
        ))}
      </SimpleGrid>
      {list.isSuccess && projects.length === 0 && (
        <Card>
          <Stack align="center" py="xl">
            <IconFolders size={40} color="#aeaeb2" />
            <Text c="dimmed">No projects here yet.</Text>
            {isPiAnywhere(me) ? (
              <Button onClick={() => setCreating(true)}>Create the first one</Button>
            ) : (
              <Text size="sm" c="dimmed">Your PI creates projects and assigns people to them.</Text>
            )}
          </Stack>
        </Card>
      )}
      <ImportLabOrganizer opened={importing} onClose={() => setImporting(false)} />
      <NewProject opened={creating} onClose={() => setCreating(false)} onDone={(id) => nav(`/projects/${id}`)} />
    </Stack>
  )
}

function NewProject({ opened, onClose, onDone }: { opened: boolean; onClose: () => void; onDone: (id: string) => void }) {
  const { me } = useApp()
  const groups = (me?.memberships ?? []).filter((m) => isPi(me, m.group_id))
  const [v, setV] = useState<{ group: string | null; name: string; code: string; description: string }>({ group: groups[0]?.group_id ?? null, name: '', code: '', description: '' })
  const qc = useQueryClient()
  const create = useMutation({
    mutationFn: () => post<{ id: string }>('/api/projects/', v),
    onSuccess: (p) => {
      qc.invalidateQueries({ queryKey: ['organizer-projects'] })
      onClose()
      onDone(p.id)
    },
    onError: notifyError,
  })
  return (
    <Modal opened={opened} onClose={onClose} title="New project">
      <Stack>
        {groups.length > 1 && (
          <Select
            label="Group"
            data={groups.map((g) => ({ value: g.group_id, label: g.group_name }))}
            value={v.group}
            onChange={(g) => setV({ ...v, group: g })}
          />
        )}
        <TextInput label="Name" required value={v.name} onChange={(e) => setV({ ...v, name: e.currentTarget.value })} />
        <TextInput label="Code" description="Short, e.g. CPA" value={v.code} onChange={(e) => setV({ ...v, code: e.currentTarget.value })} />
        <Textarea label="Description" autosize minRows={2} value={v.description} onChange={(e) => setV({ ...v, description: e.currentTarget.value })} />
        <Button onClick={() => create.mutate()} loading={create.isPending} disabled={!v.name || !v.group}>
          Create
        </Button>
      </Stack>
    </Modal>
  )
}

/** /projects/:id: progress breakdown, health, members and experiments of one project. */
export function ProjectPage() {
  const { id } = useParams()
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') ?? 'overview'
  const setTab = (t: string | null) => {
    const next = new URLSearchParams(params)
    next.set('tab', t ?? 'overview')
    next.delete('idea')
    setParams(next, { replace: true })
  }
  const [editing, setEditing] = useState(false)
  const project = useQuery({
    queryKey: ['organizer-project', id],
    queryFn: () => api<OrganizerProject>(`/api/organizer/projects/${id}/`),
  })
  const exps = useQuery({
    queryKey: ['experiments', 'project', id],
    queryFn: () => api<Page<ExperimentSummary>>(`/api/experiments/?project=${id}&page_size=50`),
  })
  const p = project.data
  if (project.isError) return <Alert color="red">This project does not exist or you cannot see it.</Alert>
  if (!p) return null
  const manage = p.my_access === 'manage'
  const pr = p.progress
  return (
    <Stack gap="xl">
      <Group justify="space-between" align="start">
        <Group align="center" gap="lg">
          <RingProgress
            size={96}
            thickness={9}
            roundCaps
            sections={[{ value: pr.percent, color: p.color || 'blue' }]}
            label={<Text ta="center" fw={700} fz={20}>{pr.percent}%</Text>}
          />
          <div>
            <Anchor component={Link} to="/projects" size="sm" c="dimmed">Dashboard project</Anchor>
            <Title order={1} fz={30}>{p.name}</Title>
            <Group gap={6} mt={4}>
              <HealthBadge p={p} />
              {pr.health.level !== 'muted' && <Badge variant="outline" color="gray">{STATUS_LABEL[p.status ?? 'active']}</Badge>}
              {p.code && <Badge variant="light" color="gray" ff="ui-monospace, Menlo, monospace">{p.code}</Badge>}
              <Text size="sm" c="dimmed">{p.group_name}</Text>
            </Group>
          </div>
        </Group>
        {manage && (
          <Button variant="default" leftSection={<IconSettings size={16} />} onClick={() => setEditing(true)}>
            Settings
          </Button>
        )}
      </Group>
      {(p.goal || p.description) && <Text style={{ whiteSpace: 'pre-wrap' }}>{p.goal || p.description}</Text>}

      {p.timeline.sealed && (
        <Alert color="gray" variant="light">
          Signed and archived by {p.timeline.signed_by} on {fmtDate(p.timeline.signed_at)}: nothing in this project changes any more.
        </Alert>
      )}
      <Tabs value={tab} onChange={setTab} keepMounted={false}>
        <Tabs.List mb="lg">
          <Tabs.Tab value="overview">Overview</Tabs.Tab>
          <Tabs.Tab value="tasks">Tasks</Tabs.Tab>
          <Tabs.Tab value="compounds">Compounds</Tabs.Tab>
          <Tabs.Tab value="scope">Scope</Tabs.Tab>
          <Tabs.Tab value="literature">Literature</Tabs.Tab>
          <Tabs.Tab value="submission">Submission</Tabs.Tab>
          <Tabs.Tab value="people">People</Tabs.Tab>
          <Tabs.Tab value="ideas">Ideas</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="scope"><ScopeView project={p} /></Tabs.Panel>
        <Tabs.Panel value="literature"><LiteraturePanel project={p} /></Tabs.Panel>
        <Tabs.Panel value="compounds"><CompoundBoard project={p} /></Tabs.Panel>
        <Tabs.Panel value="submission"><SubmissionPanel project={p} /></Tabs.Panel>
        <Tabs.Panel value="people"><Members project={p} /></Tabs.Panel>
        <Tabs.Panel value="tasks">
          <TaskList project={p} />
        </Tabs.Panel>
        <Tabs.Panel value="ideas">
          <IdeaBoard project={p} />
        </Tabs.Panel>
        <Tabs.Panel value="overview">
      <Stack gap="xl">
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg">
        <Card padding="lg">
          <Text fw={600} mb="sm">Progress</Text>
          {pr.override && (
            <Alert color="blue" variant="light" mb="sm">
              Set to {pr.override.percent}% by {pr.override.by}
              {pr.override.note ? `: ${pr.override.note}` : ''}. Computed from the data: {pr.computed_percent}%.
            </Alert>
          )}
          <Stack gap="sm">
            {pr.parts.map((part) => (
              <div key={part.key}>
                <Group justify="space-between">
                  <Text size="sm">
                    {part.label}
                    {!part.weight && <Text span size="xs" c="dimmed"> (not counted)</Text>}
                  </Text>
                  <Text size="sm" c="dimmed">
                    {part.percent === null || part.percent === undefined ? '—' : `${part.done} of ${part.total} · ${part.percent}%`}
                  </Text>
                </Group>
                <Progress value={part.percent ?? 0} size="sm" color={part.weight ? p.color || 'blue' : 'gray'} />
              </div>
            ))}
          </Stack>
          <Group mt="md" gap="lg">
            <Text size="xs" c="dimmed">
              Last activity {pr.days_since_activity === 0 ? 'today' : `${pr.days_since_activity} d ago`}
            </Text>
            <DeadlineText deadline={p.deadline} />
          </Group>
        </Card>
        <Timeline project={p} />
      </SimpleGrid>
      <OverviewExtras project={p} />

      <Card padding="lg">
        <Text fw={600} mb="sm">Experiments</Text>
        {exps.data?.results.length ? (
          <Table.ScrollContainer minWidth={560}>
            <Table highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Code</Table.Th>
                  <Table.Th>Title</Table.Th>
                  <Table.Th>Author</Table.Th>
                  <Table.Th>Status</Table.Th>
                  <Table.Th>Yield</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {exps.data.results.map((e) => (
                  <Table.Tr key={e.id}>
                    <Table.Td><Anchor component={Link} to={`/eln/${e.id}`} ff="ui-monospace, Menlo, monospace">{e.code}</Anchor></Table.Td>
                    <Table.Td>{e.title}</Table.Td>
                    <Table.Td>{e.owner_name}</Table.Td>
                    <Table.Td><StatusBadge status={e.status} /></Table.Td>
                    <Table.Td>{e.best_yield != null ? `${Math.round(e.best_yield)}%` : ''}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        ) : (
          <Text size="sm" c="dimmed">No experiments filed under this project yet.</Text>
        )}
      </Card>
      </Stack>
        </Tabs.Panel>
      </Tabs>
      {manage && <ProjectSettings opened={editing} onClose={() => setEditing(false)} project={p} />}
    </Stack>
  )
}

/** Start (the creation date), deadline, closing with the percentage reached, signing. */
function Timeline({ project }: { project: OrganizerProject }) {
  const qc = useQueryClient()
  const t = project.timeline
  const [closing, setClosing] = useState(false)
  const [signing, setSigning] = useState(false)
  const [day, setDay] = useState(new Date().toISOString().slice(0, 10))
  const act = useMutation({
    mutationFn: (what: 'close' | 'reopen' | 'sign' | 'unseal') => post(`/api/organizer/projects/${project.id}/${what}/`, what === 'close' ? { closed_on: day } : {}),
    onSuccess: () => {
      setClosing(false)
      setSigning(false)
      qc.invalidateQueries({ queryKey: ['organizer-project', project.id] })
      qc.invalidateQueries({ queryKey: ['organizer-projects'] })
    },
    onError: notifyError,
  })
  const deadline = useMutation({
    mutationFn: (d: string | null) => patch(`/api/organizer/projects/${project.id}/profile/`, { deadline: d }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['organizer-project', project.id] }),
    onError: notifyError,
  })
  const row = (label: string, value: React.ReactNode, color?: string) => (
    <Group justify="space-between" wrap="nowrap">
      <Group gap={8} wrap="nowrap">
        <Box w={10} h={10} style={{ borderRadius: 5, background: color ?? 'var(--mantine-color-gray-4)' }} />
        <Text size="sm">{label}</Text>
      </Group>
      <Box>{value}</Box>
    </Group>
  )
  return (
    <Card padding="lg">
      <Text fw={600} mb="sm">Timeline</Text>
      <Stack gap="sm">
        {row('Started', <Text size="sm">{fmtDate(t.started_on)}</Text>, 'var(--mantine-color-blue-5)')}
        {row(
          'Deadline',
          t.can_close && !t.closed_on ? (
            <TextInput size="xs" type="date" w={150} value={t.deadline ?? ''} onChange={(e) => deadline.mutate(e.currentTarget.value || null)} />
          ) : (
            <Text size="sm">{t.deadline ? fmtDate(t.deadline) : '—'}</Text>
          ),
          t.deadline ? 'var(--mantine-color-orange-5)' : undefined,
        )}
        {row(
          'Closed',
          <Text size="sm">{t.closed_on ? `${fmtDate(t.closed_on)} at ${t.closed_percent}% (${t.closed_by})` : '—'}</Text>,
          t.closed_on ? 'var(--mantine-color-teal-5)' : undefined,
        )}
        {row(
          'Signed and archived',
          <Text size="sm">{t.signed_at ? `${fmtDate(t.signed_at)} (${t.signed_by})` : '—'}</Text>,
          t.signed_at ? 'var(--mantine-color-dark-4)' : undefined,
        )}
      </Stack>
      {(t.can_close || t.can_unseal) && (
        <Group mt="md" gap="xs">
          {t.can_close && !t.closed_on && <Button size="xs" onClick={() => setClosing(true)}>Close the project</Button>}
          {t.can_close && t.closed_on && (
            <>
              <Button size="xs" variant="default" onClick={() => act.mutate('reopen')} loading={act.isPending && act.variables === 'reopen'}>Reopen</Button>
              <Button size="xs" color="dark" onClick={() => setSigning(true)}>Sign and archive</Button>
            </>
          )}
          {t.can_unseal && <Button size="xs" variant="default" color="red" onClick={() => act.mutate('unseal')} loading={act.isPending}>Remove the signature (admin)</Button>}
        </Group>
      )}
      {t.closed_on && !t.sealed && <Text size="xs" c="dimmed" mt={6}>Closed projects stay editable until they are signed and archived.</Text>}
      <Modal opened={closing} onClose={() => setClosing(false)} title="Close the project">
        <Stack>
          <Text size="sm">The project is at <b>{project.progress.percent}%</b>. Closing keeps this percentage and the end date; the project stays editable, and you can reopen it, until you sign and archive it.</Text>
          <TextInput label="End date" type="date" value={day} onChange={(e) => setDay(e.currentTarget.value)} />
          <Button onClick={() => act.mutate('close')} loading={act.isPending}>Close at {project.progress.percent}%</Button>
        </Stack>
      </Modal>
      <Modal opened={signing} onClose={() => setSigning(false)} title="Sign and archive">
        <Stack>
          <Text size="sm">After signing nothing in the project changes any more: tasks, compounds, literature, submission and people stay as they are. Only an administrator can remove the signature.</Text>
          <Button color="dark" onClick={() => act.mutate('sign')} loading={act.isPending}>Sign and archive</Button>
        </Stack>
      </Modal>
    </Card>
  )
}

function Members({ project }: { project: OrganizerProject }) {
  const qc = useQueryClient()
  const manage = project.my_access === 'manage'
  const [user, setUser] = useState<string | null>(null)
  const people = useQuery({
    queryKey: ['members', project.group],
    queryFn: () => api<Member[] | Page<Member>>(`/api/groups/${project.group}/members/`),
    enabled: manage,
  })
  const groupPeople = (Array.isArray(people.data) ? people.data : (people.data?.results ?? [])).filter(
    (m) => ['pi', 'postdoc', 'phd', 'student'].includes(m.role) && !project.members.some((x) => x.user === m.user.id),
  )
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['organizer-project', project.id] })
    qc.invalidateQueries({ queryKey: ['organizer-projects'] })
  }
  const add = useMutation({
    mutationFn: () => post('/api/organizer/members/', { project: project.id, user }),
    onSuccess: () => {
      setUser(null)
      refresh()
    },
    onError: notifyError,
  })
  const remove = useMutation({ mutationFn: (m: ProjectMember) => del(`/api/organizer/members/${m.id}/`), onSuccess: refresh, onError: notifyError })
  const supervise = useMutation({
    mutationFn: ({ m, supervisor }: { m: ProjectMember; supervisor: string | null }) =>
      patch(`/api/organizer/members/${m.id}/`, { supervisor }),
    onSuccess: refresh,
    onError: notifyError,
  })
  const supervisors = project.members.filter((m) => m.group_role === 'postdoc' || m.group_role === 'phd')
  return (
    <Card padding="lg">
      <Text fw={600}>People</Text>
      <Text size="xs" c="dimmed" mb="sm">Everyone involved in the project. Only the PI (and administrators) change this list.</Text>
      {project.members.length === 0 && (
        <Text size="sm" c="dimmed" mb="sm">
          Nobody is assigned yet: the group's PostDocs and PhDs can still file experiments here.
        </Text>
      )}
      <Stack gap={8}>
        {project.members.map((m) => (
          <Group key={m.id} justify="space-between" wrap="nowrap">
            <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
              <Avatar size="sm" radius="xl" color="apple">{initials(m.user_name)}</Avatar>
              <Box style={{ minWidth: 0 }}>
                <Text size="sm" truncate>{m.user_name}</Text>
                <Text size="xs" c="dimmed">
                  {m.group_role ? ROLE_LABELS[m.group_role] : ''}
                  {m.supervisor_name ? ` · supervised by ${m.supervisor_name}` : ''}
                </Text>
              </Box>
            </Group>
            {manage && (
              <Group gap={4} wrap="nowrap">
                {m.group_role === 'student' && (
                  <Select
                    size="xs"
                    w={150}
                    placeholder="Supervisor"
                    clearable
                    data={supervisors.map((s) => ({ value: s.user, label: s.user_name }))}
                    value={m.supervisor ?? null}
                    onChange={(v) => supervise.mutate({ m, supervisor: v })}
                  />
                )}
                <ActionIcon variant="subtle" color="red" aria-label={`Remove ${m.user_name}`} onClick={() => remove.mutate(m)}>
                  <IconTrash size={16} />
                </ActionIcon>
              </Group>
            )}
          </Group>
        ))}
      </Stack>
      {manage && (
        <Group mt="md" align="end">
          <Select
            label="Add a person"
            placeholder="Pick from the group"
            searchable
            data={groupPeople.map((m) => ({ value: m.user.id, label: `${m.user.display_name} (${ROLE_LABELS[m.role]})` }))}
            value={user}
            onChange={setUser}
            style={{ flex: 1 }}
          />
          <Button onClick={() => add.mutate()} disabled={!user} loading={add.isPending}>Add</Button>
        </Group>
      )}
    </Card>
  )
}

const WEIGHT_LABELS: Record<string, string> = {
  tasks: 'Tasks (hours)',
  characterisation: 'Characterisation',
}

function ProjectSettings({ opened, onClose, project }: { opened: boolean; onClose: () => void; project: OrganizerProject }) {
  const qc = useQueryClient()
  const [v, setV] = useState<ProjectProfilePatch>({
    color: project.color,
    goal: project.goal,
    deadline: project.deadline,
    weights: project.weights,
    progress_override: project.progress.override?.percent ?? null,
    override_note: project.progress.override?.note ?? '',
  })
  const save = useMutation({
    mutationFn: () => patch(`/api/organizer/projects/${project.id}/profile/`, { ...v, deadline: v.deadline || null }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['organizer-project', project.id] })
      qc.invalidateQueries({ queryKey: ['organizer-projects'] })
      notifyOk('Saved')
      onClose()
    },
    onError: notifyError,
  })
  const weights = (v.weights ?? {}) as Record<string, number>
  return (
    <Modal opened={opened} onClose={onClose} title="Project settings" size="lg">
      <Stack>
        <Group grow>
          <TextInput label="Deadline" type="date" value={v.deadline ?? ''} onChange={(e) => setV({ ...v, deadline: e.currentTarget.value || null })} />
          <ColorInput label="Colour" value={v.color ?? ''} onChange={(c) => setV({ ...v, color: c })} />
        </Group>
        <Textarea label="Goal" autosize minRows={2} value={v.goal ?? ''} onChange={(e) => setV({ ...v, goal: e.currentTarget.value })} />
        <div>
          <Text size="sm" fw={500}>What the percentage is made of</Text>
          <Text size="xs" c="dimmed" mb={6}>Weight 0: shown but not counted. The default is tasks 3, characterisation 2.</Text>
          <SimpleGrid cols={{ base: 2, sm: 4 }}>
            {Object.keys(WEIGHT_LABELS).map((k) => (
              <NumberInput
                key={k}
                label={WEIGHT_LABELS[k]}
                min={0}
                max={10}
                value={weights[k] ?? 0}
                onChange={(n) => setV({ ...v, weights: { ...weights, [k]: Number(n) || 0 } })}
              />
            ))}
          </SimpleGrid>
        </div>
        <Group align="end">
          <NumberInput
            label="Set the percentage by hand"
            description="Empty: computed from the data"
            min={0}
            max={100}
            suffix="%"
            value={v.progress_override ?? ''}
            onChange={(n) => setV({ ...v, progress_override: n === '' ? null : Number(n) })}
            w={220}
          />
          <TextInput
            label="Why"
            style={{ flex: 1 }}
            value={v.override_note ?? ''}
            onChange={(e) => setV({ ...v, override_note: e.currentTarget.value })}
            disabled={v.progress_override == null}
          />
        </Group>
        <Button onClick={() => save.mutate()} loading={save.isPending}>Save</Button>
      </Stack>
    </Modal>
  )
}
