import { describe, expect, it } from 'vitest'
import { fastaOf, highlightRanges } from './sequenceTypes'

describe('sequence bench helpers', () => {
  it('numbers rows from 1', () => {
    const rows = highlightRanges('ABCDEFGHIJ', 4)
    expect(rows).toEqual([
      { start: 1, text: 'ABCD' },
      { start: 5, text: 'EFGH' },
      { start: 9, text: 'IJ' },
    ])
    expect(highlightRanges('', 4)).toEqual([])
  })

  it('writes a FASTA record and drops anything that is not a letter', () => {
    expect(fastaOf('pUC19', 'atgc 1234\nggtt')).toBe('>pUC19\nATGCGGTT\n')
    expect(fastaOf('', 'ATG')).toBe('>sequence\nATG\n')
    const long = fastaOf('x', 'A'.repeat(150))
    expect(long.split('\n').slice(1, 4)).toEqual(['A'.repeat(70), 'A'.repeat(70), 'A'.repeat(10)])
  })
})
