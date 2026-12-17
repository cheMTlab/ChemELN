// Experiment with more than one step (ported from abspace schemeChain.js): the scheme is not drawn, it is read from
// the tables. A chain from left to right: the starting materials of the first step, its arrow (catalysts above;
// solvents, temperature and time below), its products, the arrow of the second step, its products, and so on. In
// the later steps the reactants that are not the product of the step before (a new reagent) go above the arrow with
// the catalysts.
import type { ComponentRow, Id, CompoundRef, ConditionRow, SolventRow } from './types'

const stepOf = (row: { step?: number | null }) => row.step ?? 1

/** More than one distinct step among the rows of the tables (components, solvents and conditions together) */
export function isMultiStep(components: ComponentRow[] = [], solvents: SolventRow[] = [], conditions: ConditionRow[] = []): boolean {
  return new Set([...components, ...solvents, ...conditions].map(stepOf)).size > 1
}

const sameStructure = (a: ComponentRow, b: ComponentRow) => Boolean(a.smiles && b.smiles) && a.smiles!.trim() === b.smiles!.trim()

// The reactant is the product of the step before: same inventory compound, linked to that product row
// (source), or the same structure
function isProductOf(row: ComponentRow, products: ComponentRow[]): boolean {
  return products.some((product) =>
    (row.compound_id != null && row.compound_id === product.compound_id)
    || (row.source?.component_id ?? row.source_component_id) === product.id
    || sameStructure(row, product))
}

const joinText = (parts: (string | null | undefined)[]) => parts.filter(Boolean).join(', ')

export interface ChainStep<T extends ComponentRow = ComponentRow> {
  step: number
  /** rows of the starting materials (the first step only) */
  starting: T[]
  /** rows above the arrow, new reactants (later steps) then catalysts */
  above: T[]
  /** lines of text under the arrow: the solvent names, then the temperature and time of the first condition */
  below: string[]
  products: T[]
}

/**
 * components, solvents, conditions: the rows of the experiment, in the order of the tables.
 * Returns, step by step (the lowest first): { step, starting, above, below, products }
 */
export function buildSchemeChain<T extends ComponentRow>(components: T[] = [], solvents: SolventRow[] = [],
  conditions: ConditionRow[] = []): ChainStep<T>[] {
  const steps = [...new Set([...components, ...solvents, ...conditions].map(stepOf))].sort((a, b) => a - b)
  const chain: ChainStep<T>[] = []
  let previousProducts: T[] = []
  for (const step of steps) {
    const rows = components.filter((row) => stepOf(row) === step)
    const reactants = rows.filter((row) => row.role === 'reactant')
    const catalysts = rows.filter((row) => row.role === 'catalyst')
    const products = rows.filter((row) => row.role === 'product')
    const first = chain.length === 0
    const solventNames = [...new Set([
      ...rows.filter((row) => row.role === 'solvent').map((row) => row.name),
      ...solvents.filter((row) => stepOf(row) === step).map((row) => row.name),
    ].filter(Boolean))]
    const condition = conditions.find((row) => stepOf(row) === step)
    chain.push({
      step,
      starting: first ? reactants : [],
      above: [...(first ? [] : reactants.filter((row) => !isProductOf(row, previousProducts))), ...catalysts],
      below: [
        solventNames.join(', '),
        condition ? joinText([condition.temperature, condition.duration]) : '',
      ].filter(Boolean),
      products,
    })
    previousProducts = products
  }
  return chain
}

export interface SequentialScheme<T extends ComponentRow = ComponentRow> {
  starting: T[]
  additions: { step: number; rows: T[]; below: string }[]
  products: T[]
}

/**
 * Since 25/11 the steps of an experiment are successive additions in the same reaction, not a sequence of
 * reactions with their intermediates: one arrow from the starting materials to the products. Above the arrow the
 * reagents of each addition after a number ("1." catalysts and other reagents of step 1, "2." those added in
 * step 2…), under it the solvents and conditions of each step with the same number.
 *   starting: the starting materials, the limiting rows of step 1 (all the reactants of step 1 if none is marked);
 *   additions: [{ step, rows, below }] in order of step: rows above the arrow, below a line of text;
 *   products: every product row.
 */
export function buildSequentialScheme<T extends ComponentRow>(components: T[] = [], solvents: SolventRow[] = [],
  conditions: ConditionRow[] = []): SequentialScheme<T> {
  const steps = [...new Set([...components, ...solvents, ...conditions].map(stepOf))].sort((a, b) => a - b)
  const first = steps[0] ?? 1
  const firstReactants = components.filter((row) => stepOf(row) === first && row.role === 'reactant')
  const marked = firstReactants.filter((row) => row.is_substrate)
  const starting = marked.length ? marked : firstReactants
  const additions = steps.map((step) => {
    const rows = components.filter((row) => stepOf(row) === step && row.role !== 'product'
      && row.role !== 'solvent' && !starting.includes(row))
    const solventNames = [...new Set([
      ...components.filter((row) => stepOf(row) === step && row.role === 'solvent').map((row) => row.name),
      ...solvents.filter((row) => stepOf(row) === step).map((row) => row.name),
    ].filter(Boolean))]
    const condition = conditions.find((row) => stepOf(row) === step)
    const below = joinText([solventNames.join(', '), condition ? joinText([condition.temperature, condition.duration]) : ''])
    return { step, rows, below }
  }).filter((addition) => addition.rows.length > 0 || addition.below)
  return { starting, additions, products: components.filter((row) => row.role === 'product') }
}

/** A molecule of the scheme board (what the UI draws): from the server's drawing or from a table row */
export interface BoardMolecule {
  index?: number | string | null
  /** 'reactant' | 'agent' | 'product' */
  role: string
  smiles: string | null
  valid?: boolean
  component_id?: Id | null
  component_name?: string | null
  compound?: CompoundRef | null
  source?: unknown
  [key: string]: unknown
}

/** A table row as a molecule of the board; without a structure only its name shows */
export function rowMolecule(row: ComponentRow, role: string): BoardMolecule {
  return {
    index: row.id,
    role,
    smiles: row.smiles ?? null,
    valid: Boolean(row.smiles),
    component_id: row.id,
    component_name: row.name,
    compound: row.compound ?? null,
    source: row.source ?? null,
  }
}
