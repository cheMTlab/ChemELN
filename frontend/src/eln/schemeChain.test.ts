import { expect, test } from 'vitest'
import { buildSchemeChain, buildSequentialScheme, isMultiStep, rowMolecule } from './schemeChain'
import type { ComponentRow } from './types'

const row = (id: number, role: string, fields: ComponentRow = {}): ComponentRow => ({ id, role, name: `row ${id}`, step: 1, smiles: null, ...fields })
const ids = (rows: ComponentRow[]) => rows.map((r) => r.id)

test('multi-step: more than one distinct step among components, solvents and conditions together', () => {
  expect(isMultiStep([row(1, 'reactant'), row(2, 'product')], [], [])).toBe(false)
  expect(isMultiStep([row(1, 'reactant'), row(2, 'product', { step: 2 })], [], [])).toBe(true)
  // A solvent or a condition of another step counts, a row without step is step 1
  expect(isMultiStep([row(1, 'reactant')], [{ id: 5, step: 2 }], [])).toBe(true)
  expect(isMultiStep([row(1, 'reactant')], [], [{ id: 6, step: 3 }])).toBe(true)
  expect(isMultiStep([row(1, 'reactant', { step: undefined })], [{ id: 5 }], [{ id: 6, step: 1 }])).toBe(false)
  expect(isMultiStep()).toBe(false)
})

test('two steps: starting materials, arrow 1 with catalyst, solvent and conditions, product, arrow 2, product', () => {
  const components = [
    row(1, 'reactant', { smiles: 'CCO' }),
    row(2, 'reactant', { smiles: 'CC(=O)O' }),
    row(3, 'catalyst', { name: 'H2SO4' }),
    row(4, 'product', { smiles: 'CCOC(C)=O' }),
    row(5, 'reactant', { step: 2, smiles: 'CCOC(C)=O' }), // the product of step 1: not a new reagent
    row(6, 'reactant', { step: 2, name: 'LiAlH4' }),
    row(7, 'catalyst', { step: 2, name: 'Pd' }),
    row(8, 'product', { step: 2, smiles: 'CCO' }),
  ]
  const solvents = [{ id: 20, step: 1, name: 'Toluene' }, { id: 21, step: 2, name: 'THF' }]
  const conditions = [
    { id: 30, step: 1, temperature: '80 °C', duration: '2 h' },
    { id: 31, step: 1, temperature: '0 °C', duration: '1 h' }, // only the first of the step counts
    { id: 32, step: 2, temperature: 'r.t.', duration: null },
  ]
  const chain = buildSchemeChain(components, solvents, conditions)
  expect(chain.map((s) => s.step)).toEqual([1, 2])

  const [one, two] = chain
  expect(ids(one.starting)).toEqual([1, 2])
  expect(ids(one.above)).toEqual([3])
  expect(one.below).toEqual(['Toluene', '80 °C, 2 h'])
  expect(ids(one.products)).toEqual([4])

  expect(two.starting).toEqual([])
  // the step-1 product is not repeated above the arrow; the new reagent and the catalyst are
  expect(ids(two.above)).toEqual([6, 7])
  expect(two.below).toEqual(['THF', 'r.t.'])
  expect(ids(two.products)).toEqual([8])
})

test('a reactant is the product of the step before by compound, by link to the product row or by structure', () => {
  const components = [
    row(1, 'reactant', { smiles: 'CCO' }),
    row(2, 'product', { compound_id: 7 }),
    row(3, 'product', { smiles: 'CCN' }),
    row(4, 'product', { smiles: 'CCCl' }),
    row(5, 'product', { smiles: 'CCBr' }),
    row(10, 'reactant', { step: 2, compound_id: 7 }),
    row(11, 'reactant', { step: 2, source: { component_id: 3 } }),
    row(12, 'reactant', { step: 2, smiles: ' CCCl ' }),
    row(13, 'reactant', { step: 2, smiles: 'CCI' }), // not from step 1
    row(14, 'reactant', { step: 2, compound_id: 8 }), // another compound
    row(15, 'product', { step: 2, smiles: 'CCCCO' }),
  ]
  const [, two] = buildSchemeChain(components, [], [])
  expect(ids(two.above)).toEqual([13, 14])
})

test('three steps follow the previous step; a step without products has none; steps need not be consecutive', () => {
  const components = [
    row(1, 'reactant', { smiles: 'C' }),
    row(2, 'product', { smiles: 'CC' }),
    row(3, 'reactant', { step: 2, smiles: 'CC' }),
    row(4, 'reactant', { step: 4, smiles: 'CCC' }), // step 2 had no product: new reagent of the step after it
  ]
  const chain = buildSchemeChain(components, [], [{ id: 9, step: 3, temperature: '5 °C' }])
  expect(chain.map((s) => s.step)).toEqual([1, 2, 3, 4])
  expect(chain[1].products).toEqual([])
  expect(ids(chain[1].above)).toEqual([])
  expect(chain[2].below).toEqual(['5 °C'])
  expect(ids(chain[3].above)).toEqual([4])
})

test('solvents of the components table and the solvent table both go under the arrow, once each', () => {
  const chain = buildSchemeChain(
    [row(1, 'reactant'), row(2, 'solvent', { name: 'DCM' }), row(3, 'product', { step: 2 })],
    [{ id: 1, step: 1, name: 'DCM' }, { id: 2, step: 1, name: 'MeOH' }],
    [],
  )
  expect(chain[0].below).toEqual(['DCM, MeOH'])
  expect(chain[1].below).toEqual([])
})

test('a row becomes a molecule of the board; without a structure only its name shows', () => {
  const compound = { id: 5, internal_code: 'C01-1', name: 'Etanolo' }
  expect(rowMolecule(row(1, 'reactant', { smiles: 'CCO', compound, name: 'EtOH' }), 'reactant')).toEqual({
    index: 1, role: 'reactant', smiles: 'CCO', valid: true, component_id: 1, component_name: 'EtOH', compound, source: null,
  })
  expect(rowMolecule(row(2, 'catalyst'), 'agent')).toMatchObject({ smiles: null, valid: false, compound: null, component_name: 'row 2' })
})

test('additions (25/11): the limiting of step 1 on the left, the other reagents above the arrow by step', () => {
  const components = [
    row(1, 'reactant', { is_substrate: true }),
    row(2, 'reactant'),
    row(3, 'catalyst'),
    row(4, 'reactant', { step: 2 }),
    row(5, 'product', { step: 2 }),
  ]
  const scheme = buildSequentialScheme(components, [{ id: 9, step: 2, name: 'THF' }], [{ id: 8, step: 1, temperature: '0 °C' }])
  expect(ids(scheme.starting)).toEqual([1])
  expect(scheme.additions.map((a) => [a.step, ids(a.rows), a.below])).toEqual([[1, [2, 3], '0 °C'], [2, [4], 'THF']])
  expect(ids(scheme.products)).toEqual([5])
  // Without a limiting row, all the reactants of step 1 are the starting materials
  expect(ids(buildSequentialScheme([row(1, 'reactant'), row(2, 'reactant')]).starting)).toEqual([1, 2])
})
