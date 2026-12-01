import {
  Alert,
  Anchor,
  Avatar,
  Badge,
  Box,
  Button,
  Card,
  Code,
  CopyButton,
  Group,
  Modal,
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
import { IconBook2, IconChartDots3, IconPlus, IconUserPlus } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'

import { api, patch, post } from '../../api/client'
import type { Campaign, Experiment, ExperimentSummary, Notebook } from '../../api/modules'
import type { Page } from '../../api/types'
import { can, hasRole, isPiAnywhere, useApp } from '../../components/context'
import { fmt, fmtDate, fmtDateTime, notifyError, notifyOk, StatusBadge } from '../../components/pickers'
import { CampaignPreview, ExperimentPreview } from '../../components/Previews'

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
  const books = useQuery({
    queryKey: ['notebooks', scope],
    queryFn: () => api<Page<Notebook>>(`/api/notebooks/?page_size=200${scope === 'mine' ? '&mine=1' : ''}`),
  })
  const manager = isPiAnywhere(me) || can(me, 'user_manager')
  return (
    <Stack gap="xl">
      <Group justify="space-between" align="end">
        <div>
          <Title order={1} fz={32}>Lab books</Title>
          <Text c="dimmed">Each researcher writes in their own lab book. PIs and administrators set them up and can read and countersign every entry.</Text>
        </div>
        <Group>
          <SegmentedControl value={scope} onChange={setScope} data={[{ value: 'all', label: 'All I can see' }, { value: 'mine', label: 'Mine' }]} />
          {manager && (
            <Button leftSection={<IconUserPlus size={16} />} onClick={() => setOnboarding(true)}>
              New lab book / student
            </Button>
          )}
        </Group>
      </Group>
      <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="lg">
        {books.data?.results.map((b) => (
          <Card key={b.id} component={Link} to={`/labbooks/${b.id}`} padding="lg" style={{ opacity: b.is_active ? 1 : 0.6 }}>
            <Group justify="space-between" align="start">
              <Group gap="sm">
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
    </Stack>
  )
}

function Onboard({ opened, onClose, onDone }: { opened: boolean; onClose: () => void; onDone: (id: string) => void }) {
  const { me } = useApp()
  const qc = useQueryClient()
  const groups = (me?.memberships ?? []).filter((m) => me?.is_staff || can(me, 'user_manager') || m.role === 'pi' || m.role === 'admin')
  const [v, setV] = useState<{ email: string; first_name: string; last_name: string; initials: string; group: string | null; role: string; notebook_title: string }>({ email: '', first_name: '', last_name: '', initials: '', group: groups[0]?.group_id ?? null, role: 'member', notebook_title: '' })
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
            <b>{result.title}</b> created for {result.owner_name} ({result.owner_email}). Entries will be numbered <Code>{result.prefix}-0001</Code>, <Code>{result.prefix}-0002</Code>…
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
            <TextInput label="Initials" description="Entry code prefix" maxLength={6} value={v.initials} onChange={(e) => setV({ ...v, initials: e.target.value.toUpperCase() })} />
          </Group>
          <Group grow>
            <Select label="Group" data={groups.map((g) => ({ value: g.group_id, label: g.group_name }))} value={v.group} onChange={(g) => setV({ ...v, group: g })} />
            <Select label="Role in the group" data={[{ value: 'member', label: 'Member (student, postdoc)' }, { value: 'viewer', label: 'Viewer' }, { value: 'pi', label: 'PI' }, { value: 'admin', label: 'Group admin' }]} value={v.role} onChange={(r) => r && setV({ ...v, role: r })} />
          </Group>
          <TextInput label="Lab book title" placeholder="e.g. PhD 2026–2029, Mario Rossi" value={v.notebook_title} onChange={(e) => setV({ ...v, notebook_title: e.target.value })} />
          <Button onClick={() => save.mutate()} disabled={!v.email || !v.group} loading={save.isPending}>Create</Button>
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
  const create = useMutation({
    mutationFn: () => post<Experiment>('/api/experiments/', { notebook: id, group: nb.data?.group, title, kind: 'synthesis' }),
    onSuccess: (e) => nav(`/eln/${e.id}`),
    onError: notifyError,
  })
  const update = useMutation({
    mutationFn: (body: Partial<Notebook>) => patch<Notebook>(`/api/notebooks/${id}/`, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['notebook', id] })
      notifyOk('Saved')
    },
    onError: notifyError,
  })
  const b = nb.data
  if (!b) return null
  const isOwner = b.owner === me?.id
  const manager = hasRole(me, b.group, 'pi') || can(me, 'user_manager')
  const canWrite = (isOwner || manager) && b.is_active
  const list = exps.data?.results ?? []
  const signed = list.filter((e) => e.is_locked).length
  return (
    <Stack gap="xl">
      <div>
        <Anchor component={Link} to="/labbooks" size="sm" c="dimmed">← Lab books</Anchor>
        <Group justify="space-between" align="end" mt={4}>
          <div>
            <Title order={1} fz={32}>{b.title}</Title>
            <Text c="dimmed">{b.owner_name} · {b.group_name} · entries {b.prefix}-0001…</Text>
          </div>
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
                      {e.title}
                      {e.tags.length > 0 && <Text size="xs" c="dimmed">{e.tags.map((t) => `#${t}`).join(' ')}</Text>}
                    </Table.Td>
                    <Table.Td className="ct-nowrap"><Text size="sm">{fmtDate(e.created_at)}</Text></Table.Td>
                    <Table.Td className="ct-nowrap">{e.best_yield != null ? `${fmt(e.best_yield, 1)} %` : ''}</Table.Td>
                    <Table.Td className="ct-nowrap">
                      <Group gap={4}>
                        <StatusBadge status={e.status} />
                        {e.is_locked && <Badge size="sm" color="teal">{e.witnessed_at ? 'witnessed' : 'signed'}</Badge>}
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
                  <Button mt={24} variant="default" onClick={() => update.mutate({ is_active: !b.is_active })}>{b.is_active ? 'Archive (read-only)' : 'Re-open'}</Button>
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
