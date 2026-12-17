import { expect, test } from 'vitest'
import {
  CONDITION_PARAMETERS, SOLVENT_PARAMETERS, compareLetters, nextLetter, sortRows, varyingParameters,
} from './screening'
import type { ConditionRow, SolventRow } from './types'

test('next variant letter: A, B... Z, AA, AB... ZZ is the last', () => {
  expect(nextLetter(null)).toBe('A')
  expect(nextLetter('A')).toBe('B')
  expect(nextLetter('Y')).toBe('Z')
  expect(nextLetter('Z')).toBe('AA')
  expect(nextLetter('AZ')).toBe('BA')
  expect(nextLetter('ZZ')).toBeNull()
})

test('rows sort by step, then letter (Z before AA), then creation', () => {
  const rows = [
    { id: 5, step: 2, screening: null },
    { id: 4, step: 1, screening: 'AA' },
    { id: 3, step: 1, screening: 'B' },
    { id: 2, step: 1, screening: 'A' },
    { id: 1, step: 1, screening: 'A' },
    { id: 6, step: 1, screening: 'Z' },
  ]
  expect(sortRows(rows).map((r) => r.id)).toEqual([1, 2, 3, 6, 4, 5])
  expect(compareLetters(null, 'A')).toBeLessThan(0)
})

const cond = (id: number, screening: string | null, fields: ConditionRow = {}): ConditionRow => ({ id, step: 1, screening, temperature: 'r.t.', duration: '2 h', ...fields })

test('one parameter changes: its name; time written differently counts as the same text only when equal', () => {
  const rows = [cond(1, 'A'), cond(2, 'B', { temperature: '40 °C' }), cond(3, 'C', { temperature: '60 °C' })]
  expect(varyingParameters(rows, CONDITION_PARAMETERS)).toEqual(['temperature'])
  expect(varyingParameters([cond(1, 'A'), cond(2, 'B', { duration: '4 h' })], CONDITION_PARAMETERS)).toEqual(['time'])
  expect(varyingParameters([cond(1, 'A'), cond(2, 'B')], CONDITION_PARAMETERS)).toEqual([])
})

test('more than one parameter changes, or no screening: the names, or nothing', () => {
  const rows = [cond(1, 'A'), cond(2, 'B', { temperature: '40 °C', duration: '4 h' })]
  expect(varyingParameters(rows, CONDITION_PARAMETERS).sort()).toEqual(['temperature', 'time'])
  expect(varyingParameters([cond(1, null), cond(2, null, { temperature: '40 °C' })], CONDITION_PARAMETERS)).toEqual([])
  expect(varyingParameters([cond(1, 'A', { temperature: '1' })], CONDITION_PARAMETERS)).toEqual([])
})

const solvent = (id: number, screening: string | null, fields: SolventRow = {}): SolventRow => ({
  id, step: 1, screening, name: 'THF', volume_value: 10, volume_unit: 'mL', ratio: null, concentration_value: null,
  concentration_unit: null, ...fields,
})

test('solvents: name, ratio, and volume / concentration (one parameter, whatever the unit)', () => {
  expect(varyingParameters([solvent(1, 'A'), solvent(2, 'B', { name: 'DMF' })], SOLVENT_PARAMETERS)).toEqual(['solvent'])
  expect(varyingParameters([solvent(1, 'A'), solvent(2, 'B', { ratio: '1:1' })], SOLVENT_PARAMETERS)).toEqual(['ratio'])
  // 10 mL -> 5 mL also changes the computed concentration: still one parameter
  const volume = [
    solvent(1, 'A', { concentration_value: 0.05, concentration_unit: 'M' }),
    solvent(2, 'B', { volume_value: 5, concentration_value: 0.1, concentration_unit: 'M' }),
  ]
  expect(varyingParameters(volume, SOLVENT_PARAMETERS)).toEqual(['volume / concentration'])
  // 10 mL = 10000 µL and 0.05 M = 50 mM: no difference
  const same = [
    solvent(1, 'A', { concentration_value: 0.05, concentration_unit: 'M' }),
    solvent(2, 'B', { volume_value: 10000, volume_unit: 'µL', concentration_value: 50, concentration_unit: 'mM' }),
  ]
  expect(varyingParameters(same, SOLVENT_PARAMETERS)).toEqual([])
})

test('variants with several rows are compared row by row; a different number of rows is "rows"', () => {
  const rows = [
    solvent(1, 'A', { name: 'THF' }), solvent(2, 'A', { name: 'Water' }),
    solvent(3, 'B', { name: 'THF' }), solvent(4, 'B', { name: 'Water', ratio: '1:4' }),
  ]
  expect(varyingParameters(rows, SOLVENT_PARAMETERS)).toEqual(['ratio'])
  expect(varyingParameters([...rows, solvent(5, 'B', { name: 'DMF' })], SOLVENT_PARAMETERS)).toContain('rows')
})

test('steps are screened independently', () => {
  const rows = [
    cond(1, 'A'), cond(2, 'B', { temperature: '40 °C' }),
    { ...cond(3, 'A'), step: 2 }, { ...cond(4, 'B', { duration: '9 h' }), step: 2 },
  ]
  expect(varyingParameters(rows, CONDITION_PARAMETERS).sort()).toEqual(['temperature', 'time'])
})
