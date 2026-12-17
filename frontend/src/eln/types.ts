// Shapes of the lab-book rows the pure modules of src/eln work on (ported from abspace). Every field is optional
// and every row keeps any other field it has (index signature): the functions read only what they need, and the
// API rows (components, solvents, conditions) can be passed as they are.

/** A number as it arrives from a form or the API: a number, a decimal string ("0.4900"), or nothing. */
/** A row id: a number (abspace) or a UUID string (ChemELN). */
export type Id = number | string

export type Numeric = number | string | null | undefined

/** Where a row goes in the scheme ('side' | 'above' | 'below' | 'hidden'); null = automatic. */
export type SchemePlace = string | null | undefined
/** How a row shows in the scheme ('structure' | 'text'); null = automatic. */
export type SchemeDisplay = string | null | undefined

export interface CompoundRef {
  id?: Id | null
  name?: string | null
  smiles?: string | null
  density?: Numeric
  internal_code?: string | null
  molecular_weight?: Numeric
  [key: string]: unknown
}

/** A row of the stoichiometry table (reactants, catalysts, solvents written as components, products). */
export interface ComponentRow {
  id?: Id | null
  step?: number | null
  role?: string | null
  name?: string | null
  smiles?: string | null
  is_substrate?: boolean | null
  is_overall_limiting?: boolean | null
  equivalents?: Numeric
  mmol_value?: Numeric
  mass_value?: Numeric
  mass_unit?: string | null
  volume_value?: Numeric
  volume_unit?: string | null
  molecular_weight?: Numeric
  density?: Numeric
  purity_or_concentration?: string | null
  actual_mass_value?: Numeric
  actual_mass_unit?: string | null
  yield_percent?: Numeric
  compound?: CompoundRef | null
  compound_id?: Id | null
  source?: { component_id?: Id | null; [key: string]: unknown } | null
  source_component_id?: Id | null
  scheme_display?: SchemeDisplay
  scheme_place?: SchemePlace
  scheme_label?: string | null
  outcomes?: { value: unknown; label: string }[] | null
  [key: string]: unknown
}

/** A row of the solvents table. */
export interface SolventRow {
  id?: Id | null
  step?: number | null
  name?: string | null
  smiles?: string | null
  ratio?: string | null
  volume_value?: Numeric
  volume_unit?: string | null
  volume_text?: string | null
  concentration_value?: Numeric
  concentration_unit?: string | null
  concentration?: string | null
  screening?: string | null
  scheme_display?: SchemeDisplay
  scheme_place?: SchemePlace
  compound?: CompoundRef | null
  [key: string]: unknown
}

/** A row of the conditions table. */
export interface ConditionRow {
  id?: Id | null
  step?: number | null
  temperature?: string | null
  duration?: string | null
  info?: string | null
  screening?: string | null
  scheme_place?: SchemePlace
  [key: string]: unknown
}

/** One item of a batch update of the stoichiometry rows: the row id and the fields that change. */
export interface BatchItem {
  component_id: Id | null | undefined
  [field: string]: unknown
}
