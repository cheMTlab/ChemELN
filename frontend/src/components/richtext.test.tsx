import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { xlsx, zip } from './exporting'
import { plainSub, rich } from './RichText'

const html = (s: string) => renderToStaticMarkup(<>{rich(s)}</>)

describe('scientific text', () => {
  it('puts formula counts down and charges up', () => {
    expect(html('Dry over Na2SO4')).toBe('Dry over Na<sub>2</sub>SO<sub>4</sub>')
    expect(html('Pd(PPh3)4')).toBe('Pd(PPh<sub>3</sub>)<sub>4</sub>')
    expect(html('Et3NH+')).toBe('Et<sub>3</sub>NH<sup>+</sup>')
    expect(html('pKa (H2O)')).toBe('pK<sub>a</sub> (H<sub>2</sub>O)')
  })
  it('reads explicit markers and special cases', () => {
    expect(html('K_SV')).toBe('K<sub>SV</sub>')
    expect(html('Polarity E_T(30)')).toBe('Polarity E<sub>T</sub>(30)')
    expect(html('A = e^intercept')).toBe('A = e<sup>intercept</sup>')
    expect(html('DMSO-d6')).toBe('DMSO-d<sub>6</sub>')
    expect(html('an SN2 reaction')).toBe('an S<sub>N</sub>2 reaction')
    expect(html('pKa2')).toBe('pK<sub>a2</sub>')
  })
  it('leaves words, wavelengths and column names alone', () => {
    expect(html('A260/A280 ratio')).toBe('A260/A280 ratio')
    expect(html('THF and DMSO')).toBe('THF and DMSO')
    expect(html('C18 column, ln2/k')).toBe('C18 column, ln2/k')
  })
  it('uses Unicode subscripts where only plain text fits (chart axes)', () => {
    expect(plainSub('I_0/I')).toBe('I₀/I')
    expect(plainSub('CO2 uptake')).toBe('CO₂ uptake')
  })
})

describe('xlsx', () => {
  it('writes a valid zip with the workbook parts', () => {
    const z = zip([{ name: 'a.txt', data: 'hello' }])
    expect([z[0], z[1], z[2], z[3]]).toEqual([0x50, 0x4b, 0x03, 0x04]) // "PK\x03\x04"
    const book = new TextDecoder().decode(xlsx([{ name: 'Data', rows: [['x', 'y'], [1, 2.5]] }]))
    expect(book).toContain('xl/worksheets/sheet1.xml')
    expect(book).toContain('<c r="B2"><v>2.5</v></c>')
    expect(book).toContain('<sheet name="Data"')
  })
})

describe('recipe scaling', async () => {
  const { scaleAmount } = await import('../pages/bio/LabRegisters')
  it('scales masses and volumes, keeps concentrations', () => {
    expect(scaleAmount({ name: 'NaCl', amount: 8, unit: 'g' }, 1000, 500)).toBe('4 g')
    expect(scaleAmount({ name: 'KCl', amount: 0.2, unit: 'g' }, 1000, 100)).toBe('20 mg')
    expect(scaleAmount({ name: 'Tris', amount: 50, unit: 'mM' }, 1000, 100)).toBe('50 mM')
    expect(scaleAmount({ name: 'glycerol', amount: 500, unit: 'µL' }, 10, 50)).toBe('2.5 mL')
  })
})
