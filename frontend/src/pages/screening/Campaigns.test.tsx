// A screening campaign for a quick test: no title, no group, no reaction needed
import '../eln/labbook/tests/matchers'

import { MantineProvider } from '@mantine/core'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'

import type { Me } from '../../api/client'
import { fakeUser, json, mockFetch, page } from '../eln/labbook/tests/testUtils'
import Campaigns, { campaignPayload } from './Campaigns'

vi.mock('../../components/SmilesImage', () => ({ SmilesImage: () => <span />, ReactionScheme: () => <span /> }))

if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {} })) as unknown as typeof window.matchMedia
}
if (!('ResizeObserver' in window)) {
  (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>
}

function renderCampaigns(user: Me) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MantineProvider>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/screening?new=1']}>
          <Routes>
            <Route element={<Outlet context={{ config: { instance_name: 'Test' }, me: user }} />}>
              <Route path="/screening" element={<Campaigns />} />
              <Route path="/screening/:id" element={<Where />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </MantineProvider>,
  )
}

function backend() {
  const posts: unknown[] = []
  mockFetch((url, init) => {
    if (init.method === 'POST' && url === '/api/campaigns/') {
      posts.push(JSON.parse(String(init.body)))
      return json({ id: 'c9', title: 'Untitled screening' }, 201)
    }
    if (url.startsWith('/api/projects/')) return json(page([]))
    return json(page([]))
  })
  return posts
}

test('the new campaign sends only what was filled in', () => {
  const empty = { group: null, title: '  ', objective: '', equipment: 'manual', plate_format: '96', source_experiment: null, project: null, exploratory: false }
  expect(campaignPayload(empty)).toEqual({ equipment: 'manual', plate_format: 96 })
  expect(campaignPayload({ ...empty, title: ' Pd screen ', group: 'g1', exploratory: true }))
    .toEqual({ equipment: 'manual', plate_format: 96, title: 'Pd screen', group: 'g1', exploratory: true })
  // a project ends the exploratory flag
  expect(campaignPayload({ ...empty, project: 'p1', exploratory: true })).toEqual({ equipment: 'manual', plate_format: 96, project: 'p1' })
})

test('Create works at once, with no title, no reaction and the group of the user', async () => {
  const posts = backend()
  renderCampaigns(fakeUser('student'))
  const create = await screen.findByRole('button', { name: 'Create' })
  expect(create).not.toBeDisabled()
  expect(screen.getByRole('textbox', { name: 'Title' })).toHaveAttribute('placeholder', 'Untitled screening')
  // one group only: no group to choose
  expect(screen.queryByRole('textbox', { name: /^Group/ })).toBeNull()
  fireEvent.click(create)
  await waitFor(() => expect(posts).toEqual([{ equipment: 'manual', plate_format: 96, group: 'g1' }]))
  expect(await screen.findByTestId('where')).toHaveTextContent('/screening/c9')
})

test('an administrator without a group creates one too: the server picks the group', async () => {
  const posts = backend()
  renderCampaigns(fakeUser('admin'))
  fireEvent.click(await screen.findByRole('button', { name: 'Create' }))
  await waitFor(() => expect(posts).toEqual([{ equipment: 'manual', plate_format: 96 }]))
})
