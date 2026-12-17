// Molecules of the stoichiometry added to the drawn scheme (Ketcher's KET) in the order of the table (ported from
// abspace shared/structure-editor/schemeMerge.js, with sameEntity / groupSalts of ComponentLabels.jsx): the
// reactants right of the last reactant (the arrow and what follows it move right as much as needed) and the products
// right of the last one, each with its plus; the molecules already there do not move, except those past the arrow.
// The agents (catalysts, solvents) above the arrow, one over the other. When an agent is wider than the arrow, the
// arrow grows and what is past its head moves right. Without an arrow one is drawn right of the drawing (what is
// there becomes the reactants), or alone when the drawing is empty.
//
// The roles follow the rule of the editor and of the server: centre of the atoms left of the arrow = reactant, right
// = product, in between = agent; between two reactants or two products a plus is needed, otherwise they are one
// molecule (a salt). Two neutral molecules far apart without a plus are two molecules for the editor (groupSalts),
// which adds the plus when it saves (plusesBetweenMolecules, below).
// KET coordinates are chemistry's (y upwards), the same for atoms, arrow and plus.
// The molecules and pluses added arrive selected: they show at once and move together.

// ---------- KET shapes (only what these functions read) ----------
export interface KetPoint {
  x: number
  y: number
  z?: number
  [key: string]: unknown
}
export interface KetAtom {
  label?: string
  location?: number[]
  charge?: number
  selected?: boolean
  [key: string]: unknown
}
export interface KetBond {
  type?: number
  atoms?: number[]
  selected?: boolean
  [key: string]: unknown
}
export interface KetMolecule {
  type?: string
  atoms?: (KetAtom | null)[]
  bonds?: KetBond[]
  stereoFlagPosition?: { x?: number; y?: number; [key: string]: unknown }
  [key: string]: unknown
}
export interface KetNodeData {
  mode?: string
  pos?: KetPoint[]
  position?: KetPoint
  content?: string
  [key: string]: unknown
}
export interface KetNode {
  $ref?: string
  type?: string
  selected?: boolean
  location?: number[]
  prop?: object
  data?: KetNodeData
  [key: string]: unknown
}
export interface KetDoc {
  root?: { nodes?: KetNode[]; [key: string]: unknown }
  [key: string]: unknown
}
type KetDocWithNodes = KetDoc & { root: { nodes: KetNode[] } }

interface Box {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

// ---------- One entity (from ComponentLabels.jsx) ----------

/**
 * Largest distance, in bond lengths, between two neutral fragments of a salt (amine and HCl): between the closest
 * atoms horizontally. The scheme puts them at 1.5 (SALT_GAP of ket_merge.py).
 */
export const SALT_MAX_GAP = 2
/** Two ions (both with a net charge): one salt up to this far apart (28/11; Ungroup puts them farther) */
export const ION_MAX_GAP = 4

export interface EntityBox {
  minX: number
  maxX: number
  minY?: number
  maxY?: number
  charged?: boolean
}

/**
 * One entity (28/11): two pieces of the drawing are one molecule of the scheme — a salt, a catalyst with its ligands
 * (Pd2(dba)3), an amine and its HCl — when they sit side by side on one line (their boxes overlap vertically) with
 * less than SALT_MAX_GAP bond lengths between them, or when they are two ions less than ION_MAX_GAP apart.
 * a and b: { minX, maxX, minY?, maxY?, charged } in model coordinates; unit: the drawing's bond length.
 */
export function sameEntity(a: EntityBox, b: EntityBox, unit = 1): boolean {
  const gapX = Math.max(a.minX, b.minX) - Math.min(a.maxX, b.maxX)
  if (a.charged && b.charged) return gapX <= ION_MAX_GAP * unit
  if (gapX > SALT_MAX_GAP * unit) return false
  if (typeof a.minY !== 'number' || typeof b.minY !== 'number') return true
  const overlapY = Math.min(a.maxY as number, b.maxY as number) - Math.max(a.minY, b.minY)
  return overlapY >= -0.5 * unit
}

/** A fragment of the drawing as groupSalts reads it */
export interface SaltFragment {
  role: string
  centerX: number
  fragment?: unknown
  smiles: string
  charged?: boolean
  minX?: number
  maxX?: number
  minY?: number
  maxY?: number
  box: { left: number; top: number; right: number; bottom: number }
  [key: string]: unknown
}
export type SaltGroup<T extends SaltFragment = SaltFragment> = T & { fragments: unknown[] }

/**
 * Is fragment c, after the group (same role, no "+" between), a piece of the same entity (sameEntity)? Without
 * minX/maxX (model coordinates) Ketcher's rule holds: no "+", one molecule (over the arrow one molecule per fragment).
 */
export function sameSalt(group: Partial<EntityBox>, c: Partial<EntityBox> & { role?: string }, bond = 1): boolean {
  if (typeof group.maxX !== 'number' || typeof c.minX !== 'number') return c.role !== 'agent'
  return sameEntity(group as EntityBox, c as EntityBox, bond)
}

/**
 * Like Ketcher's getSmiles(), fragments of reactants or products with no "+" or arrow between them are one molecule
 * (a salt drawn as two ions), unless they are two molecules apart (sameEntity); since 28/11 the same holds over the
 * arrow (a catalyst with its ligands side by side), where stacked agents stay apart. components are sorted by
 * centerX; plusXs are the "+" positions in the same coordinates; bond is the drawing's bond length.
 */
export function groupSalts<T extends SaltFragment>(components: T[], plusXs: number[] = [], bond = 1): SaltGroup<T>[] {
  const groups = new Map<string, SaltGroup<T>[]>()
  const result: SaltGroup<T>[] = []
  for (const c of components) {
    const slot = c.role === 'agent' ? 0 : plusXs.filter((x) => x < c.centerX).length
    const key = `${c.role}:${slot}`
    // any entity of the same place, not only the last one: an agent stacked in between does not split a catalyst
    const open = groups.get(key) ?? []
    const group = open.find((g) => sameSalt(g, c, bond))
    if (!group) {
      const entry = { ...c, fragments: [c.fragment] } as SaltGroup<T>
      groups.set(key, [...open, entry])
      result.push(entry)
      continue
    }
    group.fragments.push(c.fragment)
    group.smiles = `${group.smiles}.${c.smiles}`
    group.charged = Boolean(group.charged || c.charged)
    if (typeof c.minX === 'number') group.minX = Math.min(group.minX ?? c.minX, c.minX)
    if (typeof c.maxX === 'number') group.maxX = Math.max(group.maxX ?? c.maxX, c.maxX)
    if (typeof c.minY === 'number') group.minY = Math.min(group.minY ?? c.minY, c.minY)
    if (typeof c.maxY === 'number') group.maxY = Math.max(group.maxY ?? c.maxY, c.maxY)
    group.box = {
      left: Math.min(group.box.left, c.box.left),
      top: Math.min(group.box.top, c.box.top),
      right: Math.max(group.box.right, c.box.right),
      bottom: Math.max(group.box.bottom, c.box.bottom),
    }
  }
  return result
}

// ---------- Merge ----------

const PLUS_GAP = 0.8 // from the edge of a molecule to the centre of the plus, in bond lengths
const ARROW_GAP = 1 // from the edge of a molecule to the tip of the arrow
const AGENT_GAP = 0.5 // between the arrow and the first agent, and between two agents
const AGENT_MARGIN = 0.5 // between an agent and the tips of the arrow
const ARROW_LENGTH = 4 // a new arrow

/** Where a stoichiometry row goes in the scheme: catalysts and solvents above the arrow */
export function rowSchemeRole(componentRole: string | null | undefined): 'reactant' | 'agent' | 'product' {
  if (componentRole === 'product') return 'product'
  if (componentRole === 'catalyst' || componentRole === 'solvent') return 'agent'
  return 'reactant'
}

const molAt = (doc: KetDoc, ref: string | undefined): KetMolecule | undefined =>
  (ref ? (doc[ref] as KetMolecule | undefined) : undefined)

function moleculesOf(doc: KetDoc | null | undefined): KetMolecule[] {
  if (!doc) return []
  return (doc.root?.nodes ?? [])
    .filter((node) => node?.$ref && molAt(doc, node.$ref)?.type === 'molecule')
    .map((node) => molAt(doc, node.$ref) as KetMolecule)
}

const atomsOf = (mol: KetMolecule) => (mol.atoms ?? []) as KetAtom[]

function pointsOf(mols: KetMolecule[]): number[][] {
  return mols.flatMap((mol) => atomsOf(mol).map((atom) => atom.location).filter((loc): loc is number[] => Array.isArray(loc)))
}

function boxOf(points: number[][]): Box | null {
  if (!points.length) return null
  const xs = points.map((p) => p[0])
  const ys = points.map((p) => p[1])
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) }
}

const boxOfMol = (mol: KetMolecule) => boxOf(pointsOf([mol])) as Box

function centerOf(mol: KetMolecule): { x: number; y: number } {
  const points = pointsOf([mol])
  return {
    x: points.reduce((sum, p) => sum + p[0], 0) / points.length,
    y: points.reduce((sum, p) => sum + p[1], 0) / points.length,
  }
}

/** The median of the (bond) lengths, null when there is no valid one */
export function medianLength(lengths: number[]): number | null {
  const valid = lengths.filter((length) => length > 1e-6).sort((x, y) => x - y)
  return valid.length ? valid[Math.floor(valid.length / 2)] : null
}

function medianBond(mols: KetMolecule[]): number | null {
  const lengths: number[] = []
  for (const mol of mols) {
    for (const bond of mol.bonds ?? []) {
      const [a, b] = (bond.atoms ?? []).map((id) => mol.atoms?.[id]?.location)
      if (Array.isArray(a) && Array.isArray(b)) lengths.push(Math.hypot(a[0] - b[0], a[1] - b[1]))
    }
  }
  return medianLength(lengths)
}

// The molecule scaled around the origin and then moved; selected: atoms and bonds selected
function moved(mol: KetMolecule, scale: number, dx: number, dy: number, selected = false): KetMolecule {
  const copy = structuredClone(mol)
  for (const atom of atomsOf(copy)) {
    if (Array.isArray(atom.location)) {
      const [x, y, z = 0] = atom.location
      atom.location = [x * scale + dx, y * scale + dy, z]
    }
    if (selected) atom.selected = true
  }
  if (selected) for (const bond of copy.bonds ?? []) bond.selected = true
  const flag = copy.stereoFlagPosition
  if (flag && typeof flag.x === 'number' && typeof flag.y === 'number') {
    copy.stereoFlagPosition = { ...flag, x: flag.x * scale + dx, y: flag.y * scale + dy }
  }
  return copy
}

// Removes the current selection: at the end only the added molecules are selected
function unselect(doc: KetDocWithNodes): void {
  for (const node of doc.root.nodes) delete node.selected
  for (const mol of moleculesOf(doc)) {
    for (const atom of atomsOf(mol)) delete atom.selected
    for (const bond of mol.bonds ?? []) delete bond.selected
  }
}

function freeKey(doc: KetDoc): string {
  let index = 0
  while (doc[`mol${index}`] !== undefined) index += 1
  return `mol${index}`
}

// Moves right by delta everything past x (molecules by the centre of their atoms, as the roles)
function shiftRight(doc: KetDocWithNodes, x: number, delta: number, except: KetNode): void {
  for (const node of doc.root.nodes) {
    if (node === except) continue
    if (node.$ref) {
      const mol = molAt(doc, node.$ref)
      if (mol?.type === 'molecule' && pointsOf([mol]).length && centerOf(mol).x > x) {
        doc[node.$ref] = moved(mol, 1, delta, 0)
      }
    } else if (node.type === 'plus' && Array.isArray(node.location) && node.location[0] > x) {
      node.location = [node.location[0] + delta, ...node.location.slice(1)]
    } else if (node.type === 'text' && node.data?.position && node.data.position.x > x) {
      node.data.position = { ...node.data.position, x: node.data.position.x + delta }
      if (Array.isArray(node.data.pos)) node.data.pos = node.data.pos.map((p) => ({ ...p, x: p.x + delta }))
    } else if ((node.type === 'arrow' || node.type === 'simpleObject') && node.data && Array.isArray(node.data.pos)) {
      if (Math.min(...node.data.pos.map((p) => p.x)) > x) node.data.pos = node.data.pos.map((p) => ({ ...p, x: p.x + delta }))
    }
  }
}

// The pieces of one molecule of the table (a salt, a catalyst with its ligands) side by side on one line,
// ENTITY_GAP bond lengths apart, so that the editor reads them as one entity (sameEntity).
const ENTITY_GAP = 1.2

interface Piece extends Box {
  atoms: KetAtom[]
}

// The connected fragments of a molecule (as Ketcher's fragments, one per component): their atoms, grouped
function connectedGroups(mol: KetMolecule): KetAtom[][] {
  const atoms = mol.atoms ?? []
  const parent = atoms.map((_, index) => index)
  const root = (index: number) => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]]
      index = parent[index]
    }
    return index
  }
  for (const bond of mol.bonds ?? []) {
    const [a, b] = bond.atoms ?? []
    if (atoms[a] && atoms[b]) parent[root(a)] = root(b)
  }
  const members = new Map<number, KetAtom[]>()
  atoms.forEach((atom, index) => {
    if (!Array.isArray(atom?.location)) return
    const key = root(index)
    if (!members.has(key)) members.set(key, [])
    members.get(key)!.push(atom)
  })
  return [...members.values()]
}

/**
 * The pieces of one molecule of the table side by side on one line (28/11). mols: KET molecules at the drawing's
 * scale; returns new ones, the input does not change
 */
export function entityInARow(mols: KetMolecule[], unit = 1): KetMolecule[] {
  const out = mols.map((mol) => structuredClone(mol))
  const pieces: Piece[] = []
  out.forEach((mol) => {
    for (const group of connectedGroups(mol)) {
      const xs = group.map((atom) => (atom.location as number[])[0])
      const ys = group.map((atom) => (atom.location as number[])[1])
      pieces.push({ atoms: group, minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) })
    }
  })
  if (pieces.length < 2) return out
  pieces.sort((a, b) => a.minX - b.minX)
  const axis = (pieces[0].minY + pieces[0].maxY) / 2
  let cursor = pieces[0].maxX + ENTITY_GAP * unit
  for (const piece of pieces.slice(1)) {
    const dx = cursor - piece.minX
    const dy = axis - (piece.minY + piece.maxY) / 2
    for (const atom of piece.atoms) {
      const location = atom.location as number[]
      atom.location = [location[0] + dx, location[1] + dy, location[2] ?? 0]
    }
    cursor += piece.maxX - piece.minX + ENTITY_GAP * unit
  }
  return out
}

/** A molecule to add: its role in the scheme and its KET (its coordinates; several fragments stay together) */
export interface SchemeAddition {
  role: string
  ket: KetDoc | null | undefined
}

interface Block {
  role: string
  mols: KetMolecule[]
  box: Box
}

/**
 * drawing: the KET of the drawing (object, null when empty); additions: [{ role: 'reactant' | 'agent' | 'product',
 * ket }] with the KET of each molecule. Returns the new KET; the starting drawing does not change.
 */
export function addToReactionKet(drawing: KetDoc | null | undefined, additions: SchemeAddition[]): KetDoc {
  const doc = (drawing ? structuredClone(drawing) : {}) as KetDocWithNodes
  doc.root = { ...doc.root, nodes: [...(doc.root?.nodes ?? [])] }
  unselect(doc)

  const existing = moleculesOf(doc).filter((mol) => pointsOf([mol]).length)
  const unit = medianBond(existing) ?? 1 // the bond length of the drawing (1 in Ketcher)

  let arrow = doc.root.nodes.find((node) => node.type === 'arrow' && (node.data?.pos?.length ?? 0) >= 2)
  if (!arrow) {
    const box = boxOf(pointsOf(existing))
    const y = box ? (box.minY + box.maxY) / 2 : 0
    const x = box ? box.maxX + ARROW_GAP * unit : 0
    arrow = { type: 'arrow', data: { mode: 'open-angle', pos: [{ x, y, z: 0 }, { x: x + ARROW_LENGTH * unit, y, z: 0 }] } }
    doc.root.nodes.push(arrow)
  }
  const ends = arrow.data!.pos!
  let low = Math.min(ends[0].x, ends[1].x)
  let high = Math.max(ends[0].x, ends[1].x)
  const axis = (ends[0].y + ends[1].y) / 2

  const placed: Record<string, KetMolecule[]> = { reactant: [], agent: [], product: [] }
  for (const mol of existing) {
    const { x } = centerOf(mol)
    placed[x < low ? 'reactant' : x > high ? 'product' : 'agent'].push(mol)
  }

  // Each molecule at the drawing's scale, still around the origin
  const blocks = additions
    .map(({ role, ket }) => {
      const mols = moleculesOf(ket).filter((mol) => pointsOf([mol]).length)
      const own = medianBond(mols)
      const scale = own ? unit / own : 1
      // A row with several pieces (a salt, Pd2(dba)3) is one entity: its pieces side by side (28/11)
      const scaled = entityInARow(mols.map((mol) => moved(mol, scale, 0, 0)), unit)
      return { role: placed[role] ? role : 'reactant', mols: scaled, box: boxOf(pointsOf(scaled)) }
    })
    .filter((block): block is Block => Boolean(block.box))

  const put = (block: Block, dx: number, dy: number) => {
    const added = block.mols.map((mol) => moved(mol, 1, dx, dy, true))
    for (const mol of added) {
      const key = freeKey(doc)
      doc[key] = mol
      doc.root.nodes.push({ $ref: key })
    }
    placed[block.role].push(...added)
  }
  const plus = (x: number) => doc.root.nodes.push({ type: 'plus', location: [x, axis, 0], prop: {}, selected: true })
  const middleY = (box: Box) => (box.minY + box.maxY) / 2

  for (const block of blocks.filter((b) => b.role === 'agent')) {
    const needed = block.box.maxX - block.box.minX + 2 * AGENT_MARGIN * unit
    if (high - low < needed) {
      const delta = needed - (high - low)
      shiftRight(doc, high, delta, arrow)
      const head = ends[0].x > ends[1].x ? 0 : 1
      ends[head] = { ...ends[head], x: ends[head].x + delta }
      high += delta
      placed.product = moleculesOf(doc).filter((mol) => pointsOf([mol]).length && centerOf(mol).x > high)
    }
    const above = placed.agent.filter((mol) => centerOf(mol).y >= axis)
    const top = Math.max(axis, ...above.map((mol) => boxOfMol(mol).maxY))
    put(block, (low + high) / 2 - (block.box.minX + block.box.maxX) / 2, top + AGENT_GAP * unit - block.box.minY)
  }

  // A reactant goes after the last one, in the order of the table: the arrow and what follows it move right as much
  // as the new molecule needs
  for (const block of blocks.filter((b) => b.role === 'reactant')) {
    const rights = placed.reactant.map((mol) => boxOfMol(mol).maxX)
    if (!rights.length) {
      put(block, low - ARROW_GAP * unit - block.box.maxX, axis - middleY(block.box))
      continue
    }
    const last = Math.max(...rights)
    const x = last + PLUS_GAP * unit
    const left = x + PLUS_GAP * unit
    const delta = left + (block.box.maxX - block.box.minX) + ARROW_GAP * unit - low
    if (delta > 0) {
      shiftRight(doc, last, delta, arrow)
      for (const i of [0, 1]) ends[i] = { ...ends[i], x: ends[i].x + delta }
      low += delta
      high += delta
      const others = moleculesOf(doc).filter((mol) => pointsOf([mol]).length && centerOf(mol).x > last)
      placed.agent = others.filter((mol) => centerOf(mol).x <= high)
      placed.product = others.filter((mol) => centerOf(mol).x > high)
    }
    plus(x)
    put(block, left - block.box.minX, axis - middleY(block.box))
  }

  for (const block of blocks.filter((b) => b.role === 'product')) {
    const rights = placed.product.map((mol) => boxOfMol(mol).maxX)
    let left = high + ARROW_GAP * unit
    if (rights.length) {
      const x = Math.max(...rights) + PLUS_GAP * unit
      plus(x)
      left = x + PLUS_GAP * unit
    }
    put(block, left - block.box.minX, axis - middleY(block.box))
  }

  return doc
}

interface Fragment extends Box {
  centerX: number
  charged: boolean
}

// The connected fragments of the KET's molecules (as Ketcher's fragments, one per component): smallest, largest and
// mean x of the atoms, and whether they have a net charge
function fragmentsOf(doc: KetDoc): Fragment[] {
  const result: Fragment[] = []
  for (const mol of moleculesOf(doc)) {
    for (const group of connectedGroups(mol)) {
      const xs = group.map((atom) => (atom.location as number[])[0])
      const ys = group.map((atom) => (atom.location as number[])[1])
      result.push({
        minX: Math.min(...xs),
        maxX: Math.max(...xs),
        minY: Math.min(...ys),
        maxY: Math.max(...ys),
        centerX: xs.reduce((sum, x) => sum + x, 0) / xs.length,
        charged: group.reduce((sum, atom) => sum + (Number(atom.charge) || 0), 0) !== 0,
      })
    }
  }
  return result
}

/**
 * The "+" missing between two reactants (or two products) drawn without one: groupSalts (the R1, R2 labels and the
 * check) already keeps them apart, but Indigo (the saved SMILES) and the server would read them as a salt without
 * the "+". It goes half way between the two molecules, on the axis of the arrow. Returns { doc, added } with the new
 * KET, or null when no "+" is missing; the drawing does not change.
 */
export function plusesBetweenMolecules(drawing: KetDoc | null | undefined): { doc: KetDoc; added: number } | null {
  const nodes = drawing?.root?.nodes ?? []
  const arrow = nodes.find((node) => node?.type === 'arrow' && (node.data?.pos?.length ?? 0) >= 2)
  if (!arrow || !drawing) return null
  const ends = arrow.data!.pos!
  const low = Math.min(ends[0].x, ends[1].x)
  const high = Math.max(ends[0].x, ends[1].x)
  const axis = (ends[0].y + ends[1].y) / 2
  const plusXs = nodes.filter((node) => node?.type === 'plus' && Array.isArray(node.location)).map((node) => (node.location as number[])[0])
  const fragments = fragmentsOf(drawing)
    .map((fragment, index) => ({
      ...fragment,
      fragment: index,
      smiles: '',
      role: fragment.centerX < low ? 'reactant' : fragment.centerX > high ? 'product' : 'agent',
      box: { left: fragment.minX, top: 0, right: fragment.maxX, bottom: 0 },
    }))
    .sort((a, b) => a.centerX - b.centerX)
  const molecules = groupSalts(fragments, plusXs, medianBond(moleculesOf(drawing)) ?? 1)
  const slot = (x: number) => plusXs.filter((plusX) => plusX < x).length
  const xs: number[] = []
  for (let i = 1; i < molecules.length; i += 1) {
    const [before, after] = [molecules[i - 1], molecules[i]]
    if (before.role !== 'agent' && before.role === after.role && slot(before.centerX) === slot(after.centerX)) {
      xs.push((before.maxX + after.minX) / 2)
    }
  }
  if (!xs.length) return null
  const doc = structuredClone(drawing) as KetDocWithNodes
  for (const x of xs) doc.root.nodes.push({ type: 'plus', location: [x, axis, 0], prop: {} })
  return { doc, added: xs.length }
}

// ---------- Clean up (since 25/11): the molecules in a row, their drawing untouched ----------
// Every molecule keeps its geometry (bonds, angles, size); only where it is changes: reactants on the left of the
// arrow, one after the other on the arrow's line with a "+" between them, the products after the arrow, the agents
// stacked above it (the arrow is as long as the widest of them). A salt stays together: ions, or fragments closer
// than SALT_MAX_GAP bond lengths (amine and HCl) with no "+" between them, as groupSalts says. Without an arrow
// the molecules go in a row. Returns the new KET; the input does not change.
// Clean up leaves more room than a merge (27/11): between the molecules, around the "+" and the arrow, in bond lengths
const ROW_GAP = 3 // between two molecules without an arrow
const CLEAN_PLUS_GAP = 1.6 // from the edge of a molecule to the centre of a "+"
const CLEAN_ARROW_GAP = 2 // from the edge of a molecule to an end of the arrow
const CLEAN_AGENT_GAP = 0.9 // between the arrow and the first agent, and between two agents
const CLEAN_AGENT_MARGIN = 1 // between an agent and the ends of the arrow
const CLEAN_ARROW_LENGTH = 5.5 // the shortest arrow

function chargeOf(mol: KetMolecule): number {
  return atomsOf(mol).reduce((sum, atom) => sum + (Number(atom?.charge) || 0), 0)
}

interface CleanItem {
  node: KetNode
  box: Box
  x: number
  ion: boolean
}
interface CleanBlock {
  items: CleanItem[]
  box: Box
  ion: boolean
}

/** Clean up: the molecules in a row around the arrow, each with its own drawing (see above) */
export function arrangeKet<T extends KetDoc | null | undefined>(drawing: T): T {
  if (!drawing?.root) return drawing
  const doc = structuredClone(drawing) as KetDocWithNodes
  doc.root.nodes = [...(doc.root.nodes ?? [])]
  unselect(doc)
  const refs = doc.root.nodes.filter((node) => node?.$ref && molAt(doc, node.$ref)?.type === 'molecule'
    && pointsOf([molAt(doc, node.$ref) as KetMolecule]).length)
  if (!refs.length) return doc as T
  const molOf = (node: KetNode) => molAt(doc, node.$ref) as KetMolecule
  const unit = medianBond(refs.map(molOf)) ?? 1
  const arrow = doc.root.nodes.find((node) => node.type === 'arrow' && (node.data?.pos?.length ?? 0) >= 2)
  const oldPluses = doc.root.nodes.filter((node) => node.type === 'plus' && Array.isArray(node.location))
    .map((node) => (node.location as number[])[0])
  doc.root.nodes = doc.root.nodes.filter((node) => node.type !== 'plus')

  const item = (node: KetNode): CleanItem => {
    const mol = molOf(node)
    return { node, box: boxOfMol(mol), x: centerOf(mol).x, ion: chargeOf(mol) !== 0 }
  }
  const items = refs.map(item).sort((a, b) => a.x - b.x)
  // Blocks: one molecule, or the ions of a salt (next to each other, no "+" between them)
  const blocksOf = (list: CleanItem[]) => {
    const blocks: CleanBlock[] = []
    for (const it of list) {
      const last = blocks.at(-1)
      const slot = (x: number) => oldPluses.filter((p) => p < x).length
      // one entity: a salt, a catalyst with its ligands side by side, as groupSalts of the labels (sameEntity);
      // agents stacked over the arrow stay apart
      const entity = last && sameEntity({ ...last.box, charged: last.ion }, { ...it.box, charged: it.ion }, unit)
      if (last && slot(it.x) === slot(last.items.at(-1)!.x) && entity) {
        last.items.push(it)
        last.box = {
          minX: Math.min(last.box.minX, it.box.minX), maxX: Math.max(last.box.maxX, it.box.maxX),
          minY: Math.min(last.box.minY, it.box.minY), maxY: Math.max(last.box.maxY, it.box.maxY),
        }
      } else {
        blocks.push({ items: [it], box: { ...it.box }, ion: it.ion })
      }
    }
    return blocks
  }
  const shift = (block: CleanBlock, dx: number, dy: number) => {
    for (const { node } of block.items) doc[node.$ref as string] = moved(molOf(node), 1, dx, dy)
  }
  const width = (box: Box) => box.maxX - box.minX
  const middleY = (box: Box) => (box.minY + box.maxY) / 2
  const plus = (x: number, y: number) => doc.root.nodes.push({ type: 'plus', location: [x, y, 0], prop: {} })

  if (!arrow) {
    const axis = items.reduce((sum, it) => sum + middleY(it.box), 0) / items.length
    let cursor = items[0].box.minX
    for (const block of blocksOf(items)) {
      shift(block, cursor - block.box.minX, axis - middleY(block.box))
      cursor += width(block.box) + ROW_GAP * unit
    }
    return doc as T
  }

  const data = arrow.data as KetNodeData & { pos: KetPoint[] }
  const ends = data.pos
  const low = Math.min(ends[0].x, ends[1].x)
  const high = Math.max(ends[0].x, ends[1].x)
  const axis = (ends[0].y + ends[1].y) / 2
  const pointsRight = ends[1].x >= ends[0].x
  const reactants = blocksOf(items.filter((it) => it.x < low))
  const agents = blocksOf(items.filter((it) => it.x >= low && it.x <= high))
  const products = blocksOf(items.filter((it) => it.x > high))

  // A row of blocks from x, with a "+" between two of them; returns where the row ends
  const row = (blocks: CleanBlock[], x: number) => {
    let cursor = x
    blocks.forEach((block, i) => {
      if (i > 0) {
        plus(cursor + CLEAN_PLUS_GAP * unit, axis)
        cursor += 2 * CLEAN_PLUS_GAP * unit
      }
      shift(block, cursor - block.box.minX, axis - middleY(block.box))
      cursor += width(block.box)
    })
    return cursor
  }
  const start = reactants.length ? Math.min(...reactants.map((b) => b.box.minX)) : low - CLEAN_ARROW_GAP * unit
  const tail = reactants.length ? row(reactants, start) + CLEAN_ARROW_GAP * unit : low
  const widest = Math.max(0, ...agents.map((b) => width(b.box)))
  const length = Math.max(CLEAN_ARROW_LENGTH * unit, widest + 2 * CLEAN_AGENT_MARGIN * unit)
  const head = tail + length
  data.pos = pointsRight
    ? [{ ...ends[0], x: tail, y: axis }, { ...ends[1], x: head, y: axis }]
    : [{ ...ends[0], x: head, y: axis }, { ...ends[1], x: tail, y: axis }]
  let top = axis
  for (const block of agents) {
    shift(block, (tail + head) / 2 - (block.box.minX + block.box.maxX) / 2, top + CLEAN_AGENT_GAP * unit - block.box.minY)
    top += CLEAN_AGENT_GAP * unit + (block.box.maxY - block.box.minY)
  }
  row(products, head + CLEAN_ARROW_GAP * unit)
  return doc as T
}
