import { Alert, Anchor, Badge, Button, Card, Code, CopyButton, Grid, Group, Modal, Select, SegmentedControl, Stack, Switch, Table, Text, TextInput, Title, Tooltip } from '@mantine/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'

import { api, post } from '../api/client'
import type { ExperimentSummary, InboxFile, Instrument, WatchFolder } from '../api/modules'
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
          Files reach CheMTlab from folders the server watches or from <Code>chemtlab-agent</Code> on instrument PCs. An experiment code in the file or folder name (e.g. <Code>AB-42_1H.jdx</Code> or <Code>AB-42/fid</Code>) attaches it to that experiment automatically. Files over 10 MB are linked where they are, not uploaded.
        </Text>
      </div>
      <Grid gutter="xl">
        <Grid.Col span={{ base: 12, lg: 8 }}>
          <Group justify="space-between" mb="sm">
            <Text fw={600} fz="lg">Inbox</Text>
            <SegmentedControl size="xs" value={status} onChange={setStatus} data={[{ value: 'pending', label: 'To assign' }, { value: 'assigned', label: 'Assigned' }, { value: 'ignored', label: 'Ignored' }]} />
          </Group>
          <Card padding={0}>
            <Table.ScrollContainer minWidth={560}>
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
                      {f.file ? <Anchor href={f.file} target="_blank" size="sm">{f.name}</Anchor> : <Text size="sm">{f.name}</Text>}
                      <Text size="xs" c="dimmed">{fileSize(f.size)}{f.link ? ' · linked, not uploaded' : ''}</Text>
                      {f.link && <LinkPath path={f.link} />}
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
            </Table.ScrollContainer>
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
          <WatchFolders />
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

export const fileSize = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024).toFixed(1)} kB`)

/** Where a large file stays: copy the path to open it from the share. */
export function LinkPath({ path }: { path: string }) {
  return (
    <Group gap={4} wrap="nowrap">
      <Code style={{ fontSize: 11, wordBreak: 'break-all' }}>{path}</Code>
      <CopyButton value={path}>{({ copied, copy }) => <Button size="compact-xs" variant="subtle" onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>}</CopyButton>
    </Group>
  )
}

function WatchFolders() {
  const { me } = useApp()
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['watch-folders'], queryFn: () => api<Page<WatchFolder>>('/api/watch-folders/') })
  const [v, setV] = useState<{ name: string; path: string; pattern: string; group: string | null; recursive: boolean }>({ name: '', path: '', pattern: '*', group: writableGroups(me)[0]?.group_id ?? null, recursive: true })
  const [open, setOpen] = useState(false)
  const refresh = () => { qc.invalidateQueries({ queryKey: ['watch-folders'] }); qc.invalidateQueries({ queryKey: ['inbox'] }) }
  const add = useMutation({ mutationFn: () => post('/api/watch-folders/', v), onSuccess: () => { setOpen(false); setV({ ...v, name: '', path: '' }); refresh() }, onError: notifyError })
  const scan = useMutation({ mutationFn: (id: string) => post<{ taken: number }>(`/api/watch-folders/${id}/scan-now/`), onSuccess: (r) => { notifyOk(`${r.taken} new file(s)`); refresh() }, onError: notifyError })
  const toggle = useMutation({ mutationFn: (f: WatchFolder) => api(`/api/watch-folders/${f.id}/`, { method: 'PATCH', body: JSON.stringify({ is_active: !f.is_active }) }), onSuccess: refresh, onError: notifyError })
  const remove = useMutation({ mutationFn: (id: string) => api(`/api/watch-folders/${id}/`, { method: 'DELETE' }), onSuccess: refresh, onError: notifyError })
  return (
    <>
      <Group justify="space-between" mt="lg" mb="sm">
        <Text fw={600} fz="lg">Watched folders</Text>
        <Button size="compact-sm" onClick={() => setOpen(true)}>Add a folder</Button>
      </Group>
      <Stack gap="sm">
        {list.data?.results.map((f) => (
          <Card key={f.id} padding="md" style={{ opacity: f.is_active ? 1 : 0.55 }}>
            <Group justify="space-between" wrap="nowrap" align="flex-start">
              <div style={{ minWidth: 0 }}>
                <Text fw={600}>{f.name || f.path.split(/[\\/]/).filter(Boolean).pop()}</Text>
                <Code style={{ fontSize: 11, wordBreak: 'break-all' }}>{f.path}</Code>
                <Text size="xs" c="dimmed">{f.pattern !== '*' ? `${f.pattern} · ` : ''}{f.group_name || 'personal'} · {f.files_taken} file(s) · {f.last_scan ? `checked ${fmtDateTime(f.last_scan)}` : 'not checked yet'}</Text>
                {!f.reachable && <Text size="xs" c="red">The server cannot reach this folder.</Text>}
                {f.last_error && <Text size="xs" c="orange">{f.last_error}</Text>}
              </div>
              <Tooltip label={f.is_active ? 'Watching (every minute)' : 'Paused'}><Switch size="sm" checked={f.is_active} onChange={() => toggle.mutate(f)} /></Tooltip>
            </Group>
            <Group gap={4} mt="xs">
              <Button size="compact-xs" variant="subtle" loading={scan.isPending} onClick={() => scan.mutate(f.id)}>Check now</Button>
              <Button size="compact-xs" variant="subtle" color="red" onClick={() => confirm('Stop watching this folder? Files already taken in stay.') && remove.mutate(f.id)}>Remove</Button>
            </Group>
          </Card>
        ))}
        {list.data?.count === 0 && <Text size="sm" c="dimmed">No folders yet. Add the export folder of an instrument (a local disk or a network share the server can read).</Text>}
      </Stack>
      <Modal opened={open} onClose={() => setOpen(false)} title="Watch a folder">
        <Stack>
          <TextInput label="Folder" required placeholder={'\\\\nmr-pc\\export  or  /mnt/instruments/nmr'} value={v.path} onChange={(e) => setV({ ...v, path: e.target.value })} description="As the server sees it. Administrators may limit which folders can be watched." />
          <TextInput label="Name" placeholder="Bruker 400 exports" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
          <Group grow>
            <TextInput label="Only files like" value={v.pattern} onChange={(e) => setV({ ...v, pattern: e.target.value || '*' })} />
            <Select label="Group" clearable data={writableGroups(me).map((g) => ({ value: g.group_id, label: g.group_name }))} value={v.group} onChange={(g) => setV({ ...v, group: g })} />
          </Group>
          <Switch label="Include sub-folders" checked={v.recursive} onChange={(e) => setV({ ...v, recursive: e.currentTarget.checked })} />
          <Text size="xs" c="dimmed">Every minute, new files are attached to the experiment whose code is in the file or folder name; the rest wait in the inbox. Files over 10 MB are only linked.</Text>
          <Button onClick={() => add.mutate()} disabled={!v.path.trim()} loading={add.isPending}>Watch this folder</Button>
        </Stack>
      </Modal>
    </>
  )
}
