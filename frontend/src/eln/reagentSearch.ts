// The search of a reagent in the inventory (ported from abspace reagentSearch.js, logic only), shared by the
// "+ Add Reactant" window and the row ready to type at the bottom of the tables: as you type, the compounds with a
// bottle that can be used and the products of other experiments. The API calls are injected (ReagentSearchApi) so
// that this module does not depend on an HTTP client; the debounced React hook of abspace (useReagentSearch) is left
// to the UI (SEARCH_DELAY and MAX_HITS are its parameters).
import { newReactantAmounts } from './stoichiometry'
import type { ComponentRow, Id, CompoundRef, Numeric } from './types'

export const SEARCH_DELAY = 200
export const MAX_HITS = 8

export interface RequestOptions {
  signal?: AbortSignal
}

export interface Bottle {
  id: Id
  status?: string | null
  barcode?: string | null
  location_code?: string | null
  [key: string]: unknown
}

export interface CompoundDetail extends CompoundRef {
  density?: Numeric
  containers?: Bottle[] | null
}

/** A product of another experiment, as the product search returns it */
export interface ProductHit {
  name?: string | null
  smiles?: string | null
  molecular_weight?: Numeric
  experiment_code?: string | null
  component_id?: Id | null
  [key: string]: unknown
}

/** The calls this module needs (abspace: inventory/api.js and eln/api.js). */
export interface ReagentSearchApi {
  getCompound(id: Id, options?: RequestOptions): Promise<CompoundDetail>
  searchCompounds(params: { q: string; available?: boolean; pageSize: number }, options?: RequestOptions):
    Promise<{ items: CompoundRef[]; total: number }>
  searchProducts(q: string, experimentId: number | string, options?: RequestOptions): Promise<ProductHit[]>
  addComponent(experimentId: number | string, payload: Record<string, unknown>): Promise<unknown>
  /** "Assign to me": the bottle is taken by the current user */
  takeContainer(containerId: Id): Promise<unknown>
}

export interface CompoundHit {
  compound: CompoundRef
  density: Numeric
  bottles: Bottle[]
  locations?: string[]
}

export interface SearchResult {
  compounds: CompoundHit[]
  products: ProductHit[]
  found: number
  error: string | null
}

const message = (err: unknown) => (err instanceof Error ? err.message : String((err as { message?: unknown })?.message ?? ''))

/**
 * Compounds with the bottles that can be used (status available), looked up in the compound's detail;
 * compounds without one are left out
 */
export async function withBottles(api: ReagentSearchApi, items: CompoundRef[], options?: RequestOptions): Promise<CompoundHit[]> {
  const settled = await Promise.allSettled(items.map((c) => api.getCompound(c.id as Id, options)))
  return items.map((compound, i) => {
    const result = settled[i]
    const detail = result.status === 'fulfilled' ? result.value : null
    return {
      compound,
      density: detail?.density ?? null,
      bottles: (detail?.containers ?? []).filter((ct) => ct.status === 'available'),
    }
  }).filter((hit) => hit.bottles.length > 0)
}

/** A product (29/11): any compound of the inventory, with every bottle it has (to say where it is), none left out */
export async function withLocations(api: ReagentSearchApi, items: CompoundRef[], options?: RequestOptions): Promise<CompoundHit[]> {
  const settled = await Promise.allSettled(items.map((c) => api.getCompound(c.id as Id, options)))
  return items.map((compound, i) => {
    const result = settled[i]
    const detail = result.status === 'fulfilled' ? result.value : null
    const bottles = (detail?.containers ?? []).filter((ct) => ct.status !== 'empty')
    return { compound, density: detail?.density ?? null, bottles, locations: locationsOf(bottles) }
  })
}

/** The places of some bottles, each once ("9-R01, 3-F02") */
export function locationsOf(bottles: Bottle[]): string[] {
  return [...new Set(bottles.map((b) => b.location_code).filter((code): code is string => Boolean(code)))]
}

/** Text search of a product: { compounds: [{ compound, density, bottles, locations }], products: [], found, error } */
export async function searchProductCompounds(api: ReagentSearchApi, q: string, _experimentId: number | string,
  options?: RequestOptions): Promise<SearchResult> {
  try {
    const page = await api.searchCompounds({ q, pageSize: MAX_HITS }, options)
    return { compounds: await withLocations(api, page.items, options), products: [], found: page.items.length, error: null }
  } catch (err) {
    return { compounds: [], products: [], found: 0, error: `Search failed: ${message(err)}` }
  }
}

/** Text search of a reagent: { compounds: [{ compound, density, bottles }], products, found, error } */
export async function searchReagents(api: ReagentSearchApi, q: string, experimentId: number | string,
  options?: RequestOptions): Promise<SearchResult> {
  const [compounds, products] = await Promise.allSettled([
    api.searchCompounds({ q, available: true, pageSize: MAX_HITS }, options),
    api.searchProducts(q, experimentId, options),
  ])
  const items = compounds.status === 'fulfilled' ? compounds.value.items : []
  const usable = await withBottles(api, items, options)
  let found = items.length
  if (!usable.length && compounds.status === 'fulfilled') {
    // nothing usable: is the compound in the inventory, with no bottle to use? ("Order…" then)
    found = await api.searchCompounds({ q, pageSize: 1 }, options).then((page) => page.total, () => 0)
  }
  return {
    compounds: usable,
    products: products.status === 'fulfilled' ? products.value.slice(0, MAX_HITS) : [],
    found,
    error: compounds.status === 'rejected' && products.status === 'rejected'
      ? `Search failed: ${compounds.reason?.message ?? ''}` : null,
  }
}

/** The search to run for a role (29/11): a product searches the whole inventory, a reagent the usable bottles */
export function searchFor(role: string): typeof searchReagents {
  return role === 'product' ? searchProductCompounds : searchReagents
}

// Row payload without the empty fields
function clean(payload: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== null && v !== undefined && v !== ''))
}

/** What a row says about a reagent */
export interface ReagentBase {
  name?: string | null
  smiles?: string | null
  molecular_weight?: Numeric
  density?: Numeric
  source_lot_number?: string | null
  compound_id?: Id | null
  source_component_id?: Id | null
}

/** A reagent from a compound of the inventory (with its density) */
export const compoundBase = ({ compound, density }: { compound: CompoundRef; density?: Numeric }): ReagentBase => ({
  name: compound.name,
  smiles: compound.smiles,
  molecular_weight: compound.molecular_weight,
  density,
  source_lot_number: compound.internal_code,
  compound_id: compound.id,
})

/** A reagent from a product of another experiment */
export const productBase = (product: ProductHit): ReagentBase => ({
  name: product.name,
  smiles: product.smiles,
  molecular_weight: product.molecular_weight,
  source_lot_number: product.experiment_code,
  source_component_id: product.component_id,
})

/** The payload of a new reagent row (what addReagentRow sends), without the empty fields */
export function reagentRowPayload({ base, container = null, role = 'reactant', step = 1, limiting = null }: {
  base: ReagentBase
  container?: { id: Id; assign?: boolean } | null
  role?: string
  step?: number
  limiting?: ComponentRow | null
}): Record<string, unknown> {
  return clean({
    role,
    step,
    ...(role === 'reactant'
      ? newReactantAmounts(limiting, { molecular_weight: base.molecular_weight, density: base.density }) : {}),
    name: base.name,
    smiles: base.smiles,
    molecular_weight: base.molecular_weight,
    density: base.density,
    source_lot_number: base.source_lot_number,
    compound_id: base.compound_id,
    container_id: container?.id,
    source_component_id: base.source_component_id,
  })
}

/**
 * The row of a reagent. A reactant gets the amounts of 1 equivalent of the limiting reactant of its step (or
 * becomes the limiting one); container: { id, assign } for a bottle. Returns { created, assignError }: the row
 * stays when "Assign to me" fails.
 */
export async function addReagentRow(api: ReagentSearchApi, experimentId: number | string, args: {
  base: ReagentBase
  container?: { id: Id; assign?: boolean } | null
  role?: string
  step?: number
  limiting?: ComponentRow | null
}): Promise<{ created: unknown; assignError: string | null }> {
  const container = args.container ?? null
  const created = await api.addComponent(experimentId, reagentRowPayload(args))
  if (container?.assign) {
    try {
      await api.takeContainer(container.id)
    } catch (err) {
      return { created, assignError: message(err) }
    }
  }
  return { created, assignError: null }
}

export const bottleLabel = (bottle: Bottle): string => bottle.barcode || `#${bottle.id}`

export interface FieldBox {
  left: number
  top: number
  bottom: number
  width: number
}

export interface SuggestionsPlace {
  left: number
  width: number
  maxHeight: number
  top?: number
  bottom?: number
}

/**
 * Where the list of suggestions of the row ready to type goes (since 27/11): fixed on the page, above the field
 * (the row is the last one of its table, the list would end up under the next section or out of the window), as
 * wide as the field and at least 460 px, inside the window. Below the field only when above there is less room
 * (the field at the top of the window). box: the field's getBoundingClientRect(); null when the field is not in view.
 */
export const SUGGESTIONS_WIDTH = 460
export const SUGGESTIONS_HEIGHT = 320
export function suggestionsPlace(box: FieldBox | null | undefined, viewWidth: number, viewHeight: number,
  { gap = 2, margin = 8 }: { gap?: number; margin?: number } = {}): SuggestionsPlace | null {
  if (!box || box.bottom < 0 || box.top > viewHeight) return null
  const width = Math.min(Math.max(box.width, SUGGESTIONS_WIDTH), viewWidth - 2 * margin)
  const left = Math.max(margin, Math.min(box.left, viewWidth - width - margin))
  const above = box.top - gap - margin
  const below = viewHeight - box.bottom - gap - margin
  if (above >= Math.min(SUGGESTIONS_HEIGHT, 160) || above >= below) {
    return { left, width, bottom: viewHeight - box.top + gap, maxHeight: Math.max(0, Math.min(SUGGESTIONS_HEIGHT, above)) }
  }
  return { left, width, top: box.bottom + gap, maxHeight: Math.max(0, Math.min(SUGGESTIONS_HEIGHT, below)) }
}
