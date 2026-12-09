export interface Page<T> {
  count: number
  next: string | null
  previous: string | null
  results: T[]
}

export interface CompoundSummary {
  id: string
  name: string
  cas: string
  formula: string
  mw: number | null
  smiles: string
  signal_word: '' | 'warning' | 'danger'
  ghs_pictograms: string[]
  storage_class: string
  density: number | null
  mp_low: number | null
  mp_high: number | null
  bp: number | null
  bp_pressure_mbar: number | null
  refractive_index: number | null
  flash_point: number | null
  solubility: string
  properties_source: string
}

export interface Compound extends CompoundSummary {
  synonyms: string[]
  molfile: string
  inchikey: string | null
  h_statements: string[]
  p_statements: string[]
  is_peroxide_former: boolean
  is_controlled: boolean
  pubchem_cid: number | null
  similarity: number | null
  container_count?: number
}

// built-in keys; administrators can add more (StatusOption)
export type ContainerStatus = 'available' | 'almost_finished_auto' | 'almost_finished' | 'in_use' | 'finished' | 'borrowed' | 'empty' | 'missing' | 'disposed' | (string & {})

export interface StatusOption {
  id: string; key: string; label: string; color: string; position: number
  is_active: boolean; is_system: boolean; user_selectable: boolean; counts_as_stock: boolean
}

export interface Container {
  id: string
  barcode: string
  compound: string
  compound_detail: CompoundSummary
  group: string
  group_name: string
  owner_name: string
  location: string | null
  location_path: string
  status: ContainerStatus
  status_label?: string
  status_color?: string
  auto_status?: string
  auto_note?: string
  status_note?: string
  status_by_name?: string
  status_at?: string | null
  in_use_by_name?: string
  trashed_at?: string | null
  trash_reason?: string
  label_code?: string
  sds_links?: { url: string; label: string; added: boolean }[]
  amount: string
  initial_amount: string
  unit: string
  purity: string | null
  supplier: string
  catalog_number: string
  lot_number: string
  received_date: string
  opened_date: string | null
  expiry_date: string | null
  notes: string
  is_expired: boolean
  fraction_remaining: number | null
  storage_warning: string
  tare_g: number | null
  compartment: string
}

export interface ContainerEvent {
  id: string
  kind: string
  user_name: string
  amount_change: string | null
  from_path: string
  to_path: string
  note: string
  created_at: string
}

export interface Location {
  id: string
  parent: string | null
  name: string
  kind: string
  barcode: string | null
  group: string | null
  path: string
  depth: number
  container_count: number
  allowed_storage_classes: string[]
  temperature?: string
  notes?: string
  child_count?: number
  can_edit?: boolean
  /** where it is drawn on the lab maps: a map item (cabinet, room) or a whole lab map */
  placements?: { item: string | null; map: string; map_name: string }[]
}

export interface PubChemResult {
  pubchem_cid: number
  name: string
  formula: string
  mw: number | null
  smiles: string
  cas: string
  synonyms: string[]
  ghs_pictograms: string[]
  signal_word: string
  h_statements: string[]
  p_statements: string[]
  existing_id: string | null
  iupac_name?: string
  density?: number | null
  mp_low?: number | null
  mp_high?: number | null
  bp?: number | null
  bp_pressure_mbar?: number | null
  flash_point?: number | null
  refractive_index?: number | null
  solubility?: string
}

export type AlertKey = 'expired' | 'expiring_soon' | 'peroxide_retest' | 'low_stock' | 'storage_conflicts'
export type Alerts = Record<AlertKey, { count: number; items: Container[] }>

export interface ImportResult {
  dry_run: boolean
  rows: number
  created_containers: number
  created_compounds: number
  matched_compounds: number
  errors: { row: number; message: string }[]
}

export const UNITS = ['mg', 'g', 'kg', 'uL', 'mL', 'L', 'umol', 'mmol', 'mol', 'pcs'] as const
