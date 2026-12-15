import {
  Alert,
  Anchor,
  Avatar,
  Badge,
  Box,
  Button,
  Card,
  Checkbox,
  Code,
  CopyButton,
  FileInput,
  Group,
  Menu,
  Modal,
  NumberInput,
  Progress,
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
} from '@mantine/core'
import { IconBook2, IconChartDots3, IconChevronDown, IconFileTypePdf, IconPlus, IconPrinter, IconUserPlus } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'

import { api, patch, post, type Role } from '../../api/client'
import type { Campaign, Experiment, ExperimentSummary, Notebook } from '../../api/modules'
import type { Page } from '../../api/types'
import { can, canManageMembers, contributorGroups, isPi, isPiAnywhere, ROLE_LABELS, useApp } from '../../components/context'
import { fmt, fmtDate, fmtDateTime, notifyError, notifyOk, StatusBadge } from '../../components/pickers'
import { CampaignPreview, ExperimentPreview } from '../../components/Previews'
import PrintExperiments, { type PrintJob } from './print/PrintExperiments'
import { downloadPdf } from './print/pdf'
import { StatusDot } from './status'

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()

export default function LabBooks() {
  const { me } = useApp()
  const nav = useNavigate()
  const [scope, setScope] = useState('all')
  const [onboarding, setOnboarding] = useState(false)
  const [importing, setImporting] = useState(false)
  const books = useQuery({
    queryKey: ['notebooks', scope],
    queryFn: () => api<Page<Notebook>>(`/api/notebooks/?page_size=200${scope === 'mine' ? '&mine=1' : ''}`),
  })
  const manager = isPiAnywhere(me) || can(me, 'user_manager')
  const shown = books.data?.results ?? []
  const [picked, setPicked] = useState<string[]>([])
  const toggle = (id: string, on: boolean) => setPicked((p) => (on ? [...p, id] : p.filter((x) => x !== id)))
  const inOrder = shown.filter((b) => picked.includes(b.id)).map((b) => b.id)
  const [printing, setPrinting] = useState<PrintJob | null>(null)
  const stopPrinting = useCallback(() => setPrinting(null), [])
  const [pdfBusy, setPdfBusy] = useState(false)
  const exportPdf = () => {
    setPdfBusy(true)
    downloadPdf('notebooks', inOrder).catch(notifyError).finally(() => setPdfBusy(false))
  }
  return (
    <Stack gap="xl">
      <Group justify="space-between" align="end">
        <div>
          <Title order={1} fz={32}>Lab books</Title>
          <Text c="dimmed">Each researcher writes in their own lab book. PIs and administrators set them up and can read and countersign every entry.</Text>
        </div>
        <Group>
          <SegmentedControl value={scope} onChange={setScope} data={[{ value: 'all', label: 'All I can see' }, { value: 'mine', label: 'Mine' }]} />
          <Button variant="default" onClick={() => setImporting(true)}>Import a lab book</Button>
          {manager && (
            <Button leftSection={<IconUserPlus size={16} />} onClick={() => setOnboarding(true)}>
              New lab book / student
            </Button>
          )}
        </Group>
      </Group>
      {shown.length > 0 && (
        <Group gap="xs" p={picked.length ? 'xs' : 0} style={picked.length ? { background: 'var(--mantine-color-apple-light)', borderRadius: 12 } : undefined}>
          <Button size="xs" variant="default" onClick={() => setPicked(picked.length === shown.length ? [] : shown.map((b) => b.id))}>
            {picked.length === shown.length ? 'Untick all' : `Select all ${shown.length}`}
          </Button>
          {picked.length > 0 ? (
            <>
              <Text size="sm">{picked.length} lab book{picked.length === 1 ? '' : 's'} selected</Text>
              <Menu position="bottom-start" shadow="md">
                <Menu.Target>
                  <Button size="xs" variant="default" leftSection={<IconPrinter size={14} />} rightSection={<IconChevronDown size={12} />}>Print</Button>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item onClick={() => setPrinting({ mode: 'short', books: inOrder })}>Short: 2 pages at most per entry</Menu.Item>
                  <Menu.Item onClick={() => setPrinting({ mode: 'long', books: inOrder })}>Full record of every entry</Menu.Item>
                </Menu.Dropdown>
              </Menu>
              <Button size="xs" variant="default" leftSection={<IconFileTypePdf size={14} />} loading={pdfBusy} onClick={exportPdf}>Download PDF</Button>
              <Button size="xs" variant="subtle" color="gray" onClick={() => setPicked([])}>Clear</Button>
            </>
          ) : (
            <Text size="xs" c="dimmed">Tick lab books to print them or download them as one PDF.</Text>
          )}
        </Group>
      )}
      {printing && <PrintExperiments job={printing} onDone={stopPrinting} />}
      <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="lg">
        {books.data?.results.map((b) => (
          <Card key={b.id} component={Link} to={`/labbooks/${b.id}`} padding="lg"
            style={{ opacity: b.is_active ? 1 : 0.6, ...(picked.includes(b.id) ? { outline: '2px solid var(--mantine-color-apple-5)' } : {}) }}>
            <Group justify="space-between" align="start">
              <Group gap="sm">
                <Checkbox size="sm" aria-label={`Select ${b.title}`} checked={picked.includes(b.id)}
                  onClick={(ev) => ev.stopPropagation()} onChange={(ev) => toggle(b.id, ev.currentTarget.checked)} />
                <Avatar color="apple" radius="xl">{initials(b.owner_name)}</Avatar>
                <div>
                  <Text fw={600}>{b.title}</Text>
                  <Text size="xs" c="dimmed">{b.owner_name} · {b.group_name}</Text>
                </div>
              </Group>
              <Badge variant="light" color="gray" ff="ui-monospace, Menlo, monospace">{b.prefix}-</Badge>
            </Group>
            {b.description && <Text size="sm" mt="sm" style={{ wordBreak: 'break-word' }}>{b.description}</Text>}
            <Group mt="md" gap="lg">
              <div>
                <Text fz={22} fw={700}>{b.experiment_count}</Text>
                <Text size="xs" c="dimmed">entries</Text>
              </div>
              <div>
                <Text fz={22} fw={700}>{b.campaign_count}</Text>
                <Text size="xs" c="dimmed">screens</Text>
              </div>
              <div style={{ flex: 1 }} />
              <Stack gap={2} align="end">
                {b.visibility === 'private' && <Badge size="xs" color="grape">private</Badge>}
                {!b.is_active && <Badge size="xs" color="gray">archived</Badge>}
                <Text size="xs" c="dimmed">{b.last_entry ? `last entry ${fmtDate(b.last_entry)}` : 'no entries yet'}</Text>
              </Stack>
            </Group>
          </Card>
        ))}
      </SimpleGrid>
      {books.data?.count === 0 && (
        <Card>
          <Stack align="center" py="xl">
            <IconBook2 size={40} color="#aeaeb2" />
            <Text c="dimmed">No lab books yet.</Text>
            {manager ? <Button onClick={() => setOnboarding(true)}>Set up the first one</Button> : <Text size="sm" c="dimmed">Ask your PI to set up your lab book.</Text>}
          </Stack>
        </Card>
      )}
      <Onboard opened={onboarding} onClose={() => setOnboarding(false)} onDone={(id) => nav(`/labbooks/${id}`)} />
      <ImportBook opened={importing} onClose={() => setImporting(false)} onDone={(id) => nav(`/labbooks/${id}`)} />
    </Stack>
  )
}

/** Bring in a lab book exported from CheMTlab (this site or another one). */
function ImportBook({ opened, onClose, onDone }: { opened: boolean; onClose: () => void; onDone: (id: string) => void }) {
  const { me } = useApp()
  const qc = useQueryClient()
  const groups = contributorGroups(me)
  const [file, setFile] = useState<File | null>(null)
  const [group, setGroup] = useState<string | null>(groups[0]?.group_id ?? null)
  const [prefix, setPrefix] = useState('')
  const run = useMutation({
    mutationFn: () => {
      const fd = new FormData()
      fd.append('file', file!)
      fd.append('group', group!)
      if (prefix) fd.append('prefix', prefix)
      return post<Notebook>('/api/notebooks/import/', fd)
    },
    onSuccess: (nb) => { qc.invalidateQueries({ queryKey: ['notebooks'] }); notifyOk(`${nb.title} imported`); onClose(); onDone(nb.id) },
    onError: notifyError,
  })
  return (
    <Modal opened={opened} onClose={onClose} title="Import a lab book" size="md">
      <Stack>
        <Text size="sm" c="dimmed">A file exported with "Export (JSON)" from any CheMTlab. Entries, reactions, amounts, characterisation and comments come in; bottles and attached files do not (they belong to the other site). It becomes your lab book.</Text>
        <FileInput label="Exported file (.json)" accept="application/json,.json" value={file} onChange={setFile} />
        <Select label="Group" data={groups.map((g) => ({ value: g.group_id, label: g.group_name }))} value={group} onChange={setGroup} />
        <TextInput label="Initials" description="Leave empty to keep the original ones (if free here)" maxLength={8} value={prefix} onChange={(e) => setPrefix(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
        <Button disabled={!file || !group} loading={run.isPending} onClick={() => run.mutate()}>Import</Button>
      </Stack>
    </Modal>
  )
}

function Onboard({ opened, onClose, onDone }: { opened: boolean; onClose: () => void; onDone: (id: string) => void }) {
  const { me } = useApp()
  const qc = useQueryClient()
  const groups = (me?.memberships ?? []).filter((m) => can(me, 'user_manager') || canManageMembers(me, m.group_id))
  const [v, setV] = useState<{ email: string; first_name: string; last_name: string; initials: string; group: string | null; role: string; notebook_title: string; start_number: number }>({ email: '', first_name: '', last_name: '', initials: '', group: groups[0]?.group_id ?? null, role: 'student', notebook_title: '', start_number: 1 })
  // initials must be unique: checked while typing
  const check = useQuery({
    queryKey: ['check-prefix', v.initials],
    queryFn: () => api<{ free: boolean; reason: string }>(`/api/notebooks/check-prefix/?prefix=${encodeURIComponent(v.initials)}`),
    enabled: v.initials.length > 0,
  })
  const taken = !!v.initials && check.data && !check.data.free
  const [result, setResult] = useState<Notebook | null>(null)
  const save = useMutation({
    mutationFn: () => post<Notebook>('/api/notebooks/onboard/', v),
    onSuccess: (nb) => {
      qc.invalidateQueries({ queryKey: ['notebooks'] })
      setResult(nb)
    },
    onError: notifyError,
  })
  const close = () => {
    const id = result?.id
    setResult(null)
    setV({ ...v, email: '', first_name: '', last_name: '', initials: '', notebook_title: '' })
    onClose()
    if (id) onDone(id)
  }
  return (
    <Modal opened={opened} onClose={close} title={result ? 'Lab book ready' : 'New lab book'} size="lg">
      {result ? (
        <Stack>
          <Alert color="teal">
            <b>{result.title}</b> created for {result.owner_name} ({result.owner_email}). Entries will be numbered <Code>{result.prefix}-{result.start_number ?? 1}</Code>, <Code>{result.prefix}-{(result.start_number ?? 1) + 1}</Code>…
          </Alert>
          {result.temporary_password ? (
            <>
              <Text size="sm">A new account was created. Give the student this temporary password; they can change it after signing in. It is shown only once.</Text>
              <Group wrap="nowrap">
                <Code block style={{ flex: 1, fontSize: 16 }}>{result.temporary_password}</Code>
                <CopyButton value={result.temporary_password}>{({ copied, copy }) => <Button variant="light" onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>}</CopyButton>
              </Group>
            </>
          ) : (
            <Text size="sm">The person already had an account; they will see the new lab book next time they sign in.</Text>
          )}
          <Button onClick={close}>Open the lab book</Button>
        </Stack>
      ) : (
        <Stack>
          <Text size="sm" c="dimmed">Creates the account if needed, adds the person to the group and gives them their own lab book.</Text>
          <TextInput label="Email" required value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} />
          <Group grow>
            <TextInput label="First name" value={v.first_name} onChange={(e) => setV({ ...v, first_name: e.target.value })} />
            <TextInput label="Last name" value={v.last_name} onChange={(e) => setV({ ...v, last_name: e.target.value })} />
            <TextInput label="Initials" description="Entry code prefix (unique)" maxLength={8} value={v.initials} onChange={(e) => setV({ ...v, initials: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })}
              error={taken ? `${v.initials} is already used by someone else` : undefined} />
          </Group>
          <Group grow>
            <Select label="Group" data={groups.map((g) => ({ value: g.group_id, label: g.group_name }))} value={v.group} onChange={(g) => setV({ ...v, group: g })} />
            <Select label="Role in the group" data={(Object.keys(ROLE_LABELS) as Role[]).map((r) => ({ value: r, label: ROLE_LABELS[r] }))} value={v.role} onChange={(r) => r && setV({ ...v, role: r })} />
          </Group>
          <Group grow>
            <TextInput label="Lab book title" placeholder="e.g. PhD 2026–2029, Mario Rossi" value={v.notebook_title} onChange={(e) => setV({ ...v, notebook_title: e.target.value })} />
            <NumberInput label="First entry number" description="e.g. 51 to continue a paper lab book" min={1} value={v.start_number} onChange={(x) => setV({ ...v, start_number: Number(x) || 1 })} />
          </Group>
          <Text size="xs" c="dimmed">Entries are numbered {v.initials || 'XX'}-{v.start_number}, {v.initials || 'XX'}-{v.start_number + 1}, … (no leading zeros).</Text>
          <Button onClick={() => save.mutate()} disabled={!v.email || !v.group || !!taken} loading={save.isPending}>Create</Button>
        </Stack>
      )}
    </Modal>
  )
}

export function LabBookPage() {
  const { id } = useParams()
  const { me } = useApp()
  const nav = useNavigate()
  const qc = useQueryClient()
  const nb = useQuery({ queryKey: ['notebook', id], queryFn: () => api<Notebook>(`/api/notebooks/${id}/`) })
  const exps = useQuery({ queryKey: ['experiments', 'nb', id], queryFn: () => api<Page<ExperimentSummary>>(`/api/experiments/?notebook=${id}&page_size=500`) })
  const camps = useQuery({ queryKey: ['campaigns', 'nb', id], queryFn: () => api<Page<Campaign>>(`/api/campaigns/?notebook=${id}`) })
  const [title, setTitle] = useState('')
  const [printing, setPrinting] = useState<PrintJob | null>(null)
  const stopPrinting = useCallback(() => setPrinting(null), [])
  const create = useMutation({
    mutationFn: () => post<Experiment>('/api/experiments/', { notebook: id, group: nb.data?.group, title, kind: 'synthesis' }),
    onSuccess: (e) => nav(`/eln/${e.id}`),
    onError: notifyError,
  })
  const update = useMutation({
    mutationFn: (body: Partial<Notebook>) => patch<Notebook>(`/api/notebooks/${id}/`, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['notebook', id] })
      qc.invalidateQueries({ queryKey: ['notebooks'] })
      notifyOk('Saved')
    },
    onError: notifyError,
  })
  const b = nb.data
  if (!b) return null
  const isOwner = b.owner === me?.id
  const manager = isPi(me, b.group) || can(me, 'user_manager')
  const canWrite = b.can_write ?? ((isOwner || isPi(me, b.group)) && b.is_active)
  const list = exps.data?.results ?? []
  const signed = list.filter((e) => e.is_locked).length
  return (
    <Stack gap="xl">
      <div>
        <Anchor component={Link} to="/labbooks" size="sm" c="dimmed">← Lab books</Anchor>
        <Group justify="space-between" align="end" mt={4}>
          <div>
            <Title order={1} fz={32}>{b.title}</Title>
            <Text c="dimmed">{b.owner_name} · {b.group_name} · entries {b.prefix}-{b.start_number ?? 1}…</Text>
          </div>
          <Menu position="bottom-end" shadow="md">
            <Menu.Target>
              <Button variant="default" leftSection={<IconPrinter size={16} />} rightSection={<IconChevronDown size={14} />}>Print or PDF</Button>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item leftSection={<IconPrinter size={15} />} onClick={() => setPrinting({ mode: 'short', books: [b.id] })}>Print, short (2 pages at most per entry)</Menu.Item>
              <Menu.Item leftSection={<IconPrinter size={15} />} onClick={() => setPrinting({ mode: 'long', books: [b.id] })}>Print, full record</Menu.Item>
              <Menu.Item leftSection={<IconFileTypePdf size={15} />} onClick={() => downloadPdf('notebooks', [b.id]).catch(notifyError)}>Download PDF (full record)</Menu.Item>
            </Menu.Dropdown>
          </Menu>
          {printing && <PrintExperiments job={printing} onDone={stopPrinting} />}
          <Button variant="default" component="a" href={`/api/notebooks/${b.id}/export/`}>Export (JSON)</Button>
          {canWrite && (
            <Group>
              <TextInput placeholder="Title of the new entry" value={title} onChange={(e) => setTitle(e.target.value)} w={300} onKeyDown={(e) => e.key === 'Enter' && title && create.mutate()} />
              <Button leftSection={<IconPlus size={16} />} disabled={!title} onClick={() => create.mutate()}>New entry</Button>
            </Group>
          )}
        </Group>
      </div>
      <SimpleGrid cols={{ base: 2, md: 4 }}>
        <Stat label="Entries" value={list.length} />
        <Stat label="Signed" value={signed} hint={list.length ? <Progress value={(100 * signed) / list.length} size="xs" mt={6} /> : null} />
        <Stat label="Screening campaigns" value={camps.data?.count ?? 0} />
        <Stat label="Best yield" value={list.reduce((m, e) => Math.max(m, e.best_yield ?? 0), 0) ? `${fmt(list.reduce((m, e) => Math.max(m, e.best_yield ?? 0), 0), 1)} %` : '—'} />
      </SimpleGrid>
      <Tabs defaultValue="entries">
        <Tabs.List>
          <Tabs.Tab value="entries" leftSection={<IconBook2 size={14} />}>Entries</Tabs.Tab>
          <Tabs.Tab value="screens" leftSection={<IconChartDots3 size={14} />}>Screening ({camps.data?.count ?? 0})</Tabs.Tab>
          <Tabs.Tab value="about">About</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="entries" pt="md">
          <Card padding={0}>
            <Table highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Code</Table.Th>
                  <Table.Th>Title</Table.Th>
                  <Table.Th>Date</Table.Th>
                  <Table.Th>Yield</Table.Th>
                  <Table.Th>Status</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {list.map((e) => (
                  <Table.Tr key={e.id} onClick={() => nav(`/eln/${e.id}`)} style={{ cursor: 'pointer' }}>
                    <Table.Td ff="ui-monospace, Menlo, monospace" fw={600} className="ct-nowrap">
                      <ExperimentPreview id={e.id}><span>{e.code}</span></ExperimentPreview>
                    </Table.Td>
                    <Table.Td>
                      {e.title || 'Untitled experiment'}
                      {e.tags.length > 0 && <Text size="xs" c="dimmed">{e.tags.map((t) => `#${t}`).join(' ')}</Text>}
                    </Table.Td>
                    <Table.Td className="ct-nowrap"><Text size="sm">{fmtDate(e.created_at)}</Text></Table.Td>
                    <Table.Td className="ct-nowrap">{e.best_yield != null ? `${fmt(e.best_yield, 1)} %` : ''}</Table.Td>
                    <Table.Td className="ct-nowrap">
                      <Group gap={4}>
                        <StatusDot e={{ status: e.status }} size="xs" />
                        {e.is_locked && <StatusDot e={e} size="xs" />}
                      </Group>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
            {!list.length && <Text c="dimmed" p="lg">No entries yet.</Text>}
          </Card>
        </Tabs.Panel>
        <Tabs.Panel value="screens" pt="md">
          <Text size="sm" c="dimmed" mb="sm">Open an entry and choose <b>Screen this reaction</b> to start a campaign; its runs can become entries of this lab book.</Text>
          <SimpleGrid cols={{ base: 1, md: 2 }}>
            {camps.data?.results.map((c) => (
              <CampaignPreview key={c.id} id={c.id}>
                <Card component={Link} to={`/screening/${c.id}`}>
                  <Group justify="space-between"><Text fw={600}>{c.title}</Text><StatusBadge status={c.status} /></Group>
                  <Text size="xs" c="dimmed">{c.variables.map((v) => v.name).join(' × ')}</Text>
                  <Progress mt="sm" value={c.run_count ? (100 * (c.done_count ?? 0)) / c.run_count : 0} />
                  <Text size="xs" c="dimmed">{c.done_count} / {c.run_count} runs · hover for the results</Text>
                </Card>
              </CampaignPreview>
            ))}
          </SimpleGrid>
        </Tabs.Panel>
        <Tabs.Panel value="about" pt="md">
          <Card maw={640}>
            <Stack>
              <Textarea label="Description" defaultValue={b.description} readOnly={!canWrite} onBlur={(e) => e.target.value !== b.description && update.mutate({ description: e.target.value })} autosize minRows={2} />
              <Text size="sm">Owner: <b>{b.owner_name}</b> ({b.owner_email})</Text>
              <Text size="sm">Created {fmtDateTime(b.created_at)}</Text>
              {manager && (
                <Group>
                  <Select label="Who can read it" data={[{ value: 'group', label: 'The whole group' }, { value: 'private', label: 'Only the owner and PIs' }]} value={b.visibility} onChange={(x) => x && update.mutate({ visibility: x as Notebook['visibility'] })} />
                  <Button mt={24} variant="default" onClick={() => {
                    if (b.is_active && !confirm(`Archive "${b.title}"? Nobody can add or change entries until a PI re-opens it.`)) return
                    update.mutate({ is_active: !b.is_active })
                  }}>{b.is_active ? 'Archive (read-only)' : 'Re-open'}</Button>
                </Group>
              )}
            </Stack>
          </Card>
        </Tabs.Panel>
      </Tabs>
    </Stack>
  )
}

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: React.ReactNode }) {
  return (
    <Card padding="md">
      <Text size="xs" c="dimmed">{label}</Text>
      <Text fz={26} fw={700}>{value}</Text>
      <Box>{hint}</Box>
    </Card>
  )
}
