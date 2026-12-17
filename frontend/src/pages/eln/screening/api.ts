// Calls of the screening (abspace modules/eln/api.js: addVariant, updateVariant, deleteVariant, screeningExportUrl,
// screeningChartXlsx) on ChemELN's API (API_B): paths under /api/experiments/{id}/ with a trailing slash.
import { api, ApiError, del, errorText, getCookie, patch, post } from '../../../api/client'
import type { ScreeningExperiment, Variant } from './types'

type Id = string | number

export const getExperiment = (id: Id) => api<ScreeningExperiment>(`/api/experiments/${id}/`)
export const updateExperiment = (id: Id, changes: Record<string, unknown>) =>
  patch<ScreeningExperiment>(`/api/experiments/${id}/`, changes)
export const addVariant = (id: Id) => post<Variant>(`/api/experiments/${id}/variants/`, {})
export const updateVariant = (id: Id, variantId: Id, payload: Record<string, unknown>) =>
  patch<Variant>(`/api/experiments/${id}/variants/${variantId}/`, payload)
export const deleteVariant = (id: Id, variantId: Id) => del(`/api/experiments/${id}/variants/${variantId}/`)

export const SCREENING_FORMATS: [format: 'xlsx' | 'docx' | 'pdf', label: string][] = [
  ['xlsx', 'Excel'], ['docx', 'Word'], ['pdf', 'PDF'],
]

/** The file of the screening with its reaction (a plain <a href download>) */
export const screeningExportUrl = (id: Id, format: string) =>
  `/api/experiments/${id}/screening-export/?format=${encodeURIComponent(format)}`

export interface ChartSpec {
  title: string
  x_label: string
  y_label: string
  kind: string
  x: (string | number)[]
  series: { label: string; values: (number | null)[] }[]
}

/** The chart's data as an Excel workbook (Blob) */
export async function screeningChartXlsx(id: Id, spec: ChartSpec): Promise<Blob> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const token = getCookie('csrftoken')
  if (token) headers['X-CSRFToken'] = token
  const res = await fetch(`/api/experiments/${id}/screening-chart.xlsx/`, {
    method: 'POST', headers, credentials: 'same-origin', body: JSON.stringify(spec),
  })
  if (!res.ok) {
    let body: unknown = null
    try { body = await res.json() } catch { body = { detail: `The server answered ${res.status}` } }
    throw new ApiError(res.status, body)
  }
  return res.blob()
}

/** A readable message of a failed call */
export const messageOf = (err: unknown) => errorText(err)

// ---------- the reagent search (abspace ReagentSearchDialog, onPick mode) ----------

export interface BottleHit {
  id: string
  barcode: string
  label_code?: string
  location_path?: string
  amount?: number | string | null
  unit?: string
  status?: string
  in_use_by_name?: string
  compound: string | null
  compound_detail?: {
    id: string
    name: string
    cas?: string
    mw?: number | null
    smiles?: string
    density?: number | null
  } | null
}

export interface ProductHit {
  component_id: string
  name: string
  smiles: string | null
  molecular_weight: number | null
  experiment_id: string
  experiment_code: string
}

interface Page<T> { count: number; results: T[] }

export const MAX_HITS = 8

/** Usable bottles (status available) whose compound matches: a text, or a structure ('similar' exact / substructure) */
export function searchBottles(params: Record<string, string>, options: { signal?: AbortSignal } = {}) {
  const query = new URLSearchParams({ status: 'available', page_size: '40', ...params })
  return api<Page<BottleHit> | BottleHit[]>(`/api/containers/?${query}`, options)
    .then((page) => (Array.isArray(page) ? page : page.results ?? []))
}

/** Products of other experiments (name, code or exact SMILES) */
export function searchProducts(q: string, experimentId: Id, options: { signal?: AbortSignal } = {}) {
  const query = new URLSearchParams({ q, exclude_experiment: String(experimentId), limit: String(MAX_HITS) })
  return api<ProductHit[]>(`/api/eln/products/?${query}`, options)
}

/** Formula, MW and SMILES of a drawn structure (RDKit on the server) */
export const analyseStructure = (structure: string) =>
  post<{ smiles: string; formula: string; mw: number | null }>('/api/chem/analyse/', { structure })
