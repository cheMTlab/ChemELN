import {
  Anchor,
  Badge,
  Box,
  Button,
  Card,
  Divider,
  Drawer,
  Group,
  Modal,
  MultiSelect,
  Paper,
  ScrollArea,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  TagsInput,
  Text,
  TextInput,
  Textarea,
  Title,
} from '@mantine/core'
import { IconBulb, IconMessage, IconPlus } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'

import { api, del, patch, post } from '../../api/client'
import type { Idea, IdeaComment, IdeaKind, IdeaStatus, OrganizerProject, ProjectPerson, Task } from '../../api/generated'
import type { ExperimentSummary } from '../../api/modules'
import type { Page } from '../../api/types'
import { ROLE_LABELS, useApp } from '../../components/context'
import { fmtDate, fmtDateTime, notifyError } from '../../components/pickers'
import { SmilesImage } from '../../components/SmilesImage'
import StructureEditorModal from '../../components/StructureEditorModal'
import { cleanDois, COMPUTE_KINDS, COLUMNS, TECHNIQUES, KIND_COLOR, KIND_LABEL, MOVE_LABEL, moveNeeds, STATUS_COLOR, STATUS_LABEL, toColumns } from './ideaRules'
import { Linked } from './Linked'

const PRIORITY: Record<number, { label: string; color: string }> = {
  1: { label: 'High', color: 'red' },
  2: { label: 'Medium', color: 'yellow' },
  3: { label: 'Low', color: 'gray' },
}

function useInvalidateIdeas() {
  const qc = useQueryClient()
  return () => {
    qc.invalidateQueries({ queryKey: ['ideas'] })
    qc.invalidateQueries({ queryKey: ['idea'] })
  }
}

function IdeaCard({ idea, onOpen, showProject }: { idea: Idea; onOpen: () => void; showProject?: boolean }) {
  return (
    <Paper withBorder p="sm" radius="md" onClick={onOpen} style={{ cursor: 'pointer' }}>
      <Group justify="space-between" gap={4} wrap="nowrap" align="start">
        <Text size="sm" fw={600} lineClamp={2}>{idea.title}</Text>
        {idea.priority ? <Badge size="xs" color={PRIORITY[idea.priority].color} variant="light">{PRIORITY[idea.priority].label}</Badge> : null}
      </Group>
      {showProject && <Text size="xs" c="dimmed">{idea.project_name}</Text>}
      {idea.smiles && (
        <Box mt={4}>
          <SmilesImage smiles={idea.smiles} width={160} height={90} />
        </Box>
      )}
      <Group gap={4} mt={6}>
        <Badge size="xs" variant="light" color={KIND_COLOR[idea.kind ?? 'other']}>{KIND_LABEL[idea.kind ?? 'other']}</Badge>
        <Badge size="xs" variant="dot" color={STATUS_COLOR[idea.status]}>{STATUS_LABEL[idea.status]}</Badge>
      </Group>
      <Group justify="space-between" mt={6}>
        <Text size="xs" c="dimmed" lineClamp={1}>
          {idea.author_name}
          {idea.recipient_names.length ? ` → ${idea.recipient_names.join(', ')}` : ''}
          {idea.assignee_name && idea.assignee_name !== idea.author_name ? ` · for ${idea.assignee_name}` : ''}
        </Text>
        <Group gap={8} wrap="nowrap">
          {idea.due && <Text size="xs" c="dimmed">due {fmtDate(idea.due)}</Text>}
          {idea.comment_count > 0 && (
            <Group gap={2}>
              <IconMessage size={12} color="#868e96" />
              <Text size="xs" c="dimmed">{idea.comment_count}</Text>
            </Group>
          )}
        </Group>
      </Group>
    </Paper>
  )
}

/** The ideas board of one project (tab on the project page). */
export function IdeaBoard({ project }: { project: OrganizerProject }) {
  const [params, setParams] = useSearchParams()
  const [creating, setCreating] = useState(false)
  const [box, setBox] = useState('all')
  const ideas = useQuery({
    queryKey: ['ideas', project.id, box],
    queryFn: () => api<Page<Idea>>(`/api/organizer/ideas/?project=${project.id}&page_size=500${box === 'all' ? '' : `&box=${box}`}`),
  })
  const cols = toColumns(ideas.data?.results ?? [])
  const open = params.get('idea')
  const setOpen = (id: string | null) => {
    const next = new URLSearchParams(params)
    if (id) next.set('idea', id)
    else next.delete('idea')
    setParams(next, { replace: true })
  }
  const canWrite = project.my_access !== 'read'
  return (
    <Stack>
      <Group justify="space-between">
        <SegmentedControl
          value={box}
          onChange={setBox}
          data={[
            { value: 'all', label: 'All' },
            { value: 'to_me', label: 'For me' },
            { value: 'from_me', label: 'From me' },
          ]}
        />
        {canWrite && (
          <Button leftSection={<IconPlus size={16} />} onClick={() => setCreating(true)}>
            New idea
          </Button>
        )}
      </Group>
      <SimpleGrid cols={{ base: 1, md: 3 }} spacing="md">
        {COLUMNS.map((c) => (
          <Card key={c.key} padding="sm" bg="var(--mantine-color-gray-0)">
            <Group justify="space-between" mb="xs">
              <Text size="sm" fw={600}>{c.title}</Text>
              <Badge variant="light" color="gray">{cols[c.key].length}</Badge>
            </Group>
            <Stack gap="xs">
              {cols[c.key].map((i) => (
                <IdeaCard key={i.id} idea={i} onOpen={() => setOpen(i.id)} />
              ))}
              {cols[c.key].length === 0 && <Text size="xs" c="dimmed" ta="center" py="md">Nothing here.</Text>}
            </Stack>
          </Card>
        ))}
      </SimpleGrid>
      {canWrite && <NewIdea opened={creating} onClose={() => setCreating(false)} project={project} onDone={(id) => setOpen(id)} />}
      <IdeaDrawer id={open} onClose={() => setOpen(null)} />
    </Stack>
  )
}

/** /projects/ideas: ideas across every project I can see. */
export function IdeasPage() {
  const [params, setParams] = useSearchParams()
  const [box, setBox] = useState('mine')
  const ideas = useQuery({
    queryKey: ['ideas', 'all', box],
    queryFn: () => api<Page<Idea>>(`/api/organizer/ideas/?page_size=500${box === 'all' ? '' : `&box=${box}`}`),
  })
  const cols = toColumns(ideas.data?.results ?? [])
  const open = params.get('idea')
  const setOpen = (id: string | null) => {
    const next = new URLSearchParams(params)
    if (id) next.set('idea', id)
    else next.delete('idea')
    setParams(next, { replace: true })
  }
  return (
    <Stack gap="xl">
      <Group justify="space-between" align="end">
        <div>
          <Title order={1} fz={32}>Ideas</Title>
          <Text c="dimmed">Ideas and suggestions in every project: handed down as work, or proposed upward.</Text>
        </div>
        <SegmentedControl
          value={box}
          onChange={setBox}
          data={[
            { value: 'mine', label: 'Mine' },
            { value: 'to_me', label: 'For me' },
            { value: 'from_me', label: 'From me' },
            { value: 'all', label: 'All' },
          ]}
        />
      </Group>
      <SimpleGrid cols={{ base: 1, md: 3 }} spacing="md">
        {COLUMNS.map((c) => (
          <Card key={c.key} padding="sm" bg="var(--mantine-color-gray-0)">
            <Group justify="space-between" mb="xs">
              <Text size="sm" fw={600}>{c.title}</Text>
              <Badge variant="light" color="gray">{cols[c.key].length}</Badge>
            </Group>
            <Stack gap="xs">
              {cols[c.key].map((i) => (
                <IdeaCard key={i.id} idea={i} showProject onOpen={() => setOpen(i.id)} />
              ))}
              {cols[c.key].length === 0 && <Text size="xs" c="dimmed" ta="center" py="md">Nothing here.</Text>}
            </Stack>
          </Card>
        ))}
      </SimpleGrid>
      {ideas.isSuccess && ideas.data.count === 0 && (
        <Card>
          <Stack align="center" py="xl">
            <IconBulb size={40} color="#aeaeb2" />
            <Text c="dimmed">No ideas yet. Open a project to write one.</Text>
            <Anchor component={Link} to="/projects">Dashboard project</Anchor>
          </Stack>
        </Card>
      )}
      <IdeaDrawer id={open} onClose={() => setOpen(null)} />
    </Stack>
  )
}

type Draft = {
  kind: IdeaKind
  title: string
  text: string
  recipients: string[]
  assignee: string | null
  molfile: string
  smiles: string
  dois: string[]
  priority: string | null
  due: string
  template: string | null
  compute_kind: string | null
  technique: string | null
  experiment: string | null
}

const EMPTY: Draft = {
  kind: 'synthesis', title: '', text: '', recipients: [], assignee: null, molfile: '', smiles: '', dois: [], priority: null, due: '',
  template: null, compute_kind: 'xtb_opt', technique: '¹H NMR', experiment: null,
}

function NewIdea({ opened, onClose, project, onDone }: { opened: boolean; onClose: () => void; project: OrganizerProject; onDone: (id: string) => void }) {
  const { me, config } = useApp()
  const [v, setV] = useState<Draft>(EMPTY)
  const [drawing, setDrawing] = useState(false)
  const invalidate = useInvalidateIdeas()
  const people = useQuery({
    queryKey: ['project-people', project.id],
    queryFn: () => api<ProjectPerson[]>(`/api/organizer/projects/${project.id}/people/`),
    enabled: opened,
  })
  const templates = useQuery({
    queryKey: ['experiment-templates'],
    queryFn: () => api<Page<{ id: string; name: string }> | { id: string; name: string }[]>('/api/experiment-templates/?page_size=200'),
    enabled: opened && v.kind === 'synthesis',
  })
  const tplList = Array.isArray(templates.data) ? templates.data : (templates.data?.results ?? [])
  const exps = useQuery({
    queryKey: ['experiments', 'project', project.id],
    queryFn: () => api<Page<ExperimentSummary>>(`/api/experiments/?project=${project.id}&page_size=50`),
    enabled: opened && (v.kind === 'characterisation' || v.kind === 'screening'),
  })
  const others = (people.data ?? []).filter((p) => p.id !== me?.id)
  const assignable = (people.data ?? []).filter((p) => p.can_assign && p.id !== me?.id)
  const create = useMutation({
    mutationFn: () =>
      post<Idea>('/api/organizer/ideas/', {
        project: project.id,
        kind: v.kind,
        title: v.title,
        text: v.text,
        recipients: v.recipients,
        assignee: v.assignee,
        molfile: v.molfile,
        smiles: v.molfile ? '' : v.smiles,
        dois: cleanDois(v.dois),
        priority: v.priority ? Number(v.priority) : null,
        due: v.due || null,
        template: v.kind === 'synthesis' ? v.template : null,
        compute_kind: v.kind === 'computational' ? (v.compute_kind ?? '') : '',
        technique: v.kind === 'characterisation' ? (v.technique ?? '') : '',
        experiment: v.kind === 'characterisation' || v.kind === 'screening' ? v.experiment : null,
      }),
    onSuccess: (idea) => {
      invalidate()
      setV(EMPTY)
      onClose()
      onDone(idea.id)
    },
    onError: notifyError,
  })
  const label = (p: ProjectPerson) => `${p.name} (${ROLE_LABELS[p.role]})`
  return (
    <Modal opened={opened} onClose={onClose} title={`New idea in ${project.name}`} size="lg">
      <Stack>
        <Group grow>
          <Select
            label="Kind"
            data={(Object.keys(KIND_LABEL) as IdeaKind[]).map((k) => ({ value: k, label: KIND_LABEL[k] }))}
            value={v.kind}
            onChange={(k) => k && setV({ ...v, kind: k as IdeaKind })}
          />
          <Select
            label="Priority"
            clearable
            data={[1, 2, 3].map((n) => ({ value: String(n), label: PRIORITY[n].label }))}
            value={v.priority}
            onChange={(p) => setV({ ...v, priority: p })}
          />
          <TextInput label="Due" type="date" value={v.due} onChange={(e) => setV({ ...v, due: e.currentTarget.value })} />
        </Group>
        <TextInput label="Idea" required placeholder="e.g. Try [Rh(cod)Cl]2 with a chiral diene" value={v.title} onChange={(e) => setV({ ...v, title: e.currentTarget.value })} />
        <Textarea label="Details" autosize minRows={3} value={v.text} onChange={(e) => setV({ ...v, text: e.currentTarget.value })} />
        <MultiSelect
          label="Send to"
          description="Everyone on the project sees the idea; these people are also told. Empty: whoever approves ideas here is told."
          searchable
          data={others.map((p) => ({ value: p.id, label: label(p) }))}
          value={v.recipients}
          onChange={(r) => setV({ ...v, recipients: r })}
        />
        <Select
          label="Who does it"
          description={assignable.length ? 'Empty: you. You can give work only to the people listed here.' : 'You propose: whoever approves the idea (PI, PostDoc or PhD) decides who does it.'}
          clearable
          disabled={!assignable.length}
          data={assignable.map((p) => ({ value: p.id, label: label(p) }))}
          value={v.assignee}
          onChange={(a) => setV({ ...v, assignee: a })}
        />
        <Group align="end">
          <TextInput
            label="Structure"
            placeholder="SMILES, or draw it"
            style={{ flex: 1 }}
            value={v.molfile ? '(drawn structure)' : v.smiles}
            readOnly={!!v.molfile}
            onChange={(e) => setV({ ...v, smiles: e.currentTarget.value })}
          />
          <Button variant="default" onClick={() => setDrawing(true)}>Draw</Button>
          {v.molfile && <Button variant="subtle" color="gray" onClick={() => setV({ ...v, molfile: '' })}>Clear</Button>}
        </Group>
        {v.kind === 'synthesis' && (
          <Select
            label="Template"
            description="On approval a planned experiment is opened in the lab book of whoever does it"
            clearable
            data={tplList.map((t) => ({ value: t.id, label: t.name }))}
            value={v.template}
            onChange={(t) => setV({ ...v, template: t })}
          />
        )}
        {v.kind === 'computational' && (
          <Select
            label="Calculation"
            description="On approval it starts in the Studio of whoever does it (from the structure above; without one it waits as a draft)"
            data={COMPUTE_KINDS}
            value={v.compute_kind}
            onChange={(k) => setV({ ...v, compute_kind: k })}
          />
        )}
        {v.kind === 'screening' && (
          <Select
            label="Reaction to screen"
            description="On approval a screening campaign is opened for whoever does it, from this experiment"
            clearable
            searchable
            data={(exps.data?.results ?? []).map((e) => ({ value: e.id, label: `${e.code} ${e.title}` }))}
            value={v.experiment}
            onChange={(e) => setV({ ...v, experiment: e })}
          />
        )}
        {v.kind === 'characterisation' && (
          <Group grow>
            <Select label="Technique" data={TECHNIQUES} searchable value={v.technique} onChange={(t) => setV({ ...v, technique: t })} />
            <Select
              label="Experiment"
              description="Its files close the request"
              clearable
              searchable
              data={(exps.data?.results ?? []).map((e) => ({ value: e.id, label: `${e.code} ${e.title}` }))}
              value={v.experiment}
              onChange={(e) => setV({ ...v, experiment: e })}
            />
          </Group>
        )}
        <TagsInput label="References (DOI)" placeholder="10.1021/… then Enter" value={v.dois} onChange={(d) => setV({ ...v, dois: d })} />
        <Button onClick={() => create.mutate()} disabled={!v.title.trim()} loading={create.isPending}>
          {v.assignee ? 'Give this work' : v.recipients.length ? 'Send' : 'Propose to the project'}
        </Button>
      </Stack>
      <StructureEditorModal
        opened={drawing}
        onClose={() => setDrawing(false)}
        onSubmit={(mol) => setV({ ...v, molfile: mol, smiles: '' })}
        editorKind={config.structure_editor ?? 'ketcher'}
        initialMolfile={v.molfile || undefined}
      />
    </Modal>
  )
}

function IdeaDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { me } = useApp()
  const invalidate = useInvalidateIdeas()
  const [text, setText] = useState('')
  const [pending, setPending] = useState<IdeaStatus | null>(null)
  const [note, setNote] = useState('')
  const [assignee, setAssignee] = useState<string | null>(null)
  const idea = useQuery({ queryKey: ['idea', id], queryFn: () => api<Idea>(`/api/organizer/ideas/${id}/`), enabled: !!id })
  const comments = useQuery({
    queryKey: ['idea', id, 'comments'],
    queryFn: () => api<IdeaComment[]>(`/api/organizer/ideas/${id}/comments/`),
    enabled: !!id,
  })
  const i = idea.data
  const people = useQuery({
    queryKey: ['project-people', i?.project, 'idea', id],
    queryFn: () => api<ProjectPerson[]>(`/api/organizer/projects/${i?.project}/people/?idea=${id}`),
    enabled: !!i && pending === 'accepted',
  })
  const say = useMutation({
    mutationFn: () => post(`/api/organizer/ideas/${id}/comments/`, { text }),
    onSuccess: () => {
      setText('')
      invalidate()
    },
    onError: notifyError,
  })
  const move = useMutation({
    mutationFn: (to: IdeaStatus) =>
      post<Idea>(`/api/organizer/ideas/${id}/transition/`, {
        to,
        reason: moveNeeds(to) === 'reason' ? note : '',
        outcome: moveNeeds(to) === 'outcome' ? note : '',
        assignee: to === 'accepted' ? assignee : null,
      }),
    onSuccess: () => {
      setPending(null)
      setNote('')
      setAssignee(null)
      invalidate()
    },
    onError: notifyError,
  })
  const withdraw = useMutation({
    mutationFn: () => del(`/api/organizer/ideas/${id}/`),
    onSuccess: () => {
      invalidate()
      onClose()
    },
    onError: notifyError,
  })
  const setPriority = useMutation({
    mutationFn: (p: string | null) => patch(`/api/organizer/ideas/${id}/`, { priority: p ? Number(p) : null }),
    onSuccess: invalidate,
    onError: notifyError,
  })
  const click = (to: IdeaStatus) => {
    if (moveNeeds(to) || to === 'accepted') setPending(to)
    else move.mutate(to)
  }
  const needs = pending ? moveNeeds(pending) : null
  return (
    <Drawer opened={!!id} onClose={onClose} position="right" size="lg" title={i ? <Text fw={600}>{i.title}</Text> : null}>
      {i && (
        <Stack>
          <Group gap={6}>
            <Badge variant="light" color={KIND_COLOR[i.kind ?? 'other']}>{KIND_LABEL[i.kind ?? 'other']}</Badge>
            <Badge variant="dot" color={STATUS_COLOR[i.status]}>{STATUS_LABEL[i.status]}</Badge>
            <Anchor component={Link} to={`/projects/${i.project}?tab=ideas`} size="sm">{i.project_name}</Anchor>
          </Group>
          <Text size="sm" c="dimmed">
            From {i.author_name}
            {i.recipient_names.length ? ` to ${i.recipient_names.join(', ')}` : ''} · {fmtDateTime(i.created_at)}
            <br />
            Done by {i.worker_name}
            {i.due ? ` · due ${fmtDate(i.due)}` : ''}
            {i.decided_by_name ? ` · decided by ${i.decided_by_name}` : ''}
          </Text>
          {i.text && <Text style={{ whiteSpace: 'pre-wrap' }}>{i.text}</Text>}
          {i.smiles && <SmilesImage smiles={i.smiles} width={280} height={180} />}
          {(i.dois ?? []).length > 0 && (
            <Stack gap={2}>
              {(i.dois ?? []).map((d) => (
                <Anchor key={d} href={`https://doi.org/${d}`} target="_blank" rel="noreferrer" size="sm">doi:{d}</Anchor>
              ))}
            </Stack>
          )}
          {i.status_reason && <Text size="sm"><b>Reason:</b> {i.status_reason}</Text>}
          {i.outcome && <Text size="sm"><b>Outcome:</b> {i.outcome}</Text>}
          {i.can_edit && (
            <Select
              label="Priority"
              w={160}
              clearable
              data={[1, 2, 3].map((n) => ({ value: String(n), label: PRIORITY[n].label }))}
              value={i.priority ? String(i.priority) : null}
              onChange={(p) => setPriority.mutate(p)}
            />
          )}
          {i.allowed_moves.length > 0 && (
            <Group gap="xs">
              {(i.allowed_moves as IdeaStatus[]).map((to) => (
                <Button
                  key={to}
                  size="xs"
                  variant={to === 'accepted' || to === 'done' ? 'filled' : 'default'}
                  color={to === 'rejected' || to === 'failed' ? 'red' : undefined}
                  onClick={() => click(to)}
                  loading={move.isPending && move.variables === to}
                >
                  {MOVE_LABEL[to]}
                </Button>
              ))}
              {i.status === 'proposed' && i.author === me?.id && (
                <Button size="xs" variant="subtle" color="gray" onClick={() => withdraw.mutate()}>Withdraw</Button>
              )}
            </Group>
          )}
          {pending && (
            <Card withBorder padding="sm">
              <Stack gap="xs">
                {pending === 'accepted' && (
                  <Select
                    label="Who does it"
                    description={`Approving makes it a task at once. Empty: ${i.worker_name}`}
                    clearable
                    data={(people.data ?? []).filter((p) => p.can_assign).map((p) => ({ value: p.id, label: `${p.name} (${ROLE_LABELS[p.role]})` }))}
                    value={assignee}
                    onChange={setAssignee}
                  />
                )}
                {needs && (
                  <Textarea
                    label={needs === 'reason' ? (pending === 'rejected' ? 'Why (required)' : 'Why') : 'Outcome (required)'}
                    autosize
                    minRows={2}
                    value={note}
                    onChange={(e) => setNote(e.currentTarget.value)}
                  />
                )}
                <Group gap="xs">
                  <Button
                    size="xs"
                    onClick={() => move.mutate(pending)}
                    loading={move.isPending}
                    disabled={(pending === 'rejected' || needs === 'outcome') && !note.trim()}
                  >
                    {MOVE_LABEL[pending]}
                  </Button>
                  <Button size="xs" variant="subtle" color="gray" onClick={() => setPending(null)}>Cancel</Button>
                </Group>
              </Stack>
            </Card>
          )}
          {i.tasks.length > 0 && <Became idea={i} onChange={invalidate} />}
          <Divider label="Discussion" labelPosition="left" />
          <ScrollArea.Autosize mah={320}>
            <Stack gap="xs">
              {(comments.data ?? []).map((c) => (
                <Paper key={c.id} p="xs" withBorder radius="md" bg={c.author === me?.id ? 'var(--mantine-color-blue-0)' : undefined}>
                  <Text size="xs" c="dimmed">{c.author_name} · {fmtDateTime(c.created_at)}</Text>
                  <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{c.text}</Text>
                </Paper>
              ))}
              {comments.data?.length === 0 && <Text size="sm" c="dimmed">No comments yet.</Text>}
            </Stack>
          </ScrollArea.Autosize>
          <Group align="end">
            <Textarea placeholder="Write a comment" autosize minRows={1} style={{ flex: 1 }} value={text} onChange={(e) => setText(e.currentTarget.value)} />
            <Button onClick={() => say.mutate()} disabled={!text.trim()} loading={say.isPending}>Send</Button>
          </Group>
        </Stack>
      )}
    </Drawer>
  )
}

type Safety = { summary?: string; warnings?: { level: string; title: string; detail: string }[] }

/** What the accepted idea became: its task, and the experiment, calculation or request. */
function Became({ idea, onChange }: { idea: Idea; onChange: () => void }) {
  const { me } = useApp()
  const launch = useMutation({
    mutationFn: (t: Task) => post(`/api/organizer/tasks/${t.id}/launch/`),
    onSuccess: onChange,
    onError: notifyError,
  })
  const confirm = useMutation({
    mutationFn: (id: string) => post(`/api/organizer/char-requests/${id}/confirm/`),
    onSuccess: onChange,
    onError: notifyError,
  })
  const safety = (idea.safety ?? {}) as Safety
  return (
    <Card withBorder padding="sm">
      <Text size="sm" fw={600} mb={6}>What it became</Text>
      <Stack gap={8}>
        {idea.tasks.map((t) => (
          <Stack key={t.id} gap={4}>
            <Group gap={6}>
              <Badge size="sm" variant="light" color={t.status === 'done' ? 'green' : 'blue'}>Task {t.status}</Badge>
              <Text size="sm">{t.kind_name || 'Task'} · ~{t.estimated_hours} h · {t.assignee_name}</Text>
            </Group>

            <Linked task={t} />
            {Object.keys(t.compute_draft ?? {}).length > 0 && !t.compute_job && (t.assignee === me?.id) && !!(t.compute_draft as { smiles?: string }).smiles && (
              <Button size="compact-xs" w="fit-content" onClick={() => launch.mutate(t)} loading={launch.isPending}>Start calculation</Button>
            )}
            {t.char_request_detail && (
              <Group gap="xs">
                <Text size="sm">
                  {t.char_request_detail.technique} request: {t.char_request_detail.status.replace('_', ' ')}
                  {t.char_request_detail.attachment_name ? ` (${t.char_request_detail.attachment_name})` : ''}
                </Text>
                {t.char_request_detail.status !== 'done' && t.char_request_detail.status !== 'cancelled' && (
                  <Button size="compact-xs" variant="default" onClick={() => confirm.mutate(t.char_request_detail!.id)} loading={confirm.isPending}>
                    {t.char_request_detail.status === 'file_received' ? 'Confirm file' : 'Mark done'}
                  </Button>
                )}
              </Group>
            )}
          </Stack>
        ))}
        {safety.warnings && safety.warnings.length > 0 && (
          <Box>
            <Text size="sm" fw={500} c="orange">Safety check: {safety.summary}</Text>
            {safety.warnings.slice(0, 5).map((w, k) => (
              <Text key={k} size="xs" c="dimmed">· {w.title}</Text>
            ))}
          </Box>
        )}
      </Stack>
    </Card>
  )
}
