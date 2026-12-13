import { describe, expect, it } from 'vitest'

import { guessMultiplicity, parseXyz } from './XyzImport'

describe('parseXyz', () => {
  it('reads a full XYZ block and keeps its title', () => {
    const p = parseXyz('3\nwater\nO 0 0 0.117\nH 0 0.757 -0.467\nH 0 -0.757 -0.467\n')
    expect(p.atoms).toBe(3)
    expect(p.name).toBe('water')
    expect(p.electrons).toBe(10)
    expect(p.xyz.split('\n')[2]).toBe('O 0.000000 0.000000 0.117000')
  })
  it('takes bare atom lines, atomic numbers and lower-case symbols', () => {
    const p = parseXyz('8 0 0 0\ncl 1.7 0 0', 'ClO')
    expect(p.xyz).toBe('2\nClO\nO 0.000000 0.000000 0.000000\nCl 1.700000 0.000000 0.000000\n')
  })
  it('explains what is wrong', () => {
    expect(() => parseXyz('3\nx\nO 0 0 0\n')).toThrow('says 3 atoms, but 1 follow')
    expect(() => parseXyz('Qq 0 0 0')).toThrow('Unknown element')
    expect(() => parseXyz('C 0 zero 0')).toThrow('not numbers')
  })
  it('guesses singlet or doublet from the electrons', () => {
    expect(guessMultiplicity(10, 0)).toBe(1)
    expect(guessMultiplicity(9, 0)).toBe(2)
    expect(guessMultiplicity(9, -1)).toBe(1)
  })
})
