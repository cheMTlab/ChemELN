// Analysis blocks (ported from abspace AnalysisBlocks.test.jsx) and the rich-text reagent keys with ChemELN's UUIDs.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

import { REAGENT_KEY, sanitizeHtml } from '../../../../eln/richText'
import AnalysisBlocks, { composeParameters, parseParameters, splitParameters } from '../AnalysisBlocks'
import type { Analysis, Row } from '../types'

const api = vi.hoisted(() => ({
  addAnalysis: vi.fn(),
  updateAnalysis: vi.fn(),
  deleteAnalysis: vi.fn(),
}))
vi.mock('../api', () => api)

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

test('imported parameters are read as key-value pairs', () => {
  expect(parseParameters('MHz: 600, Nucleus: H, Solvent: CDCl3')).toEqual([['MHz', '600'], ['Nucleus', 'H'], ['Solvent', 'CDCl3']])
  // commas and ratios inside a value do not split it
  expect(parseParameters('Eluent: Hex, EtOAc 9:1, Rf: 0.3')).toEqual([['Eluent', 'Hex, EtOAc 9:1'], ['Rf', '0.3']])
  expect(parseParameters('scan 4000-400, Technique: ATR')).toEqual([[null, 'scan 4000-400'], ['Technique', 'ATR']])
  expect(parseParameters('')).toEqual([])
  expect(parseParameters(null)).toEqual([])
})

test('the technique fields are taken in their order, the rest stays aside', () => {
  const { known, rest } = splitParameters('MHz: 400, nucleus: 1H, Temperature: 298 K, Solvent: CDCl3, Solvent: MeOD', 'NMR')
  expect(known).toEqual([['Nucleus', '1H'], ['MHz', '400'], ['Solvent', 'CDCl3']])
  expect(rest).toEqual([['Temperature', '298 K'], ['Solvent', 'MeOD']])
  expect(splitParameters('a: 1', null)).toEqual({ known: [], rest: [['a', '1']] })
})

test('parameters are written back skipping empty values', () => {
  expect(composeParameters([['Nucleus', '1H'], ['MHz', ''], [null, 'note'], ['Solvent', 'CDCl3']])).toBe('Nucleus: 1H, note, Solvent: CDCl3')
  expect(composeParameters([['MHz', '']])).toBeNull()
})

const NMR: Analysis = {
  id: 'a1', experiment_id: 'e1', name: '1H NMR', document_type: 'NMR', parameters: 'Nucleus: 1H, MHz: 400',
  result_type: null, result_value: null, component_id: 'p1',
}
const PRODUCT = { id: 'p1', role: 'product', name: 'Biphenyl', synthesis_code: { id: 's', code: 'GV-1-1', compound_id: null } } as unknown as Row

test('a block is added, a parameter saved and the product shown; locked blocks are read-only', async () => {
  const onSaved = vi.fn()
  api.addAnalysis.mockResolvedValue({ ...NMR, id: 'a2', name: 'TLC', document_type: 'TLC', parameters: null, component_id: null })
  api.updateAnalysis.mockImplementation(async (_e: string, id: string, changes: Partial<Analysis>) => ({ ...NMR, id, ...changes }))
  render(<AnalysisBlocks experimentId="e1" analyses={[NMR]} components={[PRODUCT]} locked={false} onSaved={onSaved} onRemoved={vi.fn()} />)

  expect(screen.getByLabelText('Analysis 1 product')).toHaveProperty('value', 'p1')
  const solvent = screen.getByLabelText('Analysis 1 Solvent')
  fireEvent.change(solvent, { target: { value: 'CDCl3' } })
  fireEvent.blur(solvent)
  await waitFor(() => expect(api.updateAnalysis).toHaveBeenCalledWith('e1', 'a1', { parameters: 'Nucleus: 1H, MHz: 400, Solvent: CDCl3' }))
  expect(onSaved).toHaveBeenCalledWith('analyses', expect.objectContaining({ id: 'a1' }))

  fireEvent.click(screen.getByRole('button', { name: /Add Analysis/ }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'TLC' }))
  await waitFor(() => expect(api.addAnalysis).toHaveBeenCalledWith('e1', { name: 'TLC', document_type: 'TLC' }))

  cleanup()
  render(<AnalysisBlocks experimentId="e1" analyses={[NMR]} components={[PRODUCT]} locked onSaved={vi.fn()} onRemoved={vi.fn()} />)
  expect(screen.getByText('Product: Biphenyl (GV-1-1)')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Add Analysis/ })).toBeNull()
})

test('reagent links keep abspace numeric keys and ChemELN UUID keys', () => {
  const uuid = '3f2b0f9e-8f1a-4c41-9a57-0f6b7b0d2a11'
  for (const key of ['c12', 's4', 'k3', 'kt5', 'kd5', `c${uuid}`, `s${uuid}`, `k${uuid}`, `kt${uuid}`, `kd${uuid}`]) {
    expect(REAGENT_KEY.test(key)).toBe(true)
    expect(sanitizeHtml(`<p><span data-reagent="${key}">THF</span></p>`)).toBe(`<p><span data-reagent="${key}">THF</span></p>`)
  }
  for (const key of ['x12', `x${uuid}`, 'c3f2b0f9e-8f1a', 'C12', 'c12 x']) {
    expect(REAGENT_KEY.test(key)).toBe(false)
    expect(sanitizeHtml(`<p><span data-reagent="${key}">THF</span></p>`)).toBe('<p>THF</p>')
  }
  // colours and tables are kept, scripts and handlers are not
  expect(sanitizeHtml('<p><span style="color: #c0392b; font-size: 40px">red</span><script>x</script></p>'))
    .toBe('<p><span style="color: #c0392b">red</span></p>')
  expect(sanitizeHtml('<table><tbody><tr><td colspan="2" onclick="x">a</td></tr></tbody></table>'))
    .toBe('<table><tbody><tr><td colspan="2">a</td></tr></tbody></table>')
})

test('"@" and the start of a name list the reagents; Enter writes the reagent linked to its row', async () => {
  const { default: RichTextEditor } = await import('../RichTextEditor')
  const uuid = '3f2b0f9e-8f1a-4c41-9a57-0f6b7b0d2a11'
  const onSave = vi.fn(async () => true)
  render(<RichTextEditor label="Procedure" value="" onSave={onSave}
    insertables={[{ key: `c${uuid}`, group: 'Reactants', label: 'Aniline', text: 'Aniline (465 mg, 5 mmol, 1 equiv)' },
      { key: `s${uuid}`, group: 'Solvents', label: 'DCM', text: 'DCM (10 mL)' }]} />)
  const box = screen.getByRole('textbox', { name: 'Procedure' })
  box.focus()
  box.innerHTML = '<p>Add @Ani</p>'
  const text = box.querySelector('p')!.firstChild as Text
  const range = document.createRange()
  range.setStart(text, text.length)
  range.collapse(true)
  document.getSelection()!.removeAllRanges()
  document.getSelection()!.addRange(range)
  fireEvent.input(box)
  const list = await screen.findByRole('listbox', { name: 'Reagents of the tables' })
  expect(list.textContent).toContain('Aniline')
  expect(list.textContent).not.toContain('DCM')
  fireEvent.keyDown(box, { key: 'Enter' })
  const span = box.querySelector('span[data-reagent]')
  expect(span?.getAttribute('data-reagent')).toBe(`c${uuid}`)
  expect(span?.textContent).toBe('Aniline (465 mg, 5 mmol, 1 equiv)')
  expect(box.textContent).not.toContain('@Ani')
})
