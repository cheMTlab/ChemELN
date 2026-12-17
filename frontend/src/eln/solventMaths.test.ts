import { describe, expect, test } from 'vitest'
import { COMMON_SOLVENTS } from './commonSolvents'
import {
  concentrationFromVolume, convertConcentration, limitingMmol, mixtureText, mixtureUpdates, ratioParts, ratiosFromVolumes,
  volumeFromConcentration,
} from './solventMaths'

test('concentration from the volume: limiting mmol / mL is mol/L, x1000 for mM', () => {
  expect(concentrationFromVolume(0.5, 10, 'mL', 'M')).toBe(0.05)
  expect(concentrationFromVolume(0.5, 10, 'mL', 'mM')).toBe(50)
  expect(concentrationFromVolume(0.5, 10000, 'µL', 'M')).toBe(0.05)
  expect(concentrationFromVolume(2, 0.01, 'L', 'M')).toBe(0.2)
})

test('the volume defaults to mL and the concentration to M', () => {
  expect(concentrationFromVolume(1, 10, undefined)).toBe(0.1)
  expect(volumeFromConcentration(1, 0.1)).toBe(10)
})

test('volume from the concentration, in the unit of the row', () => {
  expect(volumeFromConcentration(0.5, 0.1, 'M', 'mL')).toBe(5)
  expect(volumeFromConcentration(0.5, 100, 'mM', 'mL')).toBe(5)
  expect(volumeFromConcentration(0.5, 0.1, 'M', 'µL')).toBe(5000)
  expect(volumeFromConcentration(5, 0.5, 'M', 'L')).toBe(0.01)
})

test('without the limiting mmol, or with zero or invalid values, nothing is computed', () => {
  expect(concentrationFromVolume(null, 10, 'mL', 'M')).toBeNull()
  expect(concentrationFromVolume(0, 10, 'mL', 'M')).toBeNull()
  expect(concentrationFromVolume(0.5, 0, 'mL', 'M')).toBeNull()
  expect(concentrationFromVolume(0.5, null, 'mL', 'M')).toBeNull()
  expect(concentrationFromVolume(0.5, 10, 'mL', 'x')).toBeNull()
  expect(volumeFromConcentration(undefined, 0.1, 'M', 'mL')).toBeNull()
  expect(volumeFromConcentration(0.5, 0, 'M', 'mL')).toBeNull()
  expect(volumeFromConcentration(0.5, 'abc', 'M', 'mL')).toBeNull()
  expect(volumeFromConcentration(0.5, 0.1, 'x', 'mL')).toBeNull()
})

test('the two directions give back the same numbers', () => {
  const conc = concentrationFromVolume(0.49, 4.9, 'mL', 'mM')
  expect(conc).toBe(100)
  expect(volumeFromConcentration(0.49, conc, 'mM', 'mL')).toBe(4.9)
})

test('M <-> mM keeps the concentration', () => {
  expect(convertConcentration(0.05, 'M', 'mM')).toBe(50)
  expect(convertConcentration(50, 'mM', 'M')).toBe(0.05)
  expect(convertConcentration(1, 'M', 'M')).toBe(1)
  expect(convertConcentration(null, 'M', 'mM')).toBeNull()
  expect(convertConcentration('x', 'M', 'mM')).toBeNull()
})

test('the limiting mmol comes from the limiting row', () => {
  expect(limitingMmol({ mmol_value: '0.4900' })).toBe(0.49)
  expect(limitingMmol({ mmol_value: null })).toBeNull()
  expect(limitingMmol({ mmol_value: 0 })).toBeNull()
  expect(limitingMmol(undefined)).toBeNull()
})

test('the common solvents: values as the lab writes them, no duplicates', () => {
  const values = COMMON_SOLVENTS.map((s) => s.value)
  expect(new Set(values).size).toBe(values.length)
  expect(values).toEqual(expect.arrayContaining(['DCM', 'THF', '2-MeTHF', '1,4-Dioxane', 'MeCN', 'DMSO', 'Water', 'HFIP']))
  expect(COMMON_SOLVENTS.every((s) => s.label)).toBe(true)
})

describe('mixtures (Ratio column)', () => {
  const dcm = { id: 1, step: 1, name: 'DCM', ratio: '4', volume_value: 4, volume_unit: 'mL' }
  const meoh = { id: 2, step: 1, name: 'MeOH', ratio: '1', volume_value: null, volume_unit: 'mL' }

  test('the volume of one solvent gives the others, and the concentration is that of the whole mixture', () => {
    const updates = mixtureUpdates([dcm, meoh], 1, { volume_value: 4 }, 1).sort((a, b) => Number(a.id) - Number(b.id))
    expect(updates).toEqual([
      { id: 1, changes: { concentration_value: 0.2, concentration_unit: 'M' } },
      { id: 2, changes: { volume_value: 1, concentration_value: 0.2, concentration_unit: 'M' } },
    ])
  })

  test('"4:1" typed in one row gives each row of the step its part', () => {
    const updates = mixtureUpdates([{ ...dcm, ratio: '4:1' }, { ...meoh, ratio: null }], 1, { ratio: '4:1' }, null)
    expect(updates).toEqual([
      { id: 1, changes: { ratio: '4' } },
      { id: 2, changes: { ratio: '1', volume_value: 1 } },
    ])
  })

  test('a concentration typed gives the volume of the mixture, shared by the ratio', () => {
    const updates = mixtureUpdates([{ ...dcm, concentration_value: 0.1 }, meoh], 1,
      { concentration_value: 0.1, concentration_unit: 'M' }, 1)
    // 1 mmol at 0.1 M = 10 mL: 8 of DCM and 2 of MeOH
    expect(updates.find((u) => u.id === 1)!.changes.volume_value).toBe(8)
    expect(updates.find((u) => u.id === 2)!.changes.volume_value).toBe(2)
  })

  test('one solvent with a ratio is no mixture: nothing else changes', () => {
    expect(mixtureUpdates([dcm, { ...meoh, ratio: null }], 1, { volume_value: 4 }, 1)).toEqual([])
  })

  test('the ratio read from the volumes, and the text of a mixture in a scheme', () => {
    expect(ratiosFromVolumes([{ id: 1, volume_value: 3, volume_unit: 'mL' }, { id: 2, volume_value: 1500, volume_unit: 'uL' }]))
      .toEqual({ 1: '2', 2: '1' })
    expect(ratioParts('4')).toBe(4)
    expect(ratioParts('')).toBe(null)
    expect(mixtureText([dcm, meoh])).toBe('DCM/MeOH (4:1)')
    expect(mixtureText([dcm])).toBe(null)
  })
})
