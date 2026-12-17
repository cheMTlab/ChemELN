import { expect, test } from 'vitest'
/* eslint-disable @typescript-eslint/no-explicit-any -- KET fixtures are free-form JSON, as in abspace's tests */
import * as merge from './schemeMerge'

const arrangeKet = merge.arrangeKet as (drawing: any) => any

const mol = (x: number, y: number, n = 2, charge = 0): any => ({
  type: 'molecule',
  atoms: Array.from({ length: n }, (_: any, i: any) => ({ label: 'C', location: [x + i, y + i * 0.5, 0], ...(charge && i === 0 ? { charge } : {}) })),
  bonds: n > 1 ? [{ type: 1, atoms: [0, 1] }] : [],
})
const box = (m: any) => {
  const xs = m.atoms.map((a: any) => a.location[0])
  const ys = m.atoms.map((a: any) => a.location[1])
  return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)].map((v: any) => Number(v.toFixed(2)))
}
const shape = (m: any) => m.atoms.map((a: any) => [a.location[0] - m.atoms[0].location[0], a.location[1] - m.atoms[0].location[1]]
  .map((v: any) => Number(v.toFixed(3))))

test('Clean up puts the molecules in a row, in the order they are drawn, without changing their drawing', () => {
  const doc = {
    root: { nodes: [{ $ref: 'mol0' }, { $ref: 'mol1' }, { $ref: 'mol2' }, { $ref: 'mol3' }, { $ref: 'mol4' }, { $ref: 'mol5' },
      { type: 'arrow', data: { mode: 'open-angle', pos: [{ x: 10, y: 0, z: 0 }, { x: 13, y: 0, z: 0 }] } },
      { type: 'plus', location: [3, 0, 0] }] },
    // mol0 drawn after mol1 but on its right; mol4 and mol5 two ions (a salt); mol2 over the arrow
    mol0: mol(1.5, 2), mol1: mol(-3, -1, 3), mol2: mol(11.2, 3, 2), mol3: mol(20, 5), mol4: mol(7, 0, 1, 1), mol5: mol(8, 0, 1, -1),
  }
  const out = arrangeKet(doc)
  // the drawing of each molecule is the same, only moved
  for (const key of ['mol0', 'mol1', 'mol2', 'mol3']) expect(shape(out[key])).toEqual(shape((doc as any)[key]))
  expect(box(doc.mol0)).toEqual([1.5, 2.5, 2, 2.5]) // the input does not change
  // reactants on the arrow's line, left to right: mol1, +, mol0, +, the salt (no + inside), then the arrow
  const lefts = ['mol1', 'mol0', 'mol4', 'mol5'].map((k: any) => box(out[k])[0])
  expect(lefts).toEqual([...lefts].sort((a: any, b: any) => a - b))
  const pluses = out.root.nodes.filter((n: any) => n.type === 'plus').map((n: any) => n.location[0])
  expect(pluses).toHaveLength(2)
  expect(pluses[1]).toBeLessThan(box(out.mol4)[0])
  const arrow = out.root.nodes.find((n: any) => n.type === 'arrow').data.pos
  expect(arrow[0].x).toBeGreaterThan(box(out.mol5)[1])
  // the agent above the arrow, centered on it; the product after it
  expect(box(out.mol2)[2]).toBeGreaterThan(0)
  expect((box(out.mol2)[0] + box(out.mol2)[1]) / 2).toBeCloseTo((arrow[0].x + arrow[1].x) / 2)
  expect(box(out.mol3)[0]).toBeGreaterThan(arrow[1].x)
})

test('Clean up leaves room around the "+" and the arrow (more than 1.5 bond lengths between two molecules)', () => {
  const doc = {
    root: { nodes: [{ $ref: 'mol0' }, { $ref: 'mol1' }, { $ref: 'mol2' },
      { type: 'arrow', data: { mode: 'open-angle', pos: [{ x: 10, y: 0, z: 0 }, { x: 13, y: 0, z: 0 }] } },
      { type: 'plus', location: [3, 0, 0] }] },
    mol0: mol(0, 0), mol1: mol(5, 0), mol2: mol(20, 0),
  }
  const out = arrangeKet(doc)
  const unit = Math.hypot(1, 0.5)
  expect(box(out.mol1)[0] - box(out.mol0)[1]).toBeCloseTo(3.2 * unit, 1)
  const arrow = out.root.nodes.find((n: any) => n.type === 'arrow').data.pos
  expect(arrow[0].x - box(out.mol1)[1]).toBeCloseTo(2 * unit, 1)
  expect(box(out.mol2)[0] - arrow[1].x).toBeCloseTo(2 * unit, 1)
})

test('without an arrow the molecules go in a row; an empty drawing stays as it is', () => {
  const doc = { root: { nodes: [{ $ref: 'mol0' }, { $ref: 'mol1' }] }, mol0: mol(10, 4), mol1: mol(0, 0) }
  const out = arrangeKet(doc)
  expect(box(out.mol1)[0]).toBe(0)
  expect(box(out.mol0)[0]).toBeCloseTo(1 + 3 * Math.hypot(1, 0.5))
  expect(arrangeKet({ root: { nodes: [] } })).toEqual({ root: { nodes: [] } })
})

test('two pieces drawn close to each other with no "+" (amine and HCl) stay together, as the labels say', () => {
  const doc = {
    root: { nodes: [{ $ref: 'mol0' }, { $ref: 'mol1' }, { $ref: 'mol2' },
      { type: 'arrow', data: { mode: 'open-angle', pos: [{ x: 10, y: 0, z: 0 }, { x: 13, y: 0, z: 0 }] } }] },
    mol0: mol(0, 0), mol1: mol(2.5, 0, 1), mol2: mol(6, 0),
  }
  const out = arrangeKet(doc)
  // mol1 is 1.5 from mol0: the same salt, no "+" between them; mol2 is far: a "+" before it
  expect(out.root.nodes.filter((n: any) => n.type === 'plus')).toHaveLength(1)
  expect(box(out.mol1)[0] - box(out.mol0)[1]).toBeCloseTo(1.5)
})

test('Clean up: no root or no nodes stays as it is; without bonds the unit is 1', () => {
  expect(arrangeKet(null)).toBeNull()
  expect(arrangeKet({})).toEqual({})
  expect(arrangeKet({ root: {} })).toEqual({ root: { nodes: [] } })
  const single = (x: number) => ({ type: 'molecule', atoms: [{ label: 'C', location: [x, 0, 0] }] })
  const out = arrangeKet({ root: { nodes: [{ $ref: 'a' }, { $ref: 'b' }] }, a: single(0), b: single(10) })
  expect(out.b.atoms[0].location[0]).toBe(3) // ROW_GAP (3) × unit 1 after the first
})

test('Clean up: only an agent and a product (no reactants), with an arrow pointing left', () => {
  const doc = {
    root: { nodes: [{ $ref: 'mol0' }, { $ref: 'mol1' }, { type: 'arrow', data: { mode: 'open-angle', pos: [{ x: 14, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }] } }] },
    mol0: mol(11, 3), mol1: mol(20, 5),
  }
  const [head, tail] = arrangeKet(doc).root.nodes.find((n: any) => n.type === 'arrow').data.pos
  expect(head.x).toBeGreaterThan(tail.x) // still drawn right to left
  expect(tail.x).toBe(10) // no reactants: the tail stays where it was
})
