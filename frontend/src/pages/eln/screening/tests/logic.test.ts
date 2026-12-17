import { expect, test } from 'vitest'

import { legacyScreeningColumn } from '../LegacyScreening'
import { columnKey, equivalentRows, niceTicks, outcomesOf } from '../logic'
import { signedIncrement } from '../ScreeningVariants'

test('column names as the server keeps them', () => {
  expect(columnKey('  Reaction   time ')).toBe('Reaction time')
  expect(columnKey('x'.repeat(60))).toHaveLength(50)
})

test('the limiting row is not offered for "Equivalents of"; without one, the first row', () => {
  const rows = [{ id: 1, role: 'reactant', name: 'A' }, { id: 2, role: 'solvent', name: 'S' }, { id: 3, role: 'catalyst', name: 'C' }]
  expect(equivalentRows(rows).map((r) => r.name)).toEqual(['C'])
})

test('increments: the sign follows the toggle unless a minus is typed', () => {
  expect(signedIncrement('+5', false)).toBe('5')
  expect(signedIncrement('5', true)).toBe('-5')
  expect(signedIncrement('-5', false)).toBe('-5')
  expect(signedIncrement(' ', true)).toBe('')
})

test('ticks and outcome columns', () => {
  expect(niceTicks(0, 100)).toEqual([0, 20, 40, 60, 80, 100])
  expect(outcomesOf({ id: 1, code: 'X', screening_result_label: '' }).map((o) => o.resultLabel)).toEqual(['Result'])
  expect(outcomesOf({ id: 1, code: 'X', screening_result_label: 'ee', components: [
    { id: 'p1', role: 'product', name: 'Mono' }, { id: 'p2', role: 'product', name: 'Bis' }] })
    .map((o) => [o.yieldLabel, o.resultLabel, o.title])).toEqual([['Yield P1 (%)', 'ee P1', 'Mono'], ['Yield P2 (%)', 'ee P2', 'Bis']])
})

test('legacy letters: the Screening column and the parameter that changes', () => {
  const rows = [
    { id: 1, step: 1, temperature: '20', duration: '1 h', screening: 'A' },
    { id: 2, step: 1, temperature: '40', duration: '1 h', screening: 'B' },
  ]
  expect(legacyScreeningColumn(rows, 'conditions')).toEqual({ show: true, parameter: 'temperature', several: false })
  expect(legacyScreeningColumn([{ id: 1, step: 1 }], 'conditions').show).toBe(false)
})
