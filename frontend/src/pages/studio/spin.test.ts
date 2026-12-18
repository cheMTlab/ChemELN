import { describe, expect, it } from 'vitest'

import { spinChoices, totalMultiplicity } from './spin'

describe('the spin of molecules that meet', () => {
  it('two radicals couple as a singlet', () => {
    expect(totalMultiplicity([2, 2], 'conserved')).toBe(1)
  })
  it('a triplet partner keeps the search on the triplet (the user’s sensitised [2+2])', () => {
    expect(totalMultiplicity([1, 3], 'conserved')).toBe(3)
    expect(totalMultiplicity([3, 1], 'conserved')).toBe(3)
  })
  it('one molecule keeps its own multiplicity (a triplet biradical stays a triplet)', () => {
    expect(totalMultiplicity([3], 'conserved')).toBe(3)
    expect(totalMultiplicity([2], 'conserved')).toBe(2)
  })
  it('triplet + doublet is a doublet; two triplets can pair to a singlet', () => {
    expect(totalMultiplicity([3, 2], 'conserved')).toBe(2)
    expect(totalMultiplicity([3, 3], 'conserved')).toBe(1)
  })
  it('the other choices: all parallel, or paired after a crossing', () => {
    expect(spinChoices([1, 3])).toEqual({ unpaired: 2, lowest: 3, highest: 3, paired: 1 })
    expect(totalMultiplicity([3], 'singlet')).toBe(1)
    expect(totalMultiplicity([2, 2], 'parallel')).toBe(3)
  })
})
