import { describe, expect, it } from 'vitest'

import type { PubChemResult } from '../api/types'
import { pubchemFacts } from './PubChemCard'

const base: PubChemResult = { pubchem_cid: 7961, name: 'Toluene', formula: 'C7H8', mw: 92.14, smiles: 'Cc1ccccc1', cas: '108-88-3', synonyms: [], ghs_pictograms: [], signal_word: '', h_statements: [], p_statements: [], existing_id: null }

describe('pubchemFacts', () => {
  it('lists what PubChem gave, with units', () => {
    const f = Object.fromEntries(pubchemFacts({ ...base, density: 0.8669, mp_low: -95, bp: 110.6 }))
    expect(f).toEqual({ CAS: '108-88-3', Formula: 'C7H8', M: '92.14 g/mol', Density: '0.8669 g/mL', mp: '-95 °C', bp: '110.6 °C' })
  })
  it('shows a melting range and a reduced-pressure boiling point', () => {
    const f = Object.fromEntries(pubchemFacts({ ...base, mp_low: 122, mp_high: 123, bp: 80, bp_pressure_mbar: 13 }))
    expect(f.mp).toBe('122–123 °C')
    expect(f.bp).toBe('80 °C (13 mbar)')
  })
})
