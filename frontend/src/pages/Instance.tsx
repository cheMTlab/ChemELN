/** Root (the organisation distributing CheMTlab) and administrators: branding, the set-up
 * profile, an announcement for everyone and a numbers-only overview. Nothing here shows the
 * labs' records: no names, structures or notebook text. */
import { Alert, Badge, Button, Card, ColorInput, FileButton, Group, Image, Select, SimpleGrid, Stack, Table, Text, TextInput, Textarea, Title } from '@mantine/core'
import { IconUpload } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { api, patch, post } from '../api/client'
import { useApp } from '../components/context'
import { fmtDateTime, notifyError, notifyOk } from '../components/pickers'
import { fileSize } from './Instruments'
import { useSiteSettings, type SiteSettings } from './Settings'

type Profile = { value: string; label: string; summary: string }
type Site = SiteSettings & { announcement: string; announcement_level: 'info' | 'warning'; features: Record<string, boolean>; profiles: Profile[] }
type Overview = {
  version: string; database: string; setup_profile: string
  counts: Record<string, number>
  storage: { files_bytes: number | null; disk_free_bytes: number | null; disk_total_bytes: number | null }
  backups: { frequency: string; last: string | null; overdue: boolean; count: number }
  assistant: { enabled: boolean; reachable: boolean; model: string; local: boolean }
  programs: Record<string, boolean>
  checks: { name: string; ok: boolean; detail: string }[]
}
const FEATURE_LABELS: Record<string, string> = {
  messages: 'Group messages', lab_maps: 'Lab maps', partner_network: 'Partner network', order_approval: 'Order approval',
  witness_required: 'Witness required on signed experiments', multi_group: 'Several groups / teams',
}
const COUNT_LABELS: Record<string, string> = {
  users: 'Active users', active_last_30_days: 'Signed in, last 30 days', institutions: 'Institutions', departments: 'Departments', groups: 'Groups',
  experiments: 'Experiments', experiments_last_30_days: 'New experiments, 30 days', compounds: 'Compounds', bottles: 'Bottles', calculations: 'Calculations',
}

function useSave() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (b: Partial<Site>) => patch<Site>('/api/site-settings/', b),
    onSuccess: (d) => { qc.setQueryData(['site-settings'], d); qc.invalidateQueries({ queryKey: ['config'] }); notifyOk('Saved') },
    onError: notifyError,
  })
}

function Branding({ site }: { site: Site }) {
  const qc = useQueryClient()
  const save = useSave()
  const [f, setF] = useState({ site_name: site.site_name, tagline: site.tagline, accent_color: site.accent_color, support_email: site.support_email })
  useEffect(() => setF({ site_name: site.site_name, tagline: site.tagline, accent_color: site.accent_color, support_email: site.support_email }), [site])
  const logo = useMutation({
    mutationFn: (file: File | null) => {
      const fd = new FormData()
      if (file) fd.append('logo', file)
      else fd.append('clear_logo', '1')
      return post<Site>('/api/site-settings/', fd)
    },
    onSuccess: (d) => { qc.setQueryData(['site-settings'], d); qc.invalidateQueries({ queryKey: ['config'] }); notifyOk('Logo updated') },
    onError: notifyError,
  })
  const edit = site.can_edit_branding
  return (
    <Card withBorder>
      <Title order={4} mb={4}>Branding</Title>
      <Text size="sm" c="dimmed" mb="sm">Name, logo and colour shown to everyone on this instance. {edit ? '' : 'Only root (the distributor) can change these.'}</Text>
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
        <TextInput label="Site name" maxLength={80} disabled={!edit} value={f.site_name} onChange={(e) => setF({ ...f, site_name: e.target.value })} />
        <TextInput label="Tagline" maxLength={160} disabled={!edit} value={f.tagline} onChange={(e) => setF({ ...f, tagline: e.target.value })} />
        <ColorInput label="Accent colour" disabled={!edit} value={f.accent_color} onChange={(v) => setF({ ...f, accent_color: v })} swatches={['#0071e3', '#34c759', '#af52de', '#ff9500', '#ff3b30', '#5856d6', '#1d1d1f']} />
        <TextInput label="Support email (shown on the sign-in page)" type="email" disabled={!edit} value={f.support_email} onChange={(e) => setF({ ...f, support_email: e.target.value })} />
      </SimpleGrid>
      <Group mt="sm" justify="space-between" align="end">
        <Group gap="sm" align="center">
          {site.logo_url ? <Image src={site.logo_url} h={40} w="auto" fit="contain" alt="Current logo" /> : <Text size="sm" c="dimmed">No logo: the CheMTlab flask is shown.</Text>}
          {edit && (
            <>
              <FileButton accept="image/png,image/jpeg,image/svg+xml,image/webp" onChange={(file) => file && logo.mutate(file)}>
                {(props) => <Button {...props} size="xs" variant="default" leftSection={<IconUpload size={14} />} loading={logo.isPending}>Upload logo (≤ 2 MB)</Button>}
              </FileButton>
              {site.logo_url && <Button size="xs" variant="subtle" color="gray" onClick={() => logo.mutate(null)}>Remove</Button>}
            </>
          )}
        </Group>
        {edit && <Button onClick={() => save.mutate(f)} loading={save.isPending} disabled={!f.site_name.trim()}>Save branding</Button>}
      </Group>
    </Card>
  )
}

function SetupProfile({ site }: { site: Site }) {
  const save = useSave()
  const edit = site.can_edit_branding
  const chosen = site.profiles.find((p) => p.value === site.setup_profile)
  return (
    <Card withBorder>
      <Title order={4} mb={4}>Set-up profile</Title>
      <Text size="sm" c="dimmed" mb="sm">Who this instance is for. The profile switches features on or off; administrators still tune the details (order limits, backups, permissions).</Text>
      <Select w={340} disabled={!edit} data={site.profiles.map((p) => ({ value: p.value, label: p.label }))} value={site.setup_profile} onChange={(v) => v && save.mutate({ setup_profile: v })} allowDeselect={false} />
      {chosen && <Text size="sm" mt="xs">{chosen.summary}</Text>}
      <Group gap={6} mt="sm">
        {Object.entries(site.features).map(([k, on]) => (
          <Badge key={k} variant={on ? 'light' : 'outline'} color={on ? 'teal' : 'gray'}>{on ? '✓' : '✗'} {FEATURE_LABELS[k] ?? k}</Badge>
        ))}
      </Group>
    </Card>
  )
}

function Announcement({ site }: { site: Site }) {
  const save = useSave()
  const [text, setText] = useState(site.announcement)
  const [level, setLevel] = useState<string>(site.announcement_level)
  useEffect(() => { setText(site.announcement); setLevel(site.announcement_level) }, [site])
  return (
    <Card withBorder>
      <Title order={4} mb={4}>Announcement</Title>
      <Text size="sm" c="dimmed" mb="sm">A banner on every page for everyone, e.g. planned maintenance or an upgrade. Empty: no banner.</Text>
      <Textarea maxLength={500} autosize minRows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="CheMTlab will be upgraded on Friday at 18:00 (about 10 minutes)." />
      <Group mt="xs" justify="space-between">
        <Select w={140} size="xs" data={[{ value: 'info', label: 'Info (blue)' }, { value: 'warning', label: 'Warning (orange)' }]} value={level} onChange={(v) => v && setLevel(v)} allowDeselect={false} />
        <Group gap="xs">
          {site.announcement && <Button size="xs" variant="subtle" color="gray" onClick={() => save.mutate({ announcement: '' })}>Remove banner</Button>}
          <Button size="xs" onClick={() => save.mutate({ announcement: text.trim(), announcement_level: level as Site['announcement_level'] })}>Publish</Button>
        </Group>
      </Group>
    </Card>
  )
}

function OverviewCard() {
  const o = useQuery({ queryKey: ['instance-overview'], queryFn: () => api<Overview>('/api/instance-overview/') })
  const d = o.data
  if (!d) return null
  const used = d.storage.disk_total_bytes && d.storage.disk_free_bytes != null ? 1 - d.storage.disk_free_bytes / d.storage.disk_total_bytes : null
  return (
    <Card withBorder>
      <Title order={4} mb={4}>How the instance is doing</Title>
      <Text size="sm" c="dimmed" mb="sm">Counts only: no names, structures or notebook content, so the labs' privacy is kept.</Text>
      <SimpleGrid cols={{ base: 2, sm: 5 }} spacing="xs">
        {Object.entries(d.counts).map(([k, v]) => (
          <div key={k}><Text fz={22} fw={600}>{v}</Text><Text size="xs" c="dimmed">{COUNT_LABELS[k] ?? k}</Text></div>
        ))}
      </SimpleGrid>
      <Table mt="md" fz="sm">
        <Table.Tbody>
          <Table.Tr><Table.Td w={220}>Version</Table.Td><Table.Td>{d.version} · {d.database}</Table.Td></Table.Tr>
          <Table.Tr><Table.Td>Files</Table.Td><Table.Td>{d.storage.files_bytes != null ? fileSize(d.storage.files_bytes) : 'many files'}{d.storage.disk_free_bytes != null ? ` · ${fileSize(d.storage.disk_free_bytes)} free on the disk` : ''}{used != null && used > 0.9 ? ' (disk almost full!)' : ''}</Table.Td></Table.Tr>
          <Table.Tr><Table.Td>Backups</Table.Td><Table.Td>{d.backups.count} kept, {d.backups.frequency}; last {d.backups.last ? fmtDateTime(d.backups.last) : 'never'} {d.backups.overdue && <Badge color="orange" size="sm">overdue</Badge>}</Table.Td></Table.Tr>
          <Table.Tr><Table.Td>Lab assistant</Table.Td><Table.Td>{d.assistant.enabled ? `${d.assistant.model} · ${d.assistant.reachable ? 'running' : 'not reachable'}${d.assistant.local ? ' · local' : ''}` : 'off'}</Table.Td></Table.Tr>
          <Table.Tr><Table.Td>Chemistry programs</Table.Td><Table.Td>{Object.entries(d.programs).map(([k, v]) => <Badge key={k} mr={4} size="sm" variant={v ? 'light' : 'outline'} color={v ? 'teal' : 'gray'}>{k}</Badge>)}</Table.Td></Table.Tr>
          <Table.Tr><Table.Td>Checks</Table.Td><Table.Td>{d.checks.map((c) => <Badge key={c.name} mr={4} size="sm" color={c.ok ? 'teal' : 'orange'} variant="light" title={c.detail}>{c.name}</Badge>)}</Table.Td></Table.Tr>
        </Table.Tbody>
      </Table>
    </Card>
  )
}

export default function Instance() {
  const { me } = useApp()
  const site = useSiteSettings()
  const s = site.data as Site | undefined
  const allowed = me?.is_staff || me?.capabilities?.includes('root')
  if (!allowed) return <Alert color="gray">This page is for root (the distributor) and administrators.</Alert>
  return (
    <Stack gap="lg">
      <div>
        <Title order={1} fz={32}>Instance & branding</Title>
        <Text c="dimmed">For the organisation that runs this CheMTlab and its administrators. Branding and the set-up profile are root's; the announcement can also be posted by administrators.</Text>
      </div>
      {s && <Branding site={s} />}
      {s && <SetupProfile site={s} />}
      {s && <Announcement site={s} />}
      <OverviewCard />
    </Stack>
  )
}
