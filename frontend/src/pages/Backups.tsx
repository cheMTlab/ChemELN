/** Lab Management → Backups: each group's backup schedule, history, tests, restores and rules. */
import { ActionIcon, Alert, Badge, Button, Card, Checkbox, Group, Modal, NumberInput, PasswordInput, SegmentedControl, Select, SimpleGrid, Stack, Switch, Table, Tabs, Text, Textarea, TextInput, Title, Tooltip } from '@mantine/core'
import { IconArchive, IconDownload, IconPlayerPlay, IconRestore, IconShieldCheck } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import { api, patch, post } from '../api/client'
import { fmtDateTime, notifyError, notifyOk } from '../components/pickers'

type GroupRow = { id: string; name: string; enabled: boolean; next_run_at: string | null; last_status: string | null; last_at: string | null }
type Options = { min_keep: number; local_folder: string; shares: string[]; s3: boolean }
export type Policy = {
  id: string
  group: string
  group_name: string
  enabled: boolean
  frequency: 'daily' | 'weekly' | 'monthly' | 'custom'
  interval_days: number
  time_of_day: string
  weekday: number
  day_of_month: number
  next_run_at: string | null
  include_notebooks: boolean
  include_attachments: boolean
  include_inventory: boolean
  format: 'full' | 'incremental'
  full_every: number
  retention: 'count' | 'tiers'
  keep_count: number
  keep_daily: number
  keep_weekly: number
  keep_monthly: number
  destination: 'local' | 'share' | 's3'
  destination_path: string
  encrypt: boolean
  has_passphrase: boolean
  notify: 'never' | 'failure' | 'always'
  change_roles: 'pi' | 'pi_lab_manager'
  restore_roles: 'pi' | 'pi_lab_manager'
  min_keep: number
  restore_test_every_days: number
  data_location_note: string
  gdpr_note: string
  updated_at: string
  updated_by_name: string
  effective_min_keep: number
  permissions: { change: boolean; restore: boolean; rules: boolean }
}
type Run = {
  id: string
  kind: 'backup' | 'test' | 'restore'
  kind_label: string
  status: 'queued' | 'running' | 'ok' | 'failed'
  trigger: string
  format: string
  source: string | null
  file_name: string
  size: number
  encrypted: boolean
  duration_s: number | null
  counts: Record<string, unknown>
  message: string
  pruned: boolean
  by_name: string
  created_at: string
}
type Contents = { created: string; kind: string; inventory: boolean; notebooks: { id: string; title: string; prefix: string; experiments: number }[] }

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const STATUS_COLOR: Record<Run['status'], string> = { queued: 'gray', running: 'blue', ok: 'green', failed: 'red' }
const STATUS_LABEL: Record<Run['status'], string> = { queued: 'Waiting', running: 'Running', ok: 'OK', failed: 'Failed' }

export const fmtSize = (n: number) => {
  if (!n) return '—'
  const units = ['bytes', 'kB', 'MB', 'GB']
  let i = 0
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++ }
  return i === 0 ? `${n} bytes` : `${n.toFixed(1)} ${units[i]}`
}
export const fmtDuration = (s: number | null) => (s == null ? '—' : s < 60 ? `${s.toFixed(s < 10 ? 1 : 0)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`)

/** One sentence that says when backups run, e.g. "Every Sunday at 02:00". */
export function scheduleText(p: Pick<Policy, 'enabled' | 'frequency' | 'interval_days' | 'time_of_day' | 'weekday' | 'day_of_month'>): string {
  if (!p.enabled) return 'No automatic backups'
  const at = p.time_of_day.slice(0, 5)
  if (p.frequency === 'daily') return `Every day at ${at}`
  if (p.frequency === 'weekly') return `Every ${WEEKDAYS[p.weekday % 7]} at ${at}`
  if (p.frequency === 'monthly') return `On day ${p.day_of_month} of every month at ${at}`
  return `Every ${p.interval_days} days at ${at}`
}

export default function Backups() {
  const [params, setParams] = useSearchParams()
  const groups = useQuery({ queryKey: ['group-backups'], queryFn: () => api<GroupRow[]>('/api/group-backups/') })
  const options = useQuery({ queryKey: ['group-backups', 'options'], queryFn: () => api<Options>('/api/group-backups/options/'), staleTime: 300_000 })
  const groupId = params.get('group') ?? groups.data?.[0]?.id ?? null

  return (
    <Stack gap="lg" maw={1100}>
      <div>
        <Title order={2}>Backups</Title>
        <Text c="dimmed" size="sm">Copies of each group’s lab books (with their files) and inventory, made on a schedule, checked, and ready to restore.</Text>
      </div>
      {groups.data && !groups.data.length && (
        <Alert color="gray">Backups are set up by a group’s PI, its IT technician or a lab manager. You are none of these for any group.</Alert>
      )}
      {groups.data && groups.data.length > 1 && (
        <Select
          label="Group"
          maw={360}
          data={groups.data.map((g) => ({ value: g.id, label: `${g.name}${g.enabled ? '' : ' (no schedule)'}` }))}
          value={groupId}
          onChange={(v) => v && setParams({ group: v })}
          allowDeselect={false}
        />
      )}
      {groupId && options.data && <GroupBackups key={groupId} groupId={groupId} options={options.data} />}
    </Stack>
  )
}

function GroupBackups({ groupId, options }: { groupId: string; options: Options }) {
  const qc = useQueryClient()
  const base = `/api/group-backups/${groupId}/`
  const policy = useQuery({ queryKey: ['group-backups', groupId], queryFn: () => api<Policy>(base) })
  const runs = useQuery({
    queryKey: ['group-backups', groupId, 'runs'],
    queryFn: () => api<Run[]>(`${base}runs/`),
    refetchInterval: (q) => ((q.state.data ?? []).some((r) => r.status === 'queued' || r.status === 'running') ? 2000 : false),
  })
  const refresh = () => qc.invalidateQueries({ queryKey: ['group-backups'] })
  const start = useMutation({
    mutationFn: (body: { kind: 'backup' | 'test'; source?: string }) => post<Run>(`${base}run/`, body),
    onSuccess: (r) => { notifyOk(r.kind === 'test' ? 'Checking the backup…' : 'Backup started'); refresh() },
    onError: notifyError,
  })
  const [restoring, setRestoring] = useState<Run | null>(null)
  const p = policy.data
  if (!p) return null
  const backups = (runs.data ?? []).filter((r) => r.kind === 'backup' && r.status === 'ok' && !r.pruned)
  const lastTest = (runs.data ?? []).find((r) => r.kind === 'test' && (r.status === 'ok' || r.status === 'failed'))

  return (
    <Stack gap="lg">
      <Card withBorder radius="lg" p="md">
        <Group justify="space-between" wrap="wrap" gap="sm">
          <div>
            <Group gap="xs">
              <Text fw={600}>{scheduleText(p)}</Text>
              {p.enabled && p.next_run_at && <Badge variant="light">next {fmtDateTime(p.next_run_at)}</Badge>}
              {p.encrypt && <Badge variant="light" color="grape">encrypted</Badge>}
            </Group>
            <Text size="sm" c="dimmed">
              {lastTest
                ? lastTest.status === 'ok' ? `Last restore test passed on ${fmtDateTime(lastTest.created_at)}.` : `Last restore test FAILED on ${fmtDateTime(lastTest.created_at)}: ${lastTest.message}`
                : 'No backup has been test-restored yet.'}
            </Text>
          </div>
          <Group gap="xs">
            <Button leftSection={<IconPlayerPlay size={16} />} disabled={!p.permissions.change} loading={start.isPending && start.variables?.kind === 'backup'} onClick={() => start.mutate({ kind: 'backup' })}>Back up now</Button>
            <Button variant="default" leftSection={<IconShieldCheck size={16} />} disabled={!p.permissions.change || !backups.length} loading={start.isPending && start.variables?.kind === 'test'} onClick={() => start.mutate({ kind: 'test' })}>Test the latest backup</Button>
            <Button variant="default" color="red" leftSection={<IconRestore size={16} />} disabled={!p.permissions.restore || !backups.length} onClick={() => setRestoring(backups[0])}>Restore…</Button>
          </Group>
        </Group>
      </Card>

      <Tabs defaultValue="history" keepMounted={false}>
        <Tabs.List>
          <Tabs.Tab value="history">History</Tabs.Tab>
          <Tabs.Tab value="schedule">Schedule & storage</Tabs.Tab>
          <Tabs.Tab value="policies">Policies</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="history" pt="md">
          <History runs={runs.data ?? []} policy={p} base={base} onTest={(r) => start.mutate({ kind: 'test', source: r.id })} onRestore={setRestoring} />
        </Tabs.Panel>
        <Tabs.Panel value="schedule" pt="md">
          <ScheduleForm policy={p} options={options} base={base} onSaved={refresh} />
        </Tabs.Panel>
        <Tabs.Panel value="policies" pt="md">
          <Policies policy={p} options={options} base={base} onSaved={refresh} />
        </Tabs.Panel>
      </Tabs>
      {restoring && <RestoreModal run={restoring} backups={backups} policy={p} base={base} onClose={() => setRestoring(null)} onDone={refresh} />}
    </Stack>
  )
}

function History({ runs, policy, base, onTest, onRestore }: { runs: Run[]; policy: Policy; base: string; onTest: (r: Run) => void; onRestore: (r: Run) => void }) {
  if (!runs.length) return <Text c="dimmed" size="sm">No backups yet. Press “Back up now”, or switch the schedule on.</Text>
  return (
    <Table.ScrollContainer minWidth={760}>
      <Table verticalSpacing="xs" highlightOnHover>
        <Table.Thead>
          <Table.Tr><Table.Th>When</Table.Th><Table.Th>What</Table.Th><Table.Th>Status</Table.Th><Table.Th>Size</Table.Th><Table.Th>Took</Table.Th><Table.Th>Details</Table.Th><Table.Th /></Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {runs.map((r) => (
            <Table.Tr key={r.id} style={r.pruned ? { opacity: 0.55 } : undefined}>
              <Table.Td style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(r.created_at)}</Table.Td>
              <Table.Td>
                <Text size="sm">{r.kind === 'backup' ? (r.format === 'incremental' ? 'Backup (changes only)' : 'Backup (full)') : r.kind_label}</Text>
                <Text size="xs" c="dimmed">{r.trigger === 'schedule' ? 'scheduled' : r.trigger === 'restore' ? 'taken before a restore' : r.by_name || 'by hand'}</Text>
              </Table.Td>
              <Table.Td>
                <Badge color={STATUS_COLOR[r.status]} variant="light">{STATUS_LABEL[r.status]}</Badge>
                {r.pruned && <Text size="xs" c="dimmed">removed (retention)</Text>}
              </Table.Td>
              <Table.Td style={{ whiteSpace: 'nowrap' }}>{r.kind === 'backup' ? fmtSize(r.size) : '—'}</Table.Td>
              <Table.Td style={{ whiteSpace: 'nowrap' }}>{fmtDuration(r.duration_s)}</Table.Td>
              <Table.Td><Text size="xs" maw={360} style={{ wordBreak: 'break-word' }}>{r.message}</Text></Table.Td>
              <Table.Td>
                {r.kind === 'backup' && r.status === 'ok' && !r.pruned && (
                  <Group gap={2} wrap="nowrap">
                    <Tooltip label="Test this backup"><ActionIcon variant="subtle" disabled={!policy.permissions.change} onClick={() => onTest(r)} aria-label="Test this backup"><IconShieldCheck size={16} /></ActionIcon></Tooltip>
                    <Tooltip label="Restore from this backup"><ActionIcon variant="subtle" disabled={!policy.permissions.restore} onClick={() => onRestore(r)} aria-label="Restore from this backup"><IconRestore size={16} /></ActionIcon></Tooltip>
                    {policy.permissions.restore && (
                      <Tooltip label={r.encrypted ? 'Download (stays encrypted)' : 'Download'}><ActionIcon variant="subtle" component="a" href={`${base}runs/${r.id}/download/`} aria-label="Download"><IconDownload size={16} /></ActionIcon></Tooltip>
                    )}
                  </Group>
                )}
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  )
}

function useDraft(policy: Policy) {
  const [d, setD] = useState<Policy>(policy)
  useEffect(() => setD(policy), [policy])
  const set = <K extends keyof Policy>(k: K, v: Policy[K]) => setD((x) => ({ ...x, [k]: v }))
  return [d, set] as const
}

function ScheduleForm({ policy, options, base, onSaved }: { policy: Policy; options: Options; base: string; onSaved: () => void }) {
  const [d, set] = useDraft(policy)
  const [phrase, setPhrase] = useState('')
  const ro = !policy.permissions.change
  const save = useMutation({
    mutationFn: () => {
      const keys: (keyof Policy)[] = ['enabled', 'frequency', 'interval_days', 'time_of_day', 'weekday', 'day_of_month', 'include_notebooks', 'include_attachments', 'include_inventory', 'format', 'full_every', 'retention', 'keep_count', 'keep_daily', 'keep_weekly', 'keep_monthly', 'destination', 'destination_path', 'encrypt', 'notify']
      const body: Record<string, unknown> = Object.fromEntries(keys.map((k) => [k, d[k]]))
      if (phrase) body.passphrase = phrase
      return patch<Policy>(base, body)
    },
    onSuccess: () => { setPhrase(''); notifyOk('Backup schedule saved'); onSaved() },
    onError: notifyError,
  })
  const num = (k: keyof Policy, min = 0, max = 999) => ({
    value: d[k] as number,
    min,
    max,
    disabled: ro,
    onChange: (v: string | number) => set(k, (Number(v) || 0) as never),
  })

  return (
    <Stack gap="md">
      {ro && <Alert color="gray">You can see this group’s schedule. The group’s rules let only {policy.change_roles === 'pi' ? 'the PI' : 'the PI, lab managers and IT'} change it.</Alert>}
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
        <Card withBorder radius="lg">
          <Stack gap="sm">
            <Text fw={600}>When</Text>
            <Switch label="Back up automatically" checked={d.enabled} disabled={ro} onChange={(e) => set('enabled', e.currentTarget.checked)} />
            <SegmentedControl
              disabled={ro || !d.enabled}
              data={[{ value: 'daily', label: 'Daily' }, { value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' }, { value: 'custom', label: 'Every few days' }]}
              value={d.frequency}
              onChange={(v) => set('frequency', v as Policy['frequency'])}
            />
            <Group grow align="flex-start">
              <TextInput type="time" label="At" value={d.time_of_day.slice(0, 5)} disabled={ro || !d.enabled} onChange={(e) => set('time_of_day', e.currentTarget.value)} />
              {d.frequency === 'weekly' && <Select label="On" data={WEEKDAYS.map((w, i) => ({ value: String(i), label: w }))} value={String(d.weekday)} disabled={ro || !d.enabled} onChange={(v) => set('weekday', Number(v ?? 6))} allowDeselect={false} />}
              {d.frequency === 'monthly' && <NumberInput label="Day of the month" description="A shorter month uses its last day" {...num('day_of_month', 1, 31)} disabled={ro || !d.enabled} />}
              {d.frequency === 'custom' && <NumberInput label="Every … days" {...num('interval_days', 1, 365)} disabled={ro || !d.enabled} />}
            </Group>
            <Text size="sm" c="dimmed">{scheduleText(d)}. Server time zone.</Text>
          </Stack>
        </Card>
        <Card withBorder radius="lg">
          <Stack gap="sm">
            <Text fw={600}>What</Text>
            <Checkbox label="Lab books (every entry, with its text, reactions and results)" checked={d.include_notebooks} disabled={ro} onChange={(e) => set('include_notebooks', e.currentTarget.checked)} />
            <Checkbox ml="lg" label="with their attached files (spectra, images, documents)" checked={d.include_attachments} disabled={ro || !d.include_notebooks} onChange={(e) => set('include_attachments', e.currentTarget.checked)} />
            <Checkbox label="Inventory (bottles, their history, compounds and places)" checked={d.include_inventory} disabled={ro} onChange={(e) => set('include_inventory', e.currentTarget.checked)} />
            <Select
              label="Each backup is"
              data={[{ value: 'full', label: 'Full: everything every time' }, { value: 'incremental', label: 'Changes only: files new since the last full backup' }]}
              value={d.format}
              disabled={ro}
              onChange={(v) => set('format', (v ?? 'full') as Policy['format'])}
              allowDeselect={false}
            />
            {d.format === 'incremental' && <NumberInput label="A full backup every … backups" description="Records are always copied whole; only attached files are skipped." {...num('full_every', 2, 60)} />}
          </Stack>
        </Card>
        <Card withBorder radius="lg">
          <Stack gap="sm">
            <Text fw={600}>How many to keep</Text>
            <SegmentedControl disabled={ro} data={[{ value: 'count', label: 'The newest few' }, { value: 'tiers', label: 'By age' }]} value={d.retention} onChange={(v) => set('retention', v as Policy['retention'])} />
            {d.retention === 'count'
              ? <NumberInput label="Keep the newest" rightSection={<Text size="xs" c="dimmed" pr="xs">backups</Text>} rightSectionWidth={70} {...num('keep_count', 1, 500)} />
              : (
                <Group grow>
                  <NumberInput label="Daily" description="newest per day" {...num('keep_daily', 0, 365)} />
                  <NumberInput label="Weekly" description="newest per week" {...num('keep_weekly', 0, 260)} />
                  <NumberInput label="Monthly" description="newest per month" {...num('keep_monthly', 0, 120)} />
                </Group>
              )}
            <Text size="xs" c="dimmed">Never fewer than {policy.effective_min_keep} (the minimum rule). Older backups are deleted from storage; their line stays in the history.</Text>
          </Stack>
        </Card>
        <Card withBorder radius="lg">
          <Stack gap="sm">
            <Text fw={600}>Where</Text>
            <Select
              data={[
                { value: 'local', label: 'This server’s backup folder' },
                { value: 'share', label: 'A network share', disabled: !options.shares.length },
                { value: 's3', label: 'S3-compatible storage (not available on this server)', disabled: !options.s3 },
              ]}
              value={d.destination}
              disabled={ro}
              onChange={(v) => set('destination', (v ?? 'local') as Policy['destination'])}
              allowDeselect={false}
            />
            {d.destination === 'local' && <Text size="xs" c="dimmed">Saved under {options.local_folder}. Keep that folder on a different disk, or copy it off the server.</Text>}
            {d.destination === 'share' && (
              <TextInput label="Folder" description={`Inside ${options.shares.join(' or ')}`} placeholder={options.shares[0]} value={d.destination_path} disabled={ro} onChange={(e) => set('destination_path', e.currentTarget.value)} />
            )}
            {!options.shares.length && <Text size="xs" c="dimmed">Network shares appear here once the administrator lists them (CHEMTLAB_BACKUP_SHARES).</Text>}
            <Switch label="Encrypt the backup files" checked={d.encrypt} disabled={ro} onChange={(e) => set('encrypt', e.currentTarget.checked)} />
            {d.encrypt && (
              <PasswordInput
                label={policy.has_passphrase ? 'New passphrase (leave empty to keep the current one)' : 'Passphrase'}
                description="At least 12 characters. Write it down somewhere safe: a downloaded backup cannot be opened without it."
                value={phrase}
                disabled={ro}
                onChange={(e) => setPhrase(e.currentTarget.value)}
              />
            )}
            <Select
              label="Email"
              data={[{ value: 'failure', label: 'When a backup or test fails' }, { value: 'always', label: 'After every backup and test' }, { value: 'never', label: 'Never' }]}
              value={d.notify}
              disabled={ro}
              onChange={(v) => set('notify', (v ?? 'failure') as Policy['notify'])}
              allowDeselect={false}
            />
            <Text size="xs" c="dimmed">Goes to the group’s PI, whoever started the run, and whoever last changed these settings.</Text>
          </Stack>
        </Card>
      </SimpleGrid>
      {!ro && (
        <Group justify="flex-end">
          <Button onClick={() => save.mutate()} loading={save.isPending}>Save schedule</Button>
        </Group>
      )}
    </Stack>
  )
}

function Policies({ policy, options, base, onSaved }: { policy: Policy; options: Options; base: string; onSaved: () => void }) {
  const [d, set] = useDraft(policy)
  const ro = !policy.permissions.rules
  const save = useMutation({
    mutationFn: () => patch<Policy>(base, { change_roles: d.change_roles, restore_roles: d.restore_roles, min_keep: d.min_keep, restore_test_every_days: d.restore_test_every_days, data_location_note: d.data_location_note, gdpr_note: d.gdpr_note }),
    onSuccess: () => { notifyOk('Backup rules saved'); onSaved() },
    onError: notifyError,
  })
  const who = [{ value: 'pi', label: 'Only the PI' }, { value: 'pi_lab_manager', label: 'The PI, lab managers and the group’s IT technician' }]
  const location = policy.destination === 'share' ? `the network share ${policy.destination_path}` : policy.destination === 's3' ? 'S3-compatible storage' : `this server (${options.local_folder})`

  return (
    <Stack gap="md">
      <Card withBorder radius="lg">
        <Stack gap={6}>
          <Text fw={600}>The rules in plain words</Text>
          <Text size="sm">• {policy.change_roles === 'pi' ? 'Only the PI' : 'The PI, lab managers and the group’s IT technician'} may change the schedule and start backups.</Text>
          <Text size="sm">• {policy.restore_roles === 'pi' ? 'Only the PI' : 'The PI, lab managers and the group’s IT technician'} may restore or download a backup. Administrators always may.</Text>
          <Text size="sm">• A restore never overwrites anything: a fresh backup is made first, lab books come back as copies marked “restored”, and only inventory records that are gone are recreated.</Text>
          <Text size="sm">• At least {policy.effective_min_keep} backups are always kept{options.min_keep > (policy.min_keep || 0) ? ` (the server’s minimum is ${options.min_keep})` : ''}.</Text>
          <Text size="sm">• {policy.restore_test_every_days ? `A scheduled backup is test-restored at least every ${policy.restore_test_every_days} days.` : 'Backups are not test-restored automatically.'}</Text>
          <Text size="sm">• Backups are stored on {location}{policy.encrypt ? ', encrypted' : ', not encrypted'}.</Text>
          {policy.updated_by_name && <Text size="xs" c="dimmed" mt={4}>Last changed by {policy.updated_by_name}, {fmtDateTime(policy.updated_at)}.</Text>}
        </Stack>
      </Card>
      {ro && <Alert color="gray">Only the group’s PI (or an administrator) changes these rules.</Alert>}
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
        <Select label="Who may change the schedule" data={who} value={d.change_roles} disabled={ro} onChange={(v) => v && set('change_roles', v as Policy['change_roles'])} allowDeselect={false} />
        <Select label="Who may restore and download" data={who} value={d.restore_roles} disabled={ro} onChange={(v) => v && set('restore_roles', v as Policy['restore_roles'])} allowDeselect={false} />
        <NumberInput label="Always keep at least" description={`backups (the server’s minimum is ${options.min_keep})`} min={0} max={500} value={d.min_keep} disabled={ro} onChange={(v) => set('min_keep', Number(v) || 0)} />
        <NumberInput label="Test-restore a backup every" description="days (0 = never automatically)" min={0} max={365} value={d.restore_test_every_days} disabled={ro} onChange={(v) => set('restore_test_every_days', Number(v) || 0)} />
        <TextInput label="Where the data must stay" description="e.g. “University data centre only, not outside the EU”" value={d.data_location_note} disabled={ro} onChange={(e) => set('data_location_note', e.currentTarget.value)} />
      </SimpleGrid>
      <Textarea label="Personal data (GDPR) notes" description="What the backups hold about people and how long it is kept. Shown to everyone who opens this page." autosize minRows={3} value={d.gdpr_note} disabled={ro} onChange={(e) => set('gdpr_note', e.currentTarget.value)} />
      {!ro && (
        <Group justify="flex-end">
          <Button onClick={() => save.mutate()} loading={save.isPending}>Save rules</Button>
        </Group>
      )}
    </Stack>
  )
}

function RestoreModal({ run, backups, policy, base, onClose, onDone }: { run: Run; backups: Run[]; policy: Policy; base: string; onClose: () => void; onDone: () => void }) {
  const [source, setSource] = useState(run.id)
  const contents = useQuery({ queryKey: ['group-backups', 'contents', source], queryFn: () => api<Contents>(`${base}runs/${source}/contents/`), retry: false })
  const [books, setBooks] = useState<string[] | null>(null)
  const [inventory, setInventory] = useState(true)
  const [confirm, setConfirm] = useState('')
  useEffect(() => { setBooks(null) }, [source])
  const all = contents.data?.notebooks.map((n) => n.id) ?? []
  const chosen = books ?? all
  const go = useMutation({
    mutationFn: () => post<Run>(`${base}restore/`, { source, notebooks: chosen.length === all.length ? 'all' : chosen, inventory: inventory && !!contents.data?.inventory, confirm }),
    onSuccess: (r) => { if (r.status === 'failed') notifyError(new Error(r.message)); else notifyOk(r.status === 'ok' ? r.message : 'Restore started'); onDone(); onClose() },
    onError: notifyError,
  })
  const ok = confirm.trim().toLowerCase() === policy.group_name.trim().toLowerCase() && (chosen.length > 0 || inventory)

  return (
    <Modal opened onClose={onClose} title={<Group gap="xs"><IconRestore size={18} /><Text fw={600}>Restore from a backup</Text></Group>} size="lg">
      <Stack gap="sm">
        <Alert color="blue" icon={<IconArchive size={16} />}>
          Nothing is overwritten. A fresh backup of how things are now is made first. Lab books come back as copies marked “restored”, with their own initials (AB becomes ABR); inventory records come back only where they are gone.
        </Alert>
        <Select label="Backup" data={backups.map((b) => ({ value: b.id, label: `${fmtDateTime(b.created_at)} · ${fmtSize(b.size)}${b.format === 'incremental' ? ' · changes only' : ''}` }))} value={source} onChange={(v) => v && setSource(v)} allowDeselect={false} />
        {contents.error && <Alert color="red">{(contents.error as Error).message}</Alert>}
        {contents.data && (
          <>
            <Text fw={600} size="sm">Lab books</Text>
            {contents.data.notebooks.length ? (
              <Stack gap={4} mah={220} style={{ overflow: 'auto' }}>
                <Checkbox label="All lab books" checked={chosen.length === all.length} indeterminate={chosen.length > 0 && chosen.length < all.length} onChange={(e) => setBooks(e.currentTarget.checked ? all : [])} />
                {contents.data.notebooks.map((n) => (
                  <Checkbox
                    key={n.id}
                    ml="lg"
                    label={`${n.title}${n.prefix ? ` (${n.prefix})` : ''} · ${n.experiments} entries`}
                    checked={chosen.includes(n.id)}
                    onChange={(e) => setBooks(e.currentTarget.checked ? [...chosen, n.id] : chosen.filter((x) => x !== n.id))}
                  />
                ))}
              </Stack>
            ) : <Text size="sm" c="dimmed">This backup holds no lab books.</Text>}
            <Checkbox label="Recreate inventory records that are gone (bottles, their history, places)" checked={inventory && contents.data.inventory} disabled={!contents.data.inventory} onChange={(e) => setInventory(e.currentTarget.checked)} />
          </>
        )}
        <TextInput label={`Type the group’s name (${policy.group_name}) to confirm`} value={confirm} onChange={(e) => setConfirm(e.currentTarget.value)} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button color="red" disabled={!ok || !contents.data} loading={go.isPending} onClick={() => go.mutate()}>Back up, then restore</Button>
        </Group>
      </Stack>
    </Modal>
  )
}
