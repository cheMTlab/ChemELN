// The Experiment section: the light-grey panel on the left (quick filters by role, lab books, projects), the centre
// on the user's own lab book, the Lab book | Project switch, the selection and its actions on a project's list
import './matchers'

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

import ElnLayout from '../ElnLayout'
import ElnPage from '../ElnPage'
import { calls, fakeUser, json, mockFetch, page, renderRoutes } from './testUtils'

vi.mock('../../../../components/SmilesImage', () => ({
  SmilesImage: () => <span />,
  ReactionScheme: ({ smiles }: { smiles: string }) => <span className="scheme" data-smiles={smiles} />,
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
})

const NOTEBOOKS = [
  { id: 'n1', code: 'PIA', name: 'Lab book PIA', owner_user_id: 'u2', owner_name: 'manager Test', experiment_count: 2, can_write: true, archived: false },
  { id: 'n2', code: 'PED', name: 'Lab book PED', owner_user_id: 'u7', owner_name: 'Pedro PhD', experiment_count: 5, can_write: true, archived: false },
  { id: 'n3', code: 'OLD', name: 'Old one', owner_user_id: 'u8', owner_name: 'Gone', experiment_count: 9, can_write: false, archived: true },
]
const PROJECTS = [
  { id: 'p1', name: 'Ligands', code: 'LIG', group: 'g1', group_name: 'OCSA', status: 'active', experiment_count: 3, description: '' },
  { id: 'p2', name: 'Dead end', code: '', group: 'g1', group_name: 'OCSA', status: 'archived', experiment_count: 1, description: '' },
]
const card = (id: string, code: string, extra: object = {}) => ({
  id, notebook_code: code.split('-')[0], code, title: `Reaction ${code}`, status: 'in_progress', kind: 'synthesis',
  project: null, project_name: null, exploratory: false, experiment_type: null, started_on: '2026-10-01', signed: false,
  reaction_smiles: '', outcomes: [], yield_percent: null, ...extra,
})

function backend(experiments = [card('1', 'PIA-001'), card('2', 'PED-004', { project: 'p1', project_name: 'Ligands' })]) {
  return mockFetch((url, init) => {
    if (init.method !== 'GET') return null
    if (url.startsWith('/api/notebooks/')) {
      const people = new URL(url, 'http://x').searchParams.get('people')
      return json(page(people === 'phds' ? NOTEBOOKS.filter((nb) => nb.code === 'PED') : NOTEBOOKS))
    }
    if (url.startsWith('/api/projects/')) return json(page(PROJECTS))
    if (url.startsWith('/api/experiments/?')) {
      const q = new URL(url, 'http://x').searchParams
      if (q.get('status') === 'draft') return json(page(experiments.filter((e) => e.status === 'draft')))
      return json(page(experiments))
    }
    return null
  })
}

const experimentUrls = (fetch: ReturnType<typeof mockFetch>) =>
  calls(fetch).filter((url) => url.startsWith('/api/experiments/?')).map((url) => new URL(url, 'http://x').searchParams)

function renderSection(url = '/eln', user = fakeUser('manager')) {
  return renderRoutes([
    { path: '/eln', element: <ElnLayout />, children: [
      { index: true, element: <ElnPage /> },
      { path: ':id', element: <p>Detail page</p> },
      { path: 'print', element: <p>Print page</p> },
    ] },
  ], [url], user)
}

const panel = () => screen.getByRole('complementary', { name: 'Experiment panel' })

test('the section opens on my own lab book, with the light-grey panel on the left', async () => {
  const fetch = backend()
  const { container } = renderSection()
  expect(await screen.findByRole('region', { name: 'Lab book PIA' })).toBeInTheDocument()
  await waitFor(() => expect(experimentUrls(fetch).at(-1)?.get('notebook')).toBe('PIA'))
  // the panel comes before the centre (on the left) and is the light one, not the old dark sidebar
  const layout = container.querySelector('.eln-layout')!
  expect(layout.firstElementChild).toHaveClass('eln-side')
  expect(layout.firstElementChild!.lastElementChild).toHaveClass('eln-panel')
  // no Lab book | Project switch over the list: the panel chooses
  expect(screen.queryByRole('group', { name: 'List the experiments of' })).toBeNull()
  expect(screen.queryByRole('combobox', { name: 'Lab book' })).toBeNull()
  expect(container.querySelector('.eln-sidebar')).toBeNull()
  const books = within(panel()).getByRole('region', { name: 'Lab books' })
  expect(await within(books).findByRole('button', { name: /^PIA/ })).toHaveAttribute('aria-current', 'true')
  expect(within(books).getByRole('button', { name: /^PIA/ })).toHaveTextContent('My lab book')
  // the archived lab books wait closed at the bottom
  expect(within(books).queryByRole('button', { name: /^OLD/ })).toBeNull()
  fireEvent.click(within(books).getByRole('button', { name: /^Archived/ }))
  expect(within(books).getByRole('button', { name: /^OLD/ })).toBeInTheDocument()
})

test('a PI has quick filters for their PhDs, PostDocs, students and group; a student only Mine and My group', async () => {
  const fetch = backend()
  const { router } = renderSection()
  const chips = within(panel()).getByRole('group', { name: 'Quick filters' })
  expect(within(chips).getAllByRole('button').map((b) => b.textContent)).toEqual([
    'Everyone', 'Mine', 'My PhDs', 'My PostDocs', 'My students', 'My group', 'Exploratory',
  ])
  await screen.findByRole('region', { name: 'Lab book PIA' })
  fireEvent.click(within(chips).getByRole('button', { name: 'My PhDs' }))
  // from my own lab book a quick filter looks across every lab book
  expect(router.state.location.search).toBe('?view=labbook&who=phds')
  await waitFor(() => expect(experimentUrls(fetch).at(-1)?.get('people')).toBe('phds'))
  expect(experimentUrls(fetch).at(-1)?.has('notebook')).toBe(false)
  expect(within(chips).getByRole('button', { name: 'My PhDs' })).toHaveAttribute('aria-pressed', 'true')
  // the lab books of my PhDs only
  const books = within(panel()).getByRole('region', { name: 'Lab books' })
  await waitFor(() => expect(within(books).queryByRole('button', { name: /^PIA/ })).toBeNull())
  expect(within(books).getByRole('button', { name: /^PED/ })).toBeInTheDocument()
  expect(await screen.findByRole('region', { name: 'All lab books · My PhDs' })).toBeInTheDocument()
  // Exploratory on top
  fireEvent.click(within(chips).getByRole('button', { name: 'Exploratory' }))
  await waitFor(() => expect(experimentUrls(fetch).at(-1)?.get('exploratory')).toBe('true'))
  expect(experimentUrls(fetch).at(-1)?.get('people')).toBe('phds')
  cleanup()

  backend()
  renderSection('/eln', fakeUser('student'))
  const studentChips = within(panel()).getByRole('group', { name: 'Quick filters' })
  expect(within(studentChips).getAllByRole('button').map((b) => b.textContent)).toEqual(['Everyone', 'Mine', 'My group', 'Exploratory'])
})

test('a project of the panel gathers the experiments of every lab book', async () => {
  const fetch = backend()
  const { router } = renderSection()
  await screen.findByRole('region', { name: 'Lab book PIA' })
  // Lab books | Projects: one list at a time, lab books first
  const tabs = within(panel()).getByRole('group', { name: 'Show in the panel' })
  expect(within(tabs).getByRole('button', { name: 'Lab books' })).toHaveAttribute('aria-pressed', 'true')
  expect(within(panel()).queryByRole('region', { name: 'Projects' })).toBeNull()
  fireEvent.click(within(tabs).getByRole('button', { name: 'Projects' }))
  expect(within(panel()).queryByRole('region', { name: 'Lab books' })).toBeNull()
  expect(router.state.location.search).toBe('')
  const projects = within(panel()).getByRole('region', { name: 'Projects' })
  expect(within(projects).queryByRole('button', { name: /Dead end/ })).toBeNull()
  fireEvent.click(within(projects).getByRole('button', { name: /^Ligands/ }))
  expect(router.state.location.search).toBe('?view=project&project=p1')
  await waitFor(() => expect(experimentUrls(fetch).at(-1)?.get('project')).toBe('p1'))
  expect(experimentUrls(fetch).at(-1)?.has('notebook')).toBe(false)
  expect(await screen.findByRole('region', { name: 'Ligands' })).toBeInTheDocument()
  fireEvent.click(within(projects).getByRole('button', { name: /Not assigned to a project/ }))
  await waitFor(() => expect(experimentUrls(fetch).at(-1)?.get('project')).toBe('none'))
  expect(await screen.findByRole('region', { name: 'Not assigned to a project' })).toBeInTheDocument()
  // the panel stays on Projects while a project is shown; Lab books, then a lab book, switches back
  expect(within(panel()).getByRole('button', { name: 'Projects' })).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(within(panel()).getByRole('button', { name: 'Lab books' }))
  fireEvent.click(within(panel()).getByRole('button', { name: /^PED/ }))
  expect(router.state.location.search).toBe('?view=labbook&notebook=PED')
  await waitFor(() => expect(experimentUrls(fetch).at(-1)?.get('notebook')).toBe('PED'))
})

test('a project list: select all, print them, delete the drafts among them; New Experiment goes into the project', async () => {
  const experiments = [
    card('1', 'PIA-001', { project: 'p1', project_name: 'Ligands' }),
    card('2', 'PED-004', { project: 'p1', project_name: 'Ligands', status: 'draft' }),
  ]
  const posts: [string, unknown][] = []
  const fetch = backend(experiments)
  fetch.mockImplementation(async (input, init = {}) => {
    const url = String(input)
    if ((init.method ?? 'GET') === 'POST') {
      posts.push([url, JSON.parse(String(init.body))])
      return json({ id: '9', code: 'PIA-002' }, 201)
    }
    if (url.startsWith('/api/notebooks/')) return json(page(NOTEBOOKS))
    if (url.startsWith('/api/projects/')) return json(page(PROJECTS))
    const q = new URL(url, 'http://x').searchParams
    if (url.startsWith('/api/experiments/?') && q.get('status') === 'draft') return json(page(experiments.filter((e) => e.status === 'draft')))
    return json(page(experiments))
  })
  const { router } = renderSection('/eln?view=project&project=p1')
  const bar = await screen.findByRole('toolbar', { name: 'Experiment actions' })
  await within(await screen.findByRole('region', { name: 'Ligands' })).findByRole('link', { name: 'PED-004' })
  fireEvent.click(within(bar).getByRole('button', { name: 'Select All' }))
  expect(within(bar).getByText('2 selected')).toBeInTheDocument()
  fireEvent.click(within(bar).getByRole('button', { name: 'Delete ▾' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Delete the selected drafts' }))
  const dialog = screen.getByRole('dialog', { name: 'Only drafts can be deleted' })
  expect(dialog).toHaveTextContent('PIA-001 is not a draft')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  // Delete all the drafts: those of the project
  fireEvent.click(within(bar).getByRole('button', { name: 'Delete ▾' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Delete all the drafts' }))
  await screen.findByRole('dialog', { name: 'Delete 1 draft' })
  const draftQuery = experimentUrls(fetch).find((q) => q.get('status') === 'draft')!
  expect(draftQuery.get('project')).toBe('p1')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

  fireEvent.click(screen.getByRole('button', { name: 'New Experiment' }))
  await waitFor(() => expect(posts).toHaveLength(1))
  expect(posts[0][0]).toBe('/api/experiments/')
  expect(posts[0][1]).toMatchObject({ project: 'p1' })
  await waitFor(() => expect(router.state.location.pathname).toBe('/eln/9'))
})

test('the print of a selection from every lab book', async () => {
  backend()
  const { router } = renderSection('/eln?view=labbook')
  const bar = await screen.findByRole('toolbar', { name: 'Experiment actions' })
  await screen.findByRole('link', { name: 'PED-004' })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select PED-004' }))
  fireEvent.click(within(bar).getByRole('button', { name: 'Print / PDF ▾' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Print / PDF' }))
  await waitFor(() => expect(router.state.location.pathname).toBe('/eln/print'))
  expect(router.state.location.search).toBe('?ids=2')
  // the project of a card links to its project list
  cleanup()
  backend()
  renderSection('/eln?view=labbook')
  expect(await screen.findByRole('link', { name: 'Ligands' })).toHaveAttribute('href', '/eln?view=project&project=p1')
})
