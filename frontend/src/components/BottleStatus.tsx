/** A bottle's status: what someone set and what the system detected (both, when they differ),
 * a picker anyone can use, and the safety data sheets. */
import { Anchor, Badge, Button, Group, Select, Stack, Text, TextInput, Tooltip } from '@mantine/core'
import { IconExternalLink, IconFileCertificate } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api, post } from '../api/client'
import type { Container, StatusOption } from '../api/types'
import { notifyError, notifyOk } from './pickers'

export function useStatusOptions() {
  return useQuery({ queryKey: ['container-statuses'], queryFn: () => api<StatusOption[]>('/api/container-statuses/'), staleTime: 60_000 })
}

export function BottleStatusBadge({ c, withNotes = false }: { c: Container; withNotes?: boolean }) {
  const autoDiffers = !!c.auto_status && c.auto_status !== c.status
  return (
    <Stack gap={2}>
      <Group gap={4} wrap="wrap">
        <Tooltip label={c.status_by_name ? `Set by ${c.status_by_name}${c.status_at ? ` on ${new Date(c.status_at).toLocaleDateString()}` : ''}${c.status_note ? `: ${c.status_note}` : ''}` : (c.auto_note || c.status_label || c.status)} disabled={!c.status_by_name && !c.auto_note}>
          <Badge variant="light" color={c.status_color || 'gray'} style={{ textTransform: 'none' }}>{c.status_label || c.status}</Badge>
        </Tooltip>
        {autoDiffers && (
          <Tooltip label={c.auto_note}><Badge variant="outline" color="orange" style={{ textTransform: 'none' }}>Almost finished (automatic)</Badge></Tooltip>
        )}
        {c.trashed_at && <Badge color="gray" variant="filled" style={{ textTransform: 'none' }}>In the trash bin</Badge>}
      </Group>
      {withNotes && c.auto_note && <Text size="xs" c="orange">{c.auto_note}</Text>}
      {withNotes && c.status_note && <Text size="xs" c="dimmed">{c.status_by_name ? `${c.status_by_name}: ` : ''}{c.status_note}</Text>}
    </Stack>
  )
}

export function BottleStatusPicker({ c, onChanged }: { c: Container; onChanged: (c: Container) => void }) {
  const opts = useStatusOptions()
  const [note, setNote] = useState('')
  const set = useMutation({
    mutationFn: (status: string) => post<Container>(`/api/containers/${c.id}/status/`, { status, note }),
    onSuccess: (r) => { setNote(''); onChanged(r) },
    onError: notifyError,
  })
  const choices = (opts.data ?? []).filter((o) => o.user_selectable)
  return (
    <Stack gap="xs">
      <Group gap={6}>
        {choices.map((o) => (
          <Button key={o.key} size="xs" color={o.color} variant={c.status === o.key ? 'filled' : 'light'} loading={set.isPending && set.variables === o.key}
            onClick={() => set.mutate(o.key)}>
            {o.key === 'in_use' ? 'In use by me' : o.label}
          </Button>
        ))}
      </Group>
      <TextInput size="xs" placeholder="Optional note, e.g. ~2 mL left, or 'in fume hood 3'" value={note} onChange={(e) => setNote(e.target.value)} />
      <Text size="xs" c="dimmed">Anyone can set the status. Below 10% left the system marks it "almost finished" by itself; a finished bottle goes to the trash bin when the group has others of the same compound.</Text>
    </Stack>
  )
}

export function SdsLinks({ c, onChanged }: { c: Container; onChanged: () => void }) {
  const qc = useQueryClient()
  const [url, setUrl] = useState('')
  const [adding, setAdding] = useState(false)
  const add = useMutation({
    mutationFn: () => post('/api/sds/', { compound: c.compound, url, supplier: c.supplier || '' }),
    onSuccess: () => { setUrl(''); setAdding(false); notifyOk('SDS link added for everyone'); onChanged(); qc.invalidateQueries({ queryKey: ['containers'] }) },
    onError: notifyError,
  })
  const find = useMutation({
    mutationFn: () => post<{ url: string }>(`/api/compounds/${c.compound}/find-sds/`, {}),
    onSuccess: () => { notifyOk('Public safety summary found'); onChanged() },
    onError: notifyError,
  })
  const links = c.sds_links ?? []
  return (
    <Stack gap={6}>
      <Group gap={6}><IconFileCertificate size={16} /><Text fw={600}>Safety data sheet</Text></Group>
      {links.map((l, i) => (
        <Anchor key={i} href={l.url} target="_blank" rel="noreferrer" size="sm">
          <Group gap={4} wrap="nowrap"><IconExternalLink size={13} />{l.label}</Group>
        </Anchor>
      ))}
      {!links.some((l) => !l.added) && (
        <Button size="compact-xs" variant="subtle" loading={find.isPending} onClick={() => find.mutate()} style={{ alignSelf: 'flex-start' }}>Find the public SDS (PubChem)</Button>
      )}
      {adding ? (
        <Group gap="xs" wrap="nowrap">
          <TextInput size="xs" style={{ flex: 1 }} placeholder="https://… link to the supplier's SDS" value={url} onChange={(e) => setUrl(e.target.value)} />
          <Button size="xs" disabled={!/^https?:\/\//.test(url)} loading={add.isPending} onClick={() => add.mutate()}>Add</Button>
        </Group>
      ) : (
        <Button size="compact-xs" variant="light" onClick={() => setAdding(true)} style={{ alignSelf: 'flex-start' }}>{links.length ? 'Add another SDS link' : 'Add an SDS link'}</Button>
      )}
      {!links.length && !adding && <Text size="xs" c="dimmed">No SDS yet. Anyone can add the supplier's link.</Text>}
    </Stack>
  )
}

/** Picker for status filters in lists (all options incl. system ones). */
export function StatusFilter({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) {
  const opts = useStatusOptions()
  return <Select size="xs" w={220} placeholder="Any status" clearable value={value} onChange={onChange} data={(opts.data ?? []).map((o) => ({ value: o.key, label: o.label }))} />
}
