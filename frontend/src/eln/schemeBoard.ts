// The board of the scheme read together with the tables (ported from abspace schemeBoard.js): every row of
// reactants, products, solvents and conditions is in the scheme, as its eye button says:
//   scheme_display: 'structure' | 'text' (null = the structure when there is one, otherwise the name);
//   scheme_place:   'side' (left for a reagent, right for a product) | 'above' | 'below' the arrow | 'hidden'
//                   (null = where it is drawn, otherwise catalysts above, solvents and conditions below).
// Returns { left, above, below, right }: lists of items, { key, kind: 'molecule', molecule } or
// { key, kind: 'text', text }, in the order of the tables.
import { COMMON_SOLVENTS } from './commonSolvents'
import { rowMolecule, type BoardMolecule } from './schemeChain'
import { mixtureText, ratioParts } from './solventMaths'
import type { ComponentRow, ConditionRow, SolventRow } from './types'

const stepOf = (row: { step?: number | null }) => row.step ?? 1

export const SCHEME_PLACES = [
  { value: 'side', label: 'Beside the arrow' },
  { value: 'above', label: 'Above the arrow' },
  { value: 'below', label: 'Below the arrow' },
  { value: 'hidden', label: 'Not in the scheme' },
]
export const SCHEME_DISPLAYS = [
  { value: 'structure', label: 'Structure' },
  { value: 'text', label: 'Text' },
]

export interface MoleculeItem {
  key: string
  kind: 'molecule'
  molecule: BoardMolecule
  /** a solvent's molecule: no row of the stoichiometry */
  solvent?: boolean
  /** a solvent drawn in the editor: the molecule of the drawing */
  drawn?: BoardMolecule | null
}
export interface TextItem {
  key: string
  kind: 'text'
  text: string
}
export type BoardItem = MoleculeItem | TextItem

export interface Board {
  left: BoardItem[]
  above: BoardItem[]
  below: BoardItem[]
  right: BoardItem[]
}

export interface SequentialBoard {
  left: BoardItem[]
  right: BoardItem[]
  steps: { step: number; above: BoardItem[]; below: BoardItem[] }[]
}

type AnyRow = ComponentRow | SolventRow

/** Where a table row goes when its eye button was not used. drawnRole: the role of its molecule in the drawing */
export function defaultPlace(row: ComponentRow, kind: 'component' | 'solvent' | 'condition' = 'component',
  drawnRole: string | null = null): string {
  if (kind === 'solvent') return drawnRole === 'agent' ? 'above' : 'below'
  if (kind === 'condition') return 'below'
  if (drawnRole) return drawnRole === 'agent' ? 'above' : 'side'
  if (row.role === 'catalyst') return 'above'
  if (row.role === 'solvent') return 'below'
  return 'side'
}

export const rowSmiles = (row: AnyRow): string | null => row.smiles || row.compound?.smiles || null

/** The text of a row in the scheme (30/11): the label written for a catalyst, else its name */
export const rowText = (row: AnyRow): string => (typeof row.scheme_label === 'string' ? row.scheme_label.trim() : '')
  || (row.name as string)

export interface SchemeLabel {
  text: string
  /** 'left' | 'right' | 'above' | 'below' */
  place: string
}

/**
 * A row shown as text in the drawing of the editor (30/11): { text, place: 'left' | 'right' | 'above' | 'below' },
 * or null (not text, hidden, a solvent row, a row with neither a structure nor the catalyst box)
 */
export function rowLabel(row: ComponentRow): SchemeLabel | null {
  if (row.scheme_display !== 'text' || row.scheme_place === 'hidden' || row.role === 'solvent') return null
  if (!rowSmiles(row) && row.role !== 'catalyst') return null
  const text = rowText(row)
  if (!text) return null
  const place = row.scheme_place === 'above' || row.scheme_place === 'below' ? row.scheme_place
    : row.scheme_place == null && row.role === 'catalyst' ? 'above'
      : row.role === 'product' ? 'right' : 'left'
  return { text, place }
}

// The molecule of a row in the drawing of the editor, as its eye button says (29/11, as _scheme_role on the server):
// { smiles, role: 'reactant' | 'agent' | 'product' }, or null when it is not drawn (no structure, a solvent row,
// shown as text or not at all)
const DRAWN_ROLES: Record<string, string> = { reactant: 'reactant', catalyst: 'agent', product: 'product' }
export function rowDrawn(row: ComponentRow): { smiles: string; role: string } | null {
  const smiles = rowSmiles(row)
  let role = row.role != null ? DRAWN_ROLES[row.role] : undefined
  if (!smiles || !role || row.scheme_display === 'text' || row.scheme_place === 'hidden') return null
  if (row.scheme_place === 'above' || row.scheme_place === 'below') role = 'agent'
  else if (row.scheme_place === 'side') role = row.role === 'product' ? 'product' : 'reactant'
  return { smiles, role }
}

/** The text of a conditions row: temperature, time and (30/11) the Others column (a wavelength, the atmosphere…) */
export function conditionText(condition: ConditionRow): string {
  return [condition.temperature, condition.duration, condition.info].map((part) => part?.trim()).filter(Boolean).join(', ')
}

function solventText(solvent: SolventRow): string {
  return solvent.ratio ? `${solvent.name} (${solvent.ratio})` : (solvent.name as string)
}

// The solvents of a step written as text: the rows of a mixture (two or more with a ratio, since 27/11) become one
// text "DCM/MeOH (4:1)", where its first row is; the others are left out. Returns (row) => text, or null to skip it
function solventTexts(solvents: SolventRow[]): (row: SolventRow) => string | null {
  const byStep = new Map<number, SolventRow[]>()
  for (const row of solvents) {
    const step = row.step ?? 1
    byStep.set(step, [...(byStep.get(step) ?? []), row])
  }
  return (row) => {
    const rows = (byStep.get(row.step ?? 1) ?? []).filter((r) => r.scheme_display !== 'structure' && r.scheme_place !== 'hidden')
    const mix = mixtureText(rows)
    if (!mix || ratioParts(row.ratio) === null || !row.name) return solventText(row)
    const first = rows.find((r) => r.name && ratioParts(r.ratio) !== null)
    return first === row ? mix : null
  }
}

const textKey = (text: string | null | undefined) => (text ?? '').replace(/[\s\-_,.]/g, '').toLowerCase()

/**
 * The pieces of a text typed at the arrow, as the server reads them (scheme_sync.parse_arrow_text): split on
 * semicolons, new lines and the commas between words (not 1,4-Dioxane), and a mixture "THF/H2O" in its solvents
 */
export function typedPieces(...texts: (string | null | undefined)[]): Set<string> {
  const pieces = new Set<string>()
  for (const text of texts) {
    for (const piece of (text ?? '').split(/[;\n]+|,(?=\s)|(?<=\W),|,(?=\W)|,$/)) {
      const clean = piece.trim().replace(/\s*\(?\s*\d+(?:[.,]\d+)?(?:\s*:\s*\d+(?:[.,]\d+)?)+\s*\)?$/, '')
      if (!clean) continue
      pieces.add(textKey(clean))
      for (const part of clean.split('/')) pieces.add(textKey(part))
    }
  }
  return pieces
}

// A solvent of the table already written at the arrow (by its name or its full name: DCM, Dichloromethane)
function solventTyped(solvent: SolventRow, pieces: Set<string>): boolean {
  const known = COMMON_SOLVENTS.find((c) => [c.value, c.label].some((n) => textKey(n) === textKey(solvent.name)))
  const names = known ? [known.value, known.label] : [solvent.name]
  return names.some((n) => pieces.has(textKey(n)))
}

// The parts of a conditions row written in the scheme: temperature, time and Others (30/11), less those already typed
// at the arrow (unless the eye of the row placed it)
function conditionParts(row: ConditionRow, typed: Set<string>): string[] {
  return [row.temperature, row.duration, row.info].map((part) => part?.trim())
    .filter((part): part is string => Boolean(part) && Boolean(row.scheme_place || !typed.has(textKey(part))))
}

/**
 * A conditions row in the drawing of the editor (30/11), as text under (or over) the arrow: { text, place } or null.
 * typed: typedPieces of the arrow texts
 */
export function conditionLabel(row: ConditionRow, typed: Set<string> = new Set()): SchemeLabel | null {
  if (row.scheme_place === 'hidden') return null
  const text = conditionParts(row, typed).join(', ')
  return text ? { text, place: row.scheme_place === 'above' ? 'above' : 'below' } : null
}

// Something of the board for a row: its molecule (drawn, or from its SMILES) or its name. A solvent's molecule is
// no row of the stoichiometry (component_id null) and is marked solvent: the board does not say "not in stoichiometry"
function rowItem(row: AnyRow, display: string | null | undefined, molecule: BoardMolecule | null | undefined, role: string,
  solvent = false): BoardItem {
  const own = rowSmiles(row)
    ? { ...rowMolecule({ ...row, smiles: rowSmiles(row) } as ComponentRow, role), ...(solvent ? { component_id: null, compound: null } : {}) }
    : null
  const structure = molecule ?? own
  if (solvent && display !== 'text' && structure) {
    // named as in the solvents table (drawn, the molecule would show its formula); drawn: the molecule of the drawing
    return { key: `solvent-${row.id}`, kind: 'molecule', molecule: { ...structure, component_name: row.name }, solvent: true, drawn: molecule }
  }
  if (display !== 'text' && structure && (structure.valid || structure.smiles)) {
    return { key: `row-${row.id}`, kind: 'molecule', molecule: structure }
  }
  return { key: `row-${row.id}`, kind: 'text', text: rowText(row) }
}

/**
 * Single-step reaction. molecules: those of the drawing (server scheme), each with its component_id when it is the
 * row of a table; aboveText, belowText: what is typed at the arrow in the editor (shown after the tables)
 */
export function buildBoard({ components = [], solvents = [], conditions = [], molecules = [], aboveText = '', belowText = '' }: {
  components?: ComponentRow[]
  solvents?: SolventRow[]
  conditions?: ConditionRow[]
  molecules?: BoardMolecule[]
  aboveText?: string | null
  belowText?: string | null
}): Board {
  const board: Board = { left: [], above: [], below: [], right: [] }
  const used = new Set<BoardMolecule>()
  // What is typed at the arrow is shown as typed: the solvents, temperatures and times of the tables it already
  // names are not written a second time
  const typed = typedPieces(aboveText, belowText)
  const put = (place: string, side: 'left' | 'right', item: BoardItem) => {
    if (place === 'hidden') return
    if (place === 'above') board.above.push(item)
    else if (place === 'below') board.below.push(item)
    else board[side].push(item)
  }

  // Molecules of the drawing that no row claims (not a solvent of the table either): a row with no structure may be
  // one of them (an imported drawing, rows written by name), so on that side it is written only if its eye says so
  const solventSmiles = new Set(solvents.map(rowSmiles).filter(Boolean))
  const unclaimed = new Set(molecules
    .filter((m) => m.component_id == null && !solventSmiles.has(m.smiles))
    .map((m) => m.role))
  const drawnSideOf = (row: ComponentRow) => (row.role === 'product' ? 'product' : row.role === 'catalyst' ? 'agent' : 'reactant')

  for (const row of components) {
    const molecule = molecules.find((m) => m.component_id === row.id && !used.has(m))
    if (molecule) used.add(molecule)
    const chosen = row.scheme_place != null || row.scheme_display != null
    if (!molecule && !rowSmiles(row) && !chosen && unclaimed.has(drawnSideOf(row))) continue
    const place = row.scheme_place ?? defaultPlace(row, 'component', molecule?.role)
    const productSide = molecule && !row.scheme_place ? molecule.role === 'product' : row.role === 'product'
    put(place, productSide ? 'right' : 'left', rowItem(row, row.scheme_display, molecule, row.role === 'product' ? 'product' : 'reactant'))
  }

  // A solvent drawn in the editor is the molecule of its row (same structure)
  const textOf = solventTexts(solvents)
  for (const row of solvents) {
    const smiles = rowSmiles(row)
    const molecule = smiles ? molecules.find((m) => !used.has(m) && m.component_id == null && m.smiles === smiles) : null
    if (molecule) used.add(molecule)
    const place = row.scheme_place ?? defaultPlace(row as ComponentRow, 'solvent', molecule?.role)
    const display = row.scheme_display ?? (molecule ? 'structure' : 'text')
    if (display === 'text' && !row.scheme_place && solventTyped(row, typed)) continue
    if (display === 'text' && textOf(row) === null) continue // in the text of its mixture
    const item: BoardItem = display === 'text'
      ? { key: `solvent-${row.id}`, kind: 'text', text: textOf(row) as string }
      : { ...rowItem(row, display, molecule, 'agent', true), key: `solvent-${row.id}` }
    put(place === 'side' ? 'above' : place, 'left', item)
  }

  // Molecules of the drawing that are no row of the tables stay where they are drawn
  molecules.forEach((m) => {
    if (used.has(m)) return
    const item: BoardItem = { key: `mol-${m.index}`, kind: 'molecule', molecule: m }
    if (m.role === 'agent') board.above.push(item)
    else board[m.role === 'product' ? 'right' : 'left'].push(item)
  })

  for (const row of conditions) {
    const text = conditionParts(row, typed).join(', ')
    if (!text) continue
    const place = row.scheme_place ?? 'below'
    put(place === 'side' ? 'below' : place, 'left', { key: `condition-${row.id}`, kind: 'text', text })
  }
  if (aboveText?.trim()) board.above.push({ key: 'typed-above', kind: 'text', text: aboveText.trim() })
  if (belowText?.trim()) board.below.push({ key: 'typed-below', kind: 'text', text: belowText.trim() })
  return board
}

/**
 * True when the board differs from the drawing saved in the editor (rows written as text, moved or hidden, rows
 * with no structure): printed from the board, not from the server's image of the drawing
 */
export function boardDiffersFromDrawing(board: Board, molecules: BoardMolecule[] = []): boolean {
  const source = (item: BoardItem) => (item.kind === 'molecule' ? item.drawn ?? item.molecule : undefined)
  const drawn = (item: BoardItem) => item.kind === 'molecule' && molecules.includes(source(item) as BoardMolecule)
  const all = [...board.left, ...board.right]
  return all.some((item) => !drawn(item))
    || board.above.some((item) => item.kind === 'molecule' && !drawn(item))
    || molecules.some((m) => !all.concat(board.above).some((item) => source(item) === m))
}

/**
 * Reaction in several additions (one arrow, the reagents of each step after its number): the starting materials
 * on the left (the limiting reactant of the first step, or all its reactants), the products on the right, the
 * other rows over the arrow and the solvents and conditions under it, each with the number of its step.
 * Returns { left, right, steps: [{ step, above, below }] } with items as buildBoard.
 */
export function buildSequentialBoard(components: ComponentRow[] = [], solvents: SolventRow[] = [],
  conditions: ConditionRow[] = []): SequentialBoard {
  const steps = [...new Set([...components, ...solvents, ...conditions].map(stepOf))].sort((a, b) => a - b)
  const first = steps[0] ?? 1
  const firstReactants = components.filter((row) => stepOf(row) === first && row.role === 'reactant')
  const marked = firstReactants.filter((row) => row.is_substrate)
  const starting = new Set(marked.length ? marked : firstReactants)
  const board: SequentialBoard = { left: [], right: [], steps: steps.map((step) => ({ step, above: [], below: [] })) }
  const stepEntry = (row: { step?: number | null }) => board.steps.find((s) => s.step === stepOf(row))!

  for (const row of components) {
    const fallback = row.role === 'product' || starting.has(row) ? 'side' : row.role === 'solvent' ? 'below' : 'above'
    const place = row.scheme_place ?? fallback
    if (place === 'hidden') continue
    const item = rowItem(row, row.scheme_display, null, row.role === 'product' ? 'product' : 'reactant')
    if (place === 'side') board[row.role === 'product' ? 'right' : 'left'].push(item)
    else stepEntry(row)[place as 'above' | 'below'].push(item)
  }
  const textOf = solventTexts(solvents)
  for (const row of solvents) {
    const place = row.scheme_place ?? 'below'
    if (place === 'hidden') continue
    if (row.scheme_display !== 'structure' && textOf(row) === null) continue // in the text of its mixture
    const item: BoardItem = row.scheme_display === 'structure'
      ? { ...rowItem(row, 'structure', null, 'agent', true), key: `solvent-${row.id}` }
      : { key: `solvent-${row.id}`, kind: 'text', text: textOf(row) as string }
    stepEntry(row)[place === 'above' ? 'above' : 'below'].push(item)
  }
  for (const row of conditions) {
    const text = conditionText(row)
    const place = row.scheme_place ?? 'below'
    if (!text || place === 'hidden') continue
    stepEntry(row)[place === 'above' ? 'above' : 'below'].push({ key: `condition-${row.id}`, kind: 'text', text })
  }
  board.steps = board.steps.filter((s) => s.above.length || s.below.length)
  return board
}
