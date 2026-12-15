import {
  Badge,
  Button,
  Card,
  Checkbox,
  Rating,
  SegmentedControl,
  SimpleGrid,
  Switch,
  Grid,
  Group,
  Menu,
  Modal,
  NavLink,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Textarea,
  Title,
  Tooltip,
} from '@mantine/core'
import { useDebouncedValue } from '@mantine/hooks'
import { IconChevronDown, IconColumns, IconFileTypePdf, IconHexagon, IconPrinter, IconTrash } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'

import { api, post } from '../../api/client'
import type { Experiment, ExperimentSummary, Project } from '../../api/modules'
import type { Page } from '../../api/types'
import { contributorGroups, useApp } from '../../components/context'
import { defaultGroup, fmt, fmtDate, GroupPicker, notifyError, notifyOk } from '../../components/pickers'
import { ExperimentPreview } from '../../components/Previews'
import { ReactionScheme } from '../../components/SmilesImage'
import { REACTION_TYPES } from './Meta'
import PrintExperiments, { type PrintJob } from './print/PrintExperiments'
import { downloadPdf } from './print/pdf'
import { SelectMenu } from './SelectMenu'
import { StatusDot } from './status'

export default function Notebook() {
  const [params0, setParams0] = useSearchParams()
  const [project, setProject] = useState<string | null>(null)
  const [q, setQ] = useState(params0.get('q') ?? '')
  const [dq] = useDebouncedValue(q, 250)
  const [status, setStatus] = useState<string | null>(null)
  const [mine, setMine] = useState(params0.get('mine') === '1')
  const [rtype, setRtype] = useState<string | null>(null)
  const [minRating, setMinRating] = useState(0)
  const [sub, setSub] = useState(params0.get('substructure') ?? '')
  const [dsub] = useDebouncedValue(sub.trim(), 400)
  const [subRole, setSubRole] = useState('any')
  const [picked, setPicked] = useState<string[]>([])
  // everything at once, each entry with its scheme and numbers (no hovering, no pages)
  const [showAll, setShowAll] = useState(localStorage.getItem('ct-eln-view') !== 'list')
  const navigate = useNavigate()
  const [newExp, setNewExp] = useState(params0.get('new') === '1')
  const [newProject, setNewProject] = useState(false)
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api<Page<Project>>('/api/projects/') })
  const params = new URLSearchParams({ q: dq })
  if (project) params.set('project', project)
  if (status) params.set('status', status)
  if (mine) params.set('mine', '1')
  if (rtype) params.set('reaction_type', rtype)
  if (minRating) params.set('min_rating', String(minRating))
  if (dsub) {
    params.set('substructure', dsub)
    params.set('sub_role', subRole)
  }
  if (showAll) params.set('page_size', '1000')
  const { me } = useApp()
  const qc = useQueryClient()
  const toggle = (id: string, on: boolean) => setPicked(on ? [...picked, id] : picked.filter((x) => x !== id))
  const exps = useQuery({
    queryKey: ['experiments', params.toString()],
    queryFn: () => api<Page<ExperimentSummary>>(`/api/experiments/?${params}`),
  })
  // Only planned, unsigned entries of your own can be deleted (the rest is the record).
  const rows = exps.data?.results ?? []
  const deletable = (e: ExperimentSummary) =>
    e.status === 'planned' && !e.is_locked && !!me && (e.owner === me.id || me.is_staff)
  const pickedRows = rows.filter((e) => picked.includes(e.id))
  const toDelete = pickedRows.filter(deletable)
  // Printouts and PDFs go oldest first, like a paper notebook
  const ordered = (ids: string[]) => {
    const shown = [...rows].reverse().map((e) => e.id).filter((id) => ids.includes(id))
    return [...shown, ...ids.filter((id) => !shown.includes(id))]
  }
  const [printing, setPrinting] = useState<PrintJob | null>(null)
  const stopPrinting = useCallback(() => setPrinting(null), [])
  const [pdfBusy, setPdfBusy] = useState(false)
  const exportPdf = () => {
    setPdfBusy(true)
    downloadPdf('experiments', ordered(picked)).catch(notifyError).finally(() => setPdfBusy(false))
  }
  const remove = useMutation({
    mutationFn: (ids: string[]) =>
      post<{ deleted: string[]; skipped: { code: string; reason: string }[] }>('/api/experiments/bulk-delete/', { ids }),
    onSuccess: (r) => {
      notifyOk(`Deleted ${r.deleted.length} experiment${r.deleted.length === 1 ? '' : 's'}${r.skipped.length ? `; kept ${r.skipped.map((s) => s.code).join(', ')}` : ''}.`)
      setPicked([])
      qc.invalidateQueries({ queryKey: ['experiments'] })
      qc.invalidateQueries({ queryKey: ['projects'] })
    },
    onError: notifyError,
  })
  const confirmDelete = () => {
    const kept = pickedRows.length - toDelete.length
    const msg = `Delete ${toDelete.length} planned experiment${toDelete.length === 1 ? '' : 's'} (${toDelete.map((e) => e.code).join(', ')})? This cannot be undone.`
      + (kept ? `\n\n${kept} selected experiment${kept === 1 ? ' is' : 's are'} not planned or not yours and will be kept.` : '')
    if (confirm(msg)) remove.mutate(toDelete.map((e) => e.id))
  }
  return (
    <Grid>
      <Grid.Col span={{ base: 12, md: 3 }}>
        <Card withBorder padding="xs">
          <Group justify="space-between" mb="xs">
            <Text fw={600}>Projects</Text>
            <Button size="compact-xs" variant="light" onClick={() => setNewProject(true)}>
              New
            </Button>
          </Group>
          <NavLink label="All experiments" active={!project} onClick={() => setProject(null)} />
          {projects.data?.results.map((p) => (
            <NavLink
              key={p.id}
              label={p.name}
              description={`${p.group_name} · ${p.experiment_count} exp.`}
              active={project === p.id}
              onClick={() => setProject(p.id)}
              rightSection={p.status !== 'active' ? <Badge size="xs">{p.status}</Badge> : null}
            />
          ))}
        </Card>
      </Grid.Col>
      <Grid.Col span={{ base: 12, md: 9 }}>
        <Stack>
          <Group justify="space-between">
            <Title order={2}>Lab notebook</Title>
            <Button onClick={() => setNewExp(true)}>New experiment</Button>
          </Group>
          <Group>
            <TextInput
              placeholder="Search code, title, procedure, reagent, tag"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              w={340}
            />
            <Select
              placeholder="Any status"
              clearable
              data={['planned', 'in_progress', 'completed', 'failed'].map((s) => ({ value: s, label: s.replace('_', ' ') }))}
              value={status}
              onChange={setStatus}
              w={160}
            />
            <Button variant={mine ? 'filled' : 'default'} onClick={() => setMine(!mine)}>
              Mine
            </Button>
            <Switch label="Show all, with details" checked={showAll}
              onChange={(e) => { const v = e.currentTarget.checked; setShowAll(v); localStorage.setItem('ct-eln-view', v ? 'all' : 'list') }} />
            <Select placeholder="Reaction type" clearable searchable data={REACTION_TYPES} value={rtype} onChange={setRtype} w={220} />
            <Group gap={6}>
              <Text size="xs" c="dimmed">at least</Text>
              <Rating value={minRating} onChange={setMinRating} size="sm" />
              {minRating > 0 && <Button size="compact-xs" variant="subtle" color="gray" onClick={() => setMinRating(0)}>any</Button>}
            </Group>
          </Group>
          <Group gap="xs" align="center">
            <TextInput
              leftSection={<IconHexagon size={15} />}
              placeholder="Substructure (SMILES or SMARTS), e.g. c1ccccc1-c1ccccc1"
              value={sub}
              onChange={(e) => setSub(e.target.value)}
              w={360}
              error={exps.isError && dsub ? 'Not a valid structure' : undefined}
              ff="ui-monospace, Menlo, monospace"
            />
            <SegmentedControl size="xs" value={subRole} onChange={setSubRole} data={[{ value: 'any', label: 'anywhere' }, { value: 'product', label: 'in a product' }, { value: 'starting', label: 'in a starting material / reagent' }]} />
          </Group>
          <Group gap="xs" p={picked.length ? 'xs' : 0} wrap="wrap" style={picked.length ? { background: 'var(--mantine-color-apple-light)', borderRadius: 12 } : undefined}>
            <SelectMenu rows={rows} isMine={(e) => !!me && e.owner === me.id} onPick={setPicked} />
            {picked.length > 0 && (
              <>
                <Text size="sm">{picked.length} selected</Text>
                <Menu position="bottom-start" shadow="md">
                  <Menu.Target>
                    <Button size="xs" variant="default" leftSection={<IconPrinter size={14} />} rightSection={<IconChevronDown size={12} />}>Print</Button>
                  </Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Item onClick={() => setPrinting({ mode: 'short', ids: ordered(picked) })}>Short: 2 pages at most each</Menu.Item>
                    <Menu.Item onClick={() => setPrinting({ mode: 'long', ids: ordered(picked) })}>Full record of each</Menu.Item>
                  </Menu.Dropdown>
                </Menu>
                <Button size="xs" variant="default" leftSection={<IconFileTypePdf size={14} />} loading={pdfBusy} onClick={exportPdf}>Download PDF</Button>
                <Tooltip label="Pick 2 to 6 experiments" disabled={picked.length >= 2 && picked.length <= 6}>
                  <Button size="xs" variant="default" leftSection={<IconColumns size={14} />} disabled={picked.length < 2 || picked.length > 6} onClick={() => navigate(`/eln/compare?ids=${picked.join(',')}`)}>Compare</Button>
                </Tooltip>
                <Tooltip label="Only planned experiments of your own can be deleted" disabled={toDelete.length === picked.length && toDelete.length > 0}>
                  <Button size="xs" color="red" variant="light" leftSection={<IconTrash size={14} />} disabled={!toDelete.length} loading={remove.isPending} onClick={confirmDelete}>
                    Delete {toDelete.length || ''} planned
                  </Button>
                </Tooltip>
                <Button size="xs" variant="subtle" color="gray" onClick={() => setPicked([])}>Clear</Button>
              </>
            )}
            {!!exps.data && exps.data.count > rows.length && (
              <Text size="xs" c="dimmed">Selecting among the {rows.length} shown; switch on “Show all” to reach all {exps.data.count}.</Text>
            )}
          </Group>
          {printing && <PrintExperiments job={printing} onDone={stopPrinting} />}
          {showAll ? (
            <>
              <Text size="sm" c="dimmed">{exps.data?.count ?? 0} experiments</Text>
              <SimpleGrid cols={{ base: 1, sm: 2, xl: 3 }} spacing="sm">
                {exps.data?.results.map((e) => (
                  <Card key={e.id} withBorder padding="sm" style={{ cursor: 'pointer', ...(picked.includes(e.id) ? { borderColor: 'var(--mantine-color-apple-5)', background: 'var(--mantine-color-apple-light)' } : {}) }}
                    onClick={() => navigate(`/eln/${e.id}`)}>
                    <Group justify="space-between" wrap="nowrap" align="start">
                      <div style={{ minWidth: 0 }}>
                        <Group gap={6}>
                          <Checkbox size="xs" aria-label={`Select ${e.code}`} checked={picked.includes(e.id)}
                            onClick={(ev) => ev.stopPropagation()} onChange={(ev) => toggle(e.id, ev.currentTarget.checked)} />
<Badge variant="light" color="gray" ff="ui-monospace, Menlo, monospace">{e.code}</Badge><StatusDot e={{ status: e.status }} size="xs" />
                          {e.signed_at && <StatusDot e={e} size="xs" />}</Group>
                        <Text fw={600} mt={4} style={{ wordBreak: 'break-word' }}>{e.title || 'Untitled experiment'}</Text>
                        <Text size="xs" c="dimmed">{e.owner_name} · {fmtDate(e.created_at)}{e.project_name ? ` · ${e.project_name}` : ''}{e.tags.map((t) => ` #${t}`)}</Text>
                      </div>
                      {e.best_yield !== null && <Text fz={22} fw={700} c={e.best_yield >= 70 ? 'teal' : e.best_yield >= 40 ? 'orange' : 'red'}>{Math.round(e.best_yield)}%</Text>}
                    </Group>
                    {e.reaction_smiles ? <ReactionScheme smiles={e.reaction_smiles} /> : <Text size="xs" c="dimmed" mt={4}>No reaction drawn</Text>}
                  </Card>
                ))}
              </SimpleGrid>
            </>
          ) : (
          <Table striped highlightOnHover>
            <Table.Thead>
              <Table.Tr>
                <Table.Th w={36} />
                <Table.Th>Code</Table.Th>
                <Table.Th>Title</Table.Th>
                <Table.Th>Author</Table.Th>
                <Table.Th>Yield</Table.Th>
                <Table.Th>Status</Table.Th>
                <Table.Th>Signed</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {exps.data?.results.map((e) => (
                <Table.Tr key={e.id} bg={picked.includes(e.id) ? 'var(--mantine-color-apple-light)' : undefined}>
                  <Table.Td>
                    <Checkbox size="xs" aria-label={`Select ${e.code}`} checked={picked.includes(e.id)} onChange={(ev) => toggle(e.id, ev.currentTarget.checked)} />
                  </Table.Td>
                  <Table.Td className="ct-nowrap">
                    <ExperimentPreview id={e.id}>
                      <Text component={Link} to={`/eln/${e.id}`} fw={600} c="blue">
                        {e.code}
                      </Text>
                    </ExperimentPreview>
                  </Table.Td>
                  <Table.Td>
                    {e.title || 'Untitled experiment'}
                    <Text size="xs" c="dimmed">
                      {e.project_name || e.group_name} · {fmtDate(e.created_at)}
                      {e.tags.map((t) => ` #${t}`)}
                    </Text>
                  </Table.Td>
                  <Table.Td>{e.owner_name}</Table.Td>
                  <Table.Td className="ct-nowrap">{e.best_yield !== null ? `${fmt(e.best_yield, 1)} %` : ''}</Table.Td>
                  <Table.Td className="ct-nowrap">
                    <StatusDot e={{ status: e.status }} />
                  </Table.Td>
                  <Table.Td className="ct-nowrap">
                    {e.signed_at && <StatusDot e={e} />}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          )}
          {exps.data?.count === 0 && <Text c="dimmed">No experiments yet.</Text>}
        </Stack>
      </Grid.Col>
      <NewExperiment opened={newExp} onClose={() => { setNewExp(false); setParams0({}) }} project={project} projects={projects.data?.results ?? []} />
      <NewProject opened={newProject} onClose={() => setNewProject(false)} />
    </Grid>
  )
}

/** "New experiment" opens the new page at once. The only thing asked first is the group, and
 * only when the user writes in more than one (and no project in the sidebar settles it). */
function NewExperiment({
  opened,
  onClose,
  project,
  projects,
}: {
  opened: boolean
  onClose: () => void
  project: string | null
  projects: Project[]
}) {
  const { me } = useApp()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const groups = contributorGroups(me)
  const projectGroup = projects.find((p) => p.id === project)?.group ?? null
  const known = projectGroup ?? (groups.length === 1 ? groups[0].group_id : null)
  const [group, setGroup] = useState<string | null>(defaultGroup(me))
  const create = useMutation({
    mutationFn: (g: string) => post<Experiment>('/api/experiments/', { group: g, project: g === projectGroup ? project : null }),
    onSuccess: (e) => {
      qc.invalidateQueries({ queryKey: ['experiments'] })
      onClose()
      navigate(`/eln/${e.id}?fresh=1`)
    },
    onError: (err) => { notifyError(err); onClose() },
  })
  // Opened with the group already settled: create straight away, exactly once per opening.
  // (Not during rendering: React may render twice, which used to post two entries at once.)
  const started = useRef(false)
  const { mutate } = create
  useEffect(() => {
    if (!opened) {
      started.current = false
      return
    }
    if (known && me && !started.current) {
      started.current = true
      mutate(known)
    }
  }, [opened, known, me, mutate])
  if (!opened || known) return null
  if (!groups.length) {
    return (
      <Modal opened onClose={onClose} title="New experiment">
        <Text size="sm">You are not a member of a research group yet. Ask your PI to add you.</Text>
      </Modal>
    )
  }
  return (
    <Modal opened onClose={onClose} title="New experiment" size="sm">
      <Stack>
        <GroupPicker value={group} onChange={setGroup} data-autofocus />
        <Button onClick={() => group && create.mutate(group)} disabled={!group} loading={create.isPending}>
          Create
        </Button>
      </Stack>
    </Modal>
  )
}

function NewProject({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const { me } = useApp()
  const qc = useQueryClient()
  const [v, setV] = useState({ group: defaultGroup(me), name: '', code: '', description: '' })
  const create = useMutation({
    mutationFn: () => post('/api/projects/', v),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['projects'] })
      onClose()
    },
    onError: notifyError,
  })
  return (
    <Modal opened={opened} onClose={onClose} title="New project">
      <Stack>
        <GroupPicker value={v.group} onChange={(g) => setV({ ...v, group: g })} />
        <TextInput label="Name" required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
        <TextInput label="Code" value={v.code} onChange={(e) => setV({ ...v, code: e.target.value })} />
        <Textarea label="Description" value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />
        <Button onClick={() => create.mutate()} disabled={!v.name}>
          Create
        </Button>
      </Stack>
    </Modal>
  )
}
