import { describe, expect, it } from 'vitest'

import type { Component } from '../../api/modules'
import { countCarbons, countProtons, hrmsCalc, siParagraph } from './Characterisation'

describe('characterisation helpers', () => {
  it('calculates HRMS m/z for common ions', () => {
    // ethyl benzoate C9H10O2: [M+H]+ 151.0754, [M+Na]+ 173.0573
    expect(hrmsCalc('C9H10O2', 'M+H')?.mz).toBeCloseTo(151.0754, 4)
    expect(hrmsCalc('C9H10O2', 'M+H')?.ionFormula).toBe('C9H11O2')
    expect(hrmsCalc('C9H10O2', 'M+Na')?.mz).toBeCloseTo(173.0573, 4)
    expect(hrmsCalc('C9H10O2', 'M-H')?.mz).toBeCloseTo(149.0608, 4)
    expect(hrmsCalc('not a formula', 'M+H')).toBeNull()
  })

  it('counts protons and carbons in NMR strings', () => {
    expect(countProtons('δ 8.05 (d, J = 7.6 Hz, 2H), 7.55 (t, 1H), 7.43 (t, 2H), 4.38 (q, 2H), 1.39 (t, 3H)')).toBe(10)
    expect(countCarbons('δ 166.6, 132.8, 130.5, 129.5 (2C), 128.3 (2C), 60.9, 14.3')).toBe(9)
  })

  it('writes a journal-style SI paragraph', () => {
    const p = { name: 'Ethyl benzoate', actual_mass_mg: 705, mw: 150.17, product_purity: null, yield_percent: 94 } as unknown as Component
    const { text, html } = siParagraph(
      p,
      { appearance: 'colourless oil', rf: '0.45', rf_eluent: 'hexane/EtOAc 4:1', nmr_1h: 'δ 8.05 (d, J = 7.6 Hz, 2H)', nmr_1h_freq: '400', nmr_1h_solvent: 'CDCl3', hrms_ion: 'ESI', hrms_found: '151.0756' },
      'C9H10O2',
      3,
    )
    expect(text).toContain('Ethyl benzoate (3):')
    expect(text).toContain('Colourless oil (705 mg, 4.69 mmol, 94%).')
    expect(text).toContain('Rf = 0.45 (hexane/EtOAc 4:1).')
    expect(text).toContain('¹H NMR (400 MHz, CDCl3) δ 8.05 (d, J = 7.6 Hz, 2H).')
    expect(text).toContain('HRMS (ESI) m/z: [M + H]⁺ calcd for C9H11O2 151.0754; found 151.0756.')
    expect(html).toContain('CDCl<sub>3</sub>')
    expect(html).toContain('<i>J</i> =')
  })
})
