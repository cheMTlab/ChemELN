import { describe, expect, it } from 'vitest'

import { ionMultiplicities } from './StereoPanel'

describe('ionMultiplicities', () => {
  it('closed shell: doublet ions, triplet', () => {
    expect(ionMultiplicities(0)).toEqual({ mult: 1, ion: 2, high: 3 })
  })
  it('a drawn radical: closed-shell ions, quartet', () => {
    expect(ionMultiplicities(1)).toEqual({ mult: 2, ion: 1, high: 4 })
  })
  it('a triplet carbene: doublet ions, quintet', () => {
    expect(ionMultiplicities(2)).toEqual({ mult: 3, ion: 2, high: 5 })
  })
})
