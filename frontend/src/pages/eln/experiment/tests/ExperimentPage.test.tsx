// Acceptance tests of the experiment page, ported from abspace ExperimentDetailPage.test.jsx, StoichiometryInline,
// ReagentSearchDialog, SolventConditionTables, SynthesisCode, HazardSummary, QuickNote and ReactionScheme tests
// (the cases the port specification lists), on ChemELN's API paths.
import '../../labbook/tests/matchers'

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

import { MantineProvider } from '@mantine/core'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Outlet, Route, Routes, useLocation } from 'react-router-dom'

import type { Me } from '../../../../api/client'
import { ElnUserContext } from '../../labbook/context'
import { fakeUser, json, mockFetch, page } from '../../labbook/tests/testUtils'
import ExperimentPage, { HazardSummary } from '../ExperimentPage'
import { noteArrived } from '../QuickNote'
import { partMolecules } from '../../../../eln/groupedReactionSmiles'
import { textFingerprint } from '../api'
import type { Row } from '../types'

vi.mock('../../../../chem/ketcher', () => ({ createKetcher: async () => { throw new Error('no editor in tests') } }))

const ROW = {
  experiment_id: '1', step: 1, alternate_name: null, smiles: null, density: null, purity_or_concentration: null,
  equivalents: null, mmol_value: null, mass_value: null, mass_unit: 'mg', volume_value: null, volume_unit: 'mL',
  actual_mass_value: null, actual_mass_unit: 'mg', yield_percent: null, source_lot_number: null, source_supplier: null,
  compound_id: null, container_id: null, compound: null, container: null, compound_bottles: null, source: null,
  source_component_id: null, is_substrate: false, used_in: [], outcomes: [], synthesis_code: null,
}

function detail(extra: Record<string, unknown> = {}) {
  return {
    id: '1', notebook_code: 'INL', code: 'INL-001', title: 'Acetylation', status: 'in_progress', kind: 'synthesis',
    signed: false, counter_signed: false, can_edit: true, can_write: true, can_sign: false, can_countersign: false,
    created_by_user_id: 'u3', created_by_name: 'researcher Test', reaction_smiles: null, scheme_ket: null, procedure: '',
    notes: '', reference: '', goal: '', project_name: null, experiment_type: null, started_on: '2026-12-01', finished_on: null,
    deleted_at: null, group: 'g1', previous_step: null, next_steps: [], comments: [], signatures: [], attachments: [],
    components: [
      { ...ROW, id: '10', role: 'reactant', is_substrate: true, name: 'Aniline', molecular_weight: 93.13, equivalents: 1, mmol_value: 5, mass_value: 465.65 },
      { ...ROW, id: '11', role: 'reactant', name: 'Acetic anhydride', molecular_weight: 102.09, equivalents: 1.2, mmol_value: 6,
        mass_value: 612.54, compound_id: '7',
        compound: { id: '7', internal_code: 'C04-1', name: 'Acetic anhydride', smiles: null, molecular_weight: 102.09, density: 1.08 } },
      { ...ROW, id: '12', role: 'product', name: 'Acetanilide', molecular_weight: 135.17 },
    ],
    solvents: [], conditions: [], variants: [],
    ...extra,
  }
}

type Handler = (body: unknown, url: string) => Response | Promise<Response>

function backend(exp: Record<string, unknown>, handlers: Record<string, Handler> = {}) {
  return mockFetch((async (url: string, init: RequestInit & { method: string }) => {
    const key = `${init.method} ${url.split('?')[0]}`
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    if (handlers[key]) return handlers[key](body, url)
    if (key === 'GET /api/experiments/1/') return json(exp)
    if (key === 'GET /api/experiments/1/scheme/') return json({ reaction_smiles: null, molecules: [], missing: 0 })
    if (key === 'POST /api/chem/analyse/') return json({ svg: '<svg></svg>', formula: 'C6H6O', mw: 94.11 })
    if (key === 'GET /api/experiments/1/cost/') return json({ rows: [] })
    if (key === 'GET /api/eln/experiment-values/') return json({ projects: [], types: [] })
    if (key === 'GET /api/experiments/1/safety/') return json({ warnings: [], pictograms: [], h_statements: [], ppe: [], summary: 'ok' })
    return null
  }) as unknown as Parameters<typeof mockFetch>[0])
}

if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {} })) as unknown as typeof window.matchMedia
}

if (!('ResizeObserver' in window)) {
  (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
}

const where = { pathname: '' }
function Where() {
  where.pathname = useLocation().pathname
  return null
}

function renderPage(user: Me = fakeUser('researcher')) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const config = { instance_name: 'Test', structure_editor: 'ketcher' }
  const result = render(
    <MantineProvider>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/eln/1']}>
          <ElnUserContext.Provider value={user}>
            <Where />
            <Routes>
              <Route element={<Outlet context={{ config, me: user }} />}>
                <Route path="/eln/:id" element={<ExperimentPage />} />
                <Route path="/eln" element={<p>List</p>} />
              </Route>
            </Routes>
          </ElnUserContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>
    </MantineProvider>,
  )
  return { router: { state: { get location() { return where } } }, ...result }
}

vi.setConfig({ testTimeout: 30000 })

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
})

// --- stoichiometry (StoichiometryInline.test.jsx) ------------------------------------------------------------------
test('typing mmol shows the calculated mass in grey and leaving the field saves the row', async () => {
  const exp = detail()
  const patch = vi.fn(async (body: unknown) => json({ ...exp.components[0], ...(body as object) }))
  backend(exp, { 'PATCH /api/experiments/1/components/10/': patch, 'PATCH /api/experiments/1/components/batch/': async () => json([]) })
  renderPage()
  const mmol = await screen.findByLabelText('mmol of Aniline')
  await act(async () => {})
  fireEvent.change(mmol, { target: { value: '4' } })
  expect(screen.getByText('→ 372.52 mg')).toHaveClass('calc-preview')
  fireEvent.blur(mmol)
  await waitFor(() => expect(patch).toHaveBeenCalledWith({ mmol_value: 4, mass_value: 372.52 }, expect.anything()))
})

test('the volume with the inventory density gives mass, mmol and equivalents; 0.5 mL is saved as 500 µL', async () => {
  const exp = detail()
  const patch = vi.fn(async (body: unknown) => json({ ...exp.components[1], ...(body as object) }))
  backend(exp, { 'PATCH /api/experiments/1/components/11/': patch })
  renderPage()
  const volume = await screen.findByLabelText('Volume of Acetic anhydride')
  await act(async () => {})
  fireEvent.change(volume, { target: { value: '0.5' } })
  fireEvent.blur(volume)
  await waitFor(() => expect(patch).toHaveBeenCalledWith({
    volume_value: 500, volume_unit: 'µL', mmol_value: 5.2895, mass_value: 540, equivalents: 1.0579,
  }, expect.anything()))
})

test('equivalents of a non-limiting row give mmol, mass and volume', async () => {
  const exp = detail()
  const patch = vi.fn(async (body: unknown) => json({ ...exp.components[1], ...(body as object) }))
  backend(exp, { 'PATCH /api/experiments/1/components/11/': patch })
  renderPage()
  const eq = await screen.findByLabelText('Equivalents of Acetic anhydride')
  await act(async () => {})
  fireEvent.change(eq, { target: { value: '2' } })
  expect(screen.getByText('→ 10 mmol')).toBeInTheDocument()
  fireEvent.blur(eq)
  await waitFor(() => expect(patch).toHaveBeenCalledWith({
    equivalents: 2, mmol_value: 10, mass_value: 1.0209, mass_unit: 'g', volume_value: 945.3, volume_unit: 'µL',
  }, expect.anything()))
})

test('MW that is not a number is refused in the row', async () => {
  backend(detail())
  renderPage()
  const mw = await screen.findByLabelText('MW of Aniline')
  await act(async () => {})
  fireEvent.change(mw, { target: { value: 'abc' } })
  fireEvent.blur(mw)
  expect(await screen.findByText('MW: not a number (use a comma or a period).')).toBeInTheDocument()
})

test('choosing another limiting reactant sends one batch with the new equivalents', async () => {
  const exp = detail()
  const batch = vi.fn(async () => json([]))
  backend(exp, { 'PATCH /api/experiments/1/components/batch/': batch })
  renderPage()
  fireEvent.click(await screen.findByLabelText('Limiting: Acetic anhydride'))
  await waitFor(() => expect(batch).toHaveBeenCalled())
  const items = (batch.mock.calls[0] as unknown as [unknown])[0] as { component_id: string }[]
  expect(items[0]).toMatchObject({ component_id: '11', is_substrate: true, equivalents: 1 })
  expect(items[1]).toMatchObject({ component_id: '10', is_substrate: false, equivalents: 0.8333 })
})

test('obtained mass of a product previews and saves the yield', async () => {
  const exp = detail()
  exp.components[2] = { ...exp.components[2], mmol_value: 5 } as typeof exp.components[number]
  const patch = vi.fn(async (body: unknown) => json({ ...exp.components[2], ...(body as object) }))
  backend(exp, { 'PATCH /api/experiments/1/components/12/': patch })
  renderPage()
  const mass = await screen.findByLabelText('Obtained mass of Acetanilide')
  await act(async () => {})
  fireEvent.change(mass, { target: { value: '540.68' } })
  fireEvent.blur(mass)
  await waitFor(() => expect(patch).toHaveBeenCalledWith({ actual_mass_value: 540.68, yield_percent: 80 }, expect.anything()))
})

test('a unit change that would round the value away is refused', async () => {
  const exp = detail()
  exp.components[0] = { ...exp.components[0], mass_value: 0.04, mmol_value: null } as unknown as typeof exp.components[number]
  backend(exp)
  renderPage()
  fireEvent.change(await screen.findByLabelText('Mass unit of Aniline'), { target: { value: 'g' } })
  expect(await screen.findByText('Mass: 0.04 mg in g would be rounded away; unit not changed.')).toBeInTheDocument()
})

// --- the row ready to type, reagents not in the inventory ---------------------------------------------------------
test('a name typed in the ready-to-type row and Enter creates a row with that name only', async () => {
  const exp = detail()
  const post = vi.fn(async (body: unknown) => json({ ...ROW, id: '20', ...(body as object) }, 201))
  backend(exp, { 'POST /api/experiments/1/components/': post })
  renderPage()
  const input = await screen.findByLabelText('New reactant name')
  fireEvent.change(input, { target: { value: 'Magic reagent' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(post).toHaveBeenCalledWith({ name: 'Magic reagent', role: 'reactant', step: 1 }, expect.anything()))
})

test('+ Add Reactant: nothing found offers to add the name without an inventory link', async () => {
  const exp = detail()
  const post = vi.fn(async (body: unknown) => json({ ...ROW, id: '21', ...(body as object) }, 201))
  backend(exp, {
    'POST /api/experiments/1/components/': post,
    'GET /api/compounds/': async () => json({ count: 0, next: null, previous: null, results: [] }),
    'GET /api/eln/products/': async () => json([]),
  })
  renderPage()
  fireEvent.click(await screen.findByText('+ Add Reactant'))
  const dialog = await screen.findByRole('dialog', { name: 'Add Reactant to Stoichiometry' })
  fireEvent.change(within(dialog).getByLabelText('Search the inventory'), { target: { value: 'fen' } })
  fireEvent.click(await within(dialog).findByText('Use “fen” without inventory link'))
  await waitFor(() => expect(post).toHaveBeenCalled())
  expect((post.mock.calls[0] as unknown as [Record<string, unknown>])[0]).toMatchObject({ role: 'reactant', step: 1, name: 'fen', is_substrate: false, equivalents: 1 })
})

test('+ Add Reactant: a bottle chosen with Assign to me creates the row, then takes the bottle', async () => {
  const exp = detail()
  const order: string[] = []
  backend(exp, {
    'GET /api/compounds/': async () => json({ count: 1, next: null, previous: null, results: [{ id: 'c5', name: 'Phenol', cas: '108-95-2', smiles: 'Oc1ccccc1', mw: 94.11, density: 1.07 }] }),
    'GET /api/compounds/c5/': async () => json({ id: 'c5', name: 'Phenol', smiles: 'Oc1ccccc1', mw: 94.11, density: 1.07 }),
    'GET /api/containers/': async () => json({ count: 2, next: null, previous: null, results: [
      { id: 'b70', barcode: 'B-0070', label_code: 'C06-1', status: 'available', location_path: 'Lab 1 / A1', amount: 100, unit: 'mL' },
      { id: 'b71', barcode: 'B-0071', status: 'finished', location_path: 'A2' },
    ] }),
    'GET /api/eln/products/': async () => json([]),
    'POST /api/experiments/1/components/': async (body) => { order.push('row'); return json({ ...ROW, id: '22', ...(body as object) }, 201) },
    'POST /api/containers/b70/take/': async () => { order.push('take'); return json({}) },
  })
  renderPage()
  fireEvent.click(await screen.findByText('+ Add Reactant'))
  const dialog = await screen.findByRole('dialog', { name: 'Add Reactant to Stoichiometry' })
  fireEvent.change(within(dialog).getByLabelText('Search the inventory'), { target: { value: 'phenol' } })
  expect(await within(dialog).findByText('B-0070')).toBeInTheDocument()
  expect(within(dialog).queryByText('B-0071')).toBeNull() // a finished bottle is not offered
  fireEvent.click(within(dialog).getByLabelText('Assign to me: B-0070'))
  fireEvent.click(within(dialog).getByLabelText('Use Phenol bottle B-0070'))
  await waitFor(() => expect(order).toEqual(['row', 'take']))
})

// --- status, signature, header buttons ----------------------------------------------------------------------------
test('Draft is not offered once the experiment has left it', async () => {
  backend(detail())
  renderPage()
  const select = await screen.findByLabelText('Status')
  const options = within(select as HTMLElement).getAllByRole('option').map((o) => o.textContent)
  expect(options).toEqual(['In progress', 'Completed', 'Discarded'])
})

test('Sign appears only once the experiment is Completed; after Completed the reminder offers to sign', async () => {
  const exp = detail()
  backend(exp, {
    'PATCH /api/experiments/1/': async (body) => json({ ...exp, ...(body as object), can_sign: true, finished_on: '2026-12-14' }),
  })
  renderPage()
  await screen.findByLabelText('Status')
  expect(screen.queryByText('✓ Sign Experiment')).toBeNull()
  expect(screen.getByText('Set the status to Completed or Discarded to sign the experiment.')).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'completed' } })
  const reminder = await screen.findByRole('dialog', { name: 'Remember to sign the experiment' })
  fireEvent.click(within(reminder).getByText('Sign now'))
  expect(await screen.findByRole('dialog', { name: 'Sign INL-001' })).toBeInTheDocument()
  expect(screen.getByText('✓ Sign Experiment')).toBeInTheDocument()
})

test('Discarded asks first; cancelling sends nothing', async () => {
  const exp = detail()
  const patch = vi.fn(async () => json(exp))
  backend(exp, { 'PATCH /api/experiments/1/': patch })
  vi.spyOn(window, 'confirm').mockReturnValue(false)
  renderPage()
  fireEvent.change(await screen.findByLabelText('Status'), { target: { value: 'discarded' } })
  expect(window.confirm).toHaveBeenCalledWith('Mark the experiment as discarded?')
  expect(patch).not.toHaveBeenCalled()
})

test('leaving Draft announces the new code', async () => {
  const exp = detail({ status: 'draft', code: 'INL-005' })
  backend(exp, { 'PATCH /api/experiments/1/': async () => json({ ...exp, status: 'in_progress', code: 'INL-002' }) })
  renderPage()
  fireEvent.change(await screen.findByLabelText('Status'), { target: { value: 'in_progress' } })
  expect(await screen.findByRole('heading', { name: 'INL-002' })).toBeInTheDocument()
})

test('signing sends {signed: true} and the page locks', async () => {
  const exp = detail({ status: 'completed', can_sign: true })
  const patch = vi.fn(async () => json({ ...exp, signed: true, signed_by_name: 'researcher Test', signed_at: '2026-12-14T10:00:00Z', can_edit: false }))
  backend(exp, { 'PATCH /api/experiments/1/': patch })
  renderPage()
  fireEvent.click(await screen.findByText('✓ Sign Experiment'))
  const dialog = await screen.findByRole('dialog', { name: 'Sign INL-001' })
  fireEvent.click(within(dialog).getByLabelText('I have checked the data and confirm the experiment signature'))
  fireEvent.click(within(dialog).getByRole('button', { name: 'Sign' }))
  await waitFor(() => expect(patch).toHaveBeenCalledWith({ signed: true }, expect.anything()))
  expect(await screen.findByText('Experiment signed: the record is locked.')).toBeInTheDocument()
  expect(screen.queryByLabelText('Status')).toBeNull()
})

test('Delete is shown on a draft only and deletes it after asking', async () => {
  const exp = detail({ status: 'draft' })
  const del = vi.fn(async () => new Response(null, { status: 204 }))
  backend(exp, { 'DELETE /api/experiments/1/draft/': del })
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  const { router } = renderPage()
  fireEvent.click(await screen.findByText('Delete'))
  await waitFor(() => expect(del).toHaveBeenCalled())
  await waitFor(() => expect(router.state.location.pathname).toBe('/eln'))
})

test('Duplicate as screening is grey in a screening', async () => {
  backend(detail({ kind: 'screening' }))
  renderPage()
  expect(await screen.findByText('Duplicate as screening')).toBeDisabled()
})

test('another person’s experiment is read-only with the note', async () => {
  backend(detail({ can_edit: false, created_by_name: 'Mario Rossi' }))
  renderPage()
  expect(await screen.findByText(/Experiment by Mario Rossi: only the author/)).toBeInTheDocument()
  expect(screen.queryByLabelText('mmol of Aniline')).toBeNull()
})

test('an experiment not found says so with Retry', async () => {
  mockFetch(async () => json({ detail: 'Experiment not found' }, 404))
  renderPage()
  expect(await screen.findByText('Experiment not found.')).toBeInTheDocument()
  expect(screen.getByText('Retry')).toBeInTheDocument()
})

// --- solvents and conditions ---------------------------------------------------------------------------------------
test('a solvent volume gives the concentration from the limiting mmol', async () => {
  const exp = detail({ solvents: [{ id: 's1', experiment_id: '1', step: 1, name: 'DCM', volume_value: null, volume_unit: 'mL', ratio: null,
    concentration_value: null, concentration_unit: 'M', compound: null, compound_id: null, container: null, container_id: null }] })
  const patch = vi.fn(async (body: unknown) => json({ ...(exp.solvents as object[])[0], ...(body as object) }))
  backend(exp, { 'PATCH /api/experiments/1/solvents/s1/': patch })
  renderPage()
  const volume = await screen.findByLabelText('Solvent 1 volume')
  fireEvent.change(volume, { target: { value: '10' } })
  fireEvent.blur(volume)
  await waitFor(() => expect(patch).toHaveBeenCalledWith({ volume_value: 10, concentration_value: 0.5, concentration_unit: 'M' }, expect.anything()))
})

test('an empty conditions table starts with a row; the first value creates it', async () => {
  const exp = detail()
  const post = vi.fn(async (body: unknown) => json({ id: 'k1', experiment_id: '1', step: 1, ...(body as object) }, 201))
  backend(exp, { 'POST /api/experiments/1/conditions/': post })
  renderPage()
  const temperature = await screen.findByLabelText('Conditions 1 temperature')
  fireEvent.change(temperature, { target: { value: '80 °C' } })
  fireEvent.blur(temperature)
  await waitFor(() => expect(post).toHaveBeenCalledWith({ step: 1, temperature: '80 °C' }, expect.anything()))
})

// --- product ID -------------------------------------------------------------------------------------------------------
test('+ Assign ID gives the product its code without reloading', async () => {
  backend(detail(), { 'POST /api/synthesis-codes/': async () => json({ id: 'sc1', code: 'INL-001-1', compound: null }, 201) })
  renderPage()
  fireEvent.click(await screen.findByText('+ Assign ID'))
  expect(await screen.findByText('INL-001-1')).toHaveClass('code-badge')
})

// --- pieces -----------------------------------------------------------------------------------------------------------
test('hazards: none without pictograms; unlinked rows counted without products', () => {
  const { container } = render(<HazardSummary components={[{ ...ROW, id: 'a', role: 'reactant', name: 'X' } as unknown as Row]} />)
  expect(container.textContent).toBe('')
  cleanup()
  const linked = { ...ROW, id: 'b', role: 'reactant', name: 'Benzene',
    compound: { id: 'c', name: 'Benzene', internal_code: null, smiles: null, molecular_weight: null, density: null, ghs_pictograms: ['GHS08', 'GHS02'],
      hazard_codes: ['H350', 'H225'], signal_word: 'Danger', special_hazards: [{ code: 'H350', label: 'Carcinogenic', severe: true }] } }
  render(<HazardSummary components={[linked, { ...ROW, id: 'd', role: 'reactant', name: 'Y' }, { ...ROW, id: 'e', role: 'product', name: 'P' }] as unknown as Row[]} />)
  expect(screen.getByText('GHS02 Flammable')).toBeInTheDocument()
  expect(screen.getByText('H statements: H225, H350')).toBeInTheDocument()
  expect(screen.getByText(/One row is not linked to the inventory/)).toBeInTheDocument()
  expect(screen.getByText('Danger')).toBeInTheDocument()
})

test('partMolecules splits on top-level dots and keeps a salt group as one molecule', () => {
  expect(partMolecules('(CC1=CC=C([B-](F)(F)F)C=C1.[K+]).BrCCBr')).toEqual(['CC1=CC=C([B-](F)(F)F)C=C1.[K+]', 'BrCCBr'])
  expect(partMolecules('(C)C.(C).C')).toEqual(['(C)C', 'C', 'C'])
})

test('noteArrived recognises the note at the end of the field', () => {
  const today = '11 Nov 2026'
  const after = '<p>old</p><p><strong>11 Nov 2026, 10:00</strong> TLC<br>done</p>'
  expect(noteArrived('<p>old</p>', after, 'TLC\ndone', today)).toBe(true)
  expect(noteArrived(after, after, 'TLC', today)).toBe(false)
  expect(noteArrived('<p>old</p>', `${after}<p>later</p>`, 'TLC done', today)).toBe(false)
})

test('text fingerprint as the server: UTF-8 bytes and FNV-1a', () => {
  expect(textFingerprint('')).toBe('0-811c9dc5')
  expect(textFingerprint(null)).toBe('0-811c9dc5')
  expect(textFingerprint('é')).toMatch(/^2-[0-9a-f]{8}$/)
})

// --- the project: always editable, also once signed ------------------------------------------------------------------
const PROJECT_LIST = page([
  { id: 'p1', name: 'Ligands', group: 'g1', group_name: 'OCSA', status: 'active', experiment_count: 1 },
  { id: 'p2', name: 'Other group', group: 'g9', group_name: 'Else', status: 'active', experiment_count: 0 },
])

test('a signed experiment: everything is locked but the project and the exploratory flag', async () => {
  const exp = detail({ signed: true, can_edit: false, can_write: true, status: 'completed', exploratory: true })
  const patch = vi.fn(async (body: unknown) => json({ ...exp, ...(body as object), project_name: 'Ligands', exploratory: false }))
  backend(exp, { 'PATCH /api/experiments/1/': patch, 'GET /api/projects/': async () => json(PROJECT_LIST) })
  renderPage()
  const project = await screen.findByRole('combobox', { name: 'Project' })
  expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull() // the rest is text
  // only the projects of the experiment's group, of the Project Organizer: no free text
  await waitFor(() => expect(within(project).getAllByRole('option').map((o) => o.textContent)).toEqual(['No project', 'Ligands']))
  const flag = screen.getByRole('checkbox', { name: /Exploratory/ })
  expect(flag).toHaveProperty('checked', true)
  fireEvent.change(project, { target: { value: 'p1' } })
  await waitFor(() => expect(patch).toHaveBeenCalledWith({ project: 'p1' }, expect.anything()))
  await waitFor(() => expect(screen.getByRole('checkbox', { name: /Exploratory/ })).toBeDisabled())
  expect(screen.getByRole('link', { name: 'Open project ↗' })).toHaveAttribute('href', '/projects/p1')
})

test('who may not write sees the project as text', async () => {
  backend(detail({ signed: true, can_edit: false, can_write: false, project: 'p1', project_name: 'Ligands' }))
  renderPage()
  expect(await screen.findByText('Ligands')).toBeInTheDocument()
  expect(screen.queryByRole('combobox', { name: 'Project' })).toBeNull()
  expect(screen.queryByRole('checkbox', { name: /Exploratory/ })).toBeNull()
})
