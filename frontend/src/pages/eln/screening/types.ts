// Shapes of an abspace screening as ChemELN's API sends it (API_B: experiment detail + variants). The generated
// `Experiment` type of api/modules.ts is looser; these are what the screening components read.
import type { ComponentRow } from '../../../eln/types'

/** One reagent of one variant (abspace ReagentCell) */
export interface ReagentCell {
  name?: string | null
  label?: string | null
  smiles?: string | null
  compound_id?: string | number | null
  container_id?: string | number | null
  internal_code?: string | null
  location_code?: string | null
  molecular_weight?: number | null
  density?: number | null
  equivalents?: number | null
}

/** A reagent (substance) column: "Base" of role base */
export interface ReagentColumn {
  name: string
  role: string
}

export interface ProductResult {
  yield_percent?: number | string | null
  result?: string | null
}

export interface Variant {
  id: string | number
  letter: string
  code: string
  parameters?: Record<string, string | number | null> | null
  yield_percent?: number | string | null
  result?: string | null
  reagents?: Record<string, ReagentCell | null> | null
  product_results?: Record<string, ProductResult | null> | null
  is_best?: boolean
}

/** A component row of the experiment: ChemELN fields plus the abspace ones (is_substrate, molecular_weight…) */
export type ScreeningComponent = ComponentRow

export interface ScreeningExperiment {
  id: string | number
  code: string
  kind?: string
  screening_columns?: string[] | null
  screening_result_label?: string | null
  screening_reagents?: (ReagentColumn | string)[] | null
  screening_increments?: Record<string, string> | unknown[] | null
  variants?: Variant[] | null
  components?: ScreeningComponent[] | null
}

/** A Yield / Result pair of columns: one for the reaction, or one per product */
export interface Outcome {
  product: ScreeningComponent | null
  yieldLabel: string
  resultLabel: string
  title: string | null
}
