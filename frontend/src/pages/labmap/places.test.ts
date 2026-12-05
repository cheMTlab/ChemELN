import { describe, expect, it } from 'vitest'

import type { Location } from '../../api/types'
import { itemForLocation, unplaced } from './Places'

const loc = (path: string, placed = false): Location => ({
  id: path, parent: null, name: path.split(' / ').at(-1)!, kind: 'cabinet', barcode: null, group: null, path, depth: 0,
  container_count: 0, allowed_storage_classes: [], placements: placed ? [{ item: 'i', map: 'm', map_name: 'Lab' }] : [],
})

describe('placing inventory places on a map', () => {
  it('draws rooms as rooms and cold storage as small boxes', () => {
    expect(itemForLocation('room').kind).toBe('room')
    expect(itemForLocation('freezer')).toEqual({ kind: 'storage', w: 0.8, h: 0.8 })
    expect(itemForLocation('cabinet').kind).toBe('storage')
  })

  it('offers only places not drawn and not inside a drawn place', () => {
    const rows = [loc('Lab / Flam', true), loc('Lab / Flam / Shelf 1'), loc('Lab / Acids'), loc('Lab / Acids / Shelf 1')]
    expect(unplaced(rows).map((l) => l.path)).toEqual(['Lab / Acids', 'Lab / Acids / Shelf 1'])
  })
})
