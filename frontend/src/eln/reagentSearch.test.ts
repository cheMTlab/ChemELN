import { describe, expect, test, vi } from 'vitest'
import {
  addReagentRow, bottleLabel, compoundBase, locationsOf, productBase, reagentRowPayload, searchFor, searchProductCompounds,
  searchReagents, suggestionsPlace, type ReagentSearchApi,
} from './reagentSearch'

test('the suggestions open above the field, at least 460 px wide, inside the window', () => {
  const box = { left: 100, top: 600, bottom: 630, width: 300 }
  expect(suggestionsPlace(box, 1200, 800)).toEqual({ left: 100, width: 460, bottom: 202, maxHeight: 320 })
  // less room above than 320 px: shorter, still above
  expect(suggestionsPlace({ ...box, top: 250, bottom: 280 }, 1200, 800)!.maxHeight).toBe(240)
  // near the right edge: moved left to stay in the window
  expect(suggestionsPlace({ ...box, left: 900 }, 1200, 800)!.left).toBe(732)
})

test('below the field only when above there is less room; nothing when the field is out of view', () => {
  expect(suggestionsPlace({ left: 10, top: 40, bottom: 70, width: 300 }, 1200, 800))
    .toEqual({ left: 10, width: 460, top: 72, maxHeight: 320 })
  expect(suggestionsPlace({ left: 10, top: -80, bottom: -50, width: 300 }, 1200, 800)).toBeNull()
  expect(suggestionsPlace(null, 1200, 800)).toBeNull()
})

describe('search and new rows through an injected API', () => {
  const compounds = [{ id: 1, name: 'Phenol', smiles: 'Oc1ccccc1', molecular_weight: 94.11, internal_code: 'C01-1' },
    { id: 2, name: 'Empty', smiles: 'C', molecular_weight: 16 }]
  const api = (overrides: Partial<ReagentSearchApi> = {}): ReagentSearchApi => ({
    getCompound: vi.fn(async (id: number) => (id === 1
      ? { id, density: 1.07, containers: [{ id: 10, status: 'available', location_code: '9-R01' }, { id: 11, status: 'empty' }] }
      : { id, containers: [{ id: 12, status: 'in_use', location_code: '3-F02' }] })),
    searchCompounds: vi.fn(async ({ pageSize }: { pageSize: number }) => ({ items: compounds.slice(0, pageSize), total: 2 })),
    searchProducts: vi.fn(async () => [{ name: 'P', experiment_code: 'ABC-001', component_id: 5 }]),
    addComponent: vi.fn(async (_id: number | string, payload: Record<string, unknown>) => ({ id: 99, ...payload })),
    takeContainer: vi.fn(async () => ({})),
    ...overrides,
  })

  test('reagents: only compounds with an available bottle, and the products of other experiments', async () => {
    const result = await searchReagents(api(), 'phe', 7)
    expect(result.compounds.map((c) => [c.compound.id, c.density, c.bottles.map((b) => b.id)])).toEqual([[1, 1.07, [10]]])
    expect(result.products).toHaveLength(1)
    expect(result.found).toBe(2)
    expect(result.error).toBeNull()
  })

  test('products: every compound with the places of its bottles; a failing search says so', async () => {
    const result = await searchFor('product')(api(), 'x', 7)
    expect(result.compounds.map((c) => c.locations)).toEqual([['9-R01'], ['3-F02']])
    const failing = await searchProductCompounds(api({ searchCompounds: async () => { throw new Error('down') } }), 'x', 7)
    expect(failing.error).toBe('Search failed: down')
    expect(locationsOf([{ id: 1, location_code: 'A' }, { id: 2, location_code: 'A' }, { id: 3 }])).toEqual(['A'])
  })

  test('a new reactant row gets 1 equivalent of the limiting reactant; a failed "Assign to me" keeps the row', async () => {
    const base = compoundBase({ compound: compounds[0], density: 1.07 })
    const limiting = { mmol_value: 2, equivalents: 1 }
    expect(reagentRowPayload({ base, limiting, container: { id: 10 } })).toEqual({
      role: 'reactant', step: 1, is_substrate: false, equivalents: 1, mmol_value: 2, mass_value: 188.22, volume_value: 0.1759,
      name: 'Phenol', smiles: 'Oc1ccccc1', molecular_weight: 94.11, density: 1.07, source_lot_number: 'C01-1', compound_id: 1,
      container_id: 10,
    })
    const failing = api({ takeContainer: async () => { throw new Error('taken') } })
    const out = await addReagentRow(failing, 7, { base, container: { id: 10, assign: true } })
    expect(out.assignError).toBe('taken')
    expect(failing.addComponent).toHaveBeenCalledWith(7, expect.objectContaining({ is_substrate: true, container_id: 10 }))
    expect(productBase({ name: 'P', experiment_code: 'ABC-001', component_id: 5 }))
      .toEqual({ name: 'P', smiles: undefined, molecular_weight: undefined, source_lot_number: 'ABC-001', source_component_id: 5 })
    expect(bottleLabel({ id: 4, barcode: null })).toBe('#4')
  })
})
