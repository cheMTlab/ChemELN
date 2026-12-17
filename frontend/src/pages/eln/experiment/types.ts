// Shapes of the experiment page (port of abspace ExperimentDetailPage): the experiment as the lab-book API returns it
// (API_A + API_B), with its stoichiometry, solvent and condition rows.
import type { Attachment, Comment, Experiment, Signature } from '../../../api/modules'
import type { ComponentRow, ConditionRow, Numeric, SolventRow } from '../../../eln/types'

export interface SpecialHazard {
  code: string
  label: string
  severe: boolean
}

/** The inventory compound a row is linked to */
export interface LinkedCompound {
  id: string
  internal_code: string | null
  name: string
  smiles: string | null
  molecular_weight: Numeric
  density: Numeric
  ghs_pictograms?: string[]
  signal_word?: string | null
  hazard_codes?: string[]
  special_hazards?: SpecialHazard[]
  [key: string]: unknown
}

/** The bottle a row is linked to */
export interface LinkedContainer {
  id: string
  barcode: string | null
  location_code: string | null
  quantity: string | null
  held_by: string | null
  held_since?: string | null
}

export interface RowSource {
  [key: string]: unknown
  component_id: string | null
  name: string | null
  experiment_id: string | null
  experiment_code: string | null
}

/** A stoichiometry row (reactants, catalysts, solvent-role rows and products) */
export interface Row extends ComponentRow {
  id: string
  experiment_id: string
  role: string
  name: string
  step: number
  smiles: string | null
  compound: LinkedCompound | null
  compound_id: string | null
  container: LinkedContainer | null
  container_id: string | null
  compound_bottles: { count: number; location_code: string | null; held_by: string | null } | null
  source: RowSource | null
  source_component_id: string | null
  used_in?: { experiment_id: string; experiment_code: string }[]
  synthesis_code: { id: string; code: string; compound_id: string | null } | null
  outcomes: { label: string; value: string }[]
  is_internal_standard?: boolean
  alternate_name?: string | null
  source_lot_number?: string | null
  source_supplier?: string | null
  link_rule?: string | null
  // ChemELN fields kept on the rows
  characterization?: Record<string, string>
  registered_barcode?: string
  actual_mass_mg?: number | null
  mass_mg?: number | null
  consumed?: boolean
}

export interface Solvent extends SolventRow {
  id: string
  experiment_id: string
  step: number
  name: string | null
  compound: LinkedCompound | null
  compound_id: string | null
  container: LinkedContainer | null
  container_id: string | null
  compound_bottles?: Row['compound_bottles']
}

export interface Condition extends ConditionRow {
  id: string
  experiment_id: string
  step: number
  event?: string | null
  heat_cooling_source?: string | null
}

/** An analysis block (abspace AnalyticalData): parameters as "Key: value, Key: value" */
export interface Analysis {
  id: string
  experiment_id: string
  name: string
  document_type: string | null
  parameters: string | null
  result_type: string | null
  result_value: string | null
  component_id: string | null
}

/** GET experiments/{id}/ of the lab book */
export interface ElnExperiment extends Omit<Experiment, 'components' | 'reaction_smiles' | 'attachments'> {
  components: Row[]
  solvents: Solvent[]
  conditions: Condition[]
  analyses?: Analysis[]
  attachments: Attachment[]
  comments: Comment[]
  signatures: Signature[]
  reaction_smiles: string | null
  scheme_ket: string | null
  scheme_board_texts: string[] | null
  scheme_drawing_version: string | null
  signed_by?: string | null
}

/** One molecule of GET experiments/{id}/scheme/ */
export interface SchemeMolecule {
  index: number
  role: 'reactant' | 'agent' | 'product' | string
  smiles: string
  valid: boolean
  inchikey?: string | null
  formula?: string | null
  molecular_weight?: Numeric
  component_id: string | null
  component_name: string | null
  compound: { id: string; internal_code: string | null; name: string; molecular_weight: Numeric } | null
  source: RowSource | null
  provisional?: boolean
}

export interface ExperimentScheme {
  reaction_smiles: string | null
  molecules: SchemeMolecule[]
  missing: number
}

/** The editable rows a save sends back to the page: key of the experiment list and the row */
export type RowKey = 'solvents' | 'conditions' | 'attachments' | 'analyses'
