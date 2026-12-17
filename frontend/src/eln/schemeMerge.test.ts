import { expect, test } from 'vitest'
/* eslint-disable @typescript-eslint/no-explicit-any -- KET fixtures are free-form JSON, as in abspace's tests */
import * as merge from './schemeMerge'

const { rowSchemeRole } = merge
const addToReactionKet = merge.addToReactionKet as (drawing: any, additions: any[]) => any
const entityInARow = merge.entityInARow as (mols: any[], unit?: number) => any[]
const plusesBetweenMolecules = merge.plusesBetweenMolecules as (drawing: any) => any

// Una molecola KET: atomi in fila orizzontale, a passo bond, centrata in (x, y)
function chain(n: number, { x = 0, y = 0, bond = 1 } = {}): any {
  const atoms = Array.from({ length: n }, (_: any, i: any) => ({ label: 'C', location: [x + (i - (n - 1) / 2) * bond, y, 0] }))
  const bonds = atoms.slice(1).map((_: any, i: any) => ({ type: 1, atoms: [i, i + 1] }))
  return { type: 'molecule', atoms, bonds }
}
const alone = (mol: any) => ({ root: { nodes: [{ $ref: 'mol0' }] }, mol0: mol })
const arrowNode = (from: number, to: number, y = 0) => ({ type: 'arrow', data: { mode: 'open-angle', pos: [{ x: from, y, z: 0 }, { x: to, y, z: 0 }] } })

const xs = (mol: any): number[] => mol.atoms.map((atom: any) => atom.location[0])
const box = (mol: any) => ({ minX: Math.min(...xs(mol)), maxX: Math.max(...xs(mol)) })
const centerX = (mol: any) => xs(mol).reduce((sum: any, x: any) => sum + x, 0) / mol.atoms.length
const molecules = (doc: any): any[] => doc.root.nodes.filter((node: any) => node.$ref).map((node: any) => doc[node.$ref])
const pluses = (doc: any): any[] => doc.root.nodes.filter((node: any) => node.type === 'plus')
const arrows = (doc: any): any[] => doc.root.nodes.filter((node: any) => node.type === 'arrow')

// Il ruolo come lo vedono l'editor e il server: il centro degli atomi rispetto alla freccia
function roles(doc: any) {
  const [low, high] = arrows(doc)[0].data.pos.map((p: any) => p.x).sort((a: any, b: any) => a - b)
  return molecules(doc).map((mol: any) => (centerX(mol) < low ? 'reactant' : centerX(mol) > high ? 'product' : 'agent'))
}

test('the role of a stoichiometry row in the scheme: catalysts and solvents above the arrow', () => {
  expect(rowSchemeRole('reactant')).toBe('reactant')
  expect(rowSchemeRole('product')).toBe('product')
  expect(rowSchemeRole('catalyst')).toBe('agent')
  expect(rowSchemeRole('solvent')).toBe('agent')
  expect(rowSchemeRole(undefined)).toBe('reactant')
})

test('empty drawing: an arrow, reactants on the left in their order with a plus, the catalyst above, the product on the right', () => {
  const doc = addToReactionKet(null, [
    { role: 'reactant', ket: alone(chain(3)) },
    { role: 'reactant', ket: alone(chain(2)) },
    { role: 'agent', ket: alone(chain(2)) },
    { role: 'product', ket: alone(chain(4)) },
  ])
  expect(arrows(doc)).toHaveLength(1)
  // Agents first, then reactants and products (each from the arrow outwards)
  expect(roles(doc)).toEqual(['agent', 'reactant', 'reactant', 'product'])
  const [agent, first, second, product] = molecules(doc)
  // One plus, between the two reactants, in the order they were added; none next to the arrow
  expect(pluses(doc)).toHaveLength(1)
  const plusX = pluses(doc)[0].location[0]
  expect(box(first).maxX).toBeLessThan(plusX)
  expect(plusX).toBeLessThan(box(second).minX)
  expect(box(second).maxX + 1).toBeCloseTo(Math.min(...arrows(doc)[0].data.pos.map((p: any) => p.x)))
  // On the axis of the arrow, the catalyst above it
  const axis = arrows(doc)[0].data.pos[0].y
  expect(first.atoms.every((atom: any) => atom.location[1] === axis)).toBe(true)
  expect(Math.min(...agent.atoms.map((atom: any) => atom.location[1]))).toBeGreaterThan(axis)
  expect(box(product).minX).toBeGreaterThan(arrows(doc)[0].data.pos[1].x)
  // What was added arrives selected: it shows and moves together
  expect(molecules(doc).every((mol: any) => mol.atoms.every((a: any) => a.selected) && mol.bonds.every((b: any) => b.selected))).toBe(true)
  expect(pluses(doc)[0].selected).toBe(true)
})

test('the new reactant goes after the last one, moving the arrow and what follows it; the product right of the last, at the drawing bond length', () => {
  const reactant = chain(3, { x: -3, y: 2, bond: 1.5 })
  reactant.atoms[0].selected = true
  const drawing = {
    root: { nodes: [{ $ref: 'mol0' }, arrowNode(0, 4, 2), { $ref: 'mol1' }] },
    mol0: reactant,
    mol1: chain(3, { x: 7, y: 2, bond: 1.5 }),
  }
  const before = structuredClone(drawing)
  const doc = addToReactionKet(drawing, [
    { role: 'reactant', ket: alone(chain(2, { x: 30, y: -8 })) },
    { role: 'product', ket: alone(chain(3, { x: -5 })) },
  ])
  expect(drawing).toEqual(before)

  // The reactant there stays where it is (its selection goes); the arrow and the product move right together:
  // plus at -1.5 + 1.2, new reactant 1.5 long from there + 1.2, then 1.5 to the arrow = 3.9 from 0
  expect(doc.mol0.atoms.map((atom: any) => atom.location)).toEqual(before.mol0.atoms.map((atom: any) => atom.location))
  expect(doc.mol0.atoms[0].selected).toBeUndefined()
  const [from, to] = arrows(doc)[0].data.pos.map((p: any) => p.x)
  expect(from).toBeCloseTo(3.9)
  expect(to).toBeCloseTo(7.9)
  expect(centerX(doc.mol1)).toBeCloseTo(7 + 3.9)
  expect(doc.mol1.atoms.map((atom: any) => atom.location[1])).toEqual([2, 2, 2])

  expect(roles(doc)).toEqual(['reactant', 'product', 'reactant', 'product'])
  const [, , added, product] = molecules(doc)
  expect(added.atoms[1].location[0] - added.atoms[0].location[0]).toBeCloseTo(1.5)
  expect(added.atoms.every((atom: any) => atom.location[1] === 2)).toBe(true)
  const [left, right] = pluses(doc).map((plus: any) => plus.location[0])
  expect(box(doc.mol0).maxX).toBeLessThan(left)
  expect(left).toBeLessThan(box(added).minX)
  expect(box(added).maxX).toBeLessThan(3.9)
  expect(box(doc.mol1).maxX).toBeLessThan(right)
  expect(right).toBeLessThan(box(product).minX)
})

test('a new reactant fits without moving anything when there is room before the arrow', () => {
  const drawing = { root: { nodes: [{ $ref: 'mol0' }, arrowNode(10, 14), { $ref: 'mol1' }] }, mol0: chain(2, { x: -2 }), mol1: chain(2, { x: 16 }) }
  const doc = addToReactionKet(drawing, [{ role: 'reactant', ket: alone(chain(2)) }])
  expect(arrows(doc)[0].data.pos.map((p: any) => p.x)).toEqual([10, 14])
  expect(doc.mol1).toEqual(drawing.mol1)
  expect(roles(doc)).toEqual(['reactant', 'product', 'reactant'])
  expect(box(doc.mol0).maxX).toBeLessThan(pluses(doc)[0].location[0])
  expect(pluses(doc)[0].location[0]).toBeLessThan(box(molecules(doc)[2]).minX)
})

test('the catalyst and the text over the arrow move with it when a reactant needs room', () => {
  const text = { type: 'text', data: { content: '{}', position: { x: 1, y: -1, z: 0 }, pos: [{ x: 1, y: -1, z: 0 }] } }
  const drawing = {
    root: { nodes: [{ $ref: 'mol0' }, arrowNode(0, 4), { $ref: 'mol1' }, { $ref: 'mol2' }, text] },
    mol0: chain(2, { x: -2 }),
    mol1: chain(2, { x: 2, y: 1 }),
    mol2: chain(2, { x: 6 }),
  }
  const doc = addToReactionKet(drawing, [{ role: 'reactant', ket: alone(chain(2)) }])
  // The last reactant ends at -1.5: plus at -0.7, reactant from 0.1 to 1.1, arrow from 2.1: everything moves by 2.1
  const [from, to] = arrows(doc)[0].data.pos.map((p: any) => p.x)
  expect(from).toBeCloseTo(2.1)
  expect(to).toBeCloseTo(6.1)
  expect(centerX(doc.mol1)).toBeCloseTo(4.1)
  expect(centerX(doc.mol2)).toBeCloseTo(8.1)
  expect(doc.root.nodes[4].data.position.x).toBeCloseTo(3.1)
  expect(roles(doc)).toEqual(['reactant', 'agent', 'product', 'reactant'])
})

test('a catalyst wider than the arrow lengthens it and moves what is past its head to the right', () => {
  const text = { type: 'text', data: { content: '{}', position: { x: 6, y: -2, z: 0 }, pos: [{ x: 6, y: -2, z: 0 }] } }
  const drawing = {
    root: {
      nodes: [{ $ref: 'mol0' }, arrowNode(0, 2), { $ref: 'mol1' }, { type: 'plus', location: [7, 0, 0], prop: {} }, { $ref: 'mol2' }, text],
    },
    mol0: chain(2, { x: -3 }),
    mol1: chain(2, { x: 5 }),
    mol2: chain(2, { x: 9 }),
  }
  const doc = addToReactionKet(drawing, [{ role: 'agent', ket: alone(chain(6)) }])

  // Agent 5 long + 0.5 on each side: the arrow goes from 2 to 6 long, everything to its right moves by 4
  expect(arrows(doc)[0].data.pos.map((p: any) => p.x)).toEqual([0, 6])
  expect(centerX(doc.mol0)).toBeCloseTo(-3)
  expect(centerX(doc.mol1)).toBeCloseTo(9)
  expect(centerX(doc.mol2)).toBeCloseTo(13)
  expect(pluses(doc)[0].location).toEqual([11, 0, 0])
  expect(doc.root.nodes.at(-2).data.position.x).toBe(10)
  expect(doc.root.nodes.at(-2).data.pos[0].x).toBe(10)
  expect(roles(doc)).toEqual(['reactant', 'product', 'product', 'agent'])
  expect(centerX(molecules(doc)[3])).toBeCloseTo(3)
})

test('a second catalyst goes above the first one', () => {
  const doc = addToReactionKet({ root: { nodes: [arrowNode(0, 6)] } }, [
    { role: 'agent', ket: alone(chain(2)) },
    { role: 'agent', ket: alone(chain(2)) },
  ])
  const [first, second] = molecules(doc)
  expect(second.atoms[0].location[1]).toBeGreaterThan(first.atoms[0].location[1])
  expect(roles(doc)).toEqual(['agent', 'agent'])
})

test('without an arrow one is drawn right of the drawing, which becomes the reactants', () => {
  const doc = addToReactionKet(alone(chain(3)), [{ role: 'product', ket: alone(chain(2)) }])
  expect(arrows(doc)).toHaveLength(1)
  expect(Math.min(...arrows(doc)[0].data.pos.map((p: any) => p.x))).toBeGreaterThan(1)
  expect(roles(doc)).toEqual(['reactant', 'product'])
})

test('a salt (two fragments) stays together, with a plus only before it; the new keys do not overwrite others', () => {
  const salt = { root: { nodes: [{ $ref: 'mol0' }, { $ref: 'mol1' }] }, mol0: chain(2), mol1: chain(1, { x: 2 }) }
  const drawing = { root: { nodes: [{ $ref: 'mol0' }, arrowNode(0, 4), { $ref: 'mol1' }] }, mol0: chain(2, { x: -2 }), mol1: chain(2, { x: 6 }) }
  const doc = addToReactionKet(drawing, [{ role: 'reactant', ket: salt }])
  expect(Object.keys(doc).filter((key: any) => key.startsWith('mol')).sort()).toEqual(['mol0', 'mol1', 'mol2', 'mol3'])
  expect(pluses(doc)).toHaveLength(1)
  expect(roles(doc)).toEqual(['reactant', 'product', 'reactant', 'reactant'])
  // 28/11: the pieces of one row side by side, 1.2 bond lengths between their edges (one entity, sameEntity)
  expect(centerX(doc.mol3) - centerX(doc.mol2)).toBeCloseTo(1.7)
})

// Report of 24/11: phenylboronic acid and bromobenzene drawn without a plus were one reactant (a salt)
test('two neutral reactants far apart without a plus get one between them, on the arrow axis; salts and plussed schemes do not', () => {
  const ion = (x: any, charge: any) => ({ type: 'molecule', atoms: [{ label: 'Na', location: [x, 0, 0], charge }], bonds: [] })
  const scheme = (mols: any[], extra: any[] = []) => ({
    root: { nodes: [...mols.map((_: any, i: any) => ({ $ref: `mol${i}` })), arrowNode(20, 24, 0.5), ...extra] },
    ...Object.fromEntries(mols.map((mol: any, i: any) => [`mol${i}`, mol])),
  })
  // Two reactants 5 bonds apart, two products 4 apart, and the catalyst above the arrow
  const drawing = scheme([chain(3, { x: 0 }), chain(3, { x: 7 }), chain(2, { x: 22, y: 2 }), chain(3, { x: 27 }), chain(2, { x: 33.5 })])
  const before = structuredClone(drawing)
  const result = plusesBetweenMolecules(drawing)
  expect(result.added).toBe(2)
  expect(drawing).toEqual(before)
  expect(pluses(result.doc).map((plus: any) => plus.location)).toEqual([[3.5, 0.5, 0], [30.5, 0.5, 0]])
  // Done once: with the pluses there is nothing more to add
  expect(plusesBetweenMolecules(result.doc)).toBeNull()

  // A salt drawn close (1.5 bonds) or two ions up to 4 bonds apart stay one molecule: no plus
  expect(plusesBetweenMolecules(scheme([chain(3, { x: 0 }), chain(1, { x: 2.5 }), chain(3, { x: 28 })]))).toBeNull()
  expect(plusesBetweenMolecules(scheme([ion(0, 1), ion(3, -1), chain(3, { x: 28 })]))).toBeNull()
  // 28/11: two ions far apart (Ungroup puts them 4.5 bonds apart) are two molecules
  expect(plusesBetweenMolecules(scheme([ion(0, 1), ion(8, -1), chain(3, { x: 28 })])).added).toBe(1)
  // Two fragments in one KET molecule are two fragments, as in Ketcher
  const both = { type: 'molecule', atoms: [...chain(3).atoms, ...chain(3, { x: 7 }).atoms], bonds: [[0, 1], [1, 2], [3, 4], [4, 5]].map((atoms: any) => ({ type: 1, atoms })) }
  expect(plusesBetweenMolecules(scheme([both, chain(3, { x: 28 })])).added).toBe(1)
  // No arrow, no scheme: nothing to add
  expect(plusesBetweenMolecules(alone(chain(3)))).toBeNull()
  expect(plusesBetweenMolecules(null)).toBeNull()
})

test('the pieces of one row (a salt, Pd2(dba)3) go side by side on one line (28/11)', () => {
  const mol = {
    type: 'molecule',
    atoms: [{ label: 'Na', location: [5, 5, 0] }, { label: 'Cl', location: [0, 0, 0] }, { label: 'C', location: [0, 3, 0] }, { label: 'C', location: [1, 3, 0] }],
    bonds: [{ type: 1, atoms: [2, 3] }],
  }
  const before = structuredClone(mol)
  const [out] = entityInARow([mol], 1)
  expect(out.atoms.map((atom: any) => atom.location.map((v: any) => Math.round(v * 10) / 10))).toEqual([[3.4, 0, 0], [0, 0, 0], [1.2, 0, 0], [2.2, 0, 0]])
  expect(mol).toEqual(before)
})

test('a drawing with odd nodes and half-empty molecules is merged without failing; what sits past the shifted arrow moves', () => {
  const drawing = {
    root: {
      nodes: [
        { $ref: 'gone' }, { $ref: 'note' }, { $ref: 'empty' }, { $ref: 'm' },
        { type: 'plus', location: 'x' }, { type: 'text', data: {} }, { type: 'text', data: { position: { x: 60, y: 0 } } }, { type: 'other' },
        { type: 'simpleObject', data: { pos: [{ x: 90, y: 0 }, { x: 95, y: 0 }] } }, { type: 'simpleObject', data: { pos: [{ x: -9, y: 0 }] } },
        arrowNode(2, 6),
      ],
    },
    note: { type: 'note' },
    empty: { type: 'molecule' },
    m: { type: 'molecule', atoms: [{ label: 'C', location: [0, 0, 0] }, { label: 'H' }], bonds: [{ atoms: [0, 1] }, {}] },
  }
  const flagged = { type: 'molecule', atoms: [{ label: 'C', location: [0, 0] }, { label: 'H' }], stereoFlagPosition: { x: 1, y: 1 } }
  const doc = addToReactionKet(drawing, [
    { role: 'weird', ket: alone(chain(3)) }, // an unknown role is a reactant
    { role: 'agent', ket: null }, // nothing to draw
    { role: 'reactant', ket: { root: { nodes: [{ $ref: 'a' }, { $ref: 'b' }] }, a: flagged, b: { type: 'molecule' } } },
  ])
  expect(molecules(doc).filter((mol: any) => mol?.atoms?.[0]?.selected)).toHaveLength(2)
  expect(doc.root.nodes.find((node: any) => node.data?.pos?.[0]?.x > 80).data.pos[0].x).toBeGreaterThan(90) // moved with the arrow
  expect(doc.root.nodes.find((node: any) => node.data?.pos?.length === 1).data.pos[0].x).toBe(-9) // left of the shift: stays
  expect(doc.root.nodes.find((node: any) => node.data?.position).data.position.x).toBeGreaterThan(60)
  const flag = molecules(doc).find((mol: any) => mol?.stereoFlagPosition).stereoFlagPosition
  expect(flag.x).not.toBe(1) // moved with the molecule
  expect(addToReactionKet({}, [{ role: 'reactant', ket: alone(chain(2)) }]).root.nodes.length).toBeGreaterThan(1)
})

test('a catalyst wider than a right-to-left arrow lengthens it at its head', () => {
  const drawing = { root: { nodes: [{ $ref: 'mol0' }, arrowNode(4, 0)] }, mol0: chain(2, { x: -3 }) }
  const doc = addToReactionKet(drawing, [{ role: 'agent', ket: alone(chain(8)) }])
  const [head, tail] = arrows(doc)[0].data.pos
  expect(head.x).toBeGreaterThan(4)
  expect(tail.x).toBe(0)
})

test('entityInARow: bonds without atoms, missing locations, a 2D location and molecules without atoms', () => {
  const odd = { type: 'molecule', atoms: [{ label: 'C', location: [0, 0] }, { label: 'N', location: [5, 2] }, { label: 'x' }, null], bonds: [{}, { atoms: [0, 9] }] }
  const [out] = entityInARow([odd, { type: 'molecule' }])
  expect(out.atoms[1].location[0]).toBeCloseTo(1.2) // moved next to the first piece, on its axis
  expect(entityInARow([{ type: 'molecule' }])).toEqual([{ type: 'molecule' }])
})

test('plusesBetweenMolecules: odd bonds and atoms are ignored; without bonds the unit is 1', () => {
  const odd = { type: 'molecule', atoms: [{ label: 'C', location: [0, 0, 0] }, { label: 'x' }], bonds: [{}, { atoms: [0, 9] }] }
  const drawing = {
    root: { nodes: [{ $ref: 'a' }, { $ref: 'b' }, { $ref: 'c' }, arrowNode(20, 24)] },
    a: odd, b: chain(1, { x: 10 }), c: { type: 'molecule' },
  }
  const result = plusesBetweenMolecules(drawing)
  expect(result.added).toBe(1)
  expect(result.doc.root.nodes.at(-1).location[0]).toBe(5)
  expect(plusesBetweenMolecules({})).toBeNull()
})

test('sameEntity and groupSalts: a salt drawn close is one molecule, a "+" splits it, agents stacked stay apart', () => {
  expect(merge.sameEntity({ minX: 0, maxX: 1 }, { minX: 2.5, maxX: 3 })).toBe(true)
  expect(merge.sameEntity({ minX: 0, maxX: 1 }, { minX: 3.5, maxX: 4 })).toBe(false)
  expect(merge.sameEntity({ minX: 0, maxX: 1, charged: true }, { minX: 4.5, maxX: 5, charged: true })).toBe(true)
  expect(merge.sameEntity({ minX: 0, maxX: 1, minY: 0, maxY: 1 }, { minX: 1.5, maxX: 2, minY: 3, maxY: 4 })).toBe(false)
  const frag = (i: number, role: string, minX: number, maxX: number) =>
    ({ fragment: i, role, smiles: `F${i}`, minX, maxX, centerX: (minX + maxX) / 2, box: { left: minX, top: 0, right: maxX, bottom: 0 } })
  const grouped = merge.groupSalts([frag(0, 'reactant', 0, 1), frag(1, 'reactant', 2, 3), frag(2, 'reactant', 8, 9)])
  expect(grouped.map((g) => [g.smiles, g.fragments])).toEqual([['F0.F1', [0, 1]], ['F2', [2]]])
  expect(merge.groupSalts([frag(0, 'reactant', 0, 1), frag(1, 'reactant', 2, 3)], [1.5])).toHaveLength(2)
  expect(merge.sameSalt({}, { role: 'agent' })).toBe(false)
  expect(merge.medianLength([0, 2, 1, 3])).toBe(2)
})
