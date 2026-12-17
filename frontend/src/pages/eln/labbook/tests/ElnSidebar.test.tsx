// Port of abspace ElnSidebar.test.jsx (URLs are ChemELN's: /api/notebooks/, /api/experiments/, view=labbook…)
import './matchers'

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { useLocation } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'

import { useCurrentExperiment } from '../context'
import ElnLayout from '../ElnLayout'
import { calls, fakeUser, json, mockFetch, page, renderRoutes } from './testUtils'

const notebooks = [
  { id: 'n1', code: 'ABS', name: 'Quaderno ABS', owner_name: 'Michele Mancinelli', experiment_count: 2, can_write: true, archived: false },
  { id: 'n2', code: 'NM', name: 'NM', owner_name: null, experiment_count: 1, can_write: true, archived: false },
]

const experimentsByNotebook: Record<string, object[]> = {
  ABS: [
    { id: '1', code: 'ABS-002', title: 'Titolazione n-BuLi', status: 'completed', notebook_code: 'ABS' },
    { id: '3', code: 'ABS-003', title: 'Bozza', status: 'draft', notebook_code: 'ABS' },
  ],
  NM: [{ id: '5', code: 'NM-001', title: 'Suzuki', status: 'in_progress', notebook_code: 'NM' }],
}

const projects = [{ value: 'Ligandi', count: 2 }, { value: null, count: 1 }]
const experimentsByProject: Record<string, object[]> = { Ligandi: experimentsByNotebook.ABS, '': experimentsByNotebook.NM }
const groups = [{ id: '1', name: 'OCSA' }, { id: '2', name: 'Melchiorre' }]

function mockBackend() {
  return mockFetch((url) => {
    if (url.startsWith('/api/notebooks/')) return json(page(notebooks))
    if (url.startsWith('/api/eln/experiment-groups/?by=type')) {
      // The types of a project: Ligandi has Suzuki, the experiments without a project have no type
      return json(url.includes('project_is=Ligandi') ? [{ value: 'Suzuki', count: 2 }] : [{ value: null, count: 1 }])
    }
    if (url.startsWith('/api/eln/experiment-groups/')) return json(projects)
    if (url.startsWith('/api/groups/')) return json(page(groups))
    if (/^\/api\/experiments\/\d+\/$/.test(url)) return json({ detail: 'Not found' }, 404)
    const params = new URL(url, 'http://localhost').searchParams
    const items = (params.has('project_is') ? experimentsByProject[params.get('project_is')!] : experimentsByNotebook[params.get('notebook')!]) ?? []
    return json(page(items))
  })
}

// Fake detail page: tells the side panel which experiment is open (status already changed to completed)
function FakeDetail() {
  useCurrentExperiment({ id: '5', code: 'NM-001', notebook_code: 'NM', status: 'completed', project_name: 'Ligandi', experiment_type: 'Suzuki' })
  return <p>Detail NM-001</p>
}

// Where the page is: the address the side panel leads to
function Address() {
  const { pathname, search } = useLocation()
  return <output aria-label="Address">{pathname + search}</output>
}

function renderEln(url: string, user = fakeUser('researcher')) {
  return renderRoutes([
    { path: '/eln', element: <ElnLayout />, children: [
      { index: true, element: <><p>Lab Book page</p><Address /></> },
      { path: ':id', element: <FakeDetail /> },
    ] },
  ], [url], user)
}

const sidebar = () => screen.getByRole('complementary', { name: 'Lab books' })
const address = () => screen.getByRole('status', { name: 'Address' }).textContent

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
})

test('the side panel shows the lab books and, one opened, its experiments with their status dot', async () => {
  const fetch = mockBackend()
  renderEln('/eln')

  const abs = await within(sidebar()).findByRole('button', { name: /^ABS/ })
  expect(abs).toHaveAttribute('aria-expanded', 'false')
  fireEvent.click(abs)

  const link = await within(sidebar()).findByRole('link', { name: /ABS-003/ })
  expect(link).toHaveAttribute('href', '/eln/3')
  expect(within(link).getByText('Draft')).toHaveClass('visually-hidden')
  expect(abs).toHaveAttribute('aria-expanded', 'true')
  expect(calls(fetch)).toContain('/api/experiments/?page=1&page_size=200&sort=code&notebook=ABS')
  expect(calls(fetch)).toContain('/api/notebooks/?page_size=1000')
})

test('on an experiment page the side panel opens its lab book, highlights it and follows its status', async () => {
  mockBackend()
  renderEln('/eln/5')

  const link = await within(sidebar()).findByRole('link', { name: /NM-001/ })
  expect(link).toHaveClass('active')
  // The status is the page's (completed), not the list's (in_progress)
  expect(within(link).getByText('Completed')).toBeInTheDocument()
  expect(within(sidebar()).getByRole('button', { name: /^NM/ })).toHaveAttribute('aria-expanded', 'true')
  expect(within(sidebar()).getByRole('button', { name: /^ABS/ })).toHaveAttribute('aria-expanded', 'false')
})

test('the filter keeps the matching lab books and experiments and leads to the full search', async () => {
  mockBackend()
  renderEln('/eln')

  fireEvent.click(await within(sidebar()).findByRole('button', { name: /^ABS/ }))
  await within(sidebar()).findByRole('link', { name: /ABS-002/ })
  fireEvent.change(within(sidebar()).getByRole('searchbox', { name: 'Filter lab books and experiments' }), { target: { value: 'bozza' } })

  expect(within(sidebar()).getByRole('link', { name: /ABS-003/ })).toBeInTheDocument()
  expect(within(sidebar()).queryByRole('link', { name: /ABS-002/ })).toBeNull()
  expect(within(sidebar()).queryByRole('button', { name: /^NM/ })).toBeNull()
  expect(within(sidebar()).getByRole('link', { name: 'Search all experiments for “bozza”' })).toHaveAttribute('href', '/eln?view=list&q=bozza')
})

test('the panel hides and stays hidden at the next visit', async () => {
  mockBackend()
  const { unmount } = renderEln('/eln')
  await within(sidebar()).findByRole('button', { name: /^ABS/ })

  fireEvent.click(screen.getByRole('button', { name: 'Hide the lab book panel' }))
  expect(screen.queryByRole('searchbox')).toBeNull()
  unmount()

  renderEln('/eln')
  fireEvent.click(screen.getByRole('button', { name: 'Show the lab book panel' }))
  expect(screen.getByRole('searchbox', { name: 'Filter lab books and experiments' })).toBeInTheDocument()
})

test('Trash and New only for who may use them', async () => {
  mockBackend()
  const { unmount } = renderEln('/eln', fakeUser('admin'))
  await within(sidebar()).findByRole('button', { name: /^ABS/ })
  expect(within(sidebar()).getByRole('link', { name: 'Trash' })).toHaveAttribute('href', '/eln?view=trash')
  expect(within(sidebar()).getByRole('link', { name: 'Lab books' })).toHaveAttribute('href', '/eln?view=labbooks')
  expect(within(sidebar()).getByRole('button', { name: 'New' })).toBeInTheDocument()
  unmount()

  renderEln('/eln', fakeUser('researcher'))
  await within(sidebar()).findByRole('button', { name: /^ABS/ })
  expect(within(sidebar()).queryByRole('link', { name: 'Trash' })).toBeNull()
})

test('two tabs, Lab Book and Project; inside a project its types, and the tab chosen stays for the next visit', async () => {
  const fetch = mockBackend()
  const { unmount } = renderEln('/eln')
  await within(sidebar()).findByRole('button', { name: /^ABS/ })
  expect(within(sidebar()).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Lab Book', 'Project'])

  fireEvent.click(within(sidebar()).getByRole('tab', { name: 'Project' }))
  expect(within(sidebar()).getByRole('tab', { name: 'Project' })).toHaveAttribute('aria-selected', 'true')
  const none = await within(sidebar()).findByRole('button', { name: /^No project/ })
  expect(within(sidebar()).getByRole('button', { name: /^Ligandi/ })).toHaveTextContent('2')
  expect(calls(fetch)).toContain('/api/eln/experiment-groups/?by=project')
  // A project without types: its experiments right under it
  fireEvent.click(none)
  expect(await within(sidebar()).findByRole('link', { name: /NM-001/ })).toBeInTheDocument()
  expect(calls(fetch)).toContain('/api/eln/experiment-groups/?by=type&project_is=')
  expect(calls(fetch)).toContain('/api/experiments/?page=1&page_size=200&project_is=&type_is=&sort=code')
  // A project with types: the types, then the experiments of one type
  fireEvent.click(within(sidebar()).getByRole('button', { name: /^Ligandi/ }))
  fireEvent.click(await within(sidebar()).findByRole('button', { name: /^Suzuki/ }))
  expect(await within(sidebar()).findByRole('link', { name: /ABS-002/ })).toBeInTheDocument()
  expect(calls(fetch)).toContain('/api/experiments/?page=1&page_size=200&project_is=Ligandi&type_is=Suzuki&sort=code')
  unmount()

  renderEln('/eln')
  expect(within(sidebar()).getByRole('tab', { name: 'Project' })).toHaveAttribute('aria-selected', 'true')
  expect(await within(sidebar()).findByRole('button', { name: /^Ligandi/ })).toBeInTheDocument()
})

test('a Type tab stored from before opens the Lab Book tab', async () => {
  localStorage.setItem('eln.sidebarTab', 'type')
  mockBackend()
  renderEln('/eln')
  expect(within(sidebar()).getByRole('tab', { name: 'Lab Book' })).toHaveAttribute('aria-selected', 'true')
  await within(sidebar()).findByRole('button', { name: /^ABS/ })
})

test('in the Project tab an experiment page opens its project and type', async () => {
  localStorage.setItem('eln.sidebarTab', 'project')
  const fetch = mockBackend()
  renderEln('/eln/5')

  const ligandi = await within(sidebar()).findByRole('button', { name: /^Ligandi/ })
  await waitFor(() => expect(ligandi).toHaveAttribute('aria-expanded', 'true'))
  await waitFor(() => expect(within(sidebar()).getByRole('button', { name: /^Suzuki/ })).toHaveAttribute('aria-expanded', 'true'))
  expect(calls(fetch)).toContain('/api/experiments/?page=1&page_size=200&project_is=Ligandi&type_is=Suzuki&sort=code')
})

test('group and Mine filter the panel and stay chosen; the selector only for who sees several groups', async () => {
  const fetch = mockBackend()
  const { unmount } = renderEln('/eln', fakeUser('admin'))
  const select = await within(sidebar()).findByRole('combobox', { name: 'Research group' })
  expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['All groups', 'OCSA', 'Melchiorre'])

  fireEvent.change(select, { target: { value: '1' } })
  await waitFor(() => expect(calls(fetch)).toContain('/api/notebooks/?group_id=1&page_size=1000'))
  const mine = within(sidebar()).getByRole('button', { name: 'Mine' })
  expect(mine).toHaveAttribute('aria-pressed', 'false')
  fireEvent.click(mine)
  expect(mine).toHaveAttribute('aria-pressed', 'true')
  await waitFor(() => expect(calls(fetch)).toContain('/api/notebooks/?group_id=1&mine=true&page_size=1000'))
  fireEvent.click(await within(sidebar()).findByRole('button', { name: /^ABS/ }))
  await waitFor(() => expect(calls(fetch)).toContain('/api/experiments/?page=1&page_size=200&group_id=1&mine=true&sort=code&notebook=ABS'))
  unmount()

  renderEln('/eln', fakeUser('admin'))
  expect(await within(sidebar()).findByRole('combobox', { name: 'Research group' })).toHaveValue('1')
  expect(within(sidebar()).getByRole('button', { name: 'Mine' })).toHaveAttribute('aria-pressed', 'true')
})

test('changing the group empties the page until a lab book is chosen on the left', async () => {
  mockBackend()
  const { unmount } = renderEln('/eln?view=labbook&notebook=ABS', fakeUser('admin'))
  fireEvent.change(await within(sidebar()).findByRole('combobox', { name: 'Research group' }), { target: { value: '2' } })
  expect(address()).toBe('/eln?view=labbook')
  expect(await within(sidebar()).findByRole('button', { name: /^ABS/ })).not.toHaveClass('active')
  fireEvent.change(within(sidebar()).getByRole('combobox', { name: 'Research group' }), { target: { value: '1' } })
  expect(address()).toBe('/eln?view=labbook')
  fireEvent.click(await within(sidebar()).findByRole('button', { name: /^NM/ }))
  expect(address()).toBe('/eln?view=labbook&notebook=NM')
  unmount()

  renderEln('/eln', fakeUser('admin'))
  fireEvent.change(await within(sidebar()).findByRole('combobox', { name: 'Research group' }), { target: { value: '' } })
  expect(address()).toBe('/eln?view=labbook')
})

test('changing the group leaves an open experiment and Search where they are', async () => {
  mockBackend()
  const { unmount } = renderEln('/eln/5', fakeUser('admin'))
  fireEvent.change(await within(sidebar()).findByRole('combobox', { name: 'Research group' }), { target: { value: '2' } })
  expect(screen.getByText('Detail NM-001')).toBeInTheDocument()
  unmount()

  renderEln('/eln?view=list', fakeUser('admin'))
  fireEvent.change(await within(sidebar()).findByRole('combobox', { name: 'Research group' }), { target: { value: '2' } })
  expect(address()).toBe('/eln?view=list')
})

test('researchers and students have Mine but not the selector; a professor of one group neither', async () => {
  const fetch = mockBackend()
  const { unmount } = renderEln('/eln', fakeUser('researcher'))
  await within(sidebar()).findByRole('button', { name: /^ABS/ })
  expect(within(sidebar()).getByRole('button', { name: 'Mine' })).toBeInTheDocument()
  expect(within(sidebar()).queryByRole('combobox', { name: 'Research group' })).toBeNull()
  expect(calls(fetch).some((url) => url.startsWith('/api/groups'))).toBe(false)
  unmount()

  const student = renderEln('/eln', fakeUser('student'))
  await within(sidebar()).findByRole('button', { name: /^ABS/ })
  expect(within(sidebar()).queryByRole('combobox', { name: 'Research group' })).toBeNull()
  student.unmount()

  // A professor picks among the groups they lead (no request): with two of them the selector shows
  renderEln('/eln', fakeUser('manager', { memberships: [
    { id: 'm1', group_id: 'g1', group_name: 'OCSA', role: 'pi' }, { id: 'm2', group_id: 'g2', group_name: 'Melchiorre', role: 'pi' },
  ] }))
  const select = await within(sidebar()).findByRole('combobox', { name: 'Research group' })
  expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['All groups', 'OCSA', 'Melchiorre'])
  expect(calls(fetch).some((url) => url.startsWith('/api/groups'))).toBe(false)
})

test('choosing a lab book shows its experiments on the right; a click on the one shown closes it', async () => {
  mockBackend()
  renderEln('/eln')
  const abs = await within(sidebar()).findByRole('button', { name: /^ABS/ })
  fireEvent.click(abs)
  expect(address()).toBe('/eln?view=labbook&notebook=ABS')
  expect(abs).toHaveAttribute('aria-expanded', 'true')
  expect(abs).toHaveClass('active')
  expect(await within(sidebar()).findByRole('link', { name: /ABS-003/ })).toBeInTheDocument()

  const nm = within(sidebar()).getByRole('button', { name: /^NM/ })
  fireEvent.click(nm)
  expect(address()).toBe('/eln?view=labbook&notebook=NM')
  expect(abs).not.toHaveClass('active')
  fireEvent.click(nm)
  expect(nm).toHaveAttribute('aria-expanded', 'false')
  expect(address()).toBe('/eln?view=labbook&notebook=NM')
})

test('the people around the user next to Mine: by role, one at a time, kept for the next visit', async () => {
  const fetch = mockBackend()
  const { unmount } = renderEln('/eln', fakeUser('researcher'))
  await within(sidebar()).findByRole('button', { name: /^ABS/ })
  expect(within(sidebar()).getByRole('button', { name: 'My students' })).toBeInTheDocument()
  expect(within(sidebar()).getByRole('button', { name: 'My professors' })).toBeInTheDocument()
  expect(within(sidebar()).queryByRole('button', { name: 'My researchers' })).toBeNull()

  const students = within(sidebar()).getByRole('button', { name: 'My students' })
  fireEvent.click(students)
  expect(students).toHaveAttribute('aria-pressed', 'true')
  await waitFor(() => expect(calls(fetch)).toContain('/api/notebooks/?people=students&page_size=1000'))
  fireEvent.click(within(sidebar()).getByRole('button', { name: 'My professors' }))
  expect(students).toHaveAttribute('aria-pressed', 'false')
  fireEvent.click(within(sidebar()).getByRole('button', { name: 'Mine' }))
  await waitFor(() => expect(calls(fetch)).toContain('/api/notebooks/?mine=true&people=professors&page_size=1000'))
  fireEvent.click(await within(sidebar()).findByRole('button', { name: /^ABS/ }))
  await waitFor(() => expect(calls(fetch)).toContain('/api/experiments/?page=1&page_size=200&mine=true&people=professors&sort=code&notebook=ABS'))
  unmount()

  renderEln('/eln', fakeUser('researcher'))
  expect(await within(sidebar()).findByRole('button', { name: 'My professors' })).toHaveAttribute('aria-pressed', 'true')
})

test('a student has My researchers and My professors, a professor My researchers and My students', async () => {
  mockBackend()
  const names = () => ['My students', 'My researchers', 'My professors'].filter((name) => within(sidebar()).queryByRole('button', { name }))
  const student = renderEln('/eln', fakeUser('student'))
  await within(sidebar()).findByRole('button', { name: /^ABS/ })
  expect(names()).toEqual(['My researchers', 'My professors'])
  student.unmount()

  const professor = renderEln('/eln', fakeUser('manager'))
  await within(sidebar()).findByRole('button', { name: /^ABS/ })
  expect(names()).toEqual(['My students', 'My researchers'])
  professor.unmount()

  renderEln('/eln', fakeUser('admin'))
  await within(sidebar()).findByRole('button', { name: /^ABS/ })
  expect(names()).toEqual([])
})

test('New ▾ → Next step only inside an experiment: it continues that one at once', async () => {
  const fetch = mockBackend()
  const { unmount } = renderEln('/eln')
  fireEvent.click(await within(sidebar()).findByRole('button', { name: 'New' }))
  expect(within(sidebar()).getByRole('menuitem', { name: 'Next step' })).toBeDisabled()
  expect(within(sidebar()).getByRole('menuitem', { name: 'Duplicate as screening' })).toBeDisabled()
  expect(within(sidebar()).queryByRole('menuitem', { name: /template/ })).toBeNull()
  unmount()

  fetch.mockImplementation(async (input, init = {}) => {
    const url = String(input)
    if (init.method === 'POST' && url === '/api/experiments/5/next-step/') return json({ id: '8', code: 'NM-002' }, 201)
    if (url.startsWith('/api/notebooks/')) return json(page(notebooks))
    if (url.startsWith('/api/eln/experiment-groups/')) return json(projects)
    if (/^\/api\/experiments\/\d+\/$/.test(url)) return json({ detail: 'Not found' }, 404)
    return json(page([]))
  })
  renderEln('/eln/5')
  await screen.findByText('Detail NM-001')
  fireEvent.click(within(sidebar()).getByRole('button', { name: 'New' }))
  fireEvent.click(within(sidebar()).getByRole('menuitem', { name: 'Next step of NM-001' }))
  await waitFor(() => expect(fetch.mock.calls.some(([url, init]) => url === '/api/experiments/5/next-step/' && init?.method === 'POST')).toBe(true))
})
