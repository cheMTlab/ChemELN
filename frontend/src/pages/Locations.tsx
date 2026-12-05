/** The location tree: site › building › room › cabinet › shelf. Administrators manage shared
 * places, group PIs manage their own and add places inside them. Each place can be drawn on a
 * lab map (lab managers place it there) and found from here. */
import { ActionIcon, Alert, Anchor, Badge, Button, Group, Menu, Modal, MultiSelect, NavLink, Select, Stack, Text, Textarea, TextInput, Title, Tooltip } from '@mantine/core'
import { useDebouncedValue } from '@mantine/hooks'
import { IconChevronRight, IconDots, IconEdit, IconMapPin, IconMapPinOff, IconMapPlus, IconPlus, IconSearch, IconTrash } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'

import { api, del, patch, post } from '../api/client'
import type { Location, Page } from '../api/types'
import { can, hasRole, isPiAnywhere, useApp } from '../components/context'
import { notifyError, notifyOk } from '../components/pickers'
import { CLASS_INFO } from './labmap/iso'

export const LOCATION_KINDS = [
  { value: 'site', label: 'Site' }, { value: 'building', label: 'Building' }, { value: 'floor', label: 'Floor' },
  { value: 'room', label: 'Room / lab' }, { value: 'cabinet', label: 'Cabinet' }, { value: 'shelf', label: 'Shelf' },
  { value: 'fridge', label: 'Fridge' }, { value: 'freezer', label: 'Freezer' }, { value: 'glovebox', label: 'Glovebox' },
  { value: 'box', label: 'Box' }, { value: 'other', label: 'Other' },
]
/** What usually goes inside a kind of place. */
const NEXT_KIND: Record<string, string> = {
  site: 'building', building: 'room', floor: 'room', room: 'cabinet', cabinet: 'shelf', fridge: 'shelf', freezer: 'shelf', glovebox: 'box', shelf: 'box',
}
const CLASS_OPTIONS = Object.entries(CLASS_INFO).map(([value, c]) => ({ value, label: c.label }))

type Draft = {
  id?: string; selfPath?: string; name: string; kind: string; parent: string | null; parentPath: string; group: string | null
  allowed_storage_classes: string[]; temperature: string; barcode: string; notes: string
}

const refreshAll = (qc: ReturnType<typeof useQueryClient>) => {
  qc.invalidateQueries({ queryKey: ['locations'] })
  qc.invalidateQueries({ queryKey: ['lab-scene'] })
  qc.invalidateQueries({ queryKey: ['lab-map'] })
}

/** Search any location; keeps showing the chosen one even when it is not in the results. */
function ParentSelect({ value, path, onChange, selfPath }: { value: string | null; path: string; onChange: (id: string | null, path: string) => void; selfPath?: string }) {
  const [search, setSearch] = useState('')
  const [q] = useDebouncedValue(search, 250)
  const res = useQuery({ queryKey: ['locations', 'search', q], queryFn: () => api<Page<Location>>(`/api/locations/?q=${encodeURIComponent(q)}&page_size=50`) })
  // a place cannot go inside itself or anything inside it
  const rows = (res.data?.results ?? []).filter((l) => !selfPath || (l.path !== selfPath && !l.path.startsWith(`${selfPath} / `)))
  const data = rows.map((l) => ({ value: l.id, label: l.path }))
  if (value && !data.some((d) => d.value === value)) data.unshift({ value, label: path })
  return (
    <Select label="Inside" placeholder="Top level (a site)" searchable clearable filter={({ options }) => options}
      data={data} value={value} searchValue={search} onSearchChange={setSearch} nothingFoundMessage="No place found"
      onChange={(id) => onChange(id, data.find((d) => d.value === id)?.label ?? '')} />
  )
}

function LocationForm({ draft, onClose }: { draft: Draft; onClose: () => void }) {
  const { me } = useApp()
  const qc = useQueryClient()
  const [f, setF] = useState(draft)
  const groups = (me?.memberships ?? []).filter((m) => hasRole(me, m.group_id, 'pi'))
  const admin = can(me, 'inventory_manager')
  const groupData = [...(admin ? [{ value: '', label: 'Shared (managed by administrators)' }] : []), ...groups.map((g) => ({ value: g.group_id, label: g.group_name }))]
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: f.name.trim(), kind: f.kind, parent: f.parent, group: f.group || null, allowed_storage_classes: f.allowed_storage_classes,
        temperature: f.temperature, barcode: f.barcode.trim() || null, notes: f.notes,
      }
      return f.id ? patch<Location>(`/api/locations/${f.id}/`, body) : post<Location>('/api/locations/', body)
    },
    onSuccess: (l) => { refreshAll(qc); notifyOk(f.id ? `Saved ${l.path}` : `Added ${l.path}`); onClose() },
    onError: notifyError,
  })
  return (
    <Stack gap="xs">
      <TextInput label="Name" required placeholder="e.g. Flammables cabinet 2" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} data-autofocus />
      <Group grow>
        <Select label="Kind" data={LOCATION_KINDS} value={f.kind} onChange={(v) => v && setF({ ...f, kind: v })} allowDeselect={false} />
        <Select label="Group" data={groupData} value={f.group ?? ''} onChange={(v) => setF({ ...f, group: v || null })} allowDeselect={false}
          description={groupData.length ? undefined : 'Only PIs and administrators manage places'} />
      </Group>
      <ParentSelect value={f.parent} path={f.parentPath} selfPath={f.selfPath} onChange={(parent, parentPath) => setF({ ...f, parent, parentPath })} />
      <MultiSelect label="Allowed storage classes" description="Leave empty to allow anything. Bottles of other classes stored here get a warning."
        data={CLASS_OPTIONS} value={f.allowed_storage_classes} onChange={(v) => setF({ ...f, allowed_storage_classes: v })} clearable searchable />
      <Group grow>
        <TextInput label="Temperature" placeholder="e.g. 4 °C, -20 °C" value={f.temperature} onChange={(e) => setF({ ...f, temperature: e.target.value })} />
        <TextInput label="Barcode" placeholder="Optional, for scanning" value={f.barcode} onChange={(e) => setF({ ...f, barcode: e.target.value })} />
      </Group>
      <Textarea label="Notes" autosize minRows={1} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>Cancel</Button>
        <Button disabled={!f.name.trim()} loading={save.isPending} onClick={() => save.mutate()}>{f.id ? 'Save' : 'Add'}</Button>
      </Group>
    </Stack>
  )
}

type Actions = { edit: (l: Location) => void; addInside: (l: Location) => void; remove: (l: Location) => void; unlink: (l: Location, item: string) => void }

function PlacementBadge({ loc }: { loc: Location }) {
  const p = loc.placements ?? []
  if (!p.length) return null
  return (
    <Tooltip label={`On the map: ${p.map((x) => x.map_name).join(', ')}`}>
      <Badge size="xs" variant="light" color="teal" leftSection={<IconMapPin size={10} />} component={Link} to={`/labs?find=${loc.id}`}
        onClick={(e: React.MouseEvent) => e.stopPropagation()} style={{ cursor: 'pointer' }}>
        on map
      </Badge>
    </Tooltip>
  )
}

function Row({ loc, actions, manager, children, opened, onToggle }: { loc: Location; actions: Actions; manager: boolean; children?: React.ReactNode; opened?: boolean; onToggle?: (o: boolean) => void }) {
  const navigate = useNavigate()
  const items = (loc.placements ?? []).filter((p) => p.item)
  const empty = !loc.child_count && !loc.container_count
  return (
    <NavLink opened={opened} onChange={onToggle} childrenOffset={20} disableRightSectionRotation
      leftSection={onToggle ? (loc.child_count
        ? <IconChevronRight size={14} style={{ transform: opened ? 'rotate(90deg)' : undefined, transition: 'transform 150ms' }} />
        : <span style={{ width: 14, display: 'inline-block' }} />) : undefined}
      label={
        <Group gap="xs" wrap="wrap">
          <Text size="sm" fw={500}>{loc.name}</Text>
          <Badge size="xs" variant="light" color="gray">{loc.kind}</Badge>
          {loc.allowed_storage_classes.map((c) => (
            <Badge key={c} size="xs" variant="outline" color="gray" leftSection={<span className="ct-dot" style={{ width: 8, height: 8, background: CLASS_INFO[c]?.color }} />}>{CLASS_INFO[c]?.label ?? c}</Badge>
          ))}
          {loc.temperature && <Badge size="xs" variant="light" color="blue">{loc.temperature}</Badge>}
          <PlacementBadge loc={loc} />
        </Group>
      }
      description={onToggle ? undefined : loc.path}
      rightSection={
        <Group gap={6} wrap="nowrap" onClick={(e) => e.stopPropagation()}>
          <Anchor component={Link} to={`/inventory?location=${loc.id}`} size="xs" style={{ whiteSpace: 'nowrap' }}>{loc.container_count} containers</Anchor>
          <Menu position="bottom-end" withinPortal>
            <Menu.Target><ActionIcon variant="subtle" color="gray" aria-label={`Actions for ${loc.name}`}><IconDots size={16} /></ActionIcon></Menu.Target>
            <Menu.Dropdown>
              {loc.can_edit && <Menu.Item leftSection={<IconPlus size={14} />} onClick={() => actions.addInside(loc)}>Add a place inside</Menu.Item>}
              {loc.can_edit && <Menu.Item leftSection={<IconEdit size={14} />} onClick={() => actions.edit(loc)}>Edit or move</Menu.Item>}
              {!!loc.placements?.length && <Menu.Item leftSection={<IconMapPin size={14} />} onClick={() => navigate(`/labs?find=${loc.id}`)}>Show on the map</Menu.Item>}
              {manager && !items.length && <Menu.Item leftSection={<IconMapPlus size={14} />} onClick={() => navigate(`/labs?place=${loc.id}`)}>Place on a map</Menu.Item>}
              {manager && items.map((p) => (
                <Menu.Item key={p.item} leftSection={<IconMapPinOff size={14} />} onClick={() => actions.unlink(loc, p.item!)}>Unlink from {p.map_name}</Menu.Item>
              ))}
              {loc.can_edit && (
                <Tooltip label={loc.child_count ? 'Move or delete the places inside it first' : 'Move its containers first'} disabled={empty} position="left">
                  <div><Menu.Item color="red" leftSection={<IconTrash size={14} />} disabled={!empty} onClick={() => actions.remove(loc)}>Delete</Menu.Item></div>
                </Tooltip>
              )}
            </Menu.Dropdown>
          </Menu>
        </Group>
      }>
      {children}
    </NavLink>
  )
}

/** One level of the tree; children load when expanded. */
function Level({ parent, actions, manager }: { parent: string; actions: Actions; manager: boolean }) {
  const { data } = useQuery({ queryKey: ['locations', 'children', parent], queryFn: () => api<Page<Location>>(`/api/locations/?parent=${parent}&page_size=500`) })
  return (
    <>
      {data?.results.map((loc) => <Node key={loc.id} loc={loc} actions={actions} manager={manager} />)}
      {data?.count === 0 && parent === 'root' && (
        <Text c="dimmed" size="sm">No locations yet. Administrators add the site and buildings; group PIs add rooms, cabinets and shelves inside them.</Text>
      )}
    </>
  )
}

function Node({ loc, actions, manager }: { loc: Location; actions: Actions; manager: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <Row loc={loc} actions={actions} manager={manager} opened={open} onToggle={setOpen}>
      {/* NavLink only folds when it has children: a placeholder until opened, none for leaves */}
      {loc.child_count ? (open ? <Level parent={loc.id} actions={actions} manager={manager} /> : <span />) : null}
    </Row>
  )
}

export default function Locations() {
  const { me } = useApp()
  const qc = useQueryClient()
  const manager = can(me, 'lab_manager')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [deleting, setDeleting] = useState<Location | null>(null)
  const [search, setSearch] = useState('')
  const [q] = useDebouncedValue(search.trim(), 300)
  const found = useQuery({ queryKey: ['locations', 'find', q], queryFn: () => api<Page<Location>>(`/api/locations/?q=${encodeURIComponent(q)}&page_size=100`), enabled: !!q })
  const remove = useMutation({
    mutationFn: (l: Location) => del(`/api/locations/${l.id}/`),
    onSuccess: () => { refreshAll(qc); setDeleting(null); notifyOk('Deleted') },
    onError: notifyError,
  })
  const unlink = useMutation({
    mutationFn: (item: string) => patch(`/api/lab-map-items/${item}/`, { storage: null }),
    onSuccess: () => { refreshAll(qc); notifyOk('Unlinked from the map') },
    onError: notifyError,
  })
  const blank = (over: Partial<Draft>): Draft => ({ name: '', kind: 'room', parent: null, parentPath: '', group: null, allowed_storage_classes: [], temperature: '', barcode: '', notes: '', ...over })
  const actions: Actions = {
    edit: (l) => setDraft(blank({
      id: l.id, selfPath: l.path, name: l.name, kind: l.kind, parent: l.parent, parentPath: l.path.split(' / ').slice(0, -1).join(' / '), group: l.group,
      allowed_storage_classes: l.allowed_storage_classes, temperature: l.temperature ?? '', barcode: l.barcode ?? '', notes: l.notes ?? '',
    })),
    addInside: (l) => setDraft(blank({ kind: NEXT_KIND[l.kind] ?? 'other', parent: l.id, parentPath: l.path, group: l.group, temperature: l.temperature ?? '' })),
    remove: setDeleting,
    unlink: (_l, item) => unlink.mutate(item),
  }
  const locAdmin = can(me, 'inventory_manager')
  const canAdd = isPiAnywhere(me) || locAdmin
  return (
    <Stack maw={900}>
      <Group justify="space-between" align="flex-end">
        <div>
          <Title order={3}>Locations</Title>
          <Text size="sm" c="dimmed">Where bottles live: site › building › room › cabinet › shelf. {manager ? 'Use “Place on a map” to draw a place on its lab map.' : ''}</Text>
        </div>
        {canAdd && (
          <Button leftSection={<IconPlus size={16} />} onClick={() => setDraft(blank({ kind: locAdmin ? 'site' : 'room', group: locAdmin ? null : (me?.memberships.find((m) => hasRole(me, m.group_id, 'pi'))?.group_id ?? null) }))}>
            Add a place
          </Button>
        )}
      </Group>
      <TextInput leftSection={<IconSearch size={16} />} placeholder="Find a place by name, path or barcode" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Find a place" />
      {q
        ? (found.data?.results.length
            ? found.data.results.map((l) => <Row key={l.id} loc={l} actions={actions} manager={manager} />)
            : !found.isLoading && <Text size="sm" c="dimmed">No place matching “{q}”.</Text>)
        : <Level parent="root" actions={actions} manager={manager} />}

      <Modal opened={!!draft} onClose={() => setDraft(null)} title={draft?.id ? `Edit ${draft.name}` : 'Add a place'} size="lg">
        {draft && <LocationForm key={draft.id ?? draft.parent ?? 'new'} draft={draft} onClose={() => setDraft(null)} />}
      </Modal>
      <Modal opened={!!deleting} onClose={() => setDeleting(null)} title="Delete this place?">
        {deleting && (
          <Stack gap="sm">
            <Text size="sm">{deleting.path} is empty and will be deleted. Bottles already binned or disposed keep their history but lose this location.</Text>
            {!!deleting.placements?.length && <Alert color="yellow" p="xs"><Text size="xs">It is drawn on {deleting.placements.map((p) => p.map_name).join(', ')}; the drawing stays, without the link.</Text></Alert>}
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setDeleting(null)}>Cancel</Button>
              <Button color="red" loading={remove.isPending} onClick={() => remove.mutate(deleting)}>Delete</Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </Stack>
  )
}
