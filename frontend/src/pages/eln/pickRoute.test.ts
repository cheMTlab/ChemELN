import { describe, expect, it } from 'vitest'

import { cameFrom, current, isBottle, needed, type PickList, type Stop } from './pickRoute'

const stop = (component: string, extra: Partial<Stop> = {}): Stop => ({
  component, name: component, role: 'reactant', mass_mg: null, volume_ml: null, mmol: null,
  container: { id: `b${component}`, compound: null, barcode: `CT${component}`, label_code: `C0-${component}`, status: 'available', in_use_by: '', amount: '5 g' },
  place: '', location: null, trail: [], rest: '', map: null, item: null, at: null, map_name: '', next: '', others: [], ...extra,
})

describe('pick-up round', () => {
  it('says what to take', () => {
    expect(needed({ mass_mg: 1520, volume_ml: null, mmol: 3 })).toBe('1.52 g')
    expect(needed({ mass_mg: 12.345, volume_ml: null, mmol: null })).toBe('12.3 mg')
    expect(needed({ mass_mg: 500, volume_ml: 0.25, mmol: null })).toBe('0.25 mL')
    expect(needed({ mass_mg: null, volume_ml: null, mmol: 2 })).toBe('2 mmol')
    expect(needed({ mass_mg: null, volume_ml: null, mmol: null })).toBe('')
  })

  it('moves on to the first stop not swiped', () => {
    const stops = [stop('1'), stop('2'), stop('3')]
    expect(current(stops, {})).toBe(0)
    expect(current(stops, { 1: 'picked', 3: 'missing' })).toBe(1)
    expect(current(stops, { 1: 'picked', 2: 'missing', 3: 'picked' })).toBe(-1)
  })

  it('draws the way from the previous stop, your place or the door', () => {
    const list: PickList = {
      routed: true, all_mapped: true, walk_m: 10, start: { map: 'L', item: 'seat', label: 'your place' },
      stops: [stop('1', { map: 'L', at: [2, 1] }), stop('2', { map: 'L', at: [6, 1] }), stop('3', { map: 'M', at: [1, 1] })],
      maps: {
        L: { name: 'Lab', width: 10, height: 6, items: [{ id: 'seat', kind: 'bench', label: '', x: 8, y: 4, w: 2, h: 1 }] },
        M: { name: 'Other', width: 10, height: 6, items: [{ id: 'd', kind: 'door', label: '', x: 0, y: 2, w: 0.2, h: 1 }] },
      },
      unlinked: [], experiment: { id: 'e', code: 'AB-1', title: '' },
    }
    expect(cameFrom(list, 0)).toEqual([9, 4.5])
    expect(cameFrom(list, 1)).toEqual([2, 1])
    expect(cameFrom(list, 2)).toEqual([0.1, 2.5])
  })

  it('recognises the bottle from its barcode or label code', () => {
    expect(isBottle(stop('7'), 'CT7')).toBe(true)
    expect(isBottle(stop('7'), ' c0-7 ')).toBe(true)
    expect(isBottle(stop('7'), 'CT8')).toBe(false)
    expect(isBottle(stop('7'), '')).toBe(false)
  })
})
