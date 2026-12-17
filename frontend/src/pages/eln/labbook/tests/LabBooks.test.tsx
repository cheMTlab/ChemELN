// Port of abspace LabBooks.test.jsx
import './matchers'

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

import ElnLayout from '../ElnLayout'
import ElnPage from '../ElnPage'
import { fakeUser, json, mockFetch, page, renderRoutes } from './testUtils'

type Nb = { id: string; code: string; name: string; owner_name: string | null; experiment_count: number; can_write: boolean; can_manage: boolean; archived: boolean }

const labBooks = (): Nb[] => [
  { id: 'n1', code: 'ABS', name: 'Quaderno ABS', owner_name: 'Alessio Bussolari', experiment_count: 2, can_write: true, can_manage: true, archived: false },
  { id: 'n2', code: 'NM', name: 'Quaderno NM', owner_name: 'Nunzio Matera', experiment_count: 1, can_write: false, can_manage: false, archived: false },
  { id: 'n3', code: 'OLD', name: 'Vecchio', owner_name: null, experiment_count: 0, can_write: false, can_manage: true, archived: true },
]

// Fake backend with the lab books in memory: PATCH, DELETE and POST change them as the server does
function mockBackend(store = labBooks()) {
  return mockFetch((url, init) => {
    const one = url.match(/^\/api\/notebooks\/([^/?]+)\/$/)
    if (one && init.method === 'PATCH') {
      const nb = store.find((n) => n.code === one[1])!
      Object.assign(nb, JSON.parse(String(init.body)))
      nb.can_write = nb.can_manage && !nb.archived
      return json({ ...nb })
    }
    if (one && init.method === 'DELETE') {
      store.splice(store.findIndex((n) => n.code === one[1]), 1)
      return new Response(null, { status: 204 })
    }
    if (url === '/api/notebooks/' && init.method === 'POST') {
      const body = JSON.parse(String(init.body))
      const created = { id: 'n9', code: body.code, name: body.name ?? `Lab book ${body.code}`, owner_name: body.owner_name,
        experiment_count: 0, can_write: true, can_manage: true, archived: false }
      store.push(created)
      return json(created, 201)
    }
    if (url.startsWith('/api/notebooks/')) return json(page(store.map((n) => ({ ...n }))))
    return json(page([]))
  })
}

const callsOf = (fetch: ReturnType<typeof mockFetch>, method: string) => fetch.mock.calls
  .filter(([, init]) => (init?.method ?? 'GET') === method)
  .map(([url, init]) => [url, init?.body ? JSON.parse(String(init.body)) : undefined])

function renderLabBooks(user = fakeUser('researcher')) {
  return renderRoutes([
    { path: '/eln', element: <ElnLayout />, children: [{ index: true, element: <ElnPage /> }] },
  ], ['/eln?view=labbooks'], user)
}

const panel = () => screen.getByRole('complementary', { name: 'Experiment panel' })

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
})

test('Lab Books: rename on blur, archive moves the lab book apart, also in the Experiment panel', async () => {
  const fetch = mockBackend()
  const { router } = renderLabBooks()

  const active = await screen.findByRole('table', { name: 'Lab books' })
  // the overview has no side panel of its own
  expect(screen.queryByRole('complementary', { name: 'Experiment panel' })).toBeNull()
  const abs = within(active).getByRole('row', { name: /ABS/ })
  expect(within(abs).getByRole('link', { name: 'Open' })).toHaveAttribute('href', '/eln?view=labbook&notebook=ABS')
  // NM: seen but not the user's to manage
  const nm = within(active).getByRole('row', { name: /NM/ })
  expect(within(nm).queryByRole('textbox')).toBeNull()
  expect(within(nm).queryByRole('button', { name: 'Archive' })).toBeNull()
  expect(within(screen.getByRole('table', { name: 'Archived lab books' })).getByText('OLD')).toBeInTheDocument()

  const name = within(abs).getByRole('textbox', { name: 'Name of lab book ABS' })
  fireEvent.change(name, { target: { value: 'Ligandi di Alessio' } })
  fireEvent.blur(name)
  await waitFor(() => expect(callsOf(fetch, 'PATCH')).toEqual([['/api/notebooks/ABS/', { name: 'Ligandi di Alessio' }]]))

  fireEvent.click(within(abs).getByRole('button', { name: 'Archive' }))
  const archived = await screen.findByRole('table', { name: 'Archived lab books' })
  await within(archived).findByText('ABS')
  expect(within(screen.getByRole('table', { name: 'Lab books' })).queryByText('ABS')).toBeNull()
  expect(callsOf(fetch, 'PATCH')[1]).toEqual(['/api/notebooks/ABS/', { archived: true }])

  fireEvent.click(within(within(archived).getByRole('row', { name: /ABS/ })).getByRole('button', { name: 'Unarchive' }))
  await within(screen.getByRole('table', { name: 'Lab books' })).findByText('ABS')
  fireEvent.click(within(screen.getByRole('table', { name: 'Lab books' })).getByRole('button', { name: 'Archive' }))
  await within(await screen.findByRole('table', { name: 'Archived lab books' })).findByText('ABS')

  // The Experiment section: the panel lists the archived lab books closed at the bottom, ABS among them
  await router.navigate('/eln')
  const toggle = await within(panel()).findByRole('button', { name: /^Archived/ })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(within(panel()).queryByRole('button', { name: /^ABS/ })).toBeNull()
  expect(within(panel()).getByRole('button', { name: /^NM/ })).toBeInTheDocument()
  fireEvent.click(toggle)
  expect(within(panel()).getByRole('button', { name: /^ABS/ })).toBeInTheDocument()
  expect(within(panel()).getByRole('button', { name: /^OLD/ })).toBeInTheDocument()
})

test('the overview: owner, experiments, last activity; each action only for who may do it', async () => {
  const store = labBooks()
  Object.assign(store[0], { last_entry: '2026-12-01T10:00:00Z', can_archive: true })
  Object.assign(store[1], { owner_user_id: 'u9', last_entry: null, can_archive: false })
  Object.assign(store[2], { owner_user_id: null, can_archive: false })
  mockBackend(store)
  renderLabBooks(fakeUser('student'))
  const active = await screen.findByRole('table', { name: 'Lab books' })
  expect(within(active).getByRole('columnheader', { name: 'Last activity' })).toBeInTheDocument()
  const abs = within(active).getByRole('row', { name: /ABS/ })
  expect(abs).toHaveTextContent('1 Dec 2026')
  expect(within(abs).getByRole('button', { name: 'Archive' })).toBeInTheDocument()
  // the student may manage ABS (theirs) but not archive NM, nor rename it
  const nm = within(active).getByRole('row', { name: /NM/ })
  expect(within(nm).queryByRole('button', { name: 'Archive' })).toBeNull()
  expect(within(nm).queryByRole('textbox')).toBeNull()
  expect(within(nm).queryByRole('button', { name: /Delete/ })).toBeNull()
  // shared lab book: no owner
  expect(within(screen.getByRole('table', { name: 'Archived lab books' })).getByText('Shared')).toBeInTheDocument()
  // students do not create shared lab books
  expect(screen.queryByRole('button', { name: 'Add new lab book' })).toBeNull()
  expect(screen.getByText(/2 active, 1 archived, 3 experiments/)).toBeInTheDocument()
})

test('only an empty lab book can be deleted, and only professors add new ones', async () => {
  const fetch = mockBackend()
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  const { unmount } = renderLabBooks()

  const archived = await screen.findByRole('table', { name: 'Archived lab books' })
  expect(screen.queryByRole('button', { name: 'Add new lab book' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Delete lab book ABS' })).toBeNull() // it has experiments
  fireEvent.click(within(archived).getByRole('button', { name: 'Delete lab book OLD' }))
  await waitFor(() => expect(screen.queryByRole('table', { name: 'Archived lab books' })).toBeNull())
  expect(callsOf(fetch, 'DELETE')).toEqual([['/api/notebooks/OLD/', undefined]])
  unmount()

  renderLabBooks(fakeUser('manager'))
  fireEvent.click(await screen.findByRole('button', { name: 'Add new lab book' }))
  const code = screen.getByRole('textbox', { name: 'Lab book code:' })
  fireEvent.change(code, { target: { value: 'PR OG' } })
  fireEvent.click(screen.getByRole('button', { name: 'Create lab book' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('letters, digits')

  fireEvent.change(code, { target: { value: 'PROG' } })
  fireEvent.change(screen.getByRole('textbox', { name: 'Name (optional):' }), { target: { value: 'Progetto comune' } })
  fireEvent.click(screen.getByRole('button', { name: 'Create lab book' }))
  const row = await within(screen.getByRole('table', { name: 'Lab books' })).findByRole('row', { name: /PROG/ })
  expect(within(row).getByRole('textbox', { name: 'Name of lab book PROG' })).toHaveValue('Progetto comune')
  expect(callsOf(fetch, 'POST')).toEqual([['/api/notebooks/', { code: 'PROG', name: 'Progetto comune', owner_name: null }]])
  expect(screen.queryByRole('button', { name: 'Create lab book' })).toBeNull()
})

test('Lab Books: the search box finds a lab book by code, name or owner, archived ones too', async () => {
  mockBackend()
  renderLabBooks()

  await screen.findByRole('table', { name: 'Lab books' })
  const search = screen.getByRole('searchbox', { name: 'Search lab books' })
  fireEvent.change(search, { target: { value: 'matera' } })
  const active = screen.getByRole('table', { name: 'Lab books' })
  expect(within(active).getByRole('row', { name: /NM/ })).toBeInTheDocument()
  expect(within(active).queryByRole('row', { name: /ABS/ })).toBeNull()
  expect(screen.queryByRole('table', { name: 'Archived lab books' })).toBeNull()
  fireEvent.change(search, { target: { value: 'vecchio' } })
  expect(screen.queryByRole('table', { name: 'Lab books' })).toBeNull()
  expect(within(screen.getByRole('table', { name: 'Archived lab books' })).getByText('OLD')).toBeInTheDocument()
  fireEvent.change(search, { target: { value: 'zzz' } })
  expect(screen.getByText('No lab book matches “zzz”.')).toBeInTheDocument()
})
