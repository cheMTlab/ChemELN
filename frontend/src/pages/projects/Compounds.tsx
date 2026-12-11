import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Button,
  Card,
  Group,
  Modal,
  MultiSelect,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Textarea,
  Title,
  Tooltip,
} from '@mantine/core'
import { IconArrowDown, IconArrowUp, IconDownload, IconFlask } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'

import { api, patch, post } from '../../api/client'
import type { CharRequest, GeneralProcedure, JournalProfile, OrganizerProject, ProjectCompound, ProjectPerson } from '../../api/generated'
import type { ExperimentSummary } from '../../api/modules'
import type { Page } from '../../api/types'
import { ROLE_LABELS, useApp } from '../../components/context'
import { fmtDate, notifyError, notifyOk } from '../../components/pickers'
import { SmilesImage } from '../../components/SmilesImage'
import { buildSi, type SiData, spectrumFile, toLatex, toMarkdown } from '../../chem/siCompile'
import { TECHNIQUES } from './ideaRules'

const ROLES = [
  { value: 'target', label: 'Target' },
  { value: 'intermediate', label: 'Intermediate' },
  { value: 'substrate', label: 'Scope substrate' },
  { value: 'product', label: 'Product' },
  { value: 'by_product', label: 'By-product' },
]

function CheckBadge({ c }: { c: ProjectCompound }) {
  const k = c.check
  if (k.ok) return <Badge color="teal" variant="light">complete</Badge>
  return (
    <Tooltip multiline w={320} label={[...k.missing_labels.map((m) => `missing: ${m}`), ...k.problems, ...k.warnings].join('\n') || 'incomplete'} style={{ whiteSpace: 'pre-line' }}>
      <Badge color={k.problems.length ? 'red' : 'orange'} variant="light">
        {k.missing_labels.length ? `missing ${k.missing_labels.length}` : ''}{k.missing_labels.length && k.problems.length ? ' · ' : ''}{k.problems.length ? `${k.problems.length} problem${k.problems.length > 1 ? 's' : ''}` : ''}
      </Badge>
    </Tooltip>
  )
}

/** Project tab: the compound register, numbered as in the paper, with the journal checklist. */
export function CompoundRegister({ project }: { project: OrganizerProject }) {
  const qc = useQueryClient()
  const [sub, setSub] = useState('')
  const [asking, setAsking] = useState<ProjectCompound | null>(null)
  const write = project.my_access !== 'read'
  const list = useQuery({
    queryKey: ['compounds', project.id, sub],
    queryFn: () => api<ProjectCompound[]>(`/api/organizer/compounds/?project=${project.id}${sub ? `&substructure=${encodeURIComponent(sub)}` : ''}`),
  })
  const rows = list.data ?? []
  const refresh = () => qc.invalidateQueries({ queryKey: ['compounds', project.id] })
  const sync = useMutation({
    mutationFn: () => post<{ added: number; linked: number }>('/api/organizer/compounds/sync/', { project: project.id }),
    onSuccess: (r) => {
      notifyOk(`${r.added} new compound${r.added === 1 ? '' : 's'}, ${r.linked} product row${r.linked === 1 ? '' : 's'} linked`)
      refresh()
    },
    onError: notifyError,
  })
  const order = useMutation({
    mutationFn: ({ ids, renumber }: { ids: string[]; renumber: boolean }) => post('/api/organizer/compounds/reorder/', { project: project.id, ids, renumber }),
    onSuccess: refresh,
    onError: notifyError,
  })
  const change = useMutation({
    mutationFn: ({ id, ...v }: { id: string } & Partial<ProjectCompound>) => patch(`/api/organizer/compounds/${id}/`, v),
    onSuccess: refresh,
    onError: notifyError,
  })
  const move = (i: number, d: number) => {
    const ids = rows.map((r) => r.id)
    const j = i + d
    if (j < 0 || j >= ids.length) return
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
    order.mutate({ ids, renumber: false })
  }
  const complete = rows.filter((r) => r.check.ok).length
  return (
    <Stack>
      <Group justify="space-between" align="end">
        <TextInput label="Substructure" placeholder="SMILES or SMARTS, e.g. C(=O)O" value={sub} onChange={(e) => setSub(e.currentTarget.value)} w={280} />
        <Group>
          <Text size="sm" c="dimmed">{complete} of {rows.length} complete for the journal</Text>
          {write && <Button variant="default" onClick={() => order.mutate({ ids: rows.map((r) => r.id), renumber: true })} disabled={!rows.length || !!sub}>Renumber 1, 2, 3… in this order</Button>}
          {write && <Button onClick={() => sync.mutate()} loading={sync.isPending}>Add products from experiments</Button>}
        </Group>
      </Group>
      <Card padding={0}>
        <Table.ScrollContainer minWidth={980}>
          <Table verticalSpacing="xs" highlightOnHover>
            <Table.Thead>
              <Table.Tr>
                <Table.Th w={60}>No.</Table.Th>
                <Table.Th w={130}>Structure</Table.Th>
                <Table.Th>Name</Table.Th>
                <Table.Th w={150}>Role</Table.Th>
                <Table.Th w={90}>New</Table.Th>
                <Table.Th>Checklist</Table.Th>
                <Table.Th>Experiments</Table.Th>
                <Table.Th w={150} />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((c, i) => (
                <Table.Tr key={c.id}>
                  <Table.Td>
                    {write ? (
                      <TextInput size="xs" w={56} defaultValue={c.number} onBlur={(e) => e.currentTarget.value !== c.number && change.mutate({ id: c.id, number: e.currentTarget.value })} aria-label="Compound number" />
                    ) : (
                      <Text fw={700}>{c.number}</Text>
                    )}
                  </Table.Td>
                  <Table.Td><SmilesImage smiles={c.smiles} width={120} height={70} /></Table.Td>
                  <Table.Td>
                    <Text size="sm">{c.display_name}</Text>
                    <Text size="xs" c="dimmed">{c.formula}{c.procedure_label ? ` · GP ${c.procedure_label}` : ''}</Text>
                    {c.open_requests.length > 0 && <Text size="xs" c="blue">requested: {c.open_requests.join(', ')}</Text>}
                  </Table.Td>
                  <Table.Td>
                    <Select size="xs" w={140} data={ROLES} value={c.role ?? 'product'} disabled={!write} onChange={(r) => r && change.mutate({ id: c.id, role: r as ProjectCompound['role'] })} />
                  </Table.Td>
                  <Table.Td>
                    <Switch size="xs" checked={c.is_new ?? true} disabled={!write} onChange={(e) => change.mutate({ id: c.id, is_new: e.currentTarget.checked })} aria-label="New compound" />
                  </Table.Td>
                  <Table.Td><CheckBadge c={c} />{c.check.hrms_ppm !== undefined && <Text size="xs" c="dimmed">HRMS {c.check.hrms_ppm > 0 ? '+' : ''}{c.check.hrms_ppm} ppm</Text>}</Table.Td>
                  <Table.Td><Text size="xs" ff="ui-monospace, Menlo, monospace">{c.experiment_codes.join(', ')}</Text></Table.Td>
                  <Table.Td>
                    {write && (
                      <Group gap={2} wrap="nowrap">
                        <ActionIcon variant="subtle" aria-label="Up" disabled={i === 0 || !!sub} onClick={() => move(i, -1)}><IconArrowUp size={14} /></ActionIcon>
                        <ActionIcon variant="subtle" aria-label="Down" disabled={i === rows.length - 1 || !!sub} onClick={() => move(i, 1)}><IconArrowDown size={14} /></ActionIcon>
                        <Button size="compact-xs" variant="default" onClick={() => setAsking(c)}>Request data</Button>
                      </Group>
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        {rows.length === 0 && <Text c="dimmed" ta="center" py="lg">No compounds yet. Products of the project's experiments are added with the button above.</Text>}
      </Card>
      {asking && <AskData project={project} compound={asking} onClose={() => setAsking(null)} onDone={refresh} />}
    </Stack>
  )
}

function AskData({ project, compound, onClose, onDone }: { project: OrganizerProject; compound: ProjectCompound; onClose: () => void; onDone: () => void }) {
  const { me } = useApp()
  const people = useQuery({ queryKey: ['project-people', project.id], queryFn: () => api<ProjectPerson[]>(`/api/organizer/projects/${project.id}/people/`) })
  const suggested = compound.check.missing.filter((m) => !m.includes(' or '))
  const label: Record<string, string> = { nmr_1h: '¹H NMR', nmr_13c: '¹³C{¹H} NMR', hrms: 'HRMS', ir: 'IR', mp: 'Melting point', alpha: '[α]D', hplc: 'Chiral HPLC', xray: 'X-ray', ea: 'Elemental analysis' }
  const [v, setV] = useState({ techniques: suggested.map((m) => label[m] ?? m), assignee: null as string | null, notes: '' })
  const ask = useMutation({
    mutationFn: () => post('/api/organizer/char-requests/ask/', { project_compound: compound.id, ...v }),
    onSuccess: () => {
      notifyOk('Requested')
      onDone()
      onClose()
    },
    onError: notifyError,
  })
  return (
    <Modal opened onClose={onClose} title={`Request data for ${compound.number} ${compound.display_name}`}>
      <Stack>
        <MultiSelect label="Techniques" data={[...new Set([...TECHNIQUES, 'Melting point', ...v.techniques])]} value={v.techniques} onChange={(t) => setV({ ...v, techniques: t })} searchable />
        <Select
          label="Who measures"
          placeholder="Me"
          clearable
          data={(people.data ?? []).filter((p) => p.can_assign && p.id !== me?.id).map((p) => ({ value: p.id, label: `${p.name} (${ROLE_LABELS[p.role]})` }))}
          value={v.assignee}
          onChange={(a) => setV({ ...v, assignee: a })}
        />
        <Textarea label="Notes" autosize value={v.notes} onChange={(e) => setV({ ...v, notes: e.currentTarget.value })} />
        <Button onClick={() => ask.mutate()} disabled={!v.techniques.length} loading={ask.isPending}>Request</Button>
      </Stack>
    </Modal>
  )
}

function download(name: string, blob: Blob) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}

/** Project tab: journal, general information, general procedures, missing data, export. */
export function SiPanel({ project }: { project: OrganizerProject }) {
  const qc = useQueryClient()
  const write = project.my_access !== 'read'
  const manage = project.my_access === 'manage'
  const si = useQuery({ queryKey: ['si', project.id], queryFn: () => api<SiData>(`/api/organizer/projects/${project.id}/si-data/`) })
  const journals = useQuery({ queryKey: ['journal-profiles'], queryFn: () => api<JournalProfile[]>('/api/organizer/journal-profiles/') })
  const gps = useQuery({ queryKey: ['procedures', project.id], queryFn: () => api<GeneralProcedure[]>(`/api/organizer/procedures/?project=${project.id}`) })
  const exps = useQuery({ queryKey: ['experiments', 'project', project.id], queryFn: () => api<Page<ExperimentSummary>>(`/api/experiments/?project=${project.id}&page_size=100`) })
  const [general, setGeneral] = useState<string | null>(null)
  const [gp, setGp] = useState({ label: '', title: '', experiment: null as string | null })
  const [busy, setBusy] = useState(false)
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['si', project.id] })
    qc.invalidateQueries({ queryKey: ['compounds', project.id] })
    qc.invalidateQueries({ queryKey: ['procedures', project.id] })
    qc.invalidateQueries({ queryKey: ['organizer-project', project.id] })
  }
  const profile = useMutation({ mutationFn: (v: Record<string, unknown>) => patch(`/api/organizer/projects/${project.id}/profile/`, v), onSuccess: refresh, onError: notifyError })
  const addGp = useMutation({
    mutationFn: () => post('/api/organizer/procedures/', { project: project.id, ...gp }),
    onSuccess: () => {
      setGp({ label: '', title: '', experiment: null })
      refresh()
    },
    onError: notifyError,
  })
  const d = si.data
  const journal = journals.data?.find((j) => j.name === d?.journal)
  const slug = project.code || project.name.replace(/\W+/g, '_')
  const exportAs = async (kind: 'md' | 'tex' | 'docx') => {
    if (!d) return
    const blocks = buildSi(d)
    if (kind === 'md') return download(`${slug}_SI.md`, new Blob([toMarkdown(blocks)], { type: 'text/markdown' }))
    if (kind === 'tex') return download(`${slug}_SI.tex`, new Blob([toLatex(blocks)], { type: 'application/x-tex' }))
    setBusy(true)
    try {
      const { toDocx, spectrumPicture } = await import('../../chem/siDocx')
      const pictures: Record<string, Awaited<ReturnType<typeof spectrumPicture>>> = {}
      for (const b of blocks) {
        if (b.kind !== 'spectrum') continue
        try {
          const s = await api<{ points: { x: number; y: number }[]; reverse_x: boolean; x_units: string }>(`/api/attachments/${b.spectrum.attachment}/spectrum/`)
          pictures[b.spectrum.attachment] = await spectrumPicture(s)
        } catch {
          /* not a spectrum the viewer reads (PDF, image): listed by name */
        }
      }
      download(`${slug}_SI.docx`, await toDocx(blocks, pictures))
    } catch (e) {
      notifyError(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Stack>
      <Card padding="md">
        <Group align="end" wrap="wrap">
          <Select
            label="Journal"
            description="Its requirements drive the checklist"
            placeholder="Core set: ¹H, ¹³C, HRMS"
            clearable
            disabled={!manage}
            w={300}
            data={(journals.data ?? []).map((j) => ({ value: j.id, label: `${j.name} (${j.publisher})` }))}
            value={journal?.id ?? null}
            onChange={(j) => profile.mutate({ journal_profile: j })}
          />
          <TextInput label="Manuscript title" style={{ flex: 1, minWidth: 260 }} disabled={!manage} defaultValue={d?.manuscript_title ?? ''} key={d?.manuscript_title} onBlur={(e) => manage && profile.mutate({ manuscript_title: e.currentTarget.value })} />
        </Group>
        {journal && (
          <Text size="xs" c="dimmed" mt={6}>
            {journal.notes} Source: <Anchor href={journal.source_url} target="_blank" rel="noreferrer" size="xs">author guidelines</Anchor>, checked {fmtDate(journal.checked_on)}. Check the current guidelines before submitting.
          </Text>
        )}
      </Card>

      <Card padding="md">
        <Title order={4} mb="xs">Missing before export</Title>
        {d && d.missing.length === 0 && <Alert color="teal" variant="light">Every compound has what the journal asks for.</Alert>}
        <Stack gap={4}>
          {d?.missing.map((m) => (
            <Text key={m.number + m.name} size="sm">
              <b>{m.number}</b> {m.name}: {[...m.missing.map((x) => `missing ${x}`), ...m.problems].join('; ')}
            </Text>
          ))}
        </Stack>
        <Group mt="md">
          <Button leftSection={<IconDownload size={16} />} onClick={() => exportAs('docx')} loading={busy} disabled={!d?.compounds.length}>Word (.docx)</Button>
          <Button variant="default" onClick={() => exportAs('tex')} disabled={!d?.compounds.length}>LaTeX</Button>
          <Button variant="default" onClick={() => exportAs('md')} disabled={!d?.compounds.length}>Markdown</Button>
        </Group>
        {d && d.compounds.some((c) => c.spectra.length) && (
          <Text size="xs" c="dimmed" mt={6}>
            Word embeds the spectra drawn from their data files. LaTeX expects the pictures as {spectrumFile({ kind: 'spectrum', text: '', html: '', compound: '1', spectrum: { technique: 'nmr_1h', label: '', attachment: '', name: '', url: '' } })}, etc.
          </Text>
        )}
      </Card>

      <Card padding="md">
        <Title order={4} mb="xs">General information</Title>
        <Textarea
          autosize
          minRows={3}
          disabled={!manage}
          placeholder="Reagents were purchased from… and used without further purification. Dry solvents were obtained from… TLC on… Column chromatography on silica gel (40–63 µm)…"
          value={general ?? d?.general.text ?? ''}
          onChange={(e) => setGeneral(e.currentTarget.value)}
          onBlur={() => general !== null && profile.mutate({ si_general: general })}
        />
        <Text size="xs" c="dimmed" mt={4}>The NMR sentence (frequencies, solvents) is written from the compounds' data.</Text>
      </Card>

      <Card padding="md">
        <Title order={4} mb="xs">General procedures</Title>
        <Stack gap={4}>
          {gps.data?.map((g) => (
            <Text key={g.id} size="sm">
              <b>GP {g.label}</b> {g.title} · from <Anchor component={Link} to={`/eln/${g.experiment}`} size="sm">{g.experiment_code}</Anchor>
            </Text>
          ))}
          {gps.data?.length === 0 && <Text size="sm" c="dimmed">None. A general procedure is written once and used by many compounds (set it per compound in the register).</Text>}
        </Stack>
        {write && (
          <Group mt="sm" align="end">
            <TextInput label="Label" placeholder="A" w={70} value={gp.label} onChange={(e) => setGp({ ...gp, label: e.currentTarget.value })} />
            <TextInput label="Title" placeholder="Esterification" style={{ flex: 1 }} value={gp.title} onChange={(e) => setGp({ ...gp, title: e.currentTarget.value })} />
            <Select label="From experiment" searchable w={240} data={(exps.data?.results ?? []).map((e) => ({ value: e.id, label: `${e.code} ${e.title}` }))} value={gp.experiment} onChange={(x) => setGp({ ...gp, experiment: x })} />
            <Button onClick={() => addGp.mutate()} disabled={!gp.label || !gp.title || !gp.experiment} loading={addGp.isPending}>Add</Button>
          </Group>
        )}
      </Card>
    </Stack>
  )
}

/** /projects/characterisation: the requests for me, and the ones I asked for. */
export function CharacterisationQueue() {
  const qc = useQueryClient()
  const [box, setBox] = useState<'me' | 'asked'>('me')
  const list = useQuery({
    queryKey: ['char-requests', box],
    queryFn: () => api<Page<CharRequest>>(`/api/organizer/char-requests/?page_size=300&status=open,in_progress,file_received${box === 'me' ? '&assignee=me' : ''}`),
  })
  const { me } = useApp()
  const rows = (list.data?.results ?? []).filter((r) => box === 'me' || r.assignee !== me?.id)
  const act = useMutation({
    mutationFn: ({ id, what }: { id: string; what: 'start' | 'confirm' | 'cancel' }) => post(`/api/organizer/char-requests/${id}/${what}/`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['char-requests'] })
      qc.invalidateQueries({ queryKey: ['tasks'] })
    },
    onError: notifyError,
  })
  const color: Record<string, string> = { open: 'blue', in_progress: 'yellow', file_received: 'grape' }
  return (
    <Stack gap="lg">
      <Group justify="space-between" align="end">
        <div>
          <Title order={1} fz={32}>Characterisation</Title>
          <Text c="dimmed">Requests close by themselves when the instrument sends a file named with the experiment code and the technique.</Text>
        </div>
        <Select data={[{ value: 'me', label: 'For me' }, { value: 'asked', label: 'Asked by me and others' }]} value={box} onChange={(b) => b && setBox(b as 'me' | 'asked')} w={240} />
      </Group>
      <Card padding={0}>
        <Table.ScrollContainer minWidth={700}>
          <Table verticalSpacing="sm">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Compound</Table.Th>
                <Table.Th>Technique</Table.Th>
                <Table.Th>Experiment</Table.Th>
                <Table.Th>Project</Table.Th>
                <Table.Th>For</Table.Th>
                <Table.Th>Status</Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((r) => (
                <Table.Tr key={r.id}>
                  <Table.Td>
                    <Group gap="xs" wrap="nowrap">
                      {r.smiles && <SmilesImage smiles={r.smiles} width={70} height={45} />}
                      <Text size="sm">{r.label}</Text>
                    </Group>
                  </Table.Td>
                  <Table.Td><Text size="sm" fw={600}>{r.technique}</Text></Table.Td>
                  <Table.Td>{r.experiment ? <Anchor component={Link} to={`/eln/${r.experiment}`} size="sm" ff="ui-monospace, Menlo, monospace">{r.experiment_code}</Anchor> : ''}</Table.Td>
                  <Table.Td><Anchor component={Link} to={`/projects/${r.project}?tab=compounds`} size="sm">{r.project_name}</Anchor></Table.Td>
                  <Table.Td><Text size="sm">{r.assignee_name}</Text></Table.Td>
                  <Table.Td>
                    <Badge variant="light" color={color[r.status] ?? 'gray'}>{r.status.replace('_', ' ')}</Badge>
                    {r.attachment_name && <Text size="xs" c="dimmed">{r.attachment_name}</Text>}
                  </Table.Td>
                  <Table.Td>
                    <Group gap={4} wrap="nowrap">
                      {r.status === 'open' && <Button size="compact-xs" variant="default" onClick={() => act.mutate({ id: r.id, what: 'start' })}>Start</Button>}
                      <Button size="compact-xs" onClick={() => act.mutate({ id: r.id, what: 'confirm' })}>{r.status === 'file_received' ? 'Confirm file' : 'Done'}</Button>
                      <Button size="compact-xs" variant="subtle" color="gray" onClick={() => act.mutate({ id: r.id, what: 'cancel' })}>Cancel</Button>
                    </Group>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        {list.isSuccess && rows.length === 0 && (
          <Stack align="center" py="xl">
            <IconFlask size={36} color="#aeaeb2" />
            <Text c="dimmed">Nothing waiting.</Text>
          </Stack>
        )}
      </Card>
    </Stack>
  )
}
