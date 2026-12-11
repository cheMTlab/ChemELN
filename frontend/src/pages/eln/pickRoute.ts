/** Pick-up round: the list from /api/experiments/<id>/pick-list/ and what was done with it. */

export type Step = { map: string; name: string; item: string | null }
export type MapItemLite = { id: string; kind: string; label: string; x: number; y: number; w: number; h: number }
export type PickMap = { name: string; width: number; height: number; items: MapItemLite[] }
export type Other = { id: string; place: string; amount: string; label_code: string }
export type Stop = {
  component: string
  name: string
  role: string
  mass_mg: number | null
  volume_ml: number | null
  mmol: number | null
  container: { id: string; compound: string | null; barcode: string; label_code: string; status: string; in_use_by: string; amount: string }
  place: string
  location: string | null
  trail: Step[]
  rest: string
  map: string | null
  item: string | null
  at: [number, number] | null
  map_name: string
  next: string
  others: Other[]
}
export type PickList = {
  routed: boolean
  all_mapped: boolean
  walk_m: number | null
  start: { map: string; item: string | null; label: string } | null
  stops: Stop[]
  maps: Record<string, PickMap>
  unlinked: string[]
  experiment: { id: string; code: string; title: string }
}

export type Mark = 'picked' | 'missing'
export type Marks = Record<string, Mark>

const sig = (x: number) => Number(x.toPrecision(3))

/** What to take: volume for liquids, else mass, else amount of substance. */
export function needed(s: Pick<Stop, 'mass_mg' | 'volume_ml' | 'mmol'>): string {
  if (s.volume_ml) return `${sig(s.volume_ml)} mL`
  if (s.mass_mg) return s.mass_mg >= 1000 ? `${sig(s.mass_mg / 1000)} g` : `${sig(s.mass_mg)} mg`
  if (s.mmol) return `${sig(s.mmol)} mmol`
  return ''
}

/** The stop to show now: the first one in the round not yet swiped. -1 when all are done. */
export const current = (stops: Stop[], marks: Marks) => stops.findIndex((s) => !marks[s.component])

/** Where you were before this stop on the same map (the previous stop there, else where you came
 * in: your place when the round starts on its map, else the door). */
export function cameFrom(list: PickList, i: number): [number, number] | null {
  const s = list.stops[i]
  if (!s?.map) return null
  const prev = list.stops[i - 1]
  if (prev && prev.map === s.map && prev.at) return prev.at
  const m = list.maps[s.map]
  if (!m) return null
  if (i === 0 && list.start && list.start.map === s.map && list.start.item) {
    const seat = m.items.find((it) => it.id === list.start!.item)
    if (seat) return [seat.x + seat.w / 2, seat.y + seat.h / 2]
  }
  const door = m.items.filter((it) => it.kind === 'door').sort((a, b) => a.y - b.y || a.x - b.x)[0]
  return door ? [door.x + door.w / 2, door.y + door.h / 2] : null
}

/** Does a scanned code belong to this bottle (barcode, or the short label code in any case)? */
export const isBottle = (s: Stop, code: string) => {
  const c = code.trim()
  return !!c && (s.container.barcode.toUpperCase() === c.toUpperCase() || (!!s.container.label_code && s.container.label_code.toUpperCase() === c.toUpperCase()))
}
