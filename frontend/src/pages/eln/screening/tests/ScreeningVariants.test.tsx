// Port of abspace ScreeningVariants.test.jsx (19 tests) on ChemELN's API paths (/api/experiments/{id}/…/ with a
// trailing slash, containers search for the reagent picker).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, expect, test, vi } from 'vitest'

import '../../labbook/tests/matchers'
import { chartOptions, isNumericParameter, numberAtStart, numberIn, parameterPresets, reagentAmounts } from '../logic'
import ScreeningVariants from '../ScreeningVariants'
import type { ScreeningExperiment } from '../types'

const json = (body: unknown, status = 200) =>
  new Response(body == null ? '' : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

type Init = RequestInit & { method?: string; body?: string }
const bodyOf = (init: unknown) => JSON.parse(String((init as Init).body))

function mockFetch(handler: (url: string, init: Init) => Response | Promise<Response>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) =>
    handler(String(input), init as Init))
}

function show(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrap = (node: ReactElement) => <QueryClientProvider client={client}>{node}</QueryClientProvider>
  const result = render(wrap(ui))
  return { ...result, rerender: (node: ReactElement) => result.rerender(wrap(node)) }
}

const noop = () => {}

const exp: ScreeningExperiment = {
  id: 5, code: 'ABS-330', kind: 'screening', screening_columns: ['Solvent', 'Time'], screening_result_label: 'ee (%)',
  variants: [{ id: 1, letter: 'A', code: 'ABS-330A', parameters: { Solvent: 'THF' }, yield_percent: 61, result: null }],
}

afterEach(() => { cleanup(); vi.restoreAllMocks() })

test('the variants: code with the letter, the screened parameters, yield and result; + Add variant', async () => {
  const fetch = mockFetch(async (_url, init) => {
    if (init.method === 'POST') return json({ id: 2, letter: 'B', code: 'ABS-330B', parameters: { Solvent: 'THF' } }, 201)
    if (init.method === 'PATCH') return json({ ...exp.variants![0], ...bodyOf(init), parameters: { Solvent: 'Toluene' } })
    throw new Error('Unexpected call')
  })
  show(<ScreeningVariants experiment={exp} editable onChanged={noop} />)

  expect(screen.getByText('ABS-330A')).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: 'ABS-330A Solvent' })).toHaveValue('THF')
  expect(screen.getByRole('textbox', { name: 'ABS-330A Yield (%)' })).toHaveValue('61')
  expect(screen.getByRole('textbox', { name: 'Name of the result column' })).toHaveValue('ee (%)')

  const solvent = screen.getByRole('textbox', { name: 'ABS-330A Solvent' })
  fireEvent.change(solvent, { target: { value: 'Toluene' } })
  fireEvent.blur(solvent)
  await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/experiments/5/variants/1/', expect.objectContaining({ method: 'PATCH' })))
  const [, init] = fetch.mock.calls.find(([, i]) => i?.method === 'PATCH')!
  expect(bodyOf(init)).toEqual({ parameters: { Solvent: 'Toluene' } })

  fireEvent.click(screen.getByRole('button', { name: '+ Add variant' }))
  expect(await screen.findByText('ABS-330B')).toBeInTheDocument()
})

test('a signed screening shows the variants as text', () => {
  show(<ScreeningVariants experiment={exp} editable={false} onChanged={noop} />)
  expect(screen.getByText('THF')).toBeInTheDocument()
  expect(screen.getByRole('columnheader', { name: 'ee (%)' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '+ Add variant' })).not.toBeInTheDocument()
})

test('Export: Excel, Word and PDF of the screening, for who may export', () => {
  const { unmount } = show(<ScreeningVariants experiment={exp} editable onChanged={noop} canExport />)
  const group = screen.getByRole('group', { name: 'Export the screening' })
  expect(group.querySelectorAll('a')).toHaveLength(3)
  expect(screen.getByRole('link', { name: 'Word' })).toHaveAttribute('href', '/api/experiments/5/screening-export/?format=docx')
  expect(screen.getByRole('link', { name: 'Excel' })).toHaveAttribute('href', '/api/experiments/5/screening-export/?format=xlsx')
  expect(screen.getByRole('link', { name: 'PDF' })).toHaveAttribute('href', '/api/experiments/5/screening-export/?format=pdf')
  unmount()
  show(<ScreeningVariants experiment={exp} editable onChanged={noop} />)
  // Without the export permission (no signed-in user here): no downloads, the chart stays
  expect(screen.queryByRole('link', { name: 'Word' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Chart…' })).toBeInTheDocument()
})

// ---------- reagents from the inventory, fill down, several products, charts ----------

const reaction: ScreeningExperiment = {
  ...exp,
  screening_reagents: [{ name: 'Base', role: 'base' }],
  screening_increments: { Time: '1' },
  components: [
    { id: 10, role: 'reactant', name: 'Aryl bromide', is_substrate: true, mmol_value: 0.5, molecular_weight: 157 },
    { id: 20, role: 'product', name: 'Mono' },
    { id: 21, role: 'product', name: 'Bis' },
  ],
  variants: [
    { id: 1, letter: 'A', code: 'ABS-330A', parameters: { Solvent: 'THF', Time: '2 h' },
      reagents: { Base: { name: 'K2CO3', compound_id: 5, internal_code: 'C08-123', molecular_weight: 138.2, equivalents: 2 } },
      product_results: { 20: { yield_percent: 40 } } },
    { id: 2, letter: 'B', code: 'ABS-330B', parameters: { Solvent: 'Toluene', Time: '3 h' }, reagents: {}, product_results: {} },
  ],
}
const variantsOf = (e: ScreeningExperiment) => e.variants!

test('a reagent shows its equivalents and the amounts from the limiting reactant', () => {
  expect(reagentAmounts({ equivalents: 2, molecular_weight: 138.2 }, 0.5)).toEqual({ mmol: 1, mass: 138.2, volume: null })
  show(<ScreeningVariants experiment={reaction} editable onChanged={noop} />)
  expect(screen.getByText('K2CO3')).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: 'ABS-330A Base equivalents' })).toHaveValue('2')
  expect(screen.getByText(/1 mmol · 138\.2 mg/)).toBeInTheDocument()
})

test('several products: a yield and a result column for each', () => {
  show(<ScreeningVariants experiment={reaction} editable onChanged={noop} />)
  expect(screen.getByRole('columnheader', { name: 'Yield P1 (%)' })).toHaveAttribute('title', 'Mono')
  expect(screen.getByRole('columnheader', { name: 'Yield P2 (%)' })).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: 'ABS-330A Yield P1 (%)' })).toHaveValue('40')
  expect(screen.queryByRole('columnheader', { name: 'Yield (%)' })).not.toBeInTheDocument()
})

test('fill down copies a parameter to the variants below', async () => {
  const fetch = mockFetch(async (_url, init) => json({ ...variantsOf(reaction)[1], parameters: bodyOf(init).parameters }))
  show(<ScreeningVariants experiment={reaction} editable onChanged={noop} />)
  fireEvent.click(screen.getByRole('button', { name: 'Copy ABS-330A Solvent down' }))
  await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/experiments/5/variants/2/', expect.anything()))
  expect(bodyOf(fetch.mock.calls[0][1])).toEqual({ parameters: { Solvent: 'THF' } })
})

test('choosing a reagent: the search window (bottles), then its equivalents', async () => {
  const cs = { id: 'c6', name: 'Cs2CO3', mw: 325.8, smiles: '', density: null }
  const fetch = mockFetch(async (url) => {
    if (url.startsWith('/api/containers/?')) {
      return json({ count: 1, next: null, previous: null, results: [
        { id: 'b60', barcode: 'B-0060', label_code: 'C08-200', status: 'available', location_path: 'C1', compound: 'c6', compound_detail: cs },
      ] })
    }
    if (url.startsWith('/api/eln/products/?')) return json([])
    return json({ ...variantsOf(reaction)[1], reagents: { Base: { name: 'Cs2CO3', compound_id: 'c6', equivalents: 2 } } })
  })
  show(<ScreeningVariants experiment={reaction} editable onChanged={noop} />)
  fireEvent.click(screen.getByRole('button', { name: 'Choose Base for ABS-330B' }))
  const dialog = screen.getByRole('dialog', { name: 'Base for ABS-330B' })
  fireEvent.change(within(dialog).getByLabelText('Search the inventory'), { target: { value: 'cs2' } })
  fireEvent.click(await within(dialog).findByRole('button', { name: /Use Cs2CO3 bottle/ }, { timeout: 5000 }))
  const eqDialog = await screen.findByRole('dialog', { name: 'Base for ABS-330B' })
  // the equivalents of the variant above are proposed
  expect(within(eqDialog).getByRole('textbox', { name: /Equivalents/ })).toHaveValue('2')
  fireEvent.click(within(eqDialog).getByRole('button', { name: 'Use' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  const [, init] = fetch.mock.calls.find(([url]) => url === '/api/experiments/5/variants/2/')!
  expect(bodyOf(init).reagents.Base).toEqual(expect.objectContaining({ compound_id: 'c6', container_id: 'b60', equivalents: 2 }))
}, 20000)

test('chart: X from any column, Y from the yields and results, numbers read from the cells', () => {
  expect(numberIn('65 °C')).toBe(65)
  expect(numberIn('92:8')).toBe(92)
  expect(numberIn('rt')).toBeNull()
  const outcomes = [{ product: null, yieldLabel: 'Yield (%)', resultLabel: 'ee (%)', title: null }]
  const { xs, ys } = chartOptions(reaction, variantsOf(reaction), outcomes)
  expect(xs.map((o) => o.label)).toEqual(['Variant (code)', 'Solvent', 'Time', 'Base', 'Base (eq)'])
  expect(ys.map((o) => o.label)).toEqual(['Yield (%)', 'ee (%)'])
  expect(xs.find((o) => o.label === 'Time')!.value(variantsOf(reaction)[1])).toBe('3 h')
})

test('the chart window draws the chosen data and can be downloaded', () => {
  show(<ScreeningVariants experiment={{ ...reaction, components: reaction.components!.slice(0, 2) }} editable onChanged={noop} />)
  fireEvent.click(screen.getByRole('button', { name: 'Chart…' }))
  const dialog = screen.getByRole('dialog', { name: 'Chart of the variants' })
  expect(within(dialog).getByRole('img')).toBeInTheDocument()
  expect(within(dialog).getByRole('button', { name: 'Download PNG' })).not.toBeDisabled()
})

test('parameters from a menu of presets (or another name); increments only for the numeric ones, under their title', async () => {
  const patch = mockFetch(async (_url, init) => json({ ...reaction, ...bodyOf(init) }))
  show(<ScreeningVariants experiment={reaction} editable onChanged={noop} />)
  const timeHead = screen.getByRole('textbox', { name: 'Name of column 2' }).closest('th')!
  expect(within(timeHead).getByRole('textbox', { name: 'Increment of Time' })).toHaveValue('1')
  expect(screen.queryByRole('textbox', { name: 'Increment of Solvent' })).not.toBeInTheDocument()
  expect(isNumericParameter('Wavelength (nm)')).toBe(true)
  expect(isNumericParameter('Solvent')).toBe(false)

  fireEvent.click(screen.getByRole('button', { name: '+ Add parameter ▾' }))
  expect(screen.queryByRole('menuitem', { name: 'Solvent' })).not.toBeInTheDocument() // already a column
  fireEvent.click(screen.getByRole('menuitem', { name: 'Wavelength (nm)' }))
  await waitFor(() => expect(patch).toHaveBeenCalled())
  expect(bodyOf(patch.mock.calls[0][1]).screening_columns).toEqual(['Solvent', 'Time', 'Wavelength (nm)'])
})

test('+ Add parameter: Other (write it)', async () => {
  const patch = mockFetch(async (_url, init) => json({ ...reaction, ...bodyOf(init) }))
  show(<ScreeningVariants experiment={reaction} editable onChanged={noop} />)
  fireEvent.click(screen.getByRole('button', { name: '+ Add parameter ▾' }))
  expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()
  fireEvent.change(screen.getByRole('textbox', { name: 'Other parameter' }), { target: { value: 'Atmosphere' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add' }))
  await waitFor(() => expect(patch).toHaveBeenCalled())
  expect(bodyOf(patch.mock.calls[0][1]).screening_columns).toEqual(['Solvent', 'Time', 'Atmosphere'])
  // a non-numeric name: no increment under it
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Name of column 3' })).toHaveValue('Atmosphere'))
  expect(screen.queryByRole('textbox', { name: 'Increment of Atmosphere' })).not.toBeInTheDocument()
})

test('+ Add substance: a reagent column of the chosen type', async () => {
  const patch = mockFetch(async (_url, init) => json({ ...reaction, ...bodyOf(init) }))
  show(<ScreeningVariants experiment={reaction} editable onChanged={noop} />)
  fireEvent.click(screen.getByRole('button', { name: '+ Add substance ▾' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Base' }))
  await waitFor(() => expect(patch).toHaveBeenCalled())
  // "Base" is taken: the new column is "Base 2"
  expect(bodyOf(patch.mock.calls[0][1]).screening_reagents).toEqual([
    { name: 'Base', role: 'base' }, { name: 'Base 2', role: 'base' }])
})

test('the chart window downloads Excel (data and table) for who may export', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Blob(['x']), { status: 200 }))
  URL.createObjectURL = vi.fn(() => 'blob:chart')
  URL.revokeObjectURL = vi.fn()
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  show(<ScreeningVariants experiment={{ ...reaction, components: reaction.components!.slice(0, 2) }} editable
    onChanged={noop} canExport />)
  fireEvent.click(screen.getByRole('button', { name: 'Chart…' }))
  fireEvent.click(screen.getByRole('button', { name: 'Download Excel' }))
  await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/experiments/5/screening-chart.xlsx/', expect.anything()))
  const body = bodyOf(fetch.mock.calls[0][1])
  expect(body.x).toEqual(['THF', 'Toluene'])
  expect(body.series[0].label).toBe('Yield (%)')
  expect(body.kind).toBe('line')
  await waitFor(() => expect(click).toHaveBeenCalled())
})

test('the chart Excel error is shown', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ series: ['Ensure this field has at least 1 elements.'] }, 400))
  show(<ScreeningVariants experiment={{ ...reaction, components: reaction.components!.slice(0, 2) }} editable
    onChanged={noop} canExport />)
  fireEvent.click(screen.getByRole('button', { name: 'Chart…' }))
  fireEvent.click(screen.getByRole('button', { name: 'Download Excel' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Excel not created: series: Ensure')
})

test('the increment of a parameter can go down: + and − are both shown, the one chosen is pressed', async () => {
  const patch = mockFetch(async (_url, init) => json({ ...reaction, ...bodyOf(init) }))
  show(<ScreeningVariants experiment={reaction} editable onChanged={noop} />)
  const plus = screen.getByRole('button', { name: 'Time increases in each new variant' })
  const minus = screen.getByRole('button', { name: 'Time decreases in each new variant' })
  expect(plus).toHaveAttribute('aria-pressed', 'true')
  expect(minus).toHaveAttribute('aria-pressed', 'false')
  fireEvent.click(minus)
  await waitFor(() => expect(patch).toHaveBeenCalled())
  expect(bodyOf(patch.mock.calls[0][1]).screening_increments).toEqual({ Time: '-1' })
  await waitFor(() => expect(minus).toHaveAttribute('aria-pressed', 'true'))
  expect(screen.getByRole('textbox', { name: 'Increment of Time' })).toHaveValue('1')
  // and back up
  fireEvent.click(plus)
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(2))
  expect(bodyOf(patch.mock.calls[1][1]).screening_increments).toEqual({ Time: '1' })
})

test('+ Add parameter offers the equivalents of the reactants of the table, not the limiting one', async () => {
  const exp3: ScreeningExperiment = {
    ...reaction,
    components: [
      { id: 10, role: 'reactant', name: 'A', is_substrate: true, mmol_value: 0.5, molecular_weight: 100 },
      { id: 11, role: 'reactant', name: 'B', equivalents: 1.5, molecular_weight: 200 },
      { id: 12, role: 'catalyst', name: 'C' },
      { id: 20, role: 'product', name: 'D' },
      { id: 21, role: 'product', name: 'E' },
    ],
  }
  expect(parameterPresets(exp3.components!).map((p) => p.name)).toEqual([
    'Time', 'Temperature (°C)', 'Solvent', 'Equivalents of B', 'Equivalents of C', 'Wavelength (nm)', 'Concentration (M)'])
  const first = variantsOf(exp3)[0]
  const fetch = mockFetch(async (url, init) => (url.includes('/variants/')
    ? json({ ...first, parameters: { ...first.parameters, ...bodyOf(init).parameters } })
    : json({ ...exp3, ...bodyOf(init) })))
  const { rerender } = show(<ScreeningVariants experiment={exp3} editable onChanged={noop} />)
  fireEvent.click(screen.getByRole('button', { name: '+ Add parameter ▾' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Equivalents of B' }))
  // the column, then every variant (A and B) starting from the equivalents of B in the table
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
  expect(bodyOf(fetch.mock.calls[0][1]).screening_columns).toEqual(['Solvent', 'Time', 'Equivalents of B'])
  expect(fetch.mock.calls.slice(1).map(([url, init]) => [url, bodyOf(init)])).toEqual([
    ['/api/experiments/5/variants/1/', { parameters: { 'Equivalents of B': '1.5' } }],
    ['/api/experiments/5/variants/2/', { parameters: { 'Equivalents of B': '1.5' } }],
  ])
  // the amounts of B in each variant, from the limiting reactant (0.5 mmol × 1.5 eq = 0.75 mmol, 150 mg)
  rerender(<ScreeningVariants experiment={{ ...exp3, screening_columns: ['Equivalents of B'],
    variants: [{ ...first, parameters: { 'Equivalents of B': '1.5' } }] }} editable onChanged={noop} />)
  expect(await screen.findByText(/0\.75 mmol · 150 mg/)).toBeInTheDocument()
})

// ---------- renaming a column: the names as the server keeps them (spaces collapsed, 50 characters) ----------

function renameMock() {
  return mockFetch(async (url, init) => {
    const body = bodyOf(init)
    if (url.includes('/variants/')) {
      const v = variantsOf(reaction).find((x) => url.endsWith(`/variants/${x.id}/`))!
      return json({ ...v, parameters: { ...v.parameters, ...body.parameters }, reagents: { ...v.reagents, ...body.reagents } })
    }
    return json({ ...reaction, ...body })
  })
}

function rename(label: string, value: string) {
  const cell = screen.getByRole('textbox', { name: label })
  fireEvent.change(cell, { target: { value } })
  fireEvent.blur(cell)
  return cell
}

test('a column renamed to the same name (a space at the end, a double space) saves nothing and keeps the values', async () => {
  const fetch = renameMock()
  const exp2 = { ...reaction, screening_columns: ['Solvent', 'Reaction time'], screening_increments: { 'Reaction time': '1' },
    variants: variantsOf(reaction).map((v) => ({ ...v, parameters: { Solvent: v.parameters!.Solvent, 'Reaction time': v.parameters!.Time } })) }
  show(<ScreeningVariants experiment={exp2} editable onChanged={noop} />)

  const cell = rename('Name of column 2', 'Reaction time ')
  await waitFor(() => expect(cell).toHaveValue('Reaction time'))
  rename('Name of column 2', 'Reaction  time')
  await waitFor(() => expect(cell).toHaveValue('Reaction time'))
  rename('Name of reagent column 1', ' Base ')
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Name of reagent column 1' })).toHaveValue('Base'))
  await new Promise((resolve) => { setTimeout(resolve, 50) })
  expect(fetch).not.toHaveBeenCalled()
})

test('a column cannot take the name of another one (whatever the case): nothing is saved', async () => {
  const fetch = renameMock()
  show(<ScreeningVariants experiment={reaction} editable onChanged={noop} />)

  const time = rename('Name of column 2', 'solvent')
  expect(await screen.findByRole('alert')).toHaveTextContent('There is already a column “solvent”')
  await waitFor(() => expect(time).toHaveValue('Time'))
  const base = rename('Name of reagent column 1', 'TIME')
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('There is already a column “TIME”'))
  await waitFor(() => expect(base).toHaveValue('Base'))
  expect(fetch).not.toHaveBeenCalled()
})

test('a renamed column moves its values and increment; the new name comes last in each variant', async () => {
  const fetch = renameMock()
  show(<ScreeningVariants experiment={reaction} editable onChanged={noop} />)

  rename('Name of column 2', '  Reaction   time ')
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
  const sent = fetch.mock.calls.map(([url, init]) => [url, bodyOf(init)])
  expect(sent[0]).toEqual(['/api/experiments/5/', {
    screening_columns: ['Solvent', 'Reaction time'], screening_increments: { 'Reaction time': '1' } }])
  // the server applies the keys in order: the old one is cleared first, then the new one is written
  expect(Object.keys(sent[1][1].parameters)).toEqual(['Time', 'Reaction time'])
  expect(sent.slice(1)).toEqual([
    ['/api/experiments/5/variants/1/', { parameters: { Time: '', 'Reaction time': '2 h' } }],
    ['/api/experiments/5/variants/2/', { parameters: { Time: '', 'Reaction time': '3 h' } }],
  ])

  rename('Name of reagent column 1', 'Inorganic  base')
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(5))
  const reagents = bodyOf(fetch.mock.calls[4][1]).reagents
  expect(bodyOf(fetch.mock.calls[3][1]).screening_reagents).toEqual([{ name: 'Inorganic base', role: 'base' }])
  expect(Object.keys(reagents)).toEqual(['Base', 'Inorganic base'])
  expect(reagents.Base).toBeNull()
})

test('chart: X is a number only when the cell starts with one (codes and formulas are categories)', () => {
  expect(numberAtStart('65 °C')).toBe(65)
  expect(numberAtStart('-78 °C')).toBe(-78)
  expect(numberAtStart('1,5 eq')).toBe(1.5)
  expect(numberAtStart(2)).toBe(2)
  expect(numberAtStart('ABS-330A')).toBeNull()
  expect(numberAtStart('K2CO3')).toBeNull()
  expect(numberAtStart('rt')).toBeNull()

  const exp2 = { ...reaction, components: reaction.components!.slice(0, 2),
    variants: [{ ...variantsOf(reaction)[0], yield_percent: 40 }, { ...variantsOf(reaction)[1], yield_percent: 55 }] }
  show(<ScreeningVariants experiment={exp2} editable onChanged={noop} />)
  fireEvent.click(screen.getByRole('button', { name: 'Chart…' }))
  const dialog = screen.getByRole('dialog', { name: 'Chart of the variants' })
  const xSelect = within(dialog).getByRole('combobox', { name: 'X axis:' })
  // the codes ABS-330A and ABS-330B: a bar each (not two points on the same X, −330)
  fireEvent.change(xSelect, { target: { value: 'code' } })
  const chart = within(dialog).getByRole('img')
  expect(chart.querySelectorAll('circle')).toHaveLength(0)
  expect(chart.querySelectorAll('rect').length).toBeGreaterThan(2)
  expect(within(chart).getByText('ABS-330A')).toBeInTheDocument()
  // Time (2 h, 3 h) is a number: points on a line
  fireEvent.change(xSelect, { target: { value: 'p:Time' } })
  expect(within(dialog).getByRole('img').querySelectorAll('circle')).toHaveLength(2)
})

test('Best conditions: one variant, highlighted; the page is told to read the experiment again', async () => {
  const two = { ...exp, variants: [...variantsOf(exp), { id: 2, letter: 'B', code: 'ABS-330B', parameters: {}, yield_percent: 80, result: '92' }] }
  const onChanged = vi.fn()
  const fetch = mockFetch(async (_url, init) => {
    if (init.method === 'PATCH') return json({ ...two.variants[1], is_best: true })
    throw new Error('Unexpected call')
  })
  show(<ScreeningVariants experiment={two} editable onChanged={onChanged} />)
  expect(screen.getByRole('columnheader', { name: 'Best conditions' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('radio', { name: 'Best conditions: ABS-330B' }))
  await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/experiments/5/variants/2/', expect.objectContaining({ method: 'PATCH' })))
  const [, init] = fetch.mock.calls.find(([, i]) => i?.method === 'PATCH')!
  expect(bodyOf(init)).toEqual({ is_best: true })
  await waitFor(() => expect(onChanged).toHaveBeenCalled())
  expect(screen.getByText('ABS-330B').closest('tr')).toHaveClass('variant-best')
})

test('yield: not a number is refused and the cell goes back', async () => {
  const fetch = mockFetch(async () => json({}))
  show(<ScreeningVariants experiment={exp} editable onChanged={noop} />)
  const cell = rename('ABS-330A Yield (%)', 'abc')
  expect(await screen.findByRole('alert')).toHaveTextContent('Yield: not a number')
  await waitFor(() => expect(cell).toHaveValue('61'))
  expect(fetch).not.toHaveBeenCalled()
})

test('delete a variant after a confirm; a server error is shown', async () => {
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  const fetch = mockFetch(async () => json({ detail: 'Experiment signed: it can no longer be edited' }, 409))
  show(<ScreeningVariants experiment={exp} editable onChanged={noop} />)
  fireEvent.click(screen.getByRole('button', { name: 'Delete variant ABS-330A' }))
  expect(window.confirm).toHaveBeenCalledWith('Delete the variant ABS-330A?')
  expect(await screen.findByRole('alert')).toHaveTextContent('Variant not deleted: Experiment signed: it can no longer be edited')
  expect(fetch).toHaveBeenCalledWith('/api/experiments/5/variants/1/', expect.objectContaining({ method: 'DELETE' }))
})
