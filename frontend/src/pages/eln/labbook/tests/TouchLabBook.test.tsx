// Port of the navigation part of abspace TouchLabBook.test.jsx (the read-only experiment page belongs to the
// experiment page, not ported here)
import './matchers'

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import ElnLayout from '../ElnLayout'
import ElnPage from '../ElnPage'
import { calls, fakeUser, json, mockFetch, page, renderRoutes } from './testUtils'

// The device: phone (< 600 px), tablet portrait (touch, 768 px) or a computer
function emulate(device: 'phone' | 'tablet' | 'pc') {
  const width = device === 'phone' ? 390 : 768
  window.matchMedia = ((query: string) => {
    const min = query.match(/min-width: (\d+)/)
    const max = query.match(/max-width: ([\d.]+)/)
    let matches = (!min || width >= Number(min[1])) && (!max || width <= Number(max[1]))
    if (query.includes('pointer: coarse')) matches = matches && device !== 'pc'
    return { matches, media: query, addEventListener: () => {}, removeEventListener: () => {} }
  }) as unknown as typeof window.matchMedia
}

const SUMMARY = {
  id: '7', notebook_code: 'ABS', code: 'ABS-185', title: 'Suzuki coupling', status: 'in_progress',
  started_on: '2026-11-10', created_by_name: 'Luca Ferrari', signed: false, short_note: 'TLC ok',
}

function mockBackend() {
  return mockFetch((url) => {
    if (url.startsWith('/api/experiments/?')) return json(page([SUMMARY]))
    if (url === '/api/experiments/7/') return json({ ...SUMMARY, kind: 'synthesis' })
    return null
  })
}

const experimentCalls = (fetch: ReturnType<typeof mockFetch>) => calls(fetch).filter((url) => url.startsWith('/api/experiments/?'))

function renderAt(url: string, user = fakeUser('researcher')) {
  return renderRoutes([
    { path: '/eln', element: <ElnLayout />, children: [{ index: true, element: <ElnPage /> }, { path: ':id', element: <h1>ABS-185</h1> }] },
  ], [url], user).router
}

const original = window.matchMedia
beforeEach(() => sessionStorage.clear())
afterEach(() => {
  cleanup()
  window.matchMedia = original
  vi.restoreAllMocks()
  document.documentElement.className = ''
})

test('phone: Mine first, search by text, a tap opens the experiment; the search stays when coming back', async () => {
  emulate('phone')
  const fetch = mockBackend()
  const router = renderAt('/eln')

  const card = await screen.findByRole('link', { name: /ABS-185/ })
  expect(screen.queryByRole('complementary', { name: 'Experiment panel' })).toBeNull()
  expect(experimentCalls(fetch)[0]).toBe('/api/experiments/?page=1&page_size=30&mine=true')
  expect(within(card).getByText('Luca Ferrari · 10 Nov 2026')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'All' }))
  await waitFor(() => expect(experimentCalls(fetch).at(-1)).not.toContain('mine'))
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search experiments' }), { target: { value: 'suzuki' } })
  await waitFor(() => expect(experimentCalls(fetch).at(-1)).toContain('q=suzuki'))

  fireEvent.click(card)
  expect(await screen.findByRole('heading', { name: 'ABS-185' })).toBeInTheDocument()
  expect(router.state.location.pathname).toBe('/eln/7')
  expect(screen.queryByRole('navigation', { name: 'Open experiments' })).toBeNull()

  await router.navigate('/eln')
  expect(await screen.findByRole('searchbox', { name: 'Search experiments' })).toHaveValue('suzuki')
})

test('who writes no experiments has no Mine', async () => {
  emulate('phone')
  const fetch = mockBackend()
  renderAt('/eln', fakeUser('technician'))
  await screen.findByRole('link', { name: /ABS-185/ })
  expect(screen.queryByRole('button', { name: 'Mine' })).toBeNull()
  expect(experimentCalls(fetch)[0]).not.toContain('mine')
})

test('tablet: the list beside the experiment', async () => {
  emulate('tablet')
  mockBackend()
  renderAt('/eln/7')
  expect(await screen.findByRole('heading', { name: 'ABS-185' })).toBeInTheDocument()
  const card = await screen.findByRole('link', { name: /ABS-185/ })
  expect(card).toHaveAttribute('aria-current', 'page')
})

test('a computer at a tablet width keeps the side panel', async () => {
  emulate('pc')
  mockBackend()
  renderAt('/eln')
  expect(await screen.findByRole('complementary', { name: 'Experiment panel' })).toBeInTheDocument()
})

test('Show more that fails asks for the same page again, not the next one', async () => {
  emulate('phone')
  const pages: number[] = []
  let failPage2 = true
  mockFetch((url) => {
    if (!url.startsWith('/api/experiments/?')) return null
    const n = Number(new URL(url, 'http://x').searchParams.get('page'))
    pages.push(n)
    if (n === 2 && failPage2) throw new TypeError('Failed to fetch')
    return json(page(Array.from({ length: 30 }, (_, i) => ({ ...SUMMARY, id: String(n * 100 + i), code: `ABS-${n * 100 + i}` })), 90))
  })
  renderAt('/eln')
  fireEvent.click(await screen.findByRole('button', { name: 'Show more' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Experiments not loaded')
  failPage2 = false
  fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
  expect(await screen.findByRole('link', { name: /ABS-200/ })).toBeInTheDocument()
  expect(pages).toEqual([1, 2, 2])
}, 20_000) // 90 cards: slow when the whole suite runs at once
