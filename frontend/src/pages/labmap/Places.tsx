/** Inventory places (rooms, cabinets, fridges…) not yet drawn on a lab map, ready to drag or click
 * onto the plan. Used by lab managers while editing a map. */
import { Badge, Group, Text, Tooltip } from '@mantine/core'
import { IconGripVertical } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'

import { api } from '../../api/client'
import type { Location, Page } from '../../api/types'
import { LocationPicker } from '../../components/pickers'

export const DRAG_TYPE = 'application/x-chemtlab-location'

/** The map item a location becomes: its kind and footprint (metres). */
export function itemForLocation(kind: string): { kind: string; w: number; h: number } {
  switch (kind) {
    case 'site': case 'building': case 'floor': return { kind: 'room', w: 8, h: 6 }
    case 'room': return { kind: 'room', w: 5, h: 4 }
    case 'fridge': case 'freezer': return { kind: 'storage', w: 0.8, h: 0.8 }
    case 'glovebox': return { kind: 'glovebox', w: 1.8, h: 0.9 }
    case 'shelf': return { kind: 'storage', w: 1.5, h: 0.4 }
    case 'box': return { kind: 'storage', w: 0.5, h: 0.4 }
    default: return { kind: 'storage', w: 1.2, h: 0.6 }
  }
}

/** Places inside `under` with nothing drawn for them, leaving out what sits in a drawn place
 * (a shelf inside a drawn cabinet needs no block of its own). */
export function unplaced(rows: Location[]): Location[] {
  const drawn = rows.filter((l) => l.placements?.length).map((l) => l.path)
  return rows.filter((l) => !l.placements?.length && !drawn.some((p) => l.path.startsWith(`${p} / `)))
}

export function PlacesPanel({ under, armed, onArm }: { under: string | null; armed: Location | null; onArm: (l: Location | null) => void }) {
  const res = useQuery({
    queryKey: ['locations', 'under', under],
    queryFn: () => api<Page<Location>>(`/api/locations/?under=${under}&page_size=500`),
    enabled: !!under,
  })
  const list = unplaced(res.data?.results ?? [])
  const pick = (id: string | null) => {
    if (!id) return onArm(null)
    api<Location>(`/api/locations/${id}/`).then(onArm, () => onArm(null))
  }
  return (
    <div className="ct-places">
      <Group gap={6} align="center" wrap="wrap">
        <Text size="xs" fw={600}>Inventory places</Text>
        {under
          ? list.length
            ? list.map((l) => (
                <Tooltip key={l.id} label={`${l.path}: drag onto the plan, or click then click the plan`}>
                  <Badge component="button" type="button" draggable variant={armed?.id === l.id ? 'filled' : 'light'} color="teal" size="md"
                    leftSection={<IconGripVertical size={12} />} style={{ cursor: 'grab', textTransform: 'none' }}
                    onDragStart={(e: React.DragEvent) => { e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(l)); e.dataTransfer.effectAllowed = 'copy' }}
                    onClick={() => onArm(armed?.id === l.id ? null : l)} aria-pressed={armed?.id === l.id}>
                    {l.name} <Text span size="xs" c={armed?.id === l.id ? 'white' : 'dimmed'}>· {l.kind}</Text>
                  </Badge>
                </Tooltip>
              ))
            : <Text size="xs" c="dimmed">{res.isLoading ? 'Loading…' : 'Everything inside this map’s inventory location is drawn.'}</Text>
          : <Text size="xs" c="dimmed">Link this map to an inventory location (New map / Inside) to see its places here.</Text>}
        <LocationPicker size="xs" w={240} placeholder="…or any place: search" value={null} onChange={pick} aria-label="Place any inventory location" />
      </Group>
    </div>
  )
}
