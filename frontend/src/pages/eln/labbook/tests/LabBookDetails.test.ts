import { expect, test } from 'vitest'

import { booksPrintUrl } from '../ExperimentsPrint'
import { bookStats } from '../LabBookDetails'

test('lab book stats: entries, signed and the best yield', () => {
  expect(bookStats([])).toEqual({ entries: 0, signed: 0, bestYield: null })
  expect(bookStats([
    { signed: true, yield_percent: '72.5' },
    { signed: false, signed_at: '2026-12-01', yield_percent: 91 },
    { signed: false, yield_percent: null },
    { yield_percent: '' },
  ])).toEqual({ entries: 4, signed: 2, bestYield: 91 })
})

test('printing whole lab books', () => {
  expect(booksPrintUrl(['AB', 'C D'])).toBe('/eln/print?books=AB,C%20D')
  expect(booksPrintUrl(['AB'], 'short')).toBe('/eln/print?books=AB&mode=short')
})
