import { expect, test } from 'vitest'
import { boardDiffersFromDrawing, buildBoard, buildSequentialBoard, conditionLabel, conditionText, defaultPlace, rowDrawn, rowLabel, typedPieces } from './schemeBoard'
import type { BoardItem, MoleculeItem } from './schemeBoard'

const keys = (items: BoardItem[]) => items.map((item) => (item.kind === 'text' ? `text:${item.text}` : `mol:${item.molecule.component_id ?? item.molecule.index}`))

test('one reaction: the drawn molecules where they are drawn, the rows without a drawing by their role', () => {
  const molecules = [
    { index: 0, role: 'reactant', smiles: 'CCO', valid: true, component_id: 1 },
    { index: 1, role: 'agent', smiles: 'C1CCOC1', valid: true, component_id: null },
    { index: 2, role: 'product', smiles: 'CC=O', valid: true, component_id: null },
  ]
  const board = buildBoard({
    components: [
      { id: 1, role: 'reactant', name: 'Ethanol', smiles: 'CCO' },
      { id: 2, role: 'catalyst', name: 'Pd/C' }, // no structure: its name over the arrow
      { id: 3, role: 'reactant', name: 'NaH', smiles: '[NaH]' }, // a structure not drawn yet: from its SMILES
    ],
    solvents: [{ id: 1, name: 'THF', smiles: 'C1CCOC1' }, { id: 2, name: 'Water', ratio: '1', smiles: 'O' }],
    conditions: [{ id: 1, temperature: 'rt', duration: '2 h' }, { id: 2 }],
    molecules,
    belowText: 'then HCl',
  })
  expect(keys(board.left)).toEqual(['mol:1', 'mol:3'])
  // THF drawn over the arrow is the THF of the solvents table
  expect(keys(board.above)).toEqual(['text:Pd/C', 'mol:1'])
  expect((board.above[1] as MoleculeItem).drawn).toBe(molecules[1])
  expect((board.above[1] as MoleculeItem).molecule.component_name).toBe('THF')
  expect(keys(board.below)).toEqual(['text:Water (1)', 'text:rt, 2 h', 'text:then HCl'])
  expect(keys(board.right)).toEqual(['mol:2'])
  expect(boardDiffersFromDrawing(board, molecules)).toBe(true) // NaH is not in the drawing
})

test('the eye of a row: text, another place, hidden; Automatic is where it is drawn', () => {
  const molecules = [
    { index: 0, role: 'reactant', smiles: 'CCO', valid: true, component_id: 1 },
    { index: 1, role: 'reactant', smiles: 'CC', valid: true, component_id: 2 },
    { index: 2, role: 'product', smiles: 'CC=O', valid: true, component_id: 3 },
  ]
  const components = [
    { id: 1, role: 'reactant', name: 'Ethanol', scheme_display: 'text' },
    { id: 2, role: 'reactant', name: 'Ethane', scheme_place: 'above' },
    { id: 3, role: 'product', name: 'Acetaldehyde', scheme_place: 'hidden' },
  ]
  const board = buildBoard({ components, molecules, conditions: [{ id: 1, temperature: '0 °C', scheme_place: 'above' }] })
  expect(keys(board.left)).toEqual(['text:Ethanol'])
  expect(keys(board.above)).toEqual(['mol:2', 'text:0 °C'])
  expect(board.right).toEqual([])
  const plain = buildBoard({ components: components.map(({ id, role, name }) => ({ id, role, name })), molecules })
  expect(boardDiffersFromDrawing(plain, molecules)).toBe(false)
  expect(defaultPlace({ role: 'catalyst' })).toBe('above')
  expect(defaultPlace({ role: 'reactant' }, 'component', 'agent')).toBe('above')
  expect(defaultPlace({}, 'solvent')).toBe('below')
})

test('several additions: starting materials, the other rows over the arrow by step, the eye moves and hides them', () => {
  const board = buildSequentialBoard([
    { id: 1, step: 1, role: 'reactant', name: 'ArBr', smiles: 'Brc1ccccc1', is_substrate: true },
    { id: 2, step: 1, role: 'reactant', name: 'Boronic acid', scheme_place: 'side' },
    { id: 3, step: 1, role: 'catalyst', name: 'Pd', scheme_place: 'hidden' },
    { id: 4, step: 2, role: 'reactant', name: 'NBS', scheme_place: 'below' },
    { id: 5, step: 2, role: 'product', name: 'P' },
  ], [{ id: 1, step: 1, name: 'Toluene', scheme_place: 'above' }], [{ id: 1, step: 2, temperature: '0 °C' }])
  expect(keys(board.left)).toEqual(['mol:1', 'text:Boronic acid'])
  expect(board.steps.map((s) => [s.step, keys(s.above), keys(s.below)])).toEqual([
    [1, ['text:Toluene'], []],
    [2, [], ['text:NBS', 'text:0 °C']],
  ])
  expect(keys(board.right)).toEqual(['text:P'])
})

test('what is typed at the arrow is not written twice: solvents and conditions of the tables it already names', () => {
  const board = buildBoard({
    solvents: [{ id: 1, name: 'DCM' }, { id: 2, name: 'Water', ratio: '1' }, { id: 3, name: 'MeOH' }],
    conditions: [{ id: 1, temperature: 'rt', duration: '2 h' }],
    belowText: 'Dichloromethane/water (4:1), rt',
  })
  expect(keys(board.below)).toEqual(['text:MeOH', 'text:2 h', 'text:Dichloromethane/water (4:1), rt'])
  expect([...typedPieces('1,4-Dioxane, 80 °C')]).toEqual(['1,4dioxane'.replace(',', ''), '80°c'])
})

test('a mixture of solvents (two rows of a step with a ratio) is written once: DCM/MeOH (4:1)', () => {
  const solvents = [
    { id: 1, step: 1, name: 'DCM', ratio: '4' }, { id: 2, step: 1, name: 'MeOH', ratio: '1' }, { id: 3, step: 1, name: 'Et3N' },
  ]
  expect(keys(buildBoard({ solvents }).below)).toEqual(['text:DCM/MeOH (4:1)', 'text:Et3N'])
  const sequential = buildSequentialBoard([], [...solvents, { id: 4, step: 2, name: 'THF', ratio: '1' }], [])
  expect(keys(sequential.steps[0].below)).toEqual(['text:DCM/MeOH (4:1)', 'text:Et3N'])
  expect(keys(sequential.steps[1].below)).toEqual(['text:THF (1)'])
})

test('rowDrawn: where the eye puts the molecule of a row in the drawing (29/11)', () => {
  const row = { role: 'reactant', smiles: 'CCO' }
  expect(rowDrawn(row)).toEqual({ smiles: 'CCO', role: 'reactant' })
  expect(rowDrawn({ ...row, scheme_place: 'below' })).toEqual({ smiles: 'CCO', role: 'agent' })
  expect(rowDrawn({ role: 'catalyst', smiles: '[Pd]', scheme_place: 'side' })).toEqual({ smiles: '[Pd]', role: 'reactant' })
  expect(rowDrawn({ role: 'product', compound: { smiles: 'CC=O' } })).toEqual({ smiles: 'CC=O', role: 'product' })
  expect(rowDrawn({ ...row, scheme_display: 'text' })).toBeNull()
  expect(rowDrawn({ ...row, scheme_place: 'hidden' })).toBeNull()
  expect(rowDrawn({ role: 'solvent', smiles: 'C1CCOC1' })).toBeNull()
  expect(rowDrawn({ role: 'reactant', name: 'Ice' })).toBeNull()
})

test('rowLabel and the board: a row shown as text keeps its name, a catalyst its label; the conditions with Others (30/11)', () => {
  expect(rowLabel({ role: 'reactant', name: 'Phenol', smiles: 'Oc1ccccc1', scheme_display: 'text' }))
    .toEqual({ text: 'Phenol', place: 'left' })
  expect(rowLabel({ role: 'catalyst', name: 'Pd(PPh3)4', scheme_display: 'text', scheme_label: 'Pd cat.' }))
    .toEqual({ text: 'Pd cat.', place: 'above' })
  expect(rowLabel({ role: 'product', name: 'P', smiles: 'C', scheme_display: 'text', scheme_place: 'side' }))
    .toEqual({ text: 'P', place: 'right' })
  expect(rowLabel({ role: 'reactant', name: 'Phenol', smiles: 'O', scheme_display: 'text', scheme_place: 'hidden' })).toBeNull()
  expect(rowLabel({ role: 'reactant', name: 'Phenol', smiles: 'O' })).toBeNull()

  const board = buildBoard({
    components: [{ id: 1, role: 'catalyst', name: 'Pd(PPh3)4', scheme_display: 'text', scheme_place: 'above', scheme_label: 'Pd cat.' }],
    conditions: [{ id: 2, temperature: '25 °C', duration: '2 h', info: '450 nm' }],
  })
  expect(keys(board.above)).toEqual(['text:Pd cat.'])
  expect(keys(board.below)).toEqual(['text:25 °C, 2 h, 450 nm'])
  expect(conditionText({ temperature: '80 °C', info: ' N2 ' })).toBe('80 °C, N2')
  expect(conditionLabel({ temperature: '80 °C', duration: '2 h' }, typedPieces('80 °C'))).toEqual({ text: '2 h', place: 'below' })
  expect(conditionLabel({ temperature: '80 °C', scheme_place: 'hidden' })).toBeNull()
})
