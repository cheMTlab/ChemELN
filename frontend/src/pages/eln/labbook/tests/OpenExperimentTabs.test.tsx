// Port of abspace OpenExperimentTabs.test.jsx (the unsaved-changes test needs useBlocker, which ChemELN's
// BrowserRouter does not offer: not ported)
import './matchers'

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { useLocation, useParams } from 'react-router-dom'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { useCurrentExperiment } from '../context'
import ElnLayout from '../ElnLayout'
import { fakeUser, json, mockFetch, renderRoutes } from './testUtils'

const experiments: Record<string, { id: string; code: string; title: string; status: string; notebook_code: string }> = {
  1: { id: '1', code: 'ABS-419', title: 'Carbazolo', status: 'in_progress', notebook_code: 'ABS' },
  2: { id: '2', code: 'ABS-418', title: 'Buchwald', status: 'draft', notebook_code: 'ABS' },
  3: { id: '3', code: 'NM-001', title: 'Suzuki', status: 'completed', notebook_code: 'NM' },
}

// Fake detail page: tells the layout which experiment is open
function FakeDetail() {
  const { id = '' } = useParams()
  const exp = experiments[id] ?? { id, code: `X-${id}`, title: `Esperimento ${id}`, status: 'draft', notebook_code: 'X' }
  useCurrentExperiment(exp)
  return <p>Detail {exp.code}</p>
}

function ListPage() {
  const location = useLocation()
  return <p>Lab Book page {(location.state as { create?: string } | null)?.create ?? ''}</p>
}

function renderEln(entries: string[], user = fakeUser('researcher')) {
  return renderRoutes([
    { path: '/eln', element: <ElnLayout />, children: [
      { index: true, element: <ListPage /> },
      { path: ':id', element: <FakeDetail /> },
    ] },
  ], entries, user).router
}

const strip = () => screen.getByRole('navigation', { name: 'Open experiments' })
const tabCodes = () => within(strip()).queryAllByRole('link').map((link) => link.textContent)
const stored = (userId = 'u3') => JSON.parse(localStorage.getItem(`eln.openExperiments.${userId}`) ?? 'null')

beforeEach(() => {
  // The side panel loads its lists: empty here; the layout's own read of the experiment is not found (the fake page
  // tells which one is open)
  mockFetch((url) => (/^\/api\/experiments\/\d+\/$/.test(url) ? json({ detail: 'Not found' }, 404) : null))
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
})

test('each experiment opened becomes a tab, remembered for the user; none on the list pages', async () => {
  const router = renderEln(['/eln/1'])
  await screen.findByText('Detail ABS-419')
  await waitFor(() => expect(tabCodes()).toEqual(['ABS-419']))

  await router.navigate('/eln/3')
  await waitFor(() => expect(tabCodes()).toEqual(['ABS-419', 'NM-001']))
  const nm = within(strip()).getByRole('link', { name: 'NM-001' })
  expect(nm).toHaveAttribute('aria-current', 'page')
  expect(nm).toHaveAttribute('title', 'Suzuki')
  expect(within(strip()).getByRole('link', { name: 'ABS-419' })).toHaveAttribute('href', '/eln/1')
  expect(stored().map((tab: { code: string }) => tab.code)).toEqual(['ABS-419', 'NM-001'])

  // Clicking a tab opens its experiment; the order stays
  fireEvent.click(within(strip()).getByRole('link', { name: 'ABS-419' }))
  expect(await screen.findByText('Detail ABS-419')).toBeInTheDocument()
  expect(tabCodes()).toEqual(['ABS-419', 'NM-001'])

  await router.navigate('/eln')
  await screen.findByText(/Lab Book page/)
  expect(screen.queryByRole('navigation', { name: 'Open experiments' })).toBeNull()
})

test('× closes a tab; on the open one it moves to the neighbour, and from the last one to the dashboard', async () => {
  localStorage.setItem('eln.openExperiments.u3', JSON.stringify([
    { id: '1', code: 'ABS-419', title: 'Carbazolo', usedAt: 1 },
    { id: '2', code: 'ABS-418', title: 'Buchwald', usedAt: 2 },
    { id: '3', code: 'NM-001', title: 'Suzuki', usedAt: 3 },
  ]))
  const router = renderEln(['/eln/2'])
  await screen.findByText('Detail ABS-418')

  fireEvent.click(within(strip()).getByRole('button', { name: 'Close ABS-419' }))
  expect(tabCodes()).toEqual(['ABS-418', 'NM-001'])
  expect(router.state.location.pathname).toBe('/eln/2')

  fireEvent.click(within(strip()).getByRole('button', { name: 'Close ABS-418' }))
  expect(await screen.findByText('Detail NM-001')).toBeInTheDocument()
  await waitFor(() => expect(tabCodes()).toEqual(['NM-001']))

  fireEvent.click(within(strip()).getByRole('button', { name: 'Close NM-001' }))
  expect(await screen.findByText(/Lab Book page/)).toBeInTheDocument()
  await waitFor(() => expect(stored()).toEqual([]))
})

test('a ninth experiment closes the tab used least recently', async () => {
  const eight = [10, 11, 12, 13, 14, 15, 16, 17].map((id, i) => ({ id: String(id), code: `X-${id}`, title: '', usedAt: 100 - i }))
  localStorage.setItem('eln.openExperiments.u3', JSON.stringify(eight))
  renderEln(['/eln/2'])
  await screen.findByText('Detail ABS-418')

  // X-17 has the oldest use: it goes; the new tab comes last
  await waitFor(() => expect(tabCodes()).toEqual(['X-10', 'X-11', 'X-12', 'X-13', 'X-14', 'X-15', 'X-16', 'ABS-418']))
  expect(stored()).toHaveLength(8)
})

test('"+" goes to the dashboard, where another experiment is chosen (no new experiment)', async () => {
  const router = renderEln(['/eln/1'])
  await waitFor(() => expect(tabCodes()).toEqual(['ABS-419']))
  fireEvent.click(within(strip()).getByRole('button', { name: 'Open an experiment' }))
  expect(await screen.findByText('Lab Book page')).toBeInTheDocument()
  expect(router.state.location.pathname).toBe('/eln')
  expect((router.state.location.state as { create?: string } | null)?.create).toBeUndefined()
})

test('the open experiment is read by the layout itself when the page does not say it (one query with the page)', async () => {
  vi.restoreAllMocks()
  mockFetch((url) => (url === '/api/experiments/0b1c2d3e-0000-4000-8000-000000000001/'
    ? json({ id: '0b1c2d3e-0000-4000-8000-000000000001', code: 'LFE-007', title: 'Heck', status: 'draft', notebook_code: 'LFE', kind: 'synthesis' })
    : null))
  renderRoutes([
    { path: '/eln', element: <ElnLayout />, children: [{ path: ':id', element: <p>Page</p> }] },
  ], ['/eln/0b1c2d3e-0000-4000-8000-000000000001'], fakeUser('researcher'))
  await waitFor(() => expect(tabCodes()).toEqual(['LFE-007']))
})
