import {
  Alert,
  Anchor,
  Badge,
  Button,
  Card,
  Group,
  Modal,
  MultiSelect,
  SegmentedControl,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Textarea,
  Title,
  Tooltip,
} from '@mantine/core'
import { IconDownload, IconFlask } from '@tabler/icons-react'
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

export function CheckBadge({ c }: { c: ProjectCompound }) {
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

export function AskData({ project, compound, onClose, onDone }: { project: OrganizerProject; compound: ProjectCompound; onClose: () => void; onDone: () => void }) {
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

/** The project's open characterisation requests (in the Compounds tab). */
export function CharacterisationQueue({ project }: { project: OrganizerProject }) {
  const qc = useQueryClient()
  const [box, setBox] = useState<'all' | 'me'>('all')
  const list = useQuery({
    queryKey: ['char-requests', project.id, box],
    queryFn: () => api<Page<CharRequest>>(`/api/organizer/char-requests/?project=${project.id}&page_size=300&status=open,in_progress,file_received${box === 'me' ? '&assignee=me' : ''}`),
  })
  const rows = list.data?.results ?? []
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
    <Stack gap="xs">
      <Group justify="space-between" align="end">
        <div>
          <Title order={4}>Characterisation requests</Title>
          <Text size="sm" c="dimmed">They close by themselves when the data or a matching file reach the product in the lab book.</Text>
        </div>
        <SegmentedControl size="xs" data={[{ value: 'all', label: 'All' }, { value: 'me', label: 'For me' }]} value={box} onChange={(b) => setBox(b as 'all' | 'me')} />
      </Group>
      <Card padding={0}>
        <Table.ScrollContainer minWidth={700}>
          <Table verticalSpacing="sm">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Compound</Table.Th>
                <Table.Th>Technique</Table.Th>
                <Table.Th>Experiment</Table.Th>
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
          <Group justify="center" py="md" gap="xs">
            <IconFlask size={20} color="#aeaeb2" />
            <Text c="dimmed" size="sm">Nothing waiting.</Text>
          </Group>
        )}
      </Card>
    </Stack>
  )
}
