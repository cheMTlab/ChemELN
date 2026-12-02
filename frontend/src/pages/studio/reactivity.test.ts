import { describe, expect, it } from 'vitest'

import { cdft, pairAnalysis } from './reactivity'

describe('conceptual DFT pair analysis', () => {
  it('computes μ, η and ω', () => {
    const r = cdft({ ip: 9, ea: 1 })
    expect(r.mu).toBeCloseTo(-5)
    expect(r.eta).toBeCloseTo(8)
    expect(r.omega).toBeCloseTo(25 / 16)
  })
  it('finds donor, electrophile, dominant FMO gap and the bonding atoms', () => {
    // electron-rich diene (low IP) + electron-poor dienophile (high EA): normal demand
    const diene = { ip: 8.5, ea: -0.5, fukui: [
      { atom: 0, symbol: 'C', f_plus: 0.1, f_minus: 0.30, f_zero: 0.2 },
      { atom: 3, symbol: 'C', f_plus: 0.1, f_minus: 0.28, f_zero: 0.2 },
      { atom: 1, symbol: 'C', f_plus: 0.1, f_minus: 0.10, f_zero: 0.1 },
      { atom: 6, symbol: 'H', f_plus: 0.0, f_minus: 0.50, f_zero: 0.2 }] }
    const dienophile = { ip: 11.0, ea: 1.5, fukui: [
      { atom: 0, symbol: 'C', f_plus: 0.35, f_minus: 0.1, f_zero: 0.2 },
      { atom: 1, symbol: 'C', f_plus: 0.33, f_minus: 0.1, f_zero: 0.2 },
      { atom: 2, symbol: 'O', f_plus: 0.10, f_minus: 0.3, f_zero: 0.2 }] }
    const r = pairAnalysis(diene, dienophile, true)
    expect(r.donor).toBe('A')
    expect(r.electrophile).toBe('B')
    expect(r.dominant).toBe('HOMO(A) → LUMO(B)')
    expect(r.gapAB).toBeCloseTo(7.0)
    expect(r.pairs).toEqual([[0, 0], [3, 1]]) // hydrogens are never suggested
  })
  it('uses f0 for radicals and swaps the pair when B is the nucleophile', () => {
    const r = pairAnalysis(
      { ip: 11, ea: 2, fukui: [{ atom: 2, symbol: 'C', f_plus: 0.5, f_minus: 0.1, f_zero: 0.3 }] },
      { ip: 8, ea: -1, fukui: [{ atom: 4, symbol: 'N', f_plus: 0.1, f_minus: 0.6, f_zero: 0.3 }] },
    )
    expect(r.donor).toBe('B')
    expect(r.pairs).toEqual([[2, 4]]) // A's atom first, B's second
    const rad = pairAnalysis(
      { ip: 9.8, ea: 0.1, radical: true, fukui: [{ atom: 0, symbol: 'C', f_plus: 0.2, f_minus: 0.2, f_zero: 0.9 }] },
      { ip: 10.5, ea: -1.8, fukui: [{ atom: 1, symbol: 'C', f_plus: 0.3, f_minus: 0.3, f_zero: 0.4 }] },
    )
    expect(rad.pairs).toEqual([[0, 1]])
    expect(rad.rationale).toContain('radical')
  })
})
