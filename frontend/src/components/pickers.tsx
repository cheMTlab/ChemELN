/** Shared form widgets: searchable pickers for compounds, containers, locations, groups. */
import { Badge, Group, Image, Select, type SelectProps, Text } from '@mantine/core'
import { useDebouncedValue } from '@mantine/hooks'
import { notifications } from '@mantine/notifications'
import { IconAlertTriangle, IconArchive, IconCheck, IconClock, IconPencil, IconPlayerPause, IconProgress, IconSignature, IconX } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { type ReactNode, useState } from 'react'

import { api, errorText } from '../api/client'
import type { CompoundSummary, Container, Location, Page } from '../api/types'
import { contributorGroups, useApp } from './context'
import { useChartPalette } from './chartPalette'
import { STATUS_CUES } from './sectionColors'

type PickerProps = Omit<SelectProps, 'data' | 'onChange' | 'value' | 'searchValue'> & {
  value: string | null
  onChange: (id: string | null, item?: unknown) => void
}

function useSearch<T>(key: string, url: (q: string) => string, enabled = true) {
  const [search, setSearch] = useState('')
  const [q] = useDebouncedValue(search, 250)
  const query = useQuery({
    queryKey: [key, 'picker', q],
    queryFn: () => api<Page<T> | T[]>(url(q)),
    enabled,
  })
  const items: T[] = Array.isArray(query.data) ? query.data : (query.data?.results ?? [])
  return { search, setSearch, items, loading: query.isFetching }
}

export function CompoundPicker({ value, onChange, ...rest }: PickerProps) {
  const s = useSearch<CompoundSummary>('compounds', (q) => `/api/compounds/?q=${encodeURIComponent(q)}`)
  const [chosen, setChosen] = useState<CompoundSummary | null>(null)
  const items = chosen && !s.items.some((c) => c.id === chosen.id) ? [chosen, ...s.items] : s.items
  return (
    <Select
      searchable
      clearable
      placeholder="Name, CAS or formula"
      nothingFoundMessage={s.loading ? 'Searching…' : 'No compound found'}
      filter={({ options }) => options}
      {...rest}
      data={items.map((c) => ({ value: c.id, label: `${c.name}${c.cas ? ` (${c.cas})` : ''}` }))}
      value={value}
      searchValue={s.search}
      onSearchChange={s.setSearch}
      onChange={(id) => {
        const item = items.find((c) => c.id === id) ?? null
        setChosen(item)
        onChange(id, item)
      }}
    />
  )
}

export function ContainerPicker({ value, onChange, ...rest }: PickerProps) {
  const s = useSearch<Container>(
    'containers',
    (q) => `/api/containers/?status=available&q=${encodeURIComponent(q)}`,
  )
  const [chosen, setChosen] = useState<Container | null>(null)
  const items = chosen && !s.items.some((c) => c.id === chosen.id) ? [chosen, ...s.items] : s.items
  return (
    <Select
      searchable
      clearable
      placeholder="Search bottles by compound, CAS or barcode"
      nothingFoundMessage={s.loading ? 'Searching…' : 'No container found'}
      filter={({ options }) => options}
      {...rest}
      data={items.map((c) => ({
        value: c.id,
        label: `${c.compound_detail.name} · ${c.barcode} · ${Number(c.amount)} ${c.unit}`,
      }))}
      value={value}
      searchValue={s.search}
      onSearchChange={s.setSearch}
      onChange={(id) => {
        const item = items.find((c) => c.id === id) ?? null
        setChosen(item)
        onChange(id, item)
      }}
    />
  )
}

export function LocationPicker({ value, onChange, ...rest }: PickerProps) {
  const s = useSearch<Location>('locations', (q) => `/api/locations/?q=${encodeURIComponent(q)}`)
  return (
    <Select
      searchable
      clearable
      placeholder="Search locations"
      filter={({ options }) => options}
      {...rest}
      data={s.items.map((l) => ({ value: l.id, label: l.path }))}
      value={value}
      searchValue={s.search}
      onSearchChange={s.setSearch}
      onChange={(id) => onChange(id)}
    />
  )
}

/** Group selector limited to groups where the user can write. */
export function GroupPicker({ value, onChange, ...rest }: PickerProps) {
  const { me } = useApp()
  const groups = contributorGroups(me)
  return (
    <Select
      label="Group"
      required
      {...rest}
      data={groups.map((g) => ({ value: g.group_id, label: g.group_name }))}
      value={value}
      onChange={(id) => onChange(id)}
    />
  )
}

export function defaultGroup(me: ReturnType<typeof useApp>['me']): string | null {
  return contributorGroups(me)[0]?.group_id ?? null
}

/** A status as a word, an icon and the palette's tone for it (so it reads without colour too). */
export function StatusBadge({ status, label }: { status: string; label?: ReactNode }) {
  const pal = useChartPalette()
  const cue = STATUS_CUES[status]
  const tone = cue ? pal.tones[cue.tone] : '#8e8e93'
  const Icon = STATUS_ICONS[cue?.icon ?? 'clock']
  return (
    <Badge color={tone} variant="light" leftSection={cue ? <Icon size={11} stroke={2.4} aria-hidden /> : undefined}>
      {label ?? status.replace('_', ' ')}
    </Badge>
  )
}

/** The icon of each status cue (STATUS_CUES in sectionColors.ts). */
export const STATUS_ICONS = {
  pencil: IconPencil, progress: IconProgress, check: IconCheck, alert: IconAlertTriangle, x: IconX,
  signature: IconSignature, clock: IconClock, pause: IconPlayerPause, archive: IconArchive,
}

export function StructureThumb({ id, size = 64 }: { id?: string | null; size?: number }) {
  if (!id) return null
  return <Image src={`/api/compounds/${id}/depict/`} w={size} h={size * 0.66} fit="contain" />
}

export function notifyError(e: unknown) {
  notifications.show({ color: 'red', title: 'Not saved', message: errorText(e) })
}

export function notifyOk(message: string) {
  notifications.show({ color: 'green', message })
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Group gap={6} wrap="nowrap" align="baseline">
      <Text size="sm" c="dimmed" w={130} style={{ flexShrink: 0 }}>
        {label}
      </Text>
      <Text size="sm" component="div">
        {children || '—'}
      </Text>
    </Group>
  )
}

export const fmt = (x: number | null | undefined, digits = 3) =>
  x === null || x === undefined || Number.isNaN(x)
    ? ''
    : Number(x).toLocaleString(undefined, { maximumFractionDigits: digits })

export const fmtDate = (s: string | null | undefined) =>
  s ? new Date(s).toLocaleDateString() : ''

/** "Ann Lee" → "AL", "bob@x.org" → "BX". */
export const initialsOf = (n: string) =>
  n.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('')

export const fmtDateTime = (s: string | null | undefined) =>
  s ? new Date(s).toLocaleString() : ''
