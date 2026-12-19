/** Instance settings for administrators: bottle statuses (and more sections below). */
import { ActionIcon, Badge, Button, Card, Group, NumberInput, Select, Stack, Switch, Table, Text, TextInput, Title } from '@mantine/core'
import { IconPlus, IconTrash } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api, del, patch, post } from '../api/client'
import type { StatusOption } from '../api/types'
import { fmtDateTime, notifyError, notifyOk } from '../components/pickers'
import { fileSize } from './Instruments'

const MANTINE_COLORS = ['gray', 'red', 'pink', 'grape', 'violet', 'indigo', 'blue', 'cyan', 'teal', 'green', 'lime', 'yellow', 'orange', 'dark']

export function BottleStatuses() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['container-statuses', 'all'], queryFn: () => api<StatusOption[]>('/api/container-statuses/?all=1') })
  const refresh = () => { qc.invalidateQueries({ queryKey: ['container-statuses'] }) }
  const save = useMutation({
    mutationFn: ({ id, ...body }: Partial<StatusOption> & { id: string }) => patch(`/api/container-statuses/${id}/`, body),
    onSuccess: refresh, onError: notifyError,
  })
  const remove = useMutation({ mutationFn: (id: string) => del(`/api/container-statuses/${id}/`), onSuccess: refresh, onError: notifyError })
  const [draft, setDraft] = useState({ label: '', color: 'gray' })
  const add = useMutation({
    mutationFn: () => post('/api/container-statuses/', {
      key: draft.label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40),
      label: draft.label, color: draft.color, position: (q.data?.length ?? 0) + 1,
    }),
    onSuccess: () => { setDraft({ label: '', color: 'gray' }); notifyOk('Status added'); refresh() },
    onError: notifyError,
  })
  return (
    <Card withBorder>
      <Title order={4} mb={4}>Bottle statuses</Title>
      <Text size="sm" c="dimmed" mb="sm">Everyone can set a bottle's status. Rename the built-in ones, add your own, or hide those your lab does not use. "Almost finished (automatic)" is set by the system below 10% left.</Text>
      <Table.ScrollContainer minWidth={560}>
      <Table verticalSpacing={4}>
        <Table.Thead><Table.Tr><Table.Th>Label</Table.Th><Table.Th>Colour</Table.Th><Table.Th>People can pick it</Table.Th><Table.Th>Counts as stock</Table.Th><Table.Th>Shown</Table.Th><Table.Th /></Table.Tr></Table.Thead>
        <Table.Tbody>
          {(q.data ?? []).map((o) => (
            <Table.Tr key={o.id}>
              <Table.Td>
                <TextInput size="xs" defaultValue={o.label} onBlur={(e) => e.target.value !== o.label && save.mutate({ id: o.id, label: e.target.value })} />
                <Text size="10px" c="dimmed">{o.key}{o.is_system ? ' · built in' : ''}</Text>
              </Table.Td>
              <Table.Td>
                <Group gap={6} wrap="nowrap">
                  <Select size="xs" w={100} data={MANTINE_COLORS} value={o.color} allowDeselect={false} onChange={(v) => v && save.mutate({ id: o.id, color: v })} />
                  <Badge color={o.color} variant="light" style={{ textTransform: 'none' }}>{o.label}</Badge>
                </Group>
              </Table.Td>
              <Table.Td><Switch size="xs" checked={o.user_selectable} disabled={o.key === 'almost_finished_auto'} onChange={(e) => save.mutate({ id: o.id, user_selectable: e.currentTarget.checked })} /></Table.Td>
              <Table.Td><Switch size="xs" checked={o.counts_as_stock} onChange={(e) => save.mutate({ id: o.id, counts_as_stock: e.currentTarget.checked })} /></Table.Td>
              <Table.Td><Switch size="xs" checked={o.is_active} onChange={(e) => save.mutate({ id: o.id, is_active: e.currentTarget.checked })} /></Table.Td>
              <Table.Td>{!o.is_system && <ActionIcon size="sm" variant="subtle" color="red" onClick={() => remove.mutate(o.id)} aria-label="Delete status"><IconTrash size={14} /></ActionIcon>}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      </Table.ScrollContainer>
      <Group mt="sm" gap="xs" align="end">
        <TextInput size="xs" label="New status" placeholder="e.g. Quarantined, Needs re-test" value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
        <Button size="xs" leftSection={<IconPlus size={14} />} disabled={!draft.label.trim()} loading={add.isPending} onClick={() => add.mutate()}>Add</Button>
      </Group>
    </Card>
  )
}

export type SiteSettings = {
  site_name: string; tagline: string; logo_url: string; accent_color: string; setup_profile: string; support_email: string
  can_edit_admin: boolean; can_edit_branding: boolean
  auto_approve_limit?: string | null; backup_frequency?: string; backup_keep?: number
  last_backup_at?: string | null; last_backup_file?: string
}

export function useSiteSettings() {
  return useQuery({ queryKey: ['site-settings'], queryFn: () => api<SiteSettings>('/api/site-settings/') })
}

function useSaveSite() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: Partial<SiteSettings>) => patch<SiteSettings>('/api/site-settings/', body),
    onSuccess: (d) => { qc.setQueryData(['site-settings'], d); qc.invalidateQueries({ queryKey: ['config'] }); notifyOk('Saved') },
    onError: notifyError,
  })
}

export function OrderApproval() {
  const site = useSiteSettings()
  const save = useSaveSite()
  const [limit, setLimit] = useState<number | ''>('')
  const current = site.data?.auto_approve_limit
  return (
    <Card withBorder>
      <Title order={4} mb={4}>Orders: automatic approval</Title>
      <Text size="sm" c="dimmed" mb="sm">Orders whose total is at or below this amount are approved as soon as they are submitted (the approver is not asked). Leave empty to approve every order by hand.</Text>
      <Group align="end" gap="xs">
        <NumberInput label="Approve automatically up to" min={0} decimalScale={2} w={220} placeholder={current ? String(current) : 'no automatic approval'}
          value={limit} onChange={(x) => setLimit(x === '' ? '' : Number(x))} />
        <Button onClick={() => save.mutate({ auto_approve_limit: limit === '' ? null : String(limit) })} loading={save.isPending}>Save</Button>
        {current && <Button variant="subtle" color="gray" onClick={() => { setLimit(''); save.mutate({ auto_approve_limit: null }) }}>Turn off</Button>}
      </Group>
      <Text size="xs" mt={6}>Now: {current ? <b>up to {current}</b> : 'every order needs an approver'}.</Text>
    </Card>
  )
}

type Backup = { name: string; size: number; created: number }

export function Backups() {
  const site = useSiteSettings()
  const save = useSaveSite()
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['backups'], queryFn: () => api<{ backups: Backup[]; folder: string }>('/api/backups/') })
  const now = useMutation({
    mutationFn: () => post<{ name: string }>('/api/backups/'),
    onSuccess: (r) => { notifyOk(`Backup written: ${r.name}`); qc.invalidateQueries({ queryKey: ['backups'] }); qc.invalidateQueries({ queryKey: ['site-settings'] }) },
    onError: notifyError,
  })
  const d = site.data
  return (
    <Card withBorder>
      <Title order={4} mb={4}>Backups of the lab books and the inventory</Title>
      <Text size="sm" c="dimmed" mb="sm">
        One zip per backup: every lab book (re-importable, same format as Export) and the whole inventory (compounds, locations, bottles and their history).
        The full database and files are also covered by the server backup (restic) when it is set up.
      </Text>
      <Group align="end" gap="xs">
        <Select label="How often" w={180} data={[{ value: 'daily', label: 'Every day' }, { value: 'weekly', label: 'Every week' }, { value: 'monthly', label: 'Every month' }]}
          value={d?.backup_frequency ?? 'monthly'} onChange={(f) => f && save.mutate({ backup_frequency: f })} />
        <NumberInput label="Keep the last" suffix=" backups" min={1} max={365} w={170} value={d?.backup_keep ?? 12} onChange={(x) => typeof x === 'number' && x >= 1 && save.mutate({ backup_keep: x })} />
        <Button variant="light" onClick={() => now.mutate()} loading={now.isPending}>Back up now</Button>
      </Group>
      <Text size="xs" mt={6}>Last backup: {d?.last_backup_at ? fmtDateTime(d.last_backup_at) : 'none yet'}{list.data?.folder ? ` · saved in ${list.data.folder}` : ''}</Text>
      {!!list.data?.backups.length && (
        <Table.ScrollContainer minWidth={560}>
        <Table mt="sm" fz="sm">
          <Table.Tbody>
            {list.data.backups.map((b) => (
              <Table.Tr key={b.name}>
                <Table.Td>{fmtDateTime(new Date(b.created * 1000).toISOString())}</Table.Td>
                <Table.Td>{fileSize(b.size)}</Table.Td>
                <Table.Td ta="right"><Button size="compact-xs" variant="subtle" component="a" href={`/api/backups/${encodeURIComponent(b.name)}/`}>Download</Button></Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        </Table.ScrollContainer>
      )}
    </Card>
  )
}

export default function Settings() {
  return (
    <Stack gap="lg">
      <div>
        <Title order={1} fz={32}>Settings</Title>
        <Text c="dimmed">For administrators of this CheMTlab instance.</Text>
      </div>
      <OrderApproval />
      <Backups />
      <BottleStatuses />
    </Stack>
  )
}
