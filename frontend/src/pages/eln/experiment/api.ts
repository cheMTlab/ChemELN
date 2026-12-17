// Calls of the experiment page (port of abspace modules/eln/api.js + inventory/api.js, the parts the page uses) on
// ChemELN's API (API_A, API_B). Paths end with "/", ids are UUIDs.
import { api, del, patch, post } from '../../../api/client'
import type { Attachment } from '../../../api/modules'
import type { Page } from '../../../api/types'
import type { Bottle, CompoundDetail, ProductHit, ReagentSearchApi } from '../../../eln/reagentSearch'
import type { BatchItem, CompoundRef } from '../../../eln/types'
import type { Analysis, Condition, ElnExperiment, ExperimentScheme, Row, Solvent } from './types'

type Options = { signal?: AbortSignal }
type Body = Record<string, unknown>

const E = (id: string) => `/api/experiments/${id}`

// --- experiment -------------------------------------------------------------------------------------------------
export const getExperiment = (id: string, options: Options = {}) => api<ElnExperiment>(`${E(id)}/`, options)

/** PATCH of the experiment; headers: e.g. X-Text-Base of a rich text */
export const updateExperiment = (id: string, changes: Body, headers?: Record<string, string>) =>
  api<ElnExperiment>(`${E(id)}/`, { method: 'PATCH', body: JSON.stringify(changes), headers })

export const getExperimentScheme = (id: string, options: Options = {}) => api<ExperimentScheme>(`${E(id)}/scheme/`, options)
export const duplicateExperiment = (id: string) => post<ElnExperiment>(`${E(id)}/duplicate/`, {})
export const duplicateAsScreening = (id: string) => post<ElnExperiment>(`${E(id)}/duplicate-as-screening/`, {})
export const deleteDraft = (id: string) => del(`${E(id)}/draft/`)
export const restoreExperiment = (id: string) => post<ElnExperiment>(`${E(id)}/restore/`, {})
export const createNextStep = (id: string) => post<ElnExperiment>(`${E(id)}/next-step/`, {})
export const setPreviousStep = (id: string, code: string | null) =>
  api<ElnExperiment>(`${E(id)}/previous/`, { method: 'PUT', body: JSON.stringify({ code }) })
export const getPathway = (id: string, options: Options = {}) =>
  api<{ steps: (ElnExperiment & { depth: number })[] }>(`${E(id)}/pathway/`, options)
export const appendQuickNote = (id: string, text: string, field: 'notes' | 'procedure') =>
  post<ElnExperiment>(`${E(id)}/quick-note/`, { text, field })
export const experimentFieldValues = (options: Options = {}) =>
  api<{ projects: string[]; types: string[] }>('/api/eln/experiment-values/', options)

/** The image of the saved scheme (RDKit drawing of the reaction SMILES); null without a scheme */
export function experimentSchemeUrl(exp: Pick<ElnExperiment, 'id' | 'reaction_smiles' | 'scheme_drawing_version' | 'updated_at'>,
  { width, height, format }: { width?: number; height?: number; format?: 'svg' | 'png' | 'pdf' | 'rxn' } = {}): string | null {
  if (!exp.reaction_smiles) return null
  const params = new URLSearchParams()
  if (width && height) {
    params.set('width', String(width))
    params.set('height', String(height))
  }
  if (format) params.set('format', format)
  params.set('t', exp.scheme_drawing_version || exp.updated_at || '')
  return `${E(exp.id)}/scheme.svg/?${params}`
}

// --- stoichiometry rows -----------------------------------------------------------------------------------------
export const addComponent = (id: string, payload: Body) => post<Row>(`${E(id)}/components/`, payload)
export const updateComponent = (id: string, cid: string, payload: Body) => patch<Row>(`${E(id)}/components/${cid}/`, payload)
export const deleteComponent = (id: string, cid: string) => del(`${E(id)}/components/${cid}/`)
export const updateComponentsBatch = (id: string, items: BatchItem[]) => patch<Row[]>(`${E(id)}/components/batch/`, items)
export const reorderComponents = (id: string, ids: string[]) =>
  api<ElnExperiment>(`${E(id)}/components/order/`, { method: 'PUT', body: JSON.stringify({ ids }) })
export const setComponentLink = (id: string, cid: string, link: { compound_id?: string | null; container_id?: string | null }) =>
  api<Row>(`${E(id)}/components/${cid}/inventory-link/`, { method: 'PUT', body: JSON.stringify(link) })

export const addSolvent = (id: string, payload: Body) => post<Solvent>(`${E(id)}/solvents/`, payload)
export const updateSolvent = (id: string, sid: string, payload: Body) => patch<Solvent>(`${E(id)}/solvents/${sid}/`, payload)
export const deleteSolvent = (id: string, sid: string) => del(`${E(id)}/solvents/${sid}/`)
export const setSolventLink = (id: string, sid: string, link: { compound_id?: string | null; container_id?: string | null }) =>
  api<Solvent>(`${E(id)}/solvents/${sid}/inventory-link/`, { method: 'PUT', body: JSON.stringify(link) })

export const addCondition = (id: string, payload: Body) => post<Condition>(`${E(id)}/conditions/`, payload)
export const updateCondition = (id: string, cid: string, payload: Body) => patch<Condition>(`${E(id)}/conditions/${cid}/`, payload)
export const deleteCondition = (id: string, cid: string) => del(`${E(id)}/conditions/${cid}/`)

export const addAnalysis = (id: string, payload: Body) => post<Analysis>(`${E(id)}/analyses/`, payload)
export const updateAnalysis = (id: string, aid: string, payload: Body) => patch<Analysis>(`${E(id)}/analyses/${aid}/`, payload)
export const deleteAnalysis = (id: string, aid: string) => del(`${E(id)}/analyses/${aid}/`)

export const calculateStoichiometry = (payload: Body) =>
  post<{ mmol: number; mass_mg: number | null; volume_uL: number | null; volume_mL: number | null }>('/api/eln/stoichiometry/calculate/', payload)

// --- product codes ----------------------------------------------------------------------------------------------
export interface SynthesisCode { id: string; code: string; compound: string | null; compound_id?: string | null }
export const assignSynthesisCode = (componentId: string) => post<SynthesisCode>('/api/synthesis-codes/', { component: componentId })
export const updateSynthesisCode = (codeId: string, changes: { code?: string; compound?: string | null }) =>
  patch<SynthesisCode>(`/api/synthesis-codes/${codeId}/`, changes)

// --- attachments ------------------------------------------------------------------------------------------------
const IMAGE_NAME = /\.(png|jpe?g|gif|webp)$/i
export const isImage = (a: Pick<Attachment, 'name'>) => IMAGE_NAME.test(a.name ?? '')
/** A file uploaded here (not a link to a file kept elsewhere, as the instrument imports): it can be removed */
export const isUploaded = (a: Pick<Attachment, 'file' | 'link'>) => Boolean(a.file) && !a.link
export const attachmentImageUrl = (id: string, size: 'full' | 'thumb' = 'full') =>
  `/api/attachments/${id}/image/${size === 'thumb' ? '?size=thumb' : ''}`
export function uploadAttachment(experimentId: string, file: File | Blob, name: string, kind: string) {
  const form = new FormData()
  form.append('experiment', experimentId)
  form.append('file', file, name)
  form.append('kind', kind)
  return post<Attachment>('/api/attachments/', form)
}
export const deleteAttachment = (id: string) => del(`/api/attachments/${id}/`)

// --- inventory --------------------------------------------------------------------------------------------------
interface ApiCompound {
  id: string
  name: string
  cas?: string
  smiles?: string
  mw?: number | null
  density?: number | null
}
interface ApiContainer {
  id: string
  barcode?: string
  label_code?: string
  status: string
  location_path?: string
  amount?: number | string | null
  unit?: string
  in_use_by_name?: string
}

/** A compound of the inventory as the page reads it (abspace names) */
export interface InventoryCompound extends CompoundRef {
  id: string
  name: string
  cas?: string | null
  smiles?: string | null
  molecular_weight?: number | null
  density?: number | null
  internal_code?: string | null
}

const compoundOf = (c: ApiCompound): InventoryCompound => ({
  id: c.id, name: c.name, cas: c.cas || null, smiles: c.smiles || null, molecular_weight: c.mw ?? null, density: c.density ?? null,
  internal_code: null,
})

/** ChemELN statuses → abspace's: available (on the shelf, almost finished too; also in use, with who holds it), empty,
 * or as it is (the server's available=true filter counts the same statuses) */
const USABLE = new Set(['available', 'almost_finished', 'almost_finished_auto', 'in_use'])
function bottleStatus(status: string) {
  if (USABLE.has(status)) return 'available'
  if (status === 'finished' || status === 'empty' || status === 'disposed') return 'empty'
  return status
}

export const bottleOf = (ct: ApiContainer): Bottle => ({
  id: ct.id,
  barcode: ct.barcode || ct.label_code || null,
  label_code: ct.label_code || null,
  status: bottleStatus(ct.status),
  location_code: ct.location_path ? ct.location_path.split(' / ').pop() ?? ct.location_path : null,
  quantity: ct.amount != null && ct.amount !== '' ? `${Number(ct.amount)} ${ct.unit ?? ''}`.trim() : null,
  held_by: ct.status === 'in_use' ? ct.in_use_by_name || null : null,
})

export interface CompoundSearch {
  q?: string
  /** a structure (SMILES): exact = the same molecule, substructure = containing it */
  structure?: string
  match?: 'exact' | 'substructure'
  /** only the compounds with a usable bottle (abspace available=true) */
  available?: boolean
  pageSize?: number
}

/** The inventory compounds: text, exact structure (same InChIKey) or substructure; available = with a usable bottle */
export async function searchCompounds({ q = '', structure, match = 'exact', available = false, pageSize = 20 }: CompoundSearch,
  options: Options = {}) {
  const params = new URLSearchParams({ page: '1', page_size: String(pageSize) })
  if (structure) params.set(match === 'exact' ? 'exact' : 'substructure', structure)
  else if (q.trim()) params.set('q', q.trim())
  if (available) params.set('available', 'true')
  const page = await api<Page<ApiCompound>>(`/api/compounds/?${params}`, options)
  return { items: page.results.slice(0, pageSize).map(compoundOf), total: page.count }
}

/** A compound with its bottles (not disposed) */
export async function getCompound(id: string, options: Options = {}): Promise<CompoundDetail & { containers: Bottle[] }> {
  const [compound, containers] = await Promise.all([
    api<ApiCompound>(`/api/compounds/${id}/`, options),
    api<Page<ApiContainer>>(`/api/containers/?compound=${id}&page_size=100`, options),
  ])
  const bottles = containers.results.map(bottleOf)
  return { ...compoundOf(compound), internal_code: bottles.find((b) => b.label_code)?.label_code as string ?? null, containers: bottles }
}

export const takeContainer = (id: string) => post(`/api/containers/${id}/take/`, {})
export const searchProducts = (q: string, experimentId: string, options: Options = {}) =>
  api<ProductHit[]>(`/api/eln/products/?${new URLSearchParams({ q, limit: '8', exclude_experiment: experimentId })}`, options)
/** Formula, SMILES and MW of a drawn structure (abspace /api/chemistry/properties → ChemELN chem/analyse) */
export async function structureProperties(smiles: string) {
  const r = await post<{ formula?: string; smiles?: string; canonical_smiles?: string; mw?: number; molecular_weight?: number }>(
    '/api/chem/analyse/', { structure: smiles })
  return { formula: r.formula ?? smiles, smiles: r.canonical_smiles ?? r.smiles ?? smiles, molecular_weight: r.molecular_weight ?? r.mw ?? null }
}

/** The calls the reagent search needs (src/eln/reagentSearch) */
export const reagentApi: ReagentSearchApi = {
  getCompound: (id, options) => getCompound(String(id), options),
  searchCompounds: ({ q, available, pageSize }, options) => searchCompounds({ q, available, pageSize }, options),
  searchProducts: (q, experimentId, options) => searchProducts(q, String(experimentId), options),
  addComponent: (experimentId, payload) => addComponent(String(experimentId), payload),
  takeContainer: (id) => takeContainer(String(id)),
}

// --- rich texts -------------------------------------------------------------------------------------------------
/** Fingerprint of a rich text as the server stores it: '<UTF-8 bytes>-<FNV-1a 32 bit>' (port of shared/textBase.js) */
export function textFingerprint(value: string | null | undefined): string {
  const bytes = new TextEncoder().encode(value ?? '')
  let hash = 0x811c9dc5
  for (const byte of bytes) {
    hash ^= byte
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `${bytes.length}-${hash.toString(16).padStart(8, '0')}`
}

export const textBaseHeader = (field: string, base: string | null | undefined) => ({ 'X-Text-Base': `${field}=${textFingerprint(base)}` })

export { errorText as messageOf } from '../../../api/client'
