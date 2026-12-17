import { expect, test } from 'vitest'
import { componentText, reagentInsertables, solventText } from './reagentText'

test('reactants with mass or volume, mmol and equivalents; products with obtained mass and yield', () => {
  expect(componentText({ role: 'reactant', name: 'Phenol', mass_value: 94.11, mass_unit: 'mg', mmol_value: 1,
    equivalents: 1 })).toBe('Phenol (94.11 mg, 1 mmol, 1 equiv)')
  expect(componentText({ role: 'reactant', name: 'n-BuLi', volume_value: 306, volume_unit: 'uL', mmol_value: 0.49,
    equivalents: 1.1 })).toBe('n-BuLi (306 µL, 0.49 mmol, 1.1 equiv)')
  expect(componentText({ role: 'catalyst', name: 'Pd(PPh3)4' })).toBe('Pd(PPh3)4')
  expect(componentText({ role: 'product', name: 'Biphenyl', actual_mass_value: 95, actual_mass_unit: 'mg',
    yield_percent: 86.54 })).toBe('Biphenyl (95 mg, 86.5 %)')
  expect(componentText({ role: 'product', name: 'Biphenyl', mmol_value: 0.5 })).toBe('Biphenyl (0.5 mmol)')
})

test('no inventory code, no molarity: mass (or volume), mmol, equivalents; nothing for 0 (since 29/11)', () => {
  expect(componentText({ role: 'catalyst', name: 'Pd2(dba)3', compound: { internal_code: 'C34-5' },
    mass_value: 45.7891, mass_unit: 'mg', mmol_value: 0.05, equivalents: 0.05, volume_value: 0 }))
    .toBe('Pd2(dba)3 (45.79 mg, 0.05 mmol, 0.05 equiv)')
  expect(componentText({ role: 'reactant', name: 'n-BuLi', purity_or_concentration: '2.5 M in hexanes',
    volume_value: 0.44, volume_unit: 'mL', mmol_value: 1.1, equivalents: 1.1 }))
    .toBe('n-BuLi (0.44 mL, 1.1 mmol, 1.1 equiv)')
  expect(componentText({ role: 'reactant', name: 'Et3N', mass_value: 101.19, volume_value: 0.14, mmol_value: 1 }))
    .toBe('Et3N (101.19 mg, 1 mmol)')
  expect(componentText({ role: 'product', name: 'Biphenyl', synthesis_code: { code: 'ABS-185-1' },
    actual_mass_value: 95, actual_mass_unit: 'mg', molecular_weight: 154.21, yield_percent: 86.54 }))
    .toBe('Biphenyl (95 mg, 0.62 mmol, 86.5 %)')
})

test('the conditions: temperature, time and both, linked to their row (29/11)', () => {
  const entries = reagentInsertables({
    reactants: [], products: [], solvents: [], multiStep: false,
    conditions: [{ id: 5, temperature: '80 °C', duration: '12 h' }, { id: 6, temperature: 'rt' }, { id: null, duration: '1 h' }],
  })
  expect(entries.map((e) => [e.group, e.key, e.text])).toEqual([
    ['Conditions', 'kt5', '80 °C'], ['Conditions', 'kd5', '12 h'], ['Conditions', 'k5', '80 °C, 12 h'],
    ['Conditions', 'kt6', 'rt'],
  ])
})

test('solvents with their volume', () => {
  expect(solventText({ name: 'THF', volume_text: '5 mL' })).toBe('THF (5 mL)')
  expect(solventText({ name: 'DCM', volume_value: 10, volume_unit: 'mL' })).toBe('DCM (10 mL)')
  expect(solventText({ name: 'Water' })).toBe('Water')
  expect(solventText({ name: 'THF', volume_value: 5, volume_unit: 'mL', concentration_value: 0.1,
    concentration_unit: 'M' })).toBe('THF (5 mL, 0.1 M)')
  expect(solventText({ name: 'Toluene', volume_text: '2 mL', concentration: '0.5 M' })).toBe('Toluene (2 mL, 0.5 M)')
})

test('the text follows the row: new amounts in the table, new text for the same key', () => {
  const row = { id: 7, role: 'reactant', name: 'Phenol', mass_value: 94.11, mmol_value: 1, equivalents: 1 }
  const before = reagentInsertables({ reactants: [row], products: [], solvents: [], multiStep: false })[0]
  const after = reagentInsertables({
    reactants: [{ ...row, mass_value: 188.22, mmol_value: 2 }], products: [], solvents: [], multiStep: false,
  })[0]
  expect([before.key, before.text]).toEqual(['c7', 'Phenol (94.11 mg, 1 mmol, 1 equiv)'])
  expect([after.key, after.text]).toEqual(['c7', 'Phenol (188.22 mg, 2 mmol, 1 equiv)'])
})

test('menu grouped as the tables, with the step when there are several', () => {
  const entries = reagentInsertables({
    reactants: [{ id: 1, role: 'reactant', name: 'Phenol', step: 2 }],
    products: [{ id: 2, role: 'product', name: 'Ether', step: 2 }],
    solvents: [{ id: 3, name: 'THF', step: 1 }, { id: 4, name: '', step: 1 }],
    multiStep: true,
  })
  expect(entries.map((e) => [e.group, e.label])).toEqual([
    ['Reactants', 'Step 2 · Phenol'], ['Solvents', 'Step 1 · THF'], ['Products', 'Step 2 · Ether']])
})
