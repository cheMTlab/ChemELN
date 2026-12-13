import { describe, expect, it } from 'vitest'

import { buildSi, byNumber, latexEscape, type SiData, segments, toLatex, toMarkdown } from './siCompile'
import { niceStep } from './siDocx'

const data: SiData = {
  project: 'P',
  manuscript_title: 'Rh-catalysed C–H insertion',
  journal: 'Organic Letters',
  general: { text: 'All reagents were used as received.', nmr: [{ nucleus: '1h', frequencies: ['400'] }, { nucleus: '13c', frequencies: ['101'] }], solvents: ['CDCl3'] },
  procedures: [{ label: 'A', title: 'Esterification', experiment_code: 'MB-1', text: 'To a solution of the acid…', compounds: ['1'] }],
  compounds: [
    {
      id: 'b', number: '10', name: 'Late compound', smiles: '', formula: '', role: 'product', is_new: true, reference: '', procedure: '',
      experiment_code: 'MB-9', scale_mmol: null, product: { name: 'Late compound' }, characterization: {}, spectra: [],
      check: { ok: false, missing_labels: ['¹H NMR'], problems: [], warnings: [] },
    },
    {
      id: 'a', number: '1', name: 'Ethyl benzoate', smiles: 'CCOC(=O)c1ccccc1', formula: 'C9H10O2', role: 'product', is_new: true, reference: '',
      procedure: 'A', experiment_code: 'MB-1', scale_mmol: 5,
      product: { name: 'Ethyl benzoate', actual_mass_mg: 705, mw: 150.17, yield_percent: 94 },
      characterization: { appearance: 'colourless oil', nmr_1h: 'δ 8.05 (d, 2H)', nmr_1h_freq: '400', nmr_1h_solvent: 'CDCl3', hrms_found: '151.0756' },
      spectra: [{ technique: 'nmr_1h', label: '¹H NMR', attachment: 'att1', name: 'MB-1_1H.jdx', url: '/media/x.jdx' }],
      check: { ok: true, missing_labels: [], problems: [], warnings: [] },
    },
  ],
  missing: [],
}

describe('buildSi', () => {
  const blocks = buildSi(data)
  const text = blocks.map((b) => ('text' in b ? b.text : '')).join('\n')
  it('has the sections in journal order', () => {
    const h1 = blocks.filter((b) => b.kind === 'h1').map((b) => b.text)
    expect(h1).toEqual(['General Information', 'General Procedures', 'Synthesis and Characterisation', 'Copies of Spectra'])
  })
  it('orders compounds by number, numerically', () => {
    expect(text.indexOf('Ethyl benzoate (1)')).toBeLessThan(text.indexOf('Late compound (10)'))
    expect(['10', '2b', '2a', '1'].map((n) => ({ number: n })).sort(byNumber).map((x) => x.number)).toEqual(['1', '2a', '2b', '10'])
  })
  it('writes the general NMR sentence and the procedure line', () => {
    expect(text).toContain('NMR spectra were recorded at 400 MHz (¹H), 101 MHz (¹³C) in CDCl3.')
    expect(text).toContain('Prepared following GP A on a 5 mmol scale (MB-1).')
  })
  it('reuses the ELN paragraph, without repeating the name', () => {
    const para = blocks.find((b) => b.kind === 'p' && b.text.startsWith('Colourless oil'))
    expect(para?.text).toContain('(705 mg, 4.69 mmol, 94%)')
    expect(para?.text).toContain('HRMS m/z: [M + H]⁺ calcd for C9H11O2 151.0754; found 151.0756')
  })
  it('captions the spectra', () => {
    const s = blocks.find((b) => b.kind === 'spectrum')
    expect(s?.text).toBe('¹H NMR spectrum of 1 (400 MHz, CDCl3)')
  })
  it('exports Markdown and LaTeX', () => {
    const md = toMarkdown(blocks)
    expect(md).toContain('### Ethyl benzoate (**1**)')
    expect(md).toContain('[MB-1_1H.jdx](/media/x.jdx)')
    const tex = toLatex(blocks)
    expect(tex).toContain('\\includegraphics[width=\\textwidth]{spectra/1_nmr_1h.png}')
    expect(tex).toContain('CDCl\\textsubscript{3}')
    expect(tex).toMatch(/\\begin\{document\}[\s\S]*\\end\{document\}/)
  })
})

describe('latex and runs', () => {
  it('escapes LaTeX specials and turns symbols into commands', () => {
    expect(latexEscape('50% ee & 3_a')).toBe('50\\% ee \\& 3\\_a')
    expect(latexEscape('δ 7.26, 25 °C, ¹H')).toBe('$\\delta$ 7.26, 25 \\textdegree{}C, \\textsuperscript{1}H')
  })
  it('splits html into styled runs', () => {
    expect(segments('<i>J</i> = 7 Hz, CDCl<sub>3</sub>')).toEqual([
      { text: 'J', i: true },
      { text: ' = 7 Hz, CDCl' },
      { text: '3', sub: true },
    ])
  })
  it('picks round axis steps', () => {
    expect(niceStep(0.93)).toBe(1)
    expect(niceStep(23)).toBe(20)
    expect(niceStep(380)).toBe(500)
  })
})
