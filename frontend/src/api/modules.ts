/** Types for the ELN, orders, screening, bio and user-management APIs. */
import type { Capability, Role } from './client'
import type { CompoundSummary } from './types'

// --- users ---------------------------------------------------------------------------------
export interface UserAdmin {
  id: string
  email: string
  first_name: string
  last_name: string
  display_name: string
  initials: string
  job_title: string
  phone: string
  orcid: string
  is_active: boolean
  is_staff: boolean
  capabilities: Capability[]
  memberships: { id: string; group_id: string; group_name: string; role: Role }[]
  last_login: string | null
  date_joined: string
}
export interface UserSummary {
  id: string
  email: string
  display_name: string
}
export interface Group {
  id: string
  name: string
  department: string
  description: string
  member_count: number
  share_with_partners: boolean
  contact_email: string
}
export interface Member {
  id: string
  user: UserSummary
  role: Role
}

// --- orders --------------------------------------------------------------------------------
export type OrderStatus =
  | 'draft'
  | 'submitted'
  | 'approved'
  | 'rejected'
  | 'ordered'
  | 'partial'
  | 'received'
  | 'cancelled'
export interface Supplier {
  id: string
  name: string
  website: string
  customer_number: string
  contact_email: string
  phone: string
  notes: string
  is_active: boolean
  search_url?: string
}
export interface CostCentre {
  id: string
  group: string
  group_name: string
  code: string
  name: string
  budget: string | null
  currency: string
  valid_until: string | null
  is_active: boolean
  committed: string
  remaining: string | null
}
export interface Order {
  id: string
  number: string
  group: string
  group_name: string
  requested_by_name: string
  status: OrderStatus
  urgency: 'normal' | 'urgent'
  compound: string | null
  compound_detail: CompoundSummary | null
  item_name: string
  display_name: string
  cas: string
  grade: string
  purity: string | null
  supplier: string | null
  supplier_name: string
  supplier_display: string
  catalog_number: string
  package_amount: string
  package_unit: string
  quantity: number
  unit_price: string | null
  currency: string
  total_price: string | null
  cost_centre: string | null
  cost_centre_code: string
  justification: string
  delivery_location: string | null
  submitted_at: string | null
  decided_by_name: string
  decided_at: string | null
  rejection_reason: string
  ordered_at: string | null
  po_number: string
  expected_date: string | null
  received_quantity: number
  received_at: string | null
  container_barcodes: string[]
  allowed_actions: string[]
  created_at: string
}
export interface OrderEvent {
  id: string
  user_name: string
  from_status: string
  to_status: string
  note: string
  created_at: string
}

// --- ELN -----------------------------------------------------------------------------------
/** abspace statuses (since the lab-book port): signing is not a status, see `signed` */
export type ExperimentStatus = 'draft' | 'in_progress' | 'completed' | 'discarded'
/** How a finished experiment went (null: not said) */
export type ExperimentOutcome = 'worked' | 'failed' | null
export interface ProductOutcome {
  label: string
  value: string
}
export interface Project {
  id: string
  group: string
  group_name: string
  name: string
  code: string
  description: string
  status: 'active' | 'on_hold' | 'archived'
  experiment_count: number
  campaign_count?: number
}
export interface Template {
  id: string
  group: string | null
  name: string
  kind: string
  aim: string
  procedure: string
}
export interface ExperimentSummary {
  id: string
  code: string
  title: string
  kind: string
  status: ExperimentStatus
  outcome: ExperimentOutcome
  tags: string[]
  group: string
  group_name: string
  /** the Project Organizer project (its id), or null */
  project: string | null
  /** its name (read-only) */
  project_name: string | null
  /** test reactions for an idea without a project yet */
  exploratory?: boolean
  /** = reaction_type */
  experiment_type: string | null
  reaction_type: string
  notebook: string | null
  notebook_code: string
  notebook_title: string
  parent: string | null
  parent_code: string
  owner: string | null
  owner_name: string
  created_by_user_id?: string | null
  created_by_name: string | null
  reaction_smiles: string
  scheme_above_text?: string
  scheme_below_text?: string
  started_on: string | null
  finished_on: string | null
  short_note: string | null
  is_final: boolean
  rating?: number | null
  is_locked: boolean
  can_write?: boolean
  signed: boolean
  signed_at: string | null
  signed_by_name: string | null
  signed_by_user_id?: string | null
  counter_signed: boolean
  counter_signed_by: string | null
  counter_signed_by_user_id?: string | null
  counter_signed_at: string | null
  witnessed_at: string | null
  /** best product yield */
  yield_percent: number | string | null
  best_yield: number | null
  outcomes: ProductOutcome[]
  /** screenings: "CODE" + letter of the best variant */
  best_variant: string | null
  reactants_count: number
  products_count: number
  attachments_count: number
  deleted_at: string | null
  deleted_by_name: string | null
  previous_experiment: string | null
  created_at: string
  updated_at: string
}
export type ComponentRole = 'reactant' | 'reagent' | 'catalyst' | 'solvent' | 'product'
export interface Component {
  id: string
  experiment: string
  role: ComponentRole
  position: number
  compound: string | null
  container: string | null
  container_barcode: string
  container_left: string
  name: string
  smiles: string
  mw: number | null
  density: number | null
  purity: number | null
  molarity: number | null
  equivalents: number | null
  is_limiting: boolean
  step: number
  used_mass_mg: number | null
  phys: { mp_low: number | null; mp_high: number | null; bp: number | null; bp_pressure_mbar: number | null; flash_point: number | null; refractive_index: number | null } | null
  used_volume_ml: number | null
  addition: string
  from_previous: boolean
  mmol: number | null
  mass_mg: number | null
  volume_ml: number | null
  actual_mass_mg: number | null
  product_purity: number | null
  yield_percent: number | null
  registered_barcode: string
  consumed: boolean
  notes: string
  characterization: Record<string, string>
}
export type CharKey = 'appearance' | 'mp' | 'rf' | 'nmr_1h' | 'nmr_13c' | 'hrms' | 'ir' | 'other'
export interface SafetyReport {
  warnings: { level: 'danger' | 'warning' | 'info'; title: string; detail: string; components: string[] }[]
  pictograms: string[]
  h_statements: string[]
  ppe: string[]
  summary: string
}
export interface ReactionStep {
  title: string
  reaction_smiles: string
  reaction_rxn: string
  temperature: string
  duration: string
  atmosphere: string
  solvent: string
  procedure: string
}
export interface Spectrum {
  title: string
  data_type: string
  x_units: string
  y_units: string
  reverse_x: boolean
  n: number
  points: { x: number; y: number }[]
  meta?: Record<string, string | number>
  mass_spectrum?: { retention_time: number; base_peak: number | null; peaks: { mz: number; intensity: number }[] }
}
export interface Instrument {
  id: string
  group: string | null
  group_name: string
  name: string
  kind: string
  token_prefix: string
  is_active: boolean
  last_seen: string | null
  pending: number
  token?: string
}
export interface InboxFile {
  id: string
  instrument: string
  instrument_name: string
  file: string | null
  link: string
  name: string
  size: number
  sha256: string
  status: 'pending' | 'assigned' | 'ignored'
  experiment: string | null
  experiment_code: string
  created_at: string
}
export interface Attachment {
  id: string
  file: string | null
  link: string
  name: string
  kind: string
  description: string
  size: number
  sha256: string
  uploaded_by_name: string
  created_at: string
}
export interface Comment {
  id: string
  author_name: string
  text: string
  is_addendum: boolean
  created_at: string
}
export interface Signature {
  id: string
  kind: 'sign' | 'witness'
  user_name: string
  meaning: string
  content_hash: string
  hash: string
  seq: number
  created_at: string
}
export interface Experiment extends ExperimentSummary {
  owner: string
  template: string | null
  aim: string
  procedure: string
  observations: string
  conclusion: string
  reaction_rxn: string
  temperature: string
  duration: string
  atmosphere: string
  solvent: string
  workup: string
  reaction_type: string
  rating: number | null
  literature: { doi: string; citation: string; note: string }[]
  steps: ReactionStep[]
  goal: string
  notes: string
  reference: string
  inventory_deducted: boolean
  can_edit?: boolean
  can_sign?: boolean
  can_countersign?: boolean
  previous_step: { id: string; code: string } | null
  next_steps: { id: string; code: string }[]
  screening_columns: string[]
  screening_result_label: string
  screening_reagents: (string | { name: string })[]
  screening_increments: Record<string, unknown> | unknown[] | null
  variants: ScreeningVariant[]
  signed_by_name: string
  witnessed_by_name: string
  components: Component[]
  attachments: Attachment[]
  comments: Comment[]
  signatures: Signature[]
}

/** One variant (A, B, C…) of an abspace screening (kind "screening") */
export interface ScreeningVariant {
  id: string
  letter: string
  code: string
  parameters: Record<string, string | number | null>
  yield_percent: number | string | null
  result: string | null
  reagents: Record<string, { name?: string | null } | null>
  product_results: unknown
  is_best: boolean
}
/** GET /api/eln/trash/ */
export interface ElnTrash {
  items: ExperimentSummary[]
  deleted: { code: string; title: string; user_name: string; deleted_at: string }[]
}

// --- screening -----------------------------------------------------------------------------
export interface Variable {
  id: string
  campaign: string
  name: string
  kind: 'continuous' | 'discrete' | 'categorical'
  unit: string
  low: number | null
  high: number | null
  levels: (string | number)[]
  position: number
  target: string
}
export interface ResponseDef {
  id: string
  campaign: string
  name: string
  unit: string
  goal: 'maximize' | 'minimize' | 'target' | 'monitor'
  target: number | null
  weight: number
  position: number
}
export interface Run {
  id: string
  campaign: string
  index: number
  label: string
  plate: number | null
  well: string
  factors: Record<string, string | number>
  results: Record<string, number>
  status: 'planned' | 'running' | 'done' | 'failed' | 'skipped'
  failure_reason: string
  source: string
  experiment: string | null
  experiment_code: string
  lots: string[]
  notes: string
}
export interface Campaign {
  source_code?: string
  source_title?: string
  reaction_display?: string
  id: string
  group: string
  group_name: string
  project: string | null
  project_name?: string | null
  exploratory?: boolean
  notebook: string | null
  source_experiment: string | null
  owner_name: string
  title: string
  objective: string
  reaction_smiles: string
  reaction_rxn: string
  equipment: 'manual' | 'hte_plate' | 'flow' | 'robot'
  plate_format: number
  status: 'design' | 'running' | 'completed' | 'archived'
  notes: string
  variables: Variable[]
  responses: ResponseDef[]
  run_count: number | null
  done_count: number | null
  created_at: string
}
export interface ResponseAnalysis {
  response: string
  name: string
  n: number
  plain: string[]
  observed?: {
    min: number
    max: number
    mean: number
    best_factors: Record<string, string | number>
    best_value: number
  }
  main_effects?: {
    variable: string
    name: string
    unit: string
    numeric: boolean
    points: { x: number | string; mean: number; n: number }[]
  }[]
  model?: {
    order: string
    metrics: {
      n: number
      terms: number
      r2: number
      r2_adj: number | null
      q2: number | null
      rmse: number | null
      residual_dof: number
    }
    terms: { term: string; coef: number; se: number | null; t: number | null; significant: boolean }[]
    residuals: { observed: number; predicted: number }[]
  }
  importance?: {
    variable: string
    name: string
    swing: number
    best_at: number | string
    curve?: { x: number; y: number }[]
    levels?: Record<string, number>
  }[]
}
export interface Suggestion {
  factors: Record<string, string | number>
  predicted: Record<string, number>
  predicted_desirability?: number
  uncertainty?: number
  expected_improvement?: number
  score: number
  purpose: string
  extrapolation: boolean
  warnings: string[]
}

// --- bio -----------------------------------------------------------------------------------
export interface Feature {
  name: string
  type: string
  start: number
  end: number
  strand: number
}
export interface Plasmid {
  id: string
  code: string
  name: string
  alias: string
  group: string
  group_name: string
  backbone: string
  insert: string
  insert_species?: string
  vector_type: string
  resistance: string[]
  origin?: string
  promoter: string
  tags: string[]
  copy_number?: string
  growth_temperature?: string
  sequence?: string
  features?: Feature[]
  circular?: boolean
  size_bp: number | null
  gc_content?: number | null
  source: string
  addgene_id: string
  parent?: string | null
  parent_code?: string
  verified: boolean
  notes?: string
  strain_count?: number
  sample_count?: number
  created_at: string
}
export interface Strain {
  id: string
  code: string
  name: string
  kind: 'bacterium' | 'yeast' | 'cell_line' | 'virus' | 'other'
  group: string
  group_name: string
  organism: string
  genotype: string
  parent: string | null
  plasmids: string[]
  plasmid_codes: string[]
  resistance: string[]
  biosafety_level: number
  is_gmo: boolean
  growth_conditions: string
  tissue: string
  passage: number | null
  mycoplasma_tested_on: string | null
  source: string
  notes: string
}
export interface Oligo {
  id: string
  code: string
  name: string
  group: string
  group_name: string
  sequence: string
  reverse_complement: string
  purpose: string
  target: string
  modifications: string
  scale: string
  purification: string
  supplier: string
  tm: number | null
  gc_content: number | null
  notes: string
}
export interface BioSample {
  id: string
  barcode: string
  group: string
  group_name: string
  kind: string
  name: string
  plasmid: string | null
  plasmid_code: string
  strain: string | null
  strain_code: string
  location: string | null
  location_path: string
  box_position: string
  concentration: number | null
  concentration_unit: string
  volume_ul: number | null
  passage: number | null
  prepared_on: string | null
  is_available: boolean
  notes: string
}
export interface Assay {
  id: string
  group: string
  name: string
  readout: string
  wavelength: string
  unit: string
  target: string
  higher_is_active: boolean
  protocol: string
}
export interface Plate {
  id: string
  barcode: string
  group: string
  group_name: string
  name: string
  kind: string
  format: number
  assay: string | null
  assay_name: string
  experiment: string | null
  experiment_code: string
  notes: string
  rows: number
  cols: number
  measurement_count: number | null
  created_at: string
}
export type WellRole = 'empty' | 'sample' | 'positive' | 'negative' | 'blank' | 'standard'
export interface Well {
  id: string
  name: string
  row: number
  col: number
  role: WellRole
  label: string
  compound: string | null
  compound_name: string
  strain: string | null
  strain_code: string
  plasmid: string | null
  plasmid_code: string
  concentration: number | null
  concentration_unit: string
  volume_ul: number | null
  replicate: number | null
  group_label: string
  excluded: boolean
}
export interface PlateAnalysis {
  channel: string
  channels: string[]
  timepoints: number[]
  grid: (number | null)[][]
  rows: string[]
  cols: number[]
  controls: Record<string, { n: number; mean: number; sd: number | null; cv: number | null } | null>
  z_prime?: number | null
  signal_window?: number
  percent_activity?: Record<string, number>
  hits?: { well: string; label: string; activity: number }[]
  curves: {
    label: string
    unit: string
    points: { x: number; y: number }[]
    fit: {
      bottom: number
      top: number
      ec50: number
      hill: number
      r2: number
      ec50_in_tested_range: boolean
      curve: { x: number; y: number }[]
    } | null
  }[]
  plain: string[]
}

// --- lab books -----------------------------------------------------------------------------
export interface Notebook {
  id: string
  /** = prefix: the lab book code, in every experiment code */
  code: string
  /** = title */
  name: string
  start_number?: number
  group: string | null
  group_name: string
  /** null: a shared lab book without an owner */
  owner: string | null
  owner_user_id?: string | null
  owner_name: string | null
  owner_email: string | null
  title: string
  prefix: string
  description: string
  visibility: 'group' | 'private'
  is_active: boolean
  experiment_count: number
  campaign_count: number
  last_entry: string | null
  can_write?: boolean
  can_manage?: boolean
  can_archive?: boolean
  archived: boolean
  archived_at: string | null
  created_at: string
  temporary_password?: string | null
  created_user?: boolean
}
export interface LevelInfo {
  compound?: string
  container?: string
  equivalents?: number
  smiles?: string
  mw?: number
}
export interface ScreenVariable {
  name: string
  kind: 'continuous' | 'discrete' | 'categorical'
  unit: string
  target: string
  low?: number | null
  high?: number | null
  levels?: (string | number)[]
  level_info?: Record<string, LevelInfo>
  current?: number | string | null
  group?: string
  role?: string
  hint?: string
}
export interface MaterialItem {
  name: string
  compound: string | null
  smiles: string
  role: string
  solution: boolean
  mmol: number
  mass_mg: number
  volume_ml: number
  need_mg: number
  need_ml: number
  runs: number
  unknown_runs: number
  containers: { id: string; barcode: string; amount: number; unit: string; location: string; group: string; concentration: string }[]
  available_mg: number | null
  available_ml: number | null
  enough: boolean | null
  note?: string
}
export interface Materials {
  runs: number
  scale_mmol: number | null
  margin: number
  items: MaterialItem[]
}
export interface Relationships {
  variables: string[]
  design: number[][]
  interactions: Record<string, { name: string; matrix: ({ strength: number; f: number; gain: number } | null)[][] }>
  responses: { a: string; b: string; r: number; n: number }[]
  plain: string[]
}

// --- structure studio ----------------------------------------------------------------------
export interface StudioMolecule {
  smiles: string
  isomeric_smiles: string
  kekule_smiles: string
  inchi: string
  inchikey: string
  formula: string
  mw: number
  exact_mass: number
  charge: number
  multiplicity: number
  heavy_atoms: number
  rotatable_bonds: number
  hbd: number
  hba: number
  tpsa: number
  logp: number
  molfile: string
  /** one entry per metal (complexes only) */
  metals?: MetalInfo[]
  /** a salt or other species of several parts, described as one */
  species?: { display: string; charge: number; balanced: boolean; warning: string; is_salt: boolean }
}
export interface MetalInfo {
  index: number
  symbol: string
  oxidation_state: number
  /** e.g. "iron(II)" */
  stock: string
  d_electrons: number | null
  coordination_number: number
  hapto: number[]
  geometry: string | null
}
export interface StudioResult {
  molecules: StudioMolecule[]
  charge: number
  multiplicity: number
  geometry?: { method: string; energy_kcal: number | null; conformers: number; atoms: number; metal_check?: string }
  /** the structure came from an XYZ file: its coordinates are the geometry, as given */
  imported_xyz?: boolean
  xyz?: string
  orca?: string
  gaussian?: string
  xtb?: string
  crest?: string
  sdf3d?: string
  stereo?: StereoReport | null
  stereo_svg?: string
  keep_conformations?: (number | string)[][]
  geometry_stereo?: { kind: string; what: string; want: string; got: string; ok: boolean; dihedral?: number }[]
  resolved?: { name: string; cas: string; source: string }
}
export interface StereoReport {
  centres: { atom: number; symbol: string; label: string; defined: boolean }[]
  double_bonds: { bond: number; atoms: [number, number]; label: string; defined: boolean }[]
  radicals: { atom: number; symbol: string; electrons: number }[]
  charges: { atom: number; symbol: string; charge: number }[]
  undefined: number
  atoms: { atom: number; symbol: string; h: number }[]
  conformations?: { bond: number; atoms: [number, number, number, number]; kind: string; label: string; options: string[] }[]
}
export interface ComputeJob {
  /** what it is, formula, atoms, charge and date (to tell geometries apart) */
  label?: string
  id: string
  kind: JobKind
  title: string
  smiles: string
  input_xyz: string
  options: Record<string, unknown>
  status: 'waiting' | 'queued' | 'running' | 'done' | 'failed'
  error: string
  log: string
  result_xyz: string
  energy_eh: number | null
  ensemble: { energy_eh: number | null; xyz: string; angle?: number; x?: number; rel_kcal?: number; population?: number }[]
  results: Partial<ScanResult> & {
    gap_ev?: number; free_energy_eh?: number; enthalpy_eh?: number; zpe_eh?: number; imaginary?: number; lowest_freq?: number
    imaginary_freqs?: number[]; frequencies?: { freq: number; ir: number }[]
    ts_converged?: boolean; ts_iterations?: number; ts_note?: string
    fukui?: { atom: number; symbol: string; f_plus: number; f_minus: number; f_zero: number }[]
    ip_ev?: number; ea_ev?: number; electrophilicity_ev?: number
    verified?: boolean; verify_note?: string; verify_attempts?: { attempt: number; imaginary?: number; energy_eh?: number; result?: string }[]
    profile_mechanism?: string; profile_study?: string
    stereo_check?: { ok: boolean; changes?: string[]; note: string }
  }
  files: Record<string, string>
  workflow: string | null
  step: number
  parent: string | null
  start_from: string
  experiment: string | null
  deleted_at?: string | null
  // the calculation's number (one per TS search or workflow) and this structure's code: "3-TS1"
  calc_no?: number | null
  code?: string
  n_frames?: number
  experiment_code?: string | null
  experiment_title?: string | null
  created_at: string
  finished_at: string | null
}

export type JobKind = 'xtb_sp' | 'xtb_opt' | 'xtb_hess' | 'xtb_freq' | 'xtb_scan' | 'xtb_ts' | 'xtb_fukui' | 'xtb_ipea' | 'uvvis' | 'crest' | 'xtb_confs' | 'gxtb_st' | 'mlp'

export interface ScanResult {
  method: string
  points: { angle: number; energy: number }[]
  barrier_kcal: number
  barrier_kj: number
  ts_angle: number
  full_rotation_kcal: number
  min_angle: number
  max_angle: number
  minima: number[]
  maxima: number[]
  half_life_s_25C: number
  class: string
  xyz_min?: string
  xyz_max?: string
  svg?: string
}

export interface PriceEntry {
  source: 'offer' | 'order' | 'bottle'
  id: string
  supplier: string
  catalog_number: string
  package_amount: number | null
  package_unit: string
  grams: number | null
  price: number
  currency: string
  per_g: number | null
  per_mol: number | null
  per_g_pure: number | null
  date: string | null
  stale: boolean
  purity: number | null
  url: string
  lead_time_days: number | null
  note: string
  best: boolean
  times_best: number | null
}

export interface PriceComparison {
  compound: string
  currency: string
  mw: number | null
  density: number | null
  stock: { bottles: number; grams: number | null; places: string[] }
  sites: { supplier: string; name: string; url: string }[]
  entries: PriceEntry[]
  best: PriceEntry | null
  notes: string[]
}

// --- enzymes & plasmid tracking ------------------------------------------------------------
export interface Enzyme {
  id: string
  code: string
  group: string
  group_name: string
  name: string
  ec_number: string
  ec_class: string
  ec_info: { valid: boolean; class?: string; class_name?: string; subclass?: string; subclass_name?: string }
  systematic_name: string
  organism: string
  uniprot_id: string
  variant: string
  form: string
  supplier: string
  catalog_number: string
  lot_number: string
  concentration: number | null
  concentration_unit: string
  activity: number | null
  activity_unit: string
  specific_activity: number | null
  amount: number | null
  amount_unit: string
  storage_temperature: string
  location: string | null
  location_path: string
  box_position: string
  buffer: string
  cofactors: string
  optimum_ph: number | null
  optimum_temperature: number | null
  expression_plasmid: string | null
  plasmid_code: string
  expression_strain: string | null
  strain_code: string
  expiry_date: string | null
  is_available: boolean
  notes: string
}
export interface PlasmidNode {
  id: string
  code: string
  name: string
  verified: boolean
  size_bp: number | null
  resistance: string[]
  children?: PlasmidNode[]
}
export interface PlasmidTracking {
  plasmid: PlasmidNode
  ancestors: PlasmidNode[]
  descendants: PlasmidNode[]
  events: { id: string; kind: string; label: string; date: string | null; note: string; user: string }[]
  stocks: { id: string; barcode: string; name: string; kind: string; location: string; box_position: string; concentration: number | null; concentration_unit: string; volume_ul: number | null; available: boolean }[]
  strains: { id: string; code: string; name: string; organism: string }[]
  enzymes: { id: string; code: string; name: string }[]
  summary: { stocks_available: number; stocks_total: number; verified: boolean; last_event: string }
}

export interface WatchFolder {
  id: string
  name: string
  path: string
  pattern: string
  recursive: boolean
  is_active: boolean
  group: string | null
  group_name: string
  owner_name: string
  last_scan: string | null
  last_error: string
  reachable: boolean
  files_taken: number
}
