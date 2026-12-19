import { ActionIcon, Alert, Anchor, Badge, Button, Card, Checkbox, Code, Group, Modal, PasswordInput, Stack, Table, Text, TextInput, Title, Tooltip } from '@mantine/core'
import { IconKey, IconRefresh, IconSearch, IconTrash, IconWorld } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api, del, patch, post } from '../api/client'
import { useApp } from '../components/context'
import { fmtDateTime, notifyError, notifyOk } from '../components/pickers'

export type FederationStatus = { federation: boolean; publishing: boolean; partners: number }
type Hit = { compound: string; cas: string; inchikey: string; group: string; institution: string; contact: string; amounts: Record<string, number>; containers: number }
type Partner = { id: string; name: string; url: string; contact_email: string; inbound_prefix: string; has_outbound_token: boolean; is_active: boolean; last_contact: string | null }
type Page<T> = { results: T[] } | T[]
const rows = <T,>(p: Page<T> | undefined): T[] => (Array.isArray(p) ? p : (p?.results ?? []))

export const useFederationStatus = () =>
  useQuery({ queryKey: ['federation', 'status'], queryFn: () => api<FederationStatus>('/api/federation/status/'), staleTime: 300_000 })

function Hits({ hits }: { hits: Hit[] }) {
  if (!hits.length) return <Text size="sm" c="dimmed">No shared stock matches.</Text>
  return (
    <Table.ScrollContainer minWidth={560}>
    <Table>
      <Table.Thead><Table.Tr><Table.Th>Compound</Table.Th><Table.Th>CAS</Table.Th><Table.Th>Group</Table.Th><Table.Th>Available</Table.Th><Table.Th>Contact</Table.Th></Table.Tr></Table.Thead>
      <Table.Tbody>
        {hits.map((h, i) => (
          <Table.Tr key={i}>
            <Table.Td fw={500}>{h.compound}</Table.Td>
            <Table.Td>{h.cas}</Table.Td>
            <Table.Td>{h.group} <Text span size="xs" c="dimmed">· {h.institution}</Text></Table.Td>
            <Table.Td>{Object.entries(h.amounts).map(([u, v]) => `${v} ${u}`).join(', ')} <Text span size="xs" c="dimmed">({h.containers})</Text></Table.Td>
            <Table.Td>{h.contact ? <Anchor size="sm" href={`mailto:${h.contact}?subject=${encodeURIComponent(`Borrowing ${h.compound}`)}`}>{h.contact}</Anchor> : <Text size="xs" c="dimmed">—</Text>}</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
    </Table.ScrollContainer>
  )
}

function Partners() {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['partners'], queryFn: () => api<Page<Partner>>('/api/federation/partners/') })
  const [form, setForm] = useState({ name: '', url: '', contact_email: '', outbound_token: '' })
  const [shown, setShown] = useState<{ name: string; token: string } | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: ['partners'] })
  const add = useMutation({
    mutationFn: () => post<Partner & { inbound_token: string }>('/api/federation/partners/', form),
    onSuccess: (p) => { setShown({ name: p.name, token: p.inbound_token }); setForm({ name: '', url: '', contact_email: '', outbound_token: '' }); refresh() },
    onError: notifyError,
  })
  const rotate = useMutation({
    mutationFn: (p: Partner) => post<{ inbound_token: string }>(`/api/federation/partners/${p.id}/rotate-token/`).then((r) => ({ name: p.name, token: r.inbound_token })),
    onSuccess: (x) => { setShown(x); refresh() },
    onError: notifyError,
  })
  const toggle = useMutation({ mutationFn: (p: Partner) => patch(`/api/federation/partners/${p.id}/`, { is_active: !p.is_active }), onSuccess: refresh, onError: notifyError })
  const remove = useMutation({ mutationFn: (p: Partner) => del(`/api/federation/partners/${p.id}/`), onSuccess: refresh, onError: notifyError })
  // their token usually arrives after the partner was added (each side adds the other first)
  const [tokenFor, setTokenFor] = useState<Partner | null>(null)
  const [theirToken, setTheirToken] = useState('')
  const setToken = useMutation({
    mutationFn: () => patch(`/api/federation/partners/${tokenFor!.id}/`, { outbound_token: theirToken.trim() }),
    onSuccess: () => { notifyOk('Their token saved'); setTokenFor(null); setTheirToken(''); refresh() },
    onError: notifyError,
  })
  return (
    <Card>
      <Text fw={600} mb={4}>Partner institutions</Text>
      <Text size="xs" c="dimmed" mb="sm">
        Each side creates the other as a partner. Give your partner the token CheMTlab shows you (it is shown once); paste the token they give you as “their token”.
      </Text>
      <Table.ScrollContainer minWidth={560}>
      <Table mb="md">
        <Table.Thead><Table.Tr><Table.Th>Name</Table.Th><Table.Th>Address</Table.Th><Table.Th>Their token</Table.Th><Table.Th>Last contact</Table.Th><Table.Th>Active</Table.Th><Table.Th /></Table.Tr></Table.Thead>
        <Table.Tbody>
          {rows(list.data).map((p) => (
            <Table.Tr key={p.id}>
              <Table.Td fw={500}>{p.name}</Table.Td>
              <Table.Td><Text size="xs">{p.url}</Text></Table.Td>
              <Table.Td>{p.has_outbound_token ? <Badge color="green" variant="light">set</Badge> : <Badge color="gray" variant="light">missing</Badge>}</Table.Td>
              <Table.Td><Text size="xs">{p.last_contact ? fmtDateTime(p.last_contact) : 'never'}</Text></Table.Td>
              <Table.Td><Checkbox checked={p.is_active} onChange={() => toggle.mutate(p)} /></Table.Td>
              <Table.Td>
                <Group gap={4} justify="flex-end">
                  <Tooltip label={p.has_outbound_token ? 'Replace their token' : 'Paste their token'}><ActionIcon variant="subtle" color="gray" onClick={() => { setTheirToken(''); setTokenFor(p) }}><IconKey size={16} /></ActionIcon></Tooltip>
                  <Tooltip label="New token for them"><ActionIcon variant="subtle" color="gray" onClick={() => rotate.mutate(p)}><IconRefresh size={16} /></ActionIcon></Tooltip>
                  <ActionIcon variant="subtle" color="red" onClick={() => window.confirm(`Remove ${p.name}?`) && remove.mutate(p)}><IconTrash size={16} /></ActionIcon>
                </Group>
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      </Table.ScrollContainer>
      <Group align="end" grow>
        <TextInput label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <TextInput label="Address" placeholder="https://chemtlab.partner.edu" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />
        <TextInput label="Admin email" value={form.contact_email} onChange={(e) => setForm({ ...form, contact_email: e.target.value })} />
        <PasswordInput label="Their token (optional)" value={form.outbound_token} onChange={(e) => setForm({ ...form, outbound_token: e.target.value })} />
        <Button onClick={() => add.mutate()} loading={add.isPending} disabled={!form.name || !form.url}>Add</Button>
      </Group>
      <Modal opened={!!tokenFor} onClose={() => setTokenFor(null)} title={`Their token for ${tokenFor?.name}`}>
        <Text size="sm" mb="xs">Paste the token {tokenFor?.name}'s administrator gave you. CheMTlab sends it when it asks them for shared stock.</Text>
        <PasswordInput label="Their token" value={theirToken} onChange={(e) => setTheirToken(e.target.value)} data-autofocus />
        <Button mt="md" fullWidth onClick={() => setToken.mutate()} loading={setToken.isPending} disabled={!theirToken.trim()}>Save</Button>
      </Modal>
      <Modal opened={!!shown} onClose={() => setShown(null)} title={`Token for ${shown?.name}`}>
        <Text size="sm" mb="xs">Send this to the partner's administrator over a safe channel. It will not be shown again.</Text>
        <Code block>{shown?.token}</Code>
        <Button mt="md" fullWidth onClick={() => { void navigator.clipboard?.writeText(shown?.token ?? ''); notifyOk('Copied') }}>Copy</Button>
      </Modal>
    </Card>
  )
}

export default function Federation() {
  const { me } = useApp()
  const status = useFederationStatus()
  const [q, setQ] = useState('')
  const search = useMutation({
    mutationFn: () => api<{ local: Hit[]; partners: { partner: string; contact: string; results: Hit[]; error?: string }[] }>(`/api/federation/search/?q=${encodeURIComponent(q)}`),
    onError: notifyError,
  })
  return (
    <Stack p="xl" maw={1200}>
      <Group gap="sm"><IconWorld size={26} stroke={1.5} /><Title order={2}>Partner network</Title></Group>
      <Text c="dimmed" size="sm">
        Find a chemical in groups that share their stock, here and at partner institutions, and ask to borrow it instead of ordering. Only the compound, amount, group and contact email are shared; never locations or barcodes.
      </Text>
      {status.data && !status.data.federation && (
        <Alert color="gray">Partner search is switched off on this instance. An administrator can enable it with <Code>CHEMTLAB_ALLOW_FEDERATION=true</Code>.</Alert>
      )}
      <Card>
        <form onSubmit={(e) => { e.preventDefault(); if (q.trim().length >= 2) search.mutate() }}>
          <Group>
            <TextInput flex={1} leftSection={<IconSearch size={16} />} placeholder="Name, CAS or InChIKey" value={q} onChange={(e) => setQ(e.target.value)} />
            <Button type="submit" loading={search.isPending} disabled={!status.data?.federation}>Search</Button>
          </Group>
        </form>
      </Card>
      {search.data && (
        <>
          <Card><Text fw={600} mb="xs">This institution</Text><Hits hits={search.data.local} /></Card>
          {search.data.partners.map((p) => (
            <Card key={p.partner}>
              <Text fw={600} mb="xs">{p.partner}</Text>
              {p.error ? <Alert color="orange" p="xs">{p.error}</Alert> : <Hits hits={p.results} />}
            </Card>
          ))}
        </>
      )}
      {me?.is_staff && <Partners />}
    </Stack>
  )
}

export function ZenodoDialog({ experimentId, opened, onClose }: { experimentId: string; opened: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const [token, setToken] = useState('')
  const [sandbox, setSandbox] = useState(true)
  const [publish, setPublish] = useState(false)
  const go = useMutation({
    mutationFn: () => post<{ url: string; state: string; doi?: string }>(`/api/experiments/${experimentId}/publish-zenodo/`, { token, sandbox, publish }),
    onSuccess: (r) => {
      setToken('')
      notifyOk(r.doi ? `Published, DOI ${r.doi}` : 'Draft created on Zenodo, finish it there')
      qc.invalidateQueries({ queryKey: ['experiment', experimentId] })
      if (r.url) window.open(r.url, '_blank', 'noopener')
      onClose()
    },
    onError: notifyError,
  })
  return (
    <Modal opened={opened} onClose={onClose} title="Deposit on Zenodo">
      <Stack>
        <Text size="sm">
          The signed record is exported as an RO-Crate and uploaded to Zenodo under your name (and ORCID, if set), licensed CC-BY 4.0. By default a <b>draft</b> is created so you can review it before minting a DOI.
        </Text>
        <PasswordInput
          label="Zenodo personal access token"
          description="Scopes deposit:write (and deposit:actions to publish). Used once, never stored."
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
        <Checkbox label="Use the Zenodo sandbox (test, no real DOI)" checked={sandbox} onChange={(e) => setSandbox(e.currentTarget.checked)} />
        <Checkbox label="Publish immediately (mints a permanent DOI)" checked={publish} onChange={(e) => setPublish(e.currentTarget.checked)} />
        {publish && !sandbox && <Alert color="orange" p="xs">Published Zenodo records cannot be deleted.</Alert>}
        <Button onClick={() => go.mutate()} loading={go.isPending} disabled={!token}>Upload</Button>
      </Stack>
    </Modal>
  )
}
