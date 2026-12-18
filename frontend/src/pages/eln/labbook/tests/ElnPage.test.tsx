// Port of abspace ElnPage.test.jsx (the card "board" test is not ported: ChemELN's list has no board rows, the
// card draws the reaction SMILES)
import './matchers'

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

import ElnLayout from '../ElnLayout'
import ElnPage from '../ElnPage'
import { calls, fakeUser, json, mockFetch, page, renderRoutes } from './testUtils'

// Ketcher does not run in jsdom: a dialog that "draws" pyridine instead
vi.mock('../../../../components/StructureEditorModal', () => ({
  default: ({ title, submitLabel, onSubmit, onClose }: { title: string; submitLabel: string; onSubmit: (m: string) => void; onClose: () => void }) => (
    <div role="dialog" aria-label={title}>
      <button type="button" onClick={() => onSubmit('MOLFILE')}>{submitLabel}</button>
      <button type="button" onClick={onClose}>Close</button>
    </div>
  ),
}))
vi.mock('../../../../components/SmilesImage', () => ({
  SmilesImage: ({ smiles }: { smiles: string }) => <span data-smiles={smiles} />,
  ReactionScheme: ({ smiles }: { smiles: string }) => <span className="scheme" data-smiles={smiles} />,
}))

const sampleNotebooks = [
  { id: 'n1', code: 'ABS', name: 'Quaderno ABS', owner_name: 'Michele Mancinelli', experiment_count: 183, can_write: true, archived: false },
  { id: 'n2', code: 'NM', name: 'NM', owner_name: null, experiment_count: 41, can_write: true, archived: false },
]

const abs002 = {
  id: '1', notebook_code: 'ABS', code: 'ABS-002', title: 'Titolazione n-BuLi', status: 'completed', kind: 'synthesis',
  project_name: 'Titration', experiment_type: null, started_on: '2024-11-18', finished_on: null, signed: true,
  signed_by_name: 'Michele Mancinelli', reaction_smiles: '', reactants_count: 2, products_count: 1, attachments_count: 4,
  yield_percent: null, outcomes: [],
}
const sampleExperiments = [abs002]

const localToday = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

type Handlers = {
  experiments?: object[]
  notebooks?: object[]
  onPost?: (url: string, body: unknown) => Response | Promise<Response>
  onGet?: (url: string) => Response | null
  onDelete?: (url: string) => Response | Promise<Response>
}

function mockBackend({ experiments = sampleExperiments, notebooks = sampleNotebooks, onPost, onGet, onDelete }: Handlers = {}) {
  return mockFetch((url, init) => {
    if (init.method === 'POST' && url === '/api/chem/analyse/') return json({ smiles: 'c1ccncc1' })
    if (init.method === 'POST' && onPost) return onPost(url, JSON.parse(String(init.body ?? '{}')))
    if (init.method === 'DELETE' && onDelete) return onDelete(url)
    if (init.method !== 'GET') throw new Error(`Unexpected call: ${init.method} ${url}`)
    const answer = onGet?.(url)
    if (answer) return answer
    if (url.startsWith('/api/notebooks/')) return json(page(notebooks))
    if (url.startsWith('/api/projects/')) return json(page([]))
    if (/^\/api\/experiments\/[^/?]+\/$/.test(url)) return json({ detail: 'Not found' }, 404)
    return json(page(experiments))
  })
}

const experimentUrls = (fetch: ReturnType<typeof mockFetch>) => calls(fetch).filter((url) => url.startsWith('/api/experiments/?'))

function renderPage(url = '/eln?view=list', user = fakeUser('researcher')) {
  return renderRoutes([
    { path: '/eln', element: <ElnPage /> },
    { path: '/eln/:id', element: <p>Detail page</p> },
  ], [url], user)
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
})

test('says when the backend does not answer', async () => {
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'))
  renderPage()
  expect(screen.getByRole('heading', { name: /ELN/ })).toBeInTheDocument()
  expect(await screen.findByText('Could not load experiments. Is the backend running?')).toBeInTheDocument()
  expect(screen.getByText(/Lab book list unavailable/)).toBeInTheDocument()
})

test('shows the experiments with their status label and the signature apart', async () => {
  mockBackend()
  renderPage()
  expect(await screen.findByText('ABS-002')).toBeInTheDocument()
  expect(screen.getByText('Titolazione n-BuLi')).toBeInTheDocument()
  expect(screen.getByText('Titration')).toBeInTheDocument()
  expect(screen.getByText('ABS', { selector: '.badge' })).toBeInTheDocument()
  expect(screen.getByText('1 experiment found')).toBeInTheDocument()
  expect(screen.getByText('Completed', { selector: '.badge' })).toBeInTheDocument()
  expect(screen.getByText('Signed')).toHaveAttribute('title', 'Signed by Michele Mancinelli')
  expect(screen.getByText('18 Nov 2024')).toBeInTheDocument()
  expect(screen.getByTitle('4 attachments')).toBeInTheDocument()
  expect(screen.queryByText('completed')).toBeNull()
})

test('shows the loading and then the empty state', async () => {
  mockBackend({ experiments: [] })
  renderPage()
  expect(screen.getByText('Loading…')).toBeInTheDocument()
  expect(await screen.findByText('No experiments found with these criteria.')).toBeInTheDocument()
  expect(screen.queryByText('Loading…')).toBeNull()
})

test('the status filter has the four statuses and the signature is a filter of its own', async () => {
  const fetch = mockBackend()
  renderPage()
  await screen.findByText('ABS-002')

  const statusSelect = screen.getByRole('combobox', { name: 'Status filter' })
  expect(within(statusSelect).getAllByRole('option').map((o) => o.textContent)).toEqual(['All statuses', 'Draft', 'In progress', 'Completed', 'Discarded'])
  fireEvent.change(statusSelect, { target: { value: 'discarded' } })
  await waitFor(() => expect(experimentUrls(fetch).at(-1)).toContain('status=discarded'))

  fireEvent.change(screen.getByRole('combobox', { name: 'Signature filter' }), { target: { value: 'false' } })
  await waitFor(() => expect(experimentUrls(fetch).at(-1)).toContain('signed=false'))
  expect(experimentUrls(fetch).at(-1)).toContain('status=discarded')

  fireEvent.change(screen.getByRole('combobox', { name: 'Lab book filter' }), { target: { value: 'NM' } })
  await waitFor(() => expect(experimentUrls(fetch).at(-1)).toContain('notebook=NM'))
  expect(within(screen.getByRole('combobox', { name: 'Lab book filter' })).getAllByRole('option').map((o) => o.textContent))
    .toEqual(['All lab books', 'ABS (183)', 'NM (41)'])
})

test('a filter chosen right after typing is not lost', async () => {
  const fetch = mockBackend()
  renderPage()
  await screen.findByText('ABS-002')
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search experiments' }), { target: { value: 'buli' } })
  fireEvent.change(screen.getByRole('combobox', { name: 'Status filter' }), { target: { value: 'completed' } })
  await waitFor(() => {
    const last = experimentUrls(fetch).at(-1)
    expect(last).toContain('q=buli')
    expect(last).toContain('status=completed')
  })
})

test('structure search: the SMILES drawn goes into the search and is removed', async () => {
  const fetch = mockBackend()
  renderPage()
  await screen.findByText('ABS-002')

  fireEvent.click(screen.getByRole('button', { name: 'Structure search' }))
  const dialog = screen.getByRole('dialog', { name: 'Structure search in experiments' })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Search' }))

  await waitFor(() => expect(experimentUrls(fetch).at(-1)).toContain('structure=c1ccncc1'))
  expect(screen.getByRole('img', { name: 'Searched structure' })).toBeInTheDocument()
  expect(await screen.findByText(/containing this structure/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Edit structure' })).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Remove the structure from the search' }))
  await waitFor(() => expect(experimentUrls(fetch).at(-1)).not.toContain('structure='))
  expect(screen.queryByRole('img', { name: 'Searched structure' })).toBeNull()
})

test('invalid parameters in the address cause no errors', async () => {
  const fetch = mockBackend()
  renderPage('/eln?page=abc&status=planned')
  expect(await screen.findByText('ABS-002')).toBeInTheDocument()
  const url = experimentUrls(fetch).at(-1)
  expect(url).toContain('page=1')
  expect(url).not.toContain('status=')
  expect(screen.queryByText(/backend/i)).toBeNull()
})

test('New Experiment creates a draft in the own lab book at once and opens it: no form', async () => {
  const onPost = vi.fn(async () => json({ id: '99', code: 'LFE-001' }, 201))
  mockBackend({ onPost })
  renderPage('/eln')
  await screen.findByText('ABS-002')
  fireEvent.click(screen.getByRole('button', { name: 'New Experiment' }))
  expect(await screen.findByText('Detail page')).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(onPost).toHaveBeenCalledTimes(1)
  expect(onPost).toHaveBeenCalledWith('/api/experiments/', { started_on: localToday() })
})

test('New screening, next to New Experiment on the dashboard, creates a screening and opens it', async () => {
  const onPost = vi.fn(async () => json({ id: '99', code: 'LFE-002' }, 201))
  mockBackend({ onPost })
  renderPage('/eln')
  await screen.findByText('ABS-002')
  fireEvent.click(screen.getByRole('button', { name: 'New screening' }))
  expect(await screen.findByText('Detail page')).toBeInTheDocument()
  expect(onPost).toHaveBeenCalledTimes(1)
  expect((onPost.mock.calls[0] as unknown[])[0]).toBe('/api/eln/screenings/')
})

test('a student creates the same way, in their own lab book; an old link /eln?new=1 creates too', async () => {
  const onPost = vi.fn(async () => json({ id: '99', code: 'SRI-001' }, 201))
  mockBackend({ onPost })
  const { unmount } = renderPage('/eln', fakeUser('student'))
  await screen.findByText('ABS-002')
  fireEvent.click(screen.getByRole('button', { name: 'New Experiment' }))
  expect(await screen.findByText('Detail page')).toBeInTheDocument()
  expect(onPost).toHaveBeenCalledWith('/api/experiments/', { started_on: localToday() })
  unmount()

  renderPage('/eln?new=1')
  expect(await screen.findByText('Detail page')).toBeInTheDocument()
  expect(onPost).toHaveBeenCalledTimes(2)
})

test('a refused creation stays on the page with the server message', async () => {
  const onPost = vi.fn(async () => json({ detail: 'Lab book LFE is archived: unarchive it in Lab Books to add experiments' }, 409))
  mockBackend({ onPost })
  renderPage('/eln')
  await screen.findByText('ABS-002')
  fireEvent.click(screen.getByRole('button', { name: 'New Experiment' }))
  expect(await screen.findByText(/Experiment not created: Lab book LFE is archived/)).toBeInTheDocument()
  expect(screen.queryByText('Detail page')).toBeNull()
  expect(screen.getByRole('button', { name: 'New Experiment' })).not.toBeDisabled()
})

// ---------- Trash (administrators only) ----------

const trashed = (id: string, code: string, title: string) => ({
  ...abs002, id, code, title, status: 'draft', signed: false, signed_by_name: null, created_by_name: 'Luca Ferrari',
  deleted_at: '2026-10-25T16:30:00+01:00', deleted_by_name: 'Michele Mancinelli',
})

type Trash = { current: { items: object[]; deleted: object[] } | null }
function mockTrash(trash: Trash, handlers: Record<string, () => Response | Promise<Response>> = {}) {
  return mockFetch((url, init) => {
    const handler = handlers[`${init.method} ${url}`]
    if (handler) return handler()
    if (init.method === 'GET' && url === '/api/eln/trash/') return json(trash.current)
    if (init.method === 'GET' && url.startsWith('/api/notebooks/')) return json(page(sampleNotebooks))
    if (init.method === 'GET' && url.startsWith('/api/experiments/?')) return json(page(sampleExperiments))
    throw new Error(`Unexpected call: ${init.method} ${url}`)
  })
}

test('the Trash is only for the administrator', async () => {
  mockTrash({ current: { items: [], deleted: [] } })
  const { unmount } = renderPage('/eln?view=trash', fakeUser('manager'))
  expect(await screen.findByText('ABS-002')).toBeInTheDocument()
  unmount()

  renderPage('/eln?view=trash', fakeUser('admin'))
  expect(await screen.findByRole('heading', { name: 'Experiment trash' })).toBeInTheDocument()
  expect(await screen.findByText('The trash is empty.')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '← Back to experiments' }))
  expect(await screen.findByText('ABS-002')).toBeInTheDocument()
})

test('from the trash an experiment is restored, or deleted permanently by typing its code', async () => {
  const trash: Trash = { current: { items: [trashed('5', 'LFE-005', 'Prova fallita'), trashed('6', 'LFE-006', 'Doppione')], deleted: [] } }
  const restore = vi.fn(async () => json({ ...trash.current!.items[0], deleted_at: null }))
  const remove = vi.fn(async () => {
    trash.current = { items: [], deleted: [{ code: 'LFE-006', title: 'Doppione', user_name: 'Michele Mancinelli', deleted_at: '2026-10-25T17:00:00+01:00' }] }
    return new Response(null, { status: 204 })
  })
  const fetch = mockTrash(trash, { 'POST /api/experiments/5/restore/': restore, 'DELETE /api/experiments/6/': remove })
  renderPage('/eln?view=trash', fakeUser('admin'))

  expect(await screen.findByRole('link', { name: 'LFE-005' })).toHaveAttribute('href', '/eln/5')
  expect(screen.getAllByText(/since 25 Oct 2026, by Michele Mancinelli/)).toHaveLength(2)

  fireEvent.click(screen.getByRole('button', { name: 'Restore LFE-005' }))
  await waitFor(() => expect(screen.queryByText('LFE-005')).toBeNull())
  expect(restore).toHaveBeenCalledTimes(1)

  fireEvent.click(screen.getByRole('button', { name: 'Delete permanently LFE-006' }))
  const dialog = screen.getByRole('dialog', { name: 'Delete permanently LFE-006' })
  const submit = within(dialog).getByRole('button', { name: 'Delete permanently' })
  const code = within(dialog).getByLabelText(/To confirm, type the code/)
  expect(document.activeElement).toBe(code)
  expect(submit).toBeDisabled()
  fireEvent.change(code, { target: { value: 'LFE-005' } })
  expect(submit).toBeDisabled()
  fireEvent.change(code, { target: { value: ' LFE-006 ' } })
  expect(submit).not.toBeDisabled()
  fireEvent.click(submit)

  expect(await screen.findByText('The trash is empty.')).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(remove).toHaveBeenCalledTimes(1)
  expect(screen.getByText('Recently deleted permanently')).toBeInTheDocument()
  expect(screen.getByText(/by Michele Mancinelli on 25 Oct 2026/)).toBeInTheDocument()
  expect(calls(fetch).filter((url) => url === '/api/eln/trash/')).toHaveLength(2)
})

test('after a permanent deletion the row goes even if reading the trash again fails', async () => {
  const trash: Trash = { current: { items: [trashed('6', 'LFE-006', 'Doppione')], deleted: [] } }
  mockTrash(trash, {
    'DELETE /api/experiments/6/': async () => {
      trash.current = null
      return new Response(null, { status: 204 })
    },
    'GET /api/eln/trash/': async () => (trash.current ? json(trash.current) : json({ detail: 'Internal error' }, 500)),
  })
  renderPage('/eln?view=trash', fakeUser('admin'))
  fireEvent.click(await screen.findByRole('button', { name: 'Delete permanently LFE-006' }))
  const dialog = screen.getByRole('dialog')
  fireEvent.change(within(dialog).getByLabelText(/To confirm/), { target: { value: 'LFE-006' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete permanently' }))
  expect(await screen.findByText(/Trash unavailable/)).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'LFE-006' })).toBeNull()
})

test('a refused deletion stays in the dialog with the server message', async () => {
  const trash: Trash = { current: { items: [trashed('6', 'LFE-006', 'Doppione')], deleted: [] } }
  mockTrash(trash, { 'DELETE /api/experiments/6/': async () => json({ detail: 'Experiment signed: it cannot be deleted or moved to the trash' }, 409) })
  renderPage('/eln?view=trash', fakeUser('admin'))
  fireEvent.click(await screen.findByRole('button', { name: 'Delete permanently LFE-006' }))
  const dialog = screen.getByRole('dialog')
  fireEvent.change(within(dialog).getByLabelText(/To confirm/), { target: { value: 'LFE-006' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete permanently' }))
  expect(await within(dialog).findByText(/Experiment not deleted: Experiment signed/)).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'LFE-006' })).toBeInTheDocument()
})

test('the Trash is searched by code, title or author', async () => {
  mockTrash({ current: { items: [trashed('5', 'LFE-005', 'Prova fallita'), trashed('6', 'LFE-006', 'Doppione')], deleted: [] } })
  renderPage('/eln?view=trash', fakeUser('admin'))
  expect(await screen.findByText('LFE-005')).toBeInTheDocument()
  const search = screen.getByRole('searchbox', { name: 'Search the trash' })
  fireEvent.change(search, { target: { value: 'doppio' } })
  expect(screen.getByText('LFE-006')).toBeInTheDocument()
  expect(screen.queryByText('LFE-005')).toBeNull()
  fireEvent.change(search, { target: { value: 'xyz' } })
  expect(screen.getByText('No experiment in the trash matches “xyz”.')).toBeInTheDocument()
})

// ---------- Dashboard ----------

test("the dashboard shows the user's own latest experiments as cards, each with its status", async () => {
  const draft = { ...abs002, id: '2', code: 'ABS-003', title: 'Ossidazione', status: 'draft', signed: false, experiment_type: 'Oxidation',
    reaction_smiles: 'CCO>>CC=O', finished_on: '2026-11-27', yield_percent: '86.50', outcomes: [{ label: 'ee', value: '92 %' }] }
  const fetch = mockBackend({ experiments: [abs002, draft] })
  renderPage('/eln')

  const mine = await screen.findByRole('region', { name: 'My experiments' })
  expect(screen.queryByRole('region', { name: 'Draft' })).toBeNull()
  expect(within(mine).getByRole('link', { name: 'ABS-003' })).toHaveAttribute('href', '/eln/2')
  expect(within(mine).getByText('Oxidation')).toBeInTheDocument()
  expect(within(mine).getByText('Draft', { selector: '.badge' })).toBeInTheDocument()
  expect(within(mine).getByText('Completed', { selector: '.badge' })).toBeInTheDocument()
  expect(within(mine).getByText('Signed')).toBeInTheDocument()
  expect(within(mine).getByText('No scheme')).toBeInTheDocument()
  expect(within(mine).getByText('86.5 % · 92 % ee')).toBeInTheDocument()
  expect(within(mine).getByText('27 Nov 2026')).toBeInTheDocument()
  expect(within(mine).queryByText('Lab book:')).toBeNull()
  expect(experimentUrls(fetch)).toEqual(['/api/experiments/?page=1&page_size=20&mine=true&board=true&sort=code'])
})

test('the dashboard loads more cards with Show more', async () => {
  mockBackend({
    onGet: (url) => (url.startsWith('/api/experiments/?')
      ? json(page(url.includes('?page=2&') ? [{ ...abs002, id: '7', code: 'ABS-007' }] : [abs002], 2)) : null),
  })
  renderPage('/eln')
  fireEvent.click(await screen.findByRole('button', { name: 'Show more (1 left)' }))
  expect(await screen.findByText('ABS-007')).toBeInTheDocument()
  expect(screen.getByText('ABS-002')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Show more/ })).toBeNull()
})

test('Search has the filters and no create buttons; old links with filters stay on the list', async () => {
  mockBackend()
  const { unmount } = renderPage('/eln?view=list')
  expect(await screen.findByText('1 experiment found')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'New Experiment' })).toBeNull()
  expect(screen.getByRole('link', { name: 'ABS-002' })).toHaveClass('eln-code-link')
  unmount()

  renderPage('/eln?notebook=ABS')
  expect(await screen.findByRole('combobox', { name: 'Lab book filter' })).toBeInTheDocument()
})

test('New Experiment and New screening sit over the side panel, in blue; New Experiment creates at once', async () => {
  const onPost = vi.fn(async () => json({ id: '99', code: 'LFE-001' }, 201))
  mockBackend({ onPost })
  renderRoutes([
    { path: '/eln', element: <ElnLayout />, children: [
      { index: true, element: <ElnPage /> },
      { path: ':id', element: <p>Detail page</p> },
    ] },
  ], ['/eln'], fakeUser('researcher'))

  const panel = screen.getByRole('complementary', { name: 'Experiment panel' })
  expect(within(panel).queryByRole('button', { name: /New/ })).toBeNull()
  const bar = await screen.findByRole('toolbar', { name: 'Experiment actions' })
  expect(within(bar).queryByRole('button', { name: /New/ })).toBeNull()
  expect(within(bar).queryByRole('link', { name: 'Trash' })).toBeNull()
  const side = panel.parentElement!
  expect(side).toHaveClass('eln-side')
  const create = within(side).getByRole('button', { name: 'New Experiment' })
  expect(create).toHaveClass('btn-primary')
  expect(within(side).getByRole('button', { name: 'New screening' })).toHaveClass('btn-primary')
  fireEvent.click(create)
  await waitFor(() => expect(onPost).toHaveBeenCalledWith('/api/experiments/', { started_on: localToday() }))
  await waitFor(() => expect(screen.getByText('Detail page')).toBeInTheDocument())
  expect(onPost).toHaveBeenCalledTimes(1)
})

test('View all experiments of a lab book: its cards under its code', async () => {
  const fetch = mockBackend({ notebooks: [{ ...sampleNotebooks[0], archived: true, can_write: false }, sampleNotebooks[1]] })
  renderPage('/eln?view=labbook&notebook=ABS')
  const board = await screen.findByRole('region', { name: 'Lab book ABS' })
  expect(within(board).getByRole('link', { name: 'ABS-002' })).toHaveAttribute('href', '/eln/1')
  expect(await within(board).findByText('Quaderno ABS')).toHaveClass('eln-board-subtitle')
  expect(within(board).getByText('Archived')).toBeInTheDocument()
  expect(screen.queryByRole('combobox', { name: 'Lab book filter' })).toBeNull()
  expect(experimentUrls(fetch)).toEqual(['/api/experiments/?page=1&page_size=20&board=true&sort=code&notebook=ABS'])
})

test('the lab book view without a lab book lists every lab book', async () => {
  const fetch = mockBackend()
  renderPage('/eln?view=labbook')
  expect(await screen.findByRole('region', { name: 'All lab books' })).toBeInTheDocument()
  expect(experimentUrls(fetch)).toEqual(['/api/experiments/?page=1&page_size=20&board=true&sort=code'])
})

test('dashboard: Search, Export and the selection controls share one action bar, all buttons alike', async () => {
  mockBackend()
  renderPage('/eln')
  const bar = await screen.findByRole('toolbar', { name: 'Experiment actions' })
  for (const name of ['Select All', 'Deselect All', 'Select ▾', 'Compare', 'Print / PDF ▾']) {
    expect(await within(bar).findByRole('button', { name })).toHaveClass('btn-secondary')
  }
  expect(within(bar).getByRole('button', { name: 'Delete ▾' })).toHaveClass('btn-danger')
  expect(within(bar).queryByRole('button', { name: 'More print options' })).toBeNull()
  for (const name of ['Select All', 'Deselect All', 'Print / PDF ▾']) {
    expect(await within(bar).findByRole('button', { name })).toBeInTheDocument()
  }
  expect(within(bar).getByRole('button', { name: 'Deselect All' })).toBeDisabled()
  fireEvent.click(within(bar).getByRole('button', { name: 'Select All' }))
  expect(within(bar).getByRole('button', { name: 'Select All' })).toBeDisabled()
  expect(within(bar).getByRole('button', { name: 'Export' })).not.toBeDisabled()
  expect(within(bar).getByText('1 selected')).toBeInTheDocument()
  expect(within(bar).getByRole('button', { name: 'Compare' })).toBeDisabled() // 2 to 6
  // Select ▾ ticks by what the experiments are, with how many each choice ticks
  fireEvent.click(within(bar).getByRole('button', { name: 'Deselect All' }))
  fireEvent.click(within(bar).getByRole('button', { name: 'Select ▾' }))
  fireEvent.click(within(bar).getByRole('menuitem', { name: /Everything shown/ }))
  expect(within(bar).getByText('1 selected')).toBeInTheDocument()
})

test('a dashboard card: Delete only on a draft, for good, then the list reloads; Duplicate opens the copy', async () => {
  const draft = { ...abs002, id: '2', code: 'ABS-003', status: 'draft', signed: false }
  const posts: string[] = []
  const deletes: string[] = []
  let items = [abs002, draft]
  mockBackend({
    onGet: (url) => (url.startsWith('/api/experiments/?') ? json(page(items)) : null),
    onDelete: async (url) => {
      deletes.push(url)
      items = items.filter((exp) => exp.id !== '2')
      return new Response(null, { status: 204 })
    },
    onPost: async (url) => {
      posts.push(url)
      return json({ ...draft, id: '9', code: 'ABS-185' }, 201)
    },
  })
  renderPage('/eln')

  expect(await screen.findByRole('button', { name: 'Duplicate ABS-002' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Delete ABS-002' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Delete ABS-003' }))
  const dialog = screen.getByRole('dialog', { name: 'Delete ABS-003' })
  expect(dialog).toHaveTextContent('deleted for good')
  expect(dialog).toHaveTextContent('the later drafts of the lab book move down one number')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(screen.queryByRole('link', { name: 'ABS-003' })).toBeNull())
  expect(deletes).toEqual(['/api/experiments/2/draft/'])

  fireEvent.click(screen.getByRole('button', { name: 'Duplicate ABS-002' }))
  expect(await screen.findByText('Detail page')).toBeInTheDocument()
  expect(posts.at(-1)).toBe('/api/experiments/1/duplicate/')
})

test('a student deletes their own drafts too, not the other statuses; no Export for a student', async () => {
  const draft = { ...abs002, id: '2', code: 'ABS-003', status: 'draft', signed: false }
  mockBackend({ experiments: [{ ...abs002, signed: false }, draft] })
  renderPage('/eln', fakeUser('student'))
  expect(await screen.findByRole('button', { name: 'Delete ABS-003' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Delete ABS-002' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Export' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Export' })).toHaveAttribute('title', 'Your role is not allowed to export')
})

test('no Outcome filter anywhere', async () => {
  mockBackend({ experiments: [{ ...abs002, outcome: 'failed' }] })
  const { unmount } = renderPage('/eln?view=list')
  await screen.findByRole('link', { name: 'ABS-002' })
  expect(screen.queryByRole('combobox', { name: 'Outcome filter' })).toBeNull()
  unmount()
  renderPage('/eln')
  await screen.findByRole('toolbar', { name: 'Experiment actions' })
  expect(screen.queryByRole('combobox', { name: 'Outcome filter' })).toBeNull()
})
