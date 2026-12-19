/** Lab maps: buildings and labs drawn to scale, what is where and who works where.
 * The 3D view stacks a building's floors as glass slabs and stands labs up in isometric 3D,
 * coloured by hazard class, fill or what needs checking, and lights up where a chemical is.
 * Lab managers draw and move things on the plan (drag to move, corner to resize); everyone reads
 * the maps, reports problems and, the first time, picks their own lab and place. */
import { ActionIcon, Alert, Anchor, Badge, Breadcrumbs, Button, Card, Grid, Group, Modal, NavLink, NumberInput, SegmentedControl, Select, SimpleGrid, Stack, Table, Text, Textarea, TextInput, Title, Tooltip } from '@mantine/core'
import { useDebouncedValue, useMediaQuery } from '@mantine/hooks'
import { IconArrowBackUp, IconMapPin, IconPlus, IconRotate, IconRotateClockwise, IconRotate2, IconSearch, IconTrash, IconX } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'

import { api, del, patch, post } from '../api/client'
import { can, useApp } from '../components/context'
import { initialsOf as initials, LocationPicker, notifyError, notifyOk } from '../components/pickers'
import type { ColorMode } from './labmap/iso'
import { DRAG_TYPE, itemForLocation, PlacesPanel } from './labmap/Places'
import Scene3D, { type Scene } from './labmap/Scene3D'
import type { Location } from '../api/types'
import { Legend, StockSummary } from './labmap/StockPanel'

type Person = { id: string; name: string }
export type LabMap = {
  id: string; parent: string | null; kind: 'site' | 'building' | 'floor' | 'lab'; name: string
  location: string | null; location_path: string; group: string | null; group_name: string
  width: number; height: number; level: number; notes: string; item_count: number; people_count: number
}
type Item = {
  id: string; map: string; kind: string; label: string; x: number; y: number; w: number; h: number; capacity: number
  instrument: string | null; instrument_name: string; storage: string | null; storage_path: string; storage_kind?: string
  link_map: string | null; link_map_name: string; status: 'ok' | 'low' | 'attention' | 'out'; status_note: string
  inspected_on: string | null; inspect_every_days: number | null; inspection_due: string | null; notes: string; people: Person[]
}
type MapDetail = LabMap & { items: Item[]; unplaced: Person[]; children: LabMap[] }
type Seat = { id: string; user: string; user_name: string; map: string | null; map_name: string; item: string | null; item_label: string }
type Mine = { seat: Seat | null; maps_exist: boolean; can_change: boolean }
type Way = { trail: { map: string; name: string; item: string | null }[]; rest: string; path: string }

export const KINDS: Record<string, { label: string; color: string; w: number; h: number; seat?: boolean }> = {
  fume_hood: { label: 'Fume hood', color: '#4dabf7', w: 1.8, h: 0.9, seat: true },
  bench: { label: 'Bench', color: '#ced4da', w: 3, h: 0.9, seat: true },
  desk: { label: 'Desk / write-up', color: '#e9ecef', w: 1.4, h: 0.7, seat: true },
  glovebox: { label: 'Glovebox', color: '#9775fa', w: 1.8, h: 0.9, seat: true },
  instrument: { label: 'Instrument', color: '#20c997', w: 1.2, h: 0.8 },
  storage: { label: 'Storage (cabinet, fridge…)', color: '#ffd43b', w: 1.0, h: 0.6 },
  consumables: { label: 'Consumables', color: '#ffa94d', w: 1.0, h: 0.5 },
  waste: { label: 'Waste', color: '#a9a9a9', w: 0.8, h: 0.6 },
  safety: { label: 'Safety (shower, eyewash…)', color: '#ff6b6b', w: 0.6, h: 0.6 },
  gas: { label: 'Gas cylinders', color: '#74c0fc', w: 0.6, h: 0.6 },
  door: { label: 'Door / exit', color: '#51cf66', w: 1.0, h: 0.2 },
  room: { label: 'Room (opens its map)', color: '#f1f3f5', w: 5, h: 4 },
  other: { label: 'Other', color: '#dee2e6', w: 1, h: 1 },
}
const STATUS: Record<string, { label: string; color: string }> = {
  ok: { label: 'OK', color: 'green' }, low: { label: 'Running low', color: 'yellow' },
  attention: { label: 'Needs attention', color: 'orange' }, out: { label: 'Out of order', color: 'red' },
}
const MAP_KINDS = [{ value: 'site', label: 'Site' }, { value: 'building', label: 'Building' }, { value: 'floor', label: 'Floor' }, { value: 'lab', label: 'Lab' }]
const snap = (v: number) => Math.round(v * 10) / 10

/** SVG text in metre units: browsers mangle glyphs below ~1 px font size, so draw at 100× and scale down. */
function T({ x, y, size, children, fill = '#212529', anchor = 'middle' }: { x: number; y: number; size: number; children: ReactNode; fill?: string; anchor?: 'middle' | 'start' }) {
  return (
    <text transform={`translate(${x} ${y}) scale(0.01)`} fontSize={size * 100} textAnchor={anchor} fill={fill} style={{ pointerEvents: 'none' }}>
      {children}
    </text>
  )
}

/** Maps as an indented list: parents first, children under them. */
export function mapTree(maps: LabMap[]): { map: LabMap; depth: number }[] {
  const out: { map: LabMap; depth: number }[] = []
  const ids = new Set(maps.map((m) => m.id))
  const walk = (parent: string | null, depth: number) => {
    maps.filter((m) => (parent ? m.parent === parent : !m.parent || !ids.has(m.parent)))
      .sort((a, b) => (a.level ?? 0) - (b.level ?? 0) || a.name.localeCompare(b.name))
      .forEach((m) => { out.push({ map: m, depth }); if (depth < 6) walk(m.id, depth + 1) })
  }
  walk(null, 0)
  return out
}

function useMaps() {
  return useQuery({ queryKey: ['lab-maps'], queryFn: () => api<LabMap[]>('/api/lab-maps/') })
}

type Drag = { id: string; mode: 'move' | 'size'; dx: number; dy: number; x: number; y: number; w: number; h: number }

function MapCanvas({ map, editing, selected, onSelect, onOpenMap, placing, onPlace }: {
  map: MapDetail; editing: boolean; selected: string | null; onSelect: (id: string | null) => void; onOpenMap: (id: string) => void
  /** an inventory place waiting to be dropped: the next click on the plan puts it there */
  placing?: Location | null; onPlace?: (loc: Location, x: number, y: number) => void
}) {
  const qc = useQueryClient()
  const svg = useRef<SVGSVGElement>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const save = useMutation({
    mutationFn: (b: Partial<Item> & { id: string }) => patch<Item>(`/api/lab-map-items/${b.id}/`, b),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['lab-map', map.id] }); qc.invalidateQueries({ queryKey: ['lab-scene'] }) },
    onError: notifyError,
  })
  const point = (e: { clientX: number; clientY: number }) => {
    const s = svg.current
    const ctm = s?.getScreenCTM()
    if (!s || !ctm) return { x: 0, y: 0 }
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse())
    return { x: p.x, y: p.y }
  }
  const start = (e: RPointerEvent, it: Item, mode: Drag['mode']) => {
    e.stopPropagation()
    onSelect(it.id)
    if (!editing) return
    const p = point(e)
    ;(e.target as Element).setPointerCapture?.(e.pointerId)
    setDrag({ id: it.id, mode, dx: p.x - it.x, dy: p.y - it.y, x: it.x, y: it.y, w: it.w, h: it.h })
  }
  const move = (e: RPointerEvent) => {
    if (!drag) return
    const p = point(e)
    if (drag.mode === 'move') {
      setDrag({ ...drag, x: snap(Math.min(Math.max(p.x - drag.dx, 0), map.width - drag.w)), y: snap(Math.min(Math.max(p.y - drag.dy, 0), map.height - drag.h)) })
    } else {
      setDrag({ ...drag, w: Math.max(0.2, snap(p.x - drag.x)), h: Math.max(0.2, snap(p.y - drag.y)) })
    }
  }
  const end = () => {
    if (!drag) return
    const it = map.items.find((i) => i.id === drag.id)
    if (it && (it.x !== drag.x || it.y !== drag.y || it.w !== drag.w || it.h !== drag.h)) {
      save.mutate({ id: drag.id, x: drag.x, y: drag.y, w: drag.w, h: drag.h })
    }
    setDrag(null)
  }
  const W = map.width
  const H = map.height
  const grid = useMemo(() => {
    const lines = []
    const step = W > 60 ? 10 : W > 25 ? 5 : 1
    for (let x = 0; x <= W; x += step) lines.push(<line key={`x${x}`} x1={x} y1={0} x2={x} y2={H} />)
    for (let y = 0; y <= H; y += step) lines.push(<line key={`y${y}`} x1={0} y1={y} x2={W} y2={y} />)
    return { lines, step }
  }, [W, H])
  return (
    <svg ref={svg} viewBox={`-0.4 -0.4 ${W + 0.8} ${H + 1.2}`} style={{ width: '100%', maxHeight: '70vh', background: 'var(--mantine-color-body)', touchAction: 'none', userSelect: 'none' }}
      onPointerMove={move} onPointerUp={end} onPointerLeave={end}
      onPointerDown={(e) => { if (placing && onPlace) { const p = point(e); onPlace(placing, p.x, p.y) } else onSelect(null) }}
      onDragOver={(e) => { if (onPlace && e.dataTransfer.types.includes(DRAG_TYPE)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' } }}
      onDrop={(e) => {
        const raw = e.dataTransfer.getData(DRAG_TYPE)
        if (!raw || !onPlace) return
        e.preventDefault()
        const p = point(e)
        onPlace(JSON.parse(raw) as Location, p.x, p.y)
      }}
      className={placing ? 'ct-placing' : undefined}
      role="img" aria-label={`Map of ${map.name}`}>
      <rect x={0} y={0} width={W} height={H} fill="var(--mantine-color-gray-0)" stroke="var(--mantine-color-gray-6)" strokeWidth={0.06} />
      <g stroke="var(--mantine-color-gray-3)" strokeWidth={0.015}>{grid.lines}</g>
      <T x={0} y={H + 0.6} size={0.32} fill="var(--mantine-color-dimmed)" anchor="start">{W} m × {H} m · grid {grid.step} m</T>
      {map.items.map((it) => {
        const d = drag?.id === it.id ? drag : null
        const x = d?.x ?? it.x, y = d?.y ?? it.y, w = d?.w ?? it.w, h = d?.h ?? it.h
        const k = KINDS[it.kind] ?? KINDS.other
        const sel = selected === it.id
        const fs = Math.max(0.14, Math.min(0.32, h * 0.35, (w / Math.max(4, (it.label || k.label).length)) * 1.7))
        const st = it.status !== 'ok' ? STATUS[it.status] : null
        return (
          <g key={it.id} style={{ cursor: editing ? 'move' : 'pointer' }}
            onPointerDown={(e) => start(e, it, 'move')}
            onDoubleClick={() => it.link_map && onOpenMap(it.link_map)}>
            <rect x={x} y={y} width={w} height={h} rx={0.05} fill={k.color} fillOpacity={it.kind === 'room' ? 0.6 : 0.85}
              stroke={sel ? 'var(--mantine-color-blue-7)' : st ? `var(--mantine-color-${st.color}-7)` : 'var(--mantine-color-gray-7)'}
              strokeWidth={sel ? 0.08 : st ? 0.07 : 0.025} strokeDasharray={it.kind === 'room' ? '0.15 0.08' : undefined} />
            <T x={x + w / 2} y={y + h / 2 + (it.people.length ? -fs * 0.4 : fs * 0.35)} size={fs}>{it.label || k.label}</T>
            {it.people.slice(0, 4).map((p, i) => (
              <g key={p.id} style={{ pointerEvents: 'none' }}>
                <circle cx={x + w / 2 + (i - (Math.min(4, it.people.length) - 1) / 2) * fs * 2.2} cy={y + h / 2 + fs * 0.9} r={fs * 0.95} fill="var(--mantine-color-blue-6)" />
                <T x={x + w / 2 + (i - (Math.min(4, it.people.length) - 1) / 2) * fs * 2.2} y={y + h / 2 + fs * 1.22} size={fs * 0.9} fill="white">{initials(p.name)}</T>
              </g>
            ))}
            {st && <circle cx={x + w - 0.08} cy={y + 0.08} r={0.1} fill={`var(--mantine-color-${st.color}-6)`} />}
            {editing && sel && (
              <rect x={x + w - 0.16} y={y + h - 0.16} width={0.22} height={0.22} fill="var(--mantine-color-blue-7)" style={{ cursor: 'nwse-resize' }}
                onPointerDown={(e) => start(e, it, 'size')} />
            )}
          </g>
        )
      })}
    </svg>
  )
}

function ItemPanel({ map, item, manager, maps, onOpenMap, scene }: { map: MapDetail; item: Item; manager: boolean; maps: LabMap[]; onOpenMap: (id: string) => void; scene?: Scene }) {
  const qc = useQueryClient()
  const [f, setF] = useState(item)
  const [note, setNote] = useState('')
  useEffect(() => setF(item), [item])
  const refresh = () => { qc.invalidateQueries({ queryKey: ['lab-map', map.id] }); qc.invalidateQueries({ queryKey: ['lab-scene'] }) }
  const instruments = useQuery({ queryKey: ['instruments-all'], queryFn: () => api<{ results?: { id: string; name: string }[] } | { id: string; name: string }[]>('/api/instruments/'), enabled: manager })
  const instList = Array.isArray(instruments.data) ? instruments.data : instruments.data?.results ?? []
  const save = useMutation({
    mutationFn: () => patch<Item>(`/api/lab-map-items/${item.id}/`, {
      kind: f.kind, label: f.label, capacity: f.capacity, notes: f.notes, instrument: f.instrument, storage: f.storage, link_map: f.link_map,
      inspect_every_days: f.inspect_every_days, inspected_on: f.inspected_on || null, w: f.w, h: f.h,
    }),
    onSuccess: () => { refresh(); notifyOk('Saved') },
    onError: notifyError,
  })
  const report = useMutation({
    mutationFn: (b: { status: string; inspected?: boolean }) => post<Item>(`/api/lab-map-items/${item.id}/report/`, { ...b, note }),
    onSuccess: () => { setNote(''); refresh(); notifyOk('Reported to the lab managers') },
    onError: notifyError,
  })
  const remove = useMutation({ mutationFn: () => del(`/api/lab-map-items/${item.id}/`), onSuccess: refresh, onError: notifyError })
  const unlink = useMutation({
    mutationFn: () => patch<Item>(`/api/lab-map-items/${item.id}/`, { storage: null }),
    onSuccess: () => { refresh(); qc.invalidateQueries({ queryKey: ['locations'] }); notifyOk('Unlinked: the drawing stays, the inventory place is free to place again') },
    onError: notifyError,
  })
  const k = KINDS[item.kind] ?? KINDS.other
  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <div>
          <Text fw={600}>{item.label || k.label}</Text>
          <Text size="xs" c="dimmed">{k.label} · {item.w} × {item.h} m</Text>
        </div>
        <Badge color={STATUS[item.status].color} variant="light">{STATUS[item.status].label}</Badge>
      </Group>
      {item.status_note && <Text size="sm" c="dimmed">“{item.status_note}”</Text>}
      {k.seat && <Text size="sm">Working here ({item.people.length}/{item.capacity}): {item.people.map((p) => p.name).join(', ') || 'nobody'}</Text>}
      {item.instrument_name && <Text size="sm">Instrument: <Anchor component={Link} to="/instruments">{item.instrument_name}</Anchor></Text>}
      {item.storage_path && (
        <Group gap={6} wrap="nowrap" align="baseline">
          <Text size="sm">Inventory place: <Anchor component={Link} to={`/inventory?location=${item.storage}`}>{item.storage_path}</Anchor></Text>
          {manager && <Button size="compact-xs" variant="subtle" color="gray" onClick={() => unlink.mutate()}>Unlink</Button>}
        </Group>
      )}
      {item.link_map && <Button size="xs" variant="light" onClick={() => onOpenMap(item.link_map!)}>Go inside {item.link_map_name}</Button>}
      {scene?.stats[item.id] && (
        <Card withBorder padding="xs">
          <StockSummary stats={scene.stats[item.id]} capacity={item.kind === 'storage' ? item.capacity : 0} storage={item.kind === 'room' ? null : item.storage} q={scene.q} />
        </Card>
      )}
      {(item.kind === 'storage' || item.kind === 'consumables') && !item.storage && <Text size="xs" c="dimmed">Not linked to an inventory location yet{manager ? ': pick one under Edit to see what is inside.' : '.'}</Text>}
      {item.inspection_due && <Text size="sm" c={item.inspection_due === 'now' || item.inspection_due < new Date().toISOString().slice(0, 10) ? 'red' : undefined}>Next inspection: {item.inspection_due === 'now' ? 'due now' : item.inspection_due}</Text>}
      {item.notes && <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{item.notes}</Text>}

      <Card withBorder padding="xs">
        <Text size="xs" fw={600} mb={4}>{manager ? 'Status' : 'Report a problem'}</Text>
        <Textarea size="xs" autosize minRows={1} placeholder="What is wrong / what is running out?" value={note} onChange={(e) => setNote(e.target.value)} />
        <Group gap={4} mt={6}>
          <Button size="compact-xs" color="yellow" variant="light" onClick={() => report.mutate({ status: 'low' })}>Running low</Button>
          <Button size="compact-xs" color="orange" variant="light" onClick={() => report.mutate({ status: 'attention' })}>Needs attention</Button>
          <Button size="compact-xs" color="red" variant="light" onClick={() => report.mutate({ status: 'out' })}>Out of order</Button>
          {manager && <Button size="compact-xs" color="green" variant="light" onClick={() => report.mutate({ status: 'ok' })}>OK</Button>}
          {manager && item.inspect_every_days && <Button size="compact-xs" variant="default" onClick={() => report.mutate({ status: 'ok', inspected: true })}>Inspected today</Button>}
        </Group>
      </Card>

      {manager && (
        <Card withBorder padding="xs">
          <Text size="xs" fw={600} mb={4}>Edit</Text>
          <SimpleGrid cols={2} spacing={6}>
            <Select size="xs" label="Kind" data={Object.entries(KINDS).map(([value, v]) => ({ value, label: v.label }))} value={f.kind} onChange={(v) => v && setF({ ...f, kind: v })} allowDeselect={false} />
            <TextInput size="xs" label="Label" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} />
            <NumberInput size="xs" label="Width (m)" min={0.2} step={0.1} decimalScale={2} value={f.w} onChange={(v) => setF({ ...f, w: Number(v) || f.w })} />
            <NumberInput size="xs" label="Depth (m)" min={0.2} step={0.1} decimalScale={2} value={f.h} onChange={(v) => setF({ ...f, h: Number(v) || f.h })} />
            {KINDS[f.kind]?.seat && <NumberInput size="xs" label="People" min={0} max={50} value={f.capacity} onChange={(v) => setF({ ...f, capacity: Number(v) || 0 })} />}
            {f.kind === 'storage' && <NumberInput size="xs" label="Holds (bottles)" description="For the fill colours" min={0} max={5000} value={f.capacity} onChange={(v) => setF({ ...f, capacity: Number(v) || 0 })} />}
            <NumberInput size="xs" label="Inspect every (days)" min={1} value={f.inspect_every_days ?? ''} onChange={(v) => setF({ ...f, inspect_every_days: v === '' ? null : Number(v) })} />
          </SimpleGrid>
          {f.kind === 'instrument' && <Select size="xs" mt={6} label="Instrument" clearable data={instList.map((i) => ({ value: i.id, label: i.name }))} value={f.instrument} onChange={(v) => setF({ ...f, instrument: v })} />}
          {(f.kind === 'storage' || f.kind === 'consumables' || f.kind === 'room' || f.kind === 'glovebox' || !!f.storage) && <LocationPicker size="xs" mt={6} label={`Inventory location${item.storage_path ? ` (now ${item.storage_path})` : ''}`} value={f.storage} onChange={(v) => setF({ ...f, storage: v })} />}
          {f.kind === 'room' && <Select size="xs" mt={6} label="Opens the map" clearable data={maps.filter((m) => m.id !== map.id).map((m) => ({ value: m.id, label: m.name }))} value={f.link_map} onChange={(v) => setF({ ...f, link_map: v })} />}
          <Textarea size="xs" mt={6} label="Notes" autosize minRows={1} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
          <Group mt={6} justify="space-between">
            <Group gap={4}>
              <Tooltip label="Turn 90°"><ActionIcon variant="default" onClick={() => setF({ ...f, w: f.h, h: f.w })} aria-label="Turn 90 degrees"><IconRotate size={14} /></ActionIcon></Tooltip>
              <Tooltip label="Delete"><ActionIcon variant="subtle" color="red" onClick={() => remove.mutate()} aria-label="Delete item"><IconTrash size={14} /></ActionIcon></Tooltip>
            </Group>
            <Button size="xs" onClick={() => save.mutate()} loading={save.isPending}>Save</Button>
          </Group>
        </Card>
      )}
    </Stack>
  )
}

function People({ map }: { map: MapDetail }) {
  const qc = useQueryClient()
  const seats = useQuery({ queryKey: ['lab-seats', map.id], queryFn: () => api<Seat[]>(`/api/lab-seats/?map=${map.id}`) })
  const unplaced = useQuery({ queryKey: ['lab-unplaced'], queryFn: () => api<(Person & { email: string })[]>('/api/lab-seats/unplaced/') })
  const [who, setWho] = useState<string | null>(null)
  const places = map.items.filter((i) => KINDS[i.kind]?.seat).map((i) => ({ value: i.id, label: `${i.label || KINDS[i.kind].label} (${i.people.length}/${i.capacity})` }))
  const refresh = () => { qc.invalidateQueries({ queryKey: ['lab-seats'] }); qc.invalidateQueries({ queryKey: ['lab-unplaced'] }); qc.invalidateQueries({ queryKey: ['lab-map', map.id] }); qc.invalidateQueries({ queryKey: ['lab-scene'] }) }
  const add = useMutation({ mutationFn: () => post('/api/lab-seats/', { user: who, map: map.id }), onSuccess: () => { setWho(null); refresh() }, onError: notifyError })
  const move = useMutation({ mutationFn: (b: { id: string; item: string | null; map?: string }) => patch(`/api/lab-seats/${b.id}/`, b), onSuccess: refresh, onError: notifyError })
  const remove = useMutation({ mutationFn: (id: string) => del(`/api/lab-seats/${id}/`), onSuccess: refresh, onError: notifyError })
  return (
    <Card withBorder>
      <Text fw={600} mb="xs">People in {map.name}</Text>
      <Table.ScrollContainer minWidth={560}>
      <Table fz="sm">
        <Table.Tbody>
          {seats.data?.map((s) => (
            <Table.Tr key={s.id}>
              <Table.Td>{s.user_name}</Table.Td>
              <Table.Td><Select size="xs" placeholder="No place yet" clearable data={places} value={s.item} onChange={(v) => move.mutate({ id: s.id, item: v })} /></Table.Td>
              <Table.Td ta="right"><Button size="compact-xs" variant="subtle" color="gray" onClick={() => remove.mutate(s.id)}>Remove</Button></Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      </Table.ScrollContainer>
      <Group mt="xs" gap="xs" align="end">
        <Select size="xs" w={260} searchable label="Add someone to this lab" placeholder={unplaced.data?.length ? 'People without a place' : 'Everyone has a place'} data={(unplaced.data ?? []).map((p) => ({ value: p.id, label: `${p.name} (${p.email})` }))} value={who} onChange={setWho} />
        <Button size="xs" disabled={!who} onClick={() => add.mutate()}>Add</Button>
      </Group>
      <Text size="xs" c="dimmed" mt={4}>To move someone to another lab, remove them here and add them in the other lab's map.</Text>
    </Card>
  )
}

/** Newcomers choose their lab and fume hood/bench (once; the lab manager changes it later). */
export function PlaceChooser({ opened, onClose, mine }: { opened: boolean; onClose?: () => void; mine?: Mine }) {
  const qc = useQueryClient()
  const maps = useMaps()
  const labs = (maps.data ?? []).filter((m) => m.kind === 'lab')
  const [lab, setLab] = useState<string | null>(mine?.seat?.map ?? null)
  const [item, setItem] = useState<string | null>(mine?.seat?.item ?? null)
  const detail = useQuery({ queryKey: ['lab-map', lab], queryFn: () => api<MapDetail>(`/api/lab-maps/${lab}/`), enabled: !!lab })
  const places = (detail.data?.items ?? []).filter((i) => KINDS[i.kind]?.seat)
  const choose = useMutation({
    mutationFn: (b: { map: string | null; item: string | null }) => post('/api/lab-seats/mine/', b),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['lab-seat-mine'] }); qc.invalidateQueries({ queryKey: ['lab-map'] }); notifyOk('Saved: welcome!'); onClose?.() },
    onError: notifyError,
  })
  return (
    <Modal opened={opened} onClose={() => onClose?.()} withCloseButton={!!onClose} closeOnClickOutside={false} closeOnEscape={!!onClose} title="Where do you work?" centered>
      <Stack gap="sm">
        <Text size="sm" c="dimmed">Pick your lab and your fume hood or bench, so people (and the safety team) know where to find you. Afterwards only a lab manager can move you.</Text>
        <Select label="Lab" placeholder="Choose your lab" searchable data={labs.map((l) => ({ value: l.id, label: l.group_name ? `${l.name} (${l.group_name})` : l.name }))} value={lab} onChange={(v) => { setLab(v); setItem(null) }} />
        {lab && (
          <Select label="Fume hood, bench or desk" placeholder={places.length ? 'Choose your place' : 'This lab has no places drawn yet'} clearable
            data={places.map((p) => ({ value: p.id, label: `${p.label || KINDS[p.kind].label} · ${p.people.length}/${p.capacity} taken`, disabled: p.capacity > 0 && p.people.length >= p.capacity }))}
            value={item} onChange={setItem} />
        )}
        <Group justify="space-between" mt="xs">
          <Button variant="subtle" color="gray" size="xs" onClick={() => choose.mutate({ map: null, item: null })}>I don't work in a lab (office / computational)</Button>
          <Button disabled={!lab} loading={choose.isPending} onClick={() => choose.mutate({ map: lab, item })}>Save</Button>
        </Group>
      </Stack>
    </Modal>
  )
}

/** Shown once to people with no place, when lab maps exist. */
export function NewcomerPrompt() {
  const mine = useQuery({ queryKey: ['lab-seat-mine'], queryFn: () => api<Mine>('/api/lab-seats/mine/'), staleTime: 5 * 60_000 })
  const [later, setLater] = useState(() => sessionStorage.getItem('ct-place-later') === '1')
  const show = !!mine.data && !mine.data.seat && mine.data.maps_exist && !later
  return <PlaceChooser opened={show} mine={mine.data} onClose={() => { sessionStorage.setItem('ct-place-later', '1'); setLater(true) }} />
}

export default function LabMaps() {
  const { me } = useApp()
  const manager = can(me, 'lab_manager')
  const qc = useQueryClient()
  const [params, setParams] = useSearchParams()
  const maps = useMaps()
  const tree = mapTree(maps.data ?? [])
  const current = params.get('map') ?? tree[0]?.map.id ?? null
  const [selected, setSelected] = useState<string | null>(params.get('item'))
  const [editing, setEditing] = useState(false)
  const [newMap, setNewMap] = useState<Partial<LabMap> | null>(null)
  const [choosing, setChoosing] = useState(false)
  const detail = useQuery({ queryKey: ['lab-map', current], queryFn: () => api<MapDetail>(`/api/lab-maps/${current}/`), enabled: !!current })
  const mine = useQuery({ queryKey: ['lab-seat-mine'], queryFn: () => api<Mine>('/api/lab-seats/mine/') })
  const attention = useQuery({ queryKey: ['lab-attention'], queryFn: () => api<Item[]>('/api/lab-map-items/?attention=1'), enabled: manager })
  const findLoc = params.get('find')
  // keep the way-there (?find=) while moving around the maps
  const open = (id: string, itemId: string | null = null) => {
    setParams(findLoc ? { map: id, find: findLoc } : { map: id })
    setSelected(itemId)
  }
  const m = detail.data
  const item = m?.items.find((i) => i.id === selected) ?? null

  // 3D or plan: plan on small screens and while editing (dragging happens on the plan)
  const small = useMediaQuery('(max-width: 48em)') ?? false
  const [view, setView] = useState<'3d' | 'plan' | null>(null)
  const shown = editing ? 'plan' : view ?? (small ? 'plan' : '3d')
  const [mode, setMode] = useState<ColorMode>('look')
  const [turns, setTurns] = useState(0)
  const [search, setSearch] = useState('')
  const [q] = useDebouncedValue(search.trim(), 350)
  const scene = useQuery({
    queryKey: ['lab-scene', current, q],
    queryFn: () => api<Scene>(`/api/lab-maps/${current}/scene/${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    enabled: !!current,
    placeholderData: (prev) => (prev?.id === current ? prev : undefined),
  })
  const sc = scene.data?.id === current ? scene.data : undefined

  // where is it: walk the trail building › floor › lab › cabinet, one step at a time
  const way = useQuery({ queryKey: ['lab-way', findLoc], queryFn: () => api<Way>(`/api/lab-maps/find/?location=${findLoc}`), enabled: !!findLoc })
  const trail = useMemo(() => new Set((way.data?.trail ?? []).flatMap((t) => [t.map, t.item ?? '']).filter(Boolean)), [way.data])
  const playing = useRef<number[]>([])
  const walk = (w: Way) => {
    playing.current.forEach(clearTimeout)
    const steps = w.trail
    if (!steps.length) return
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const go = (i: number) => {
      const last = i === steps.length - 1
      setParams({ map: steps[i].map, find: findLoc! })
      setSelected(last ? steps[i].item : null)
    }
    if (reduced) return go(steps.length - 1)
    playing.current = steps.map((_, i) => window.setTimeout(() => go(i), i * 1400))
  }
  useEffect(() => {
    if (way.data) walk(way.data)
    return () => playing.current.forEach(clearTimeout)
  }, [way.data]) // eslint-disable-line react-hooks/exhaustive-deps

  // where a search lit up, across this map and its floors
  const hits = useMemo(() => {
    if (!sc || !q) return []
    const all = [...sc.items, ...sc.floors.flatMap((f) => f.items)]
    const floorName = Object.fromEntries(sc.floors.map((f) => [f.id, f.name]))
    return all.filter((i) => sc.stats[i.id]?.hits).map((i) => ({ item: i, n: sc.stats[i.id].hits, where: floorName[i.map] ?? '' }))
  }, [sc, q])
  const crumbs = useMemo(() => {
    const byId = new Map((maps.data ?? []).map((x) => [x.id, x]))
    const out: LabMap[] = []
    let node = m?.parent ? byId.get(m.parent) : undefined
    while (node && out.length < 8) { out.unshift(node); node = node.parent ? byId.get(node.parent) : undefined }
    return out
  }, [maps.data, m])

  const createMap = useMutation({
    mutationFn: () => post<LabMap>('/api/lab-maps/', newMap),
    onSuccess: (r) => { setNewMap(null); qc.invalidateQueries({ queryKey: ['lab-maps'] }); open(r.id); setEditing(true) },
    onError: notifyError,
  })
  const saveMap = useMutation({
    mutationFn: (b: Partial<LabMap>) => patch<LabMap>(`/api/lab-maps/${current}/`, b),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['lab-maps'] }); qc.invalidateQueries({ queryKey: ['lab-map', current] }); qc.invalidateQueries({ queryKey: ['lab-scene'] }) },
    onError: notifyError,
  })
  const deleteMap = useMutation({
    mutationFn: () => del(`/api/lab-maps/${current}/`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['lab-maps'] }); setParams({}) },
    onError: notifyError,
  })
  const addItem = useMutation({
    mutationFn: (kind: string) => {
      const k = KINDS[kind]
      return post<Item>('/api/lab-map-items/', { map: current, kind, label: '', w: k.w, h: k.h, x: snap(Math.max(0, (m!.width - k.w) / 2)), y: snap(Math.max(0, (m!.height - k.h) / 2)), capacity: k.seat ? 1 : 0 })
    },
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['lab-map', current] }); qc.invalidateQueries({ queryKey: ['lab-scene'] }); setSelected(r.id) },
    onError: notifyError,
  })
  // placing inventory places on the plan (lab managers, while editing)
  const [armed, setArmed] = useState<Location | null>(null)
  const placeLoc = useMutation({
    mutationFn: ({ loc, x, y }: { loc: Location; x: number; y: number }) => {
      const k = itemForLocation(loc.kind)
      const w = Math.min(k.w, m!.width), h = Math.min(k.h, m!.height)
      const ownMap = k.kind === 'room' ? (maps.data ?? []).find((x) => x.location === loc.id && x.id !== current) : undefined
      return post<Item>('/api/lab-map-items/', {
        map: current, kind: k.kind, label: loc.name, w, h, capacity: 0, storage: loc.id, link_map: ownMap?.id ?? null,
        x: snap(Math.min(Math.max(x - w / 2, 0), m!.width - w)), y: snap(Math.min(Math.max(y - h / 2, 0), m!.height - h)),
      })
    },
    onSuccess: (r) => {
      setArmed(null)
      qc.invalidateQueries({ queryKey: ['lab-map', current] }); qc.invalidateQueries({ queryKey: ['lab-scene'] }); qc.invalidateQueries({ queryKey: ['locations'] })
      setSelected(r.id)
      notifyOk(`${r.label} is on the map: drag it into place`)
    },
    onError: notifyError,
  })
  // ?place=<location>: open the map it belongs on, in edit mode, with the place ready to drop
  const placeId = params.get('place')
  const placeTarget = useQuery({
    queryKey: ['lab-place', placeId],
    queryFn: async () => {
      const [loc, w] = await Promise.all([api<Location>(`/api/locations/${placeId}/`), api<Way>(`/api/lab-maps/find/?location=${placeId}`)])
      return { loc, map: w.trail.at(-1)?.map ?? null }
    },
    enabled: !!placeId && manager,
  })
  useEffect(() => {
    const t = placeTarget.data
    if (!t) return
    setEditing(true)
    setArmed(t.loc)
    setParams(t.map ? { map: t.map } : current ? { map: current } : {})
  }, [placeTarget.data]) // eslint-disable-line react-hooks/exhaustive-deps
  const seat = mine.data?.seat

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-end">
        <div>
          <Title order={1} fz={32}>Lab maps</Title>
          <Text c="dimmed">Your buildings in 3D: find a chemical, see what is in each cabinet and what needs checking. {manager ? 'You are a lab manager: draw and move things on the plan.' : 'Click anything to see details or report a problem.'}</Text>
        </div>
        <Group gap="xs">
          <Badge size="lg" variant="light" leftSection={<IconMapPin size={14} />}>
            {seat ? (seat.map ? `${seat.map_name}${seat.item_label ? ` · ${seat.item_label}` : ''}` : 'Not at a bench') : 'No place yet'}
          </Badge>
          {mine.data?.can_change && <Button size="xs" variant="default" onClick={() => setChoosing(true)}>{seat ? 'Change' : 'Choose my place'}</Button>}
          {manager && <Button size="xs" leftSection={<IconPlus size={14} />} onClick={() => setNewMap({ name: '', kind: 'lab', parent: current, width: 12, height: 8 })}>New map</Button>}
        </Group>
      </Group>
      {manager && !!attention.data?.length && (
        <Alert color="orange" title={`${attention.data.length} item(s) reported`}>
          {attention.data.slice(0, 6).map((a) => (
            <Anchor key={a.id} component="button" size="sm" mr="md" onClick={() => { setParams({ map: a.map, item: a.id }); setSelected(a.id) }}>
              {a.label || KINDS[a.kind]?.label}: {STATUS[a.status].label.toLowerCase()}
            </Anchor>
          ))}
        </Alert>
      )}
      {!!tree.length && (
        <Group gap="sm" align="center">
          <TextInput className="ct-map-search" w={360} leftSection={<IconSearch size={16} />} placeholder="Find a chemical on the map: name, CAS or formula"
            aria-label="Find a chemical on the map" value={search} onChange={(e) => setSearch(e.target.value)}
            rightSection={search ? <ActionIcon variant="subtle" color="gray" size="sm" onClick={() => setSearch('')} aria-label="Clear search"><IconX size={14} /></ActionIcon> : null} />
          {q && sc && (hits.length
            ? <Group gap={6}>
                <Text size="sm" c="dimmed">Found in</Text>
                {hits.slice(0, 8).map((h) => (
                  <Button key={h.item.id} size="compact-sm" variant="light" color="cyan"
                    onClick={() => (h.item.map === current ? setSelected(h.item.id) : open(h.item.map, h.item.id))}>
                    {[h.where, h.item.label || h.item.link_map_name || KINDS[h.item.kind]?.label].filter(Boolean).join(' › ')} · {h.n}
                  </Button>
                ))}
              </Group>
            : <Text size="sm" c="dimmed">No bottles matching “{q}” here.</Text>)}
        </Group>
      )}
      {findLoc && way.data && (
        <Alert color="blue" variant="light" withCloseButton onClose={() => { playing.current.forEach(clearTimeout); setParams(current ? { map: current } : {}) }} title="The way there" icon={<IconMapPin size={18} />}>
          {way.data.trail.length ? (
            <Group gap="sm">
              <Breadcrumbs separator="›">
                {way.data.trail.map((t) => <Anchor key={t.map} component="button" size="sm" fw={t.map === current ? 700 : 400} onClick={() => open(t.map, t.map === way.data.trail.at(-1)?.map ? t.item : null)}>{t.name}</Anchor>)}
                {way.data.rest && <Text size="sm">{way.data.rest}</Text>}
              </Breadcrumbs>
              <Button size="compact-xs" variant="subtle" onClick={() => walk(way.data)}>Show me again</Button>
            </Group>
          ) : <Text size="sm">{way.data.path} is not drawn on any map yet.</Text>}
        </Alert>
      )}
      {!tree.length && !maps.isLoading && (
        <Card withBorder><Text c="dimmed">No maps yet. {manager ? 'Start with "New map": a building (with rooms that open their own map) or straight away a lab.' : 'A lab manager draws them (ask an administrator to give someone the Lab manager permission).'}</Text></Card>
      )}
      {!!tree.length && (
        <Grid gutter="md">
          <Grid.Col span={{ base: 12, md: 2 }}>
            <Card withBorder padding={4}>
              {tree.map(({ map, depth }) => (
                <NavLink key={map.id} active={map.id === current} onClick={() => open(map.id)} label={map.name} pl={8 + depth * 14}
                  description={`${map.kind}${map.people_count ? ` · ${map.people_count} people` : ''}`} />
              ))}
            </Card>
          </Grid.Col>
          <Grid.Col span={{ base: 12, md: item ? 7 : 10 }}>
            {m && (
              <Card withBorder padding="sm">
                <Group justify="space-between" mb="xs">
                  <div>
                    {!!crumbs.length && (
                      <Breadcrumbs separator="›" mb={2}>
                        {crumbs.map((c) => <Anchor key={c.id} component="button" size="xs" c="dimmed" onClick={() => open(c.id)}>{c.name}</Anchor>)}
                      </Breadcrumbs>
                    )}
                    <Group gap={6}>
                      {m.parent && <Tooltip label="Up"><ActionIcon variant="subtle" onClick={() => open(m.parent!)} aria-label="Up one level"><IconArrowBackUp size={16} /></ActionIcon></Tooltip>}
                      <Text fw={600}>{m.name}</Text>
                      {m.group_name && <Badge variant="light" size="sm">{m.group_name}</Badge>}
                    </Group>
                    {m.location_path && <Text size="xs" c="dimmed">Inventory location: {m.location_path}</Text>}
                  </div>
                  <Group gap="xs">
                    {!editing && (
                      <SegmentedControl size="xs" value={shown} onChange={(v) => setView(v as '3d' | 'plan')} data={[{ value: '3d', label: '3D' }, { value: 'plan', label: 'Plan' }]} aria-label="View" />
                    )}
                    {manager && <Button size="xs" variant={editing ? 'filled' : 'default'} onClick={() => setEditing(!editing)}>{editing ? 'Done editing' : 'Edit map'}</Button>}
                  </Group>
                </Group>
                {shown === '3d' && (
                  <Group justify="space-between" mb={6} gap="xs">
                    <SegmentedControl size="xs" value={mode} onChange={(v) => setMode(v as ColorMode)} aria-label="Colour by"
                      data={[{ value: 'look', label: 'As it looks' }, { value: 'hazard', label: 'Hazard class' }, { value: 'fill', label: 'How full' }, { value: 'attention', label: 'To check' }]} />
                    <Group gap={4}>
                      <Tooltip label="Turn left"><ActionIcon variant="default" onClick={() => setTurns((t) => (t + 3) % 4)} aria-label="Turn the view left"><IconRotate2 size={16} /></ActionIcon></Tooltip>
                      <Tooltip label="Turn right"><ActionIcon variant="default" onClick={() => setTurns((t) => (t + 1) % 4)} aria-label="Turn the view right"><IconRotateClockwise size={16} /></ActionIcon></Tooltip>
                    </Group>
                  </Group>
                )}
                {editing && (
                  <Stack gap={6} mb="xs">
                    <PlacesPanel under={m.location} armed={armed} onArm={setArmed} />
                    {armed && (
                      <Alert color="teal" p={6} withCloseButton onClose={() => setArmed(null)}>
                        <Text size="xs">Click on the plan where <b>{armed.name}</b> goes (or drag it there). It is drawn as {({ room: 'a room', glovebox: 'a glovebox' } as Record<string, string>)[itemForLocation(armed.kind).kind] ?? 'storage'}; drag or resize it afterwards.</Text>
                      </Alert>
                    )}
                    <Group gap={4}>
                      {Object.entries(KINDS).map(([kind, k]) => (
                        <Button key={kind} size="compact-xs" variant="light" color="gray" leftSection={<span style={{ width: 10, height: 10, background: k.color, borderRadius: 2, display: 'inline-block', border: '1px solid #868e96' }} />} onClick={() => addItem.mutate(kind)}>
                          {k.label.split(' (')[0]}
                        </Button>
                      ))}
                    </Group>
                    <Group gap="xs" align="end">
                      <TextInput size="xs" label="Name" defaultValue={m.name} key={`n${m.id}`} onBlur={(e) => e.target.value.trim() && e.target.value !== m.name && saveMap.mutate({ name: e.target.value.trim() })} />
                      <NumberInput size="xs" w={100} label="Width (m)" min={1} max={1000} defaultValue={m.width} key={`w${m.id}`} onBlur={(e) => Number(e.target.value) && saveMap.mutate({ width: Number(e.target.value) })} />
                      <NumberInput size="xs" w={100} label="Depth (m)" min={1} max={1000} defaultValue={m.height} key={`h${m.id}`} onBlur={(e) => Number(e.target.value) && saveMap.mutate({ height: Number(e.target.value) })} />
                      <Select size="xs" w={110} label="Kind" data={MAP_KINDS} value={m.kind} onChange={(v) => v && saveMap.mutate({ kind: v as LabMap['kind'] })} allowDeselect={false} />
                      <NumberInput size="xs" w={90} label="Floor no." description="" min={-10} max={200} defaultValue={m.level} key={`l${m.id}`} onBlur={(e) => e.target.value !== '' && Number(e.target.value) !== m.level && saveMap.mutate({ level: Number(e.target.value) })} />
                      <Select size="xs" w={180} label="Inside" clearable data={(maps.data ?? []).filter((x) => x.id !== m.id).map((x) => ({ value: x.id, label: x.name }))} value={m.parent} onChange={(v) => saveMap.mutate({ parent: v })} />
                      <LocationPicker size="xs" w={220} label="Inventory location" placeholder={m.location_path || 'None'} value={m.location} onChange={(v) => saveMap.mutate({ location: v })} />
                      <Select size="xs" w={180} label="Group" clearable data={(me?.memberships ?? []).map((g) => ({ value: g.group_id, label: g.group_name }))} value={m.group} onChange={(v) => saveMap.mutate({ group: v })} placeholder={m.group_name || 'Shared'} />
                      <Button size="xs" color="red" variant="subtle" onClick={() => { if (confirm(`Delete the map "${m.name}" and everything drawn on it?`)) deleteMap.mutate() }}>Delete map</Button>
                    </Group>
                    <Text size="xs" c="dimmed">Add things with the buttons above, then drag them; the blue corner resizes. Positions snap to 10 cm. Rooms on a building map open their own map (double-click). In 3D, floors stack by floor number; maps on the same number sit side by side.</Text>
                  </Stack>
                )}
                {shown === '3d' && sc
                  ? <>
                      <Scene3D scene={sc} mode={mode} turns={turns} selected={selected} trail={findLoc ? trail : undefined}
                        onSelect={setSelected} onOpen={(id, it) => open(id, it ?? null)} />
                      <Group justify="space-between" mt={6} gap="xs">
                        <Legend mode={mode} />
                        <Text size="xs" c="dimmed">{sc.floors.length ? 'Click a floor to go in.' : 'Click to see what is inside; double-click a room to go in.'}</Text>
                      </Group>
                    </>
                  : <MapCanvas map={m} editing={editing} selected={selected} onSelect={setSelected} onOpenMap={open}
                      placing={editing ? armed : null} onPlace={editing ? (loc, x, y) => placeLoc.mutate({ loc, x, y }) : undefined} />}
                {!!m.unplaced.length && <Text size="xs" c="dimmed" mt={4}>In this lab without a fixed place: {m.unplaced.map((p) => p.name).join(', ')}</Text>}
                {!!m.children.length && (
                  <Group gap={6} mt="xs">
                    <Text size="xs" c="dimmed">Inside:</Text>
                    {m.children.map((c) => <Button key={c.id} size="compact-xs" variant="light" onClick={() => open(c.id)}>{c.name}</Button>)}
                  </Group>
                )}
              </Card>
            )}
            {m && manager && m.kind === 'lab' && <div style={{ marginTop: 16 }}><People map={m} /></div>}
          </Grid.Col>
          {item && m && (
            <Grid.Col span={{ base: 12, md: 3 }}>
              <Card withBorder padding="sm"><ItemPanel map={m} item={item} manager={manager} maps={maps.data ?? []} onOpenMap={open} scene={sc} /></Card>
            </Grid.Col>
          )}
        </Grid>
      )}

      <Modal opened={!!newMap} onClose={() => setNewMap(null)} title="New map">
        {newMap && (
          <Stack gap="xs">
            <TextInput label="Name" placeholder="e.g. Chemistry building, Lab 2.14" value={newMap.name} onChange={(e) => setNewMap({ ...newMap, name: e.target.value })} data-autofocus />
            <Select label="Kind" data={MAP_KINDS} value={newMap.kind} onChange={(v) => v && setNewMap({ ...newMap, kind: v as LabMap['kind'] })} allowDeselect={false} />
            <Select label="Inside" clearable data={(maps.data ?? []).map((x) => ({ value: x.id, label: x.name }))} value={newMap.parent ?? null} onChange={(v) => setNewMap({ ...newMap, parent: v })} />
            {newMap.kind === 'floor' && <NumberInput label="Floor number" description="0 is the ground floor, -1 the basement; floors stack in this order in 3D" min={-10} max={200} value={newMap.level ?? 0} onChange={(v) => setNewMap({ ...newMap, level: Number(v) || 0 })} />}
            <Group grow>
              <NumberInput label="Width (m)" min={1} max={1000} value={newMap.width} onChange={(v) => setNewMap({ ...newMap, width: Number(v) || 1 })} />
              <NumberInput label="Depth (m)" min={1} max={1000} value={newMap.height} onChange={(v) => setNewMap({ ...newMap, height: Number(v) || 1 })} />
            </Group>
            <LocationPicker label="Matching inventory location (optional)" value={newMap.location ?? null} onChange={(v) => setNewMap({ ...newMap, location: v })} />
            <Button disabled={!newMap.name?.trim()} loading={createMap.isPending} onClick={() => createMap.mutate()}>Create</Button>
          </Stack>
        )}
      </Modal>
      <PlaceChooser opened={choosing} mine={mine.data} onClose={() => setChoosing(false)} />
    </Stack>
  )
}
