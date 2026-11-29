import { Alert, Anchor, Badge, Button, Card, Code, CopyButton, Grid, Group, Modal, Select, SegmentedControl, Stack, Table, Text, TextInput, Title } from '@mantine/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'

import { api, post } from '../api/client'
import type { ExperimentSummary, InboxFile, Instrument } from '../api/modules'
import type { Page } from '../api/types'
import { isPiAnywhere, useApp, writableGroups } from '../components/context'
import { fmtDateTime, notifyError, notifyOk } from '../components/pickers'

export default function Instruments() {
  const { me } = useApp()
  const qc = useQueryClient()
  const [status, setStatus] = useState('pending')
  const inbox = useQuery({ queryKey: ['inbox', status], queryFn: () => api<Page<InboxFile>>(`/api/instrument-inbox/?status=${status}`) })
  const instruments = useQuery({ queryKey: ['instruments'], queryFn: () => api<Page<Instrument>>('/api/instruments/') })
  const exps = useQuery({ queryKey: ['experiments', 'open-for-inbox'], queryFn: () => api<Page<ExperimentSummary>>('/api/experiments/?page_size=200') })
  const [token, setToken] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [v, setV] = useState<{ name: string; kind: string; group: string | null }>({ name: '', kind: 'NMR', group: writableGroups(me)[0]?.group_id ?? null })
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['inbox'] })
    qc.invalidateQueries({ queryKey: ['instruments'] })
  }
  const assign = useMutation({
    mutationFn: ({ id, experiment }: { id: string; experiment: string }) => post(`/api/instrument-inbox/${id}/assign/`, { experiment }),
    onSuccess: () => {
      notifyOk('File attached')
      refresh()
    },
    onError: notifyError,
  })
  const ignore = useMutation({ mutationFn: (id: string) => post(`/api/instrument-inbox/${id}/ignore/`), onSuccess: refresh, onError: notifyError })
  const create = useMutation({
    mutationFn: () => post<Instrument>('/api/instruments/', v),
    onSuccess: (inst) => {
      setAdding(false)
      setToken(inst.token ?? null)
      refresh()
    },
    onError: notifyError,
  })
  const rotate = useMutation({
    mutationFn: (id: string) => post<{ token: string }>(`/api/instruments/${id}/rotate-token/`),
    onSuccess: (r) => setToken(r.token),
    onError: notifyError,
  })
  const openExps = (exps.data?.results ?? []).filter((e) => !e.is_locked)
  return (
    <Stack>
      <div>
        <Title order={2}>Instruments</Title>
        <Text c="dimmed">
          Instrument PCs run <Code>chemtlab-agent</Code> and push files here. Files named with a notebook code (e.g. <Code>AB-0042_1H.jdx</Code>) are attached automatically.
        </Text>
      </div>
      <Grid gutter="xl">
        <Grid.Col span={{ base: 12, lg: 8 }}>
          <Group justify="space-between" mb="sm">
            <Text fw={600} fz="lg">Inbox</Text>
            <SegmentedControl size="xs" value={status} onChange={setStatus} data={[{ value: 'pending', label: 'To assign' }, { value: 'assigned', label: 'Assigned' }, { value: 'ignored', label: 'Ignored' }]} />
          </Group>
          <Card padding={0}>
            <Table>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>File</Table.Th>
                  <Table.Th>Instrument</Table.Th>
                  <Table.Th>Received</Table.Th>
                  <Table.Th>{status === 'pending' ? 'Attach to' : 'Experiment'}</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {inbox.data?.results.map((f) => (
                  <Table.Tr key={f.id}>
                    <Table.Td>
                      <Anchor href={f.file} target="_blank" size="sm">{f.name}</Anchor>
                      <Text size="xs" c="dimmed">{(f.size / 1024).toFixed(1)} kB</Text>
                    </Table.Td>
                    <Table.Td>{f.instrument_name}</Table.Td>
                    <Table.Td><Text size="xs">{fmtDateTime(f.created_at)}</Text></Table.Td>
                    <Table.Td>
                      {status === 'pending' ? (
                        <Group gap="xs" wrap="nowrap">
                          <Select size="xs" searchable placeholder="Experiment…" w={240} data={openExps.map((e) => ({ value: e.id, label: `${e.code} ${e.title}` }))} onChange={(x) => x && assign.mutate({ id: f.id, experiment: x })} />
                          <Button size="compact-xs" variant="subtle" color="gray" onClick={() => ignore.mutate(f.id)}>Ignore</Button>
                        </Group>
                      ) : f.experiment ? (
                        <Anchor component={Link} to={`/eln/${f.experiment}`} size="sm">{f.experiment_code}</Anchor>
                      ) : '—'}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
            {inbox.data?.count === 0 && <Text c="dimmed" p="lg" size="sm">Nothing here.</Text>}
          </Card>
        </Grid.Col>
        <Grid.Col span={{ base: 12, lg: 4 }}>
          <Group justify="space-between" mb="sm">
            <Text fw={600} fz="lg">Connected instruments</Text>
            {(isPiAnywhere(me) || me?.is_staff) && <Button size="compact-sm" onClick={() => setAdding(true)}>Add</Button>}
          </Group>
          <Stack gap="sm">
            {instruments.data?.results.map((i) => (
              <Card key={i.id} padding="md">
                <Group justify="space-between">
                  <div>
                    <Text fw={600}>{i.name}</Text>
                    <Text size="xs" c="dimmed">{i.kind} · {i.group_name || 'shared'} · token {i.token_prefix}…</Text>
                    <Text size="xs" c={i.last_seen ? 'teal' : 'dimmed'}>{i.last_seen ? `last upload ${fmtDateTime(i.last_seen)}` : 'never connected'}</Text>
                  </div>
                  {i.pending > 0 && <Badge color="orange">{i.pending}</Badge>}
                </Group>
                <Button mt="xs" size="compact-xs" variant="subtle" onClick={() => confirm('Create a new token? The old one stops working.') && rotate.mutate(i.id)}>New token</Button>
              </Card>
            ))}
            {instruments.data?.count === 0 && <Text size="sm" c="dimmed">No instruments yet.</Text>}
          </Stack>
        </Grid.Col>
      </Grid>
      <Modal opened={adding} onClose={() => setAdding(false)} title="Add an instrument">
        <Stack>
          <TextInput label="Name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="Bruker Avance 400" />
          <Select label="Type" data={['NMR', 'LC-MS', 'GC-MS', 'HPLC', 'IR', 'UV-Vis', 'Plate reader', 'Other']} value={v.kind} onChange={(k) => k && setV({ ...v, kind: k })} />
          <Select label="Group" clearable description="Empty: shared facility instrument (admins only)" data={writableGroups(me).map((g) => ({ value: g.group_id, label: g.group_name }))} value={v.group} onChange={(g) => setV({ ...v, group: g })} />
          <Button onClick={() => create.mutate()} disabled={!v.name}>Create & show token</Button>
        </Stack>
      </Modal>
      <Modal opened={!!token} onClose={() => setToken(null)} title="Instrument token" size="lg">
        <Stack>
          <Alert color="orange">Copy it now: it is shown only once. Store it on the instrument PC only.</Alert>
          <Group wrap="nowrap">
            <Code block style={{ flex: 1 }}>{token}</Code>
            <CopyButton value={token ?? ''}>{({ copied, copy }) => <Button onClick={copy} variant="light">{copied ? 'Copied' : 'Copy'}</Button>}</CopyButton>
          </Group>
          <Text size="sm">On the instrument PC (Python 3.9+, no extra packages):</Text>
          <Code block>{`python chemtlab-agent.py --server ${window.location.origin} --token ${token ?? 'ct_…'} --folder "D:\\Export"`}</Code>
          <Text size="xs" c="dimmed">The agent is in the CheMTlab repository under tools/chemtlab-agent.py.</Text>
        </Stack>
      </Modal>
    </Stack>
  )
}
