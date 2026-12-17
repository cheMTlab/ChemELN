// Port of abspace ExperimentsPrint.test.jsx (the dashboard's selection, Assign, Export, Print / PDF; the print page)
// and of DraftDeleted.test.jsx (deleting drafts closes their tabs and renumbers the others)
import './matchers'

import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { useLocation } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'

import { useCurrentExperiment } from '../context'
import ElnDashboard from '../ElnDashboard'
import ElnLayout from '../ElnLayout'
import ElnPage from '../ElnPage'
import ExperimentsPrint from '../ExperimentsPrint'
import { calls, fakeUser, json, mockFetch, page, renderRoutes } from './testUtils'

vi.mock('../../../../components/SmilesImage', () => ({
  SmilesImage: () => <span />,
  ReactionScheme: ({ smiles }: { smiles: string }) => <span className="scheme" data-smiles={smiles} />,
}))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.clear()
})

const card = (id: string, code: string, extra: object = {}) => ({
  id, notebook_code: 'ABS', code, title: `Reaction ${code}`, status: 'in_progress', kind: 'synthesis', project_name: null,
  experiment_type: null, started_on: '2026-10-01', signed: false, reaction_smiles: '', outcomes: [], yield_percent: null, ...extra,
})

function PrintLocation() {
  return <p>Print page {useLocation().search}</p>
}

function renderDashboard(user = fakeUser('researcher')) {
  return renderRoutes([
    { path: '/eln', element: <ElnDashboard /> },
    { path: '/eln/print', element: <PrintLocation /> },
  ], ['/eln'], user)
}

test('dashboard: cards are chosen one by one or all, and the same project is assigned to them', async () => {
  const items = [card('1', 'ABS-001', { yield_percent: 79.46 }), card('2', 'ABS-002', { signed: true }), card('3', 'ABS-003')]
  const patch = vi.fn()
  mockFetch((url, init) => {
    if (init.method === 'PATCH') {
      const id = url.split('/').filter(Boolean).pop()!
      patch(id, JSON.parse(String(init.body)))
      if (id === '2') return json({ detail: 'You are not a member of this project.' }, 400)
      return json({ ...items.find((x) => x.id === id), ...JSON.parse(String(init.body)), project_name: 'Photo-RingClosure', exploratory: false })
    }
    if (url.startsWith('/api/projects/')) {
      return json(page([
        { id: 'p1', name: 'Photo-RingClosure', group: 'g1', group_name: 'OCSA', status: 'active', experiment_count: 0 },
        { id: 'p0', name: 'Old one', group: 'g1', group_name: 'OCSA', status: 'archived', experiment_count: 3 },
      ]))
    }
    return json(page(items))
  })
  renderDashboard()
  const assign = await screen.findByRole('button', { name: 'Assign ▾' })
  expect(assign).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Export' })).not.toBeDisabled()
  expect(screen.getByRole('link', { name: 'ABS-001' }).closest('article')).toHaveTextContent('Yield:79.5 %')

  fireEvent.click(screen.getByRole('checkbox', { name: 'Select ABS-001' }))
  expect(screen.getByText('1 selected')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Select All' }))
  expect(screen.getByText('3 selected')).toBeInTheDocument()

  fireEvent.click(assign)
  fireEvent.click(screen.getByRole('menuitem', { name: 'Project…' }))
  const dialog = screen.getByRole('dialog', { name: 'Assign project' })
  // only Project Organizer projects (not archived), none, or exploratory: no free text
  const select = within(dialog).getByRole('combobox')
  await waitFor(() => expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual([
    'No project', 'Exploratory (idea test, no project yet)', 'Photo-RingClosure · OCSA',
  ]))
  fireEvent.change(select, { target: { value: 'p1' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Assign' }))

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(patch.mock.calls).toEqual(['1', '2', '3'].map((id) => [id, { project: 'p1' }]))
  expect(screen.getAllByRole('link', { name: 'Photo-RingClosure' })).toHaveLength(2)
  expect(screen.getAllByRole('link', { name: 'Photo-RingClosure' })[0]).toHaveAttribute('href', '/eln?view=project&project=p1')

  // Deselect All, then Export and Print / PDF of two of them
  fireEvent.click(screen.getByRole('button', { name: 'Deselect All' }))
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select ABS-003' }))
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select ABS-001' }))
  fireEvent.click(screen.getByRole('button', { name: 'Export' }))
  const exportDialog = screen.getByRole('dialog', { name: 'Export' })
  expect(exportDialog).toHaveTextContent('Selected experiments: 2')
  expect(within(exportDialog).getByRole('link', { name: 'Download' })).toHaveAttribute('href', '/api/experiments/export.xlsx/?ids=1,3')
  // Only the Excel table is made by this server for now: the other formats are greyed
  expect(within(exportDialog).getByRole('checkbox', { name: /PDF of each experiment/ })).toBeDisabled()
  fireEvent.click(within(exportDialog).getByRole('checkbox', { name: /Excel table/ }))
  expect(within(exportDialog).getByRole('button', { name: 'Download' })).toBeDisabled()
  fireEvent.click(within(exportDialog).getByRole('button', { name: 'Cancel' }))
  fireEvent.click(screen.getByRole('button', { name: 'Print / PDF ▾' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Print / PDF' }))
  expect(await screen.findByText('Print page ?ids=1,3')).toBeInTheDocument()
})

test('dashboard: without the right to write there is no Assign, without the export one Export is disabled, no Import', async () => {
  mockFetch(() => json(page([card('1', 'ABS-001')])))
  renderDashboard(fakeUser('technician'))
  expect(await screen.findByRole('button', { name: 'Print / PDF ▾' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Assign ▾' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Delete ▾' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Export' })).toBeDisabled()
  expect(screen.queryByRole('link', { name: 'Import' })).toBeNull()
})

test('dashboard: Import, next to Export, only for the administrator', async () => {
  mockFetch(() => json(page([card('1', 'ABS-001')])))
  renderDashboard(fakeUser('admin'))
  expect(await screen.findByRole('link', { name: 'Import' })).toHaveAttribute('href', '/eln?view=labbooks&import=1')
})

test('a screening card: its badge, the best variant and the variant table to read', async () => {
  mockFetch((url) => {
    if (url === '/api/experiments/4/') {
      return json({ ...card('4', 'ABS-004'), kind: 'screening', screening_columns: ['Solvent'], screening_result_label: '', screening_reagents: [],
        variants: [
          { id: 'v1', letter: 'A', code: 'ABS-004A', parameters: { Solvent: 'THF' }, yield_percent: '40.00', result: null, reagents: {}, is_best: false },
          { id: 'v2', letter: 'B', code: 'ABS-004B', parameters: { Solvent: 'DMF' }, yield_percent: '81.25', result: 'clean', reagents: {}, is_best: true },
        ] })
    }
    return json(page([card('4', 'ABS-004', { kind: 'screening', best_variant: 'ABS-004B', yield_percent: '81.25' })]))
  })
  renderDashboard()
  const article = (await screen.findByRole('link', { name: 'ABS-004' })).closest('article')!
  expect(within(article).getByText('Screening')).toBeInTheDocument()
  expect(article).toHaveTextContent('Best:ABS-004B 81.3 %')
  expect(within(article).queryByRole('button', { name: 'Duplicate ABS-004 as screening' })).toBeNull()
  fireEvent.click(within(article).getByRole('button', { name: 'View variant table of ABS-004' }))
  const table = await screen.findByRole('table', { name: 'Variants of ABS-004' })
  expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Code', 'Solvent', 'Yield (%)', 'Result'])
  expect(within(table).getByText('DMF').closest('tr')).toHaveClass('variant-best')
})

test('Print / PDF: the chosen experiments as records, one per page, then the print dialog once', async () => {
  const print = vi.fn()
  const original = window.print
  window.print = print
  const detail = {
    ...card('1', 'ABS-001'), status: 'completed', project_name: 'Titration', created_by_name: 'Anna Bianchi',
    signed: true, signed_by_name: 'Anna Bianchi', signed_at: '2026-10-20', reaction_smiles: 'CCO>>CC=O',
    procedure: '<p>Add <strong>n-BuLi</strong> at -78 °C</p>', notes: null, reference: null,
    components: [
      { id: 'c1', role: 'reactant', is_limiting: true, step: 1, name: 'Ethanol', mw: 46.07, equivalents: 1, mmol: 2, mass_mg: 92 },
      { id: 'c2', role: 'product', step: 1, name: 'Acetaldehyde', mw: 44.05, mmol: 2, actual_mass_mg: 70, yield_percent: 79.46 },
    ],
    conditions: [{ id: 'k1', step: 1, event: 'addition', temperature: '-78 °C', duration: '1 h' }],
    attachments: [{ id: 'a9', name: 'nmr.pdf' }],
  }
  const ids = ['0b1c2d3e-0000-4000-8000-000000000001', '0b1c2d3e-0000-4000-8000-000000000002', '0b1c2d3e-0000-4000-8000-000000000003']
  try {
    mockFetch((url) => {
      if (url === `/api/experiments/${ids[0]}/`) return json(detail)
      if (url === `/api/experiments/${ids[1]}/`) return json({ detail: 'Experiment not found' }, 404)
      return json({ ...detail, id: ids[2], code: 'ABS-003', procedure: null, components: [], conditions: [], attachments: [] })
    })
    renderRoutes([{ path: '/eln/print', element: <ExperimentsPrint /> }], [`/eln/print?ids=${ids.join(',')},x,${ids[0]}`])

    const first = await screen.findByRole('article', { name: 'ABS-001' })
    expect(screen.getByRole('article', { name: 'ABS-003' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(`Not included: #${ids[1]} (Experiment not found)`)
    expect(within(first).getByText('n-BuLi').tagName).toBe('STRONG')
    expect(within(first).getByText(/Signed by/).textContent).toBe('Signed by Anna Bianchi on 20 Oct 2026')
    expect(within(first).getByRole('cell', { name: 'Ethanol' })).toBeInTheDocument()
    expect(within(first).getByRole('cell', { name: 'reactant (limiting)' })).toBeInTheDocument()
    expect(within(first).getByRole('cell', { name: '79.5 %' })).toBeInTheDocument()
    expect(within(first).getByRole('cell', { name: 'addition' })).toBeInTheDocument()
    expect(within(first).getByText('nmr.pdf')).toBeInTheDocument()
    expect(within(first).getByRole('img', { name: 'Reaction scheme of ABS-001' })).toBeInTheDocument()
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1))
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    expect(print).toHaveBeenCalledTimes(1)
  } finally {
    window.print = original
  }
})

// ---------- drafts deleted for good: tabs and side panel follow ----------

function FakeDetail() {
  const id = useLocation().pathname.split('/').pop()!
  useCurrentExperiment({ id, code: { '11': 'ABS-004', '12': 'ABS-005' }[id] ?? 'X', notebook_code: 'ABS', status: 'draft' })
  return <p>Detail {id}</p>
}

test('several drafts deleted from the dashboard: their tabs close, the later draft takes its new code', async () => {
  localStorage.setItem('eln.openExperiments.u3', JSON.stringify([
    { id: '11', code: 'ABS-004', title: '', usedAt: 1 }, { id: '12', code: 'ABS-005', title: '', usedAt: 2 },
  ]))
  let drafts = [card('10', 'ABS-003', { status: 'draft' }), card('11', 'ABS-004', { status: 'draft' }), card('12', 'ABS-005', { status: 'draft' })]
  const deletes: string[] = []
  const fetch = mockFetch((url, init) => {
    if (init.method === 'DELETE') {
      deletes.push(url)
      const id = url.split('/')[3]
      drafts = drafts.filter((d) => d.id !== id).map((d, i) => ({ ...d, code: `ABS-00${3 + i}` }))
      return new Response(null, { status: 204 })
    }
    if (url.startsWith('/api/notebooks/')) return json(page([{ id: 'n1', code: 'ABS', name: 'ABS', experiment_count: drafts.length, archived: false }]))
    if (/^\/api\/experiments\/\d+\/$/.test(url)) return json({ detail: 'Not found' }, 404)
    return json(page(drafts))
  })
  const { router } = renderRoutes([
    { path: '/eln', element: <ElnLayout />, children: [
      { index: true, element: <ElnPage /> },
      { path: ':id', element: <FakeDetail /> },
    ] },
  ], ['/eln'], fakeUser('researcher'))

  fireEvent.click(await screen.findByRole('checkbox', { name: 'Select ABS-003' }))
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select ABS-004' }))
  fireEvent.click(screen.getByRole('button', { name: 'Delete ▾' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Delete the selected drafts' }))
  const dialog = screen.getByRole('dialog', { name: 'Delete 2 drafts' })
  expect(dialog).toHaveTextContent('These 2 drafts (ABS-003, ABS-004) are deleted for good')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  // the newest first: its code does not move while the older one waits
  expect(deletes).toEqual(['/api/experiments/11/draft/', '/api/experiments/10/draft/'])
  await waitFor(() => expect(JSON.parse(localStorage.getItem('eln.openExperiments.u3')!)).toEqual([
    { id: '12', code: 'ABS-003', title: 'Reaction ABS-005', usedAt: 2 },
  ]))
  expect(calls(fetch)).toContain('/api/experiments/?page=1&page_size=200&notebook=ABS&status=draft')
  await router.navigate('/eln/12')
  expect(await screen.findByText('Detail 12')).toBeInTheDocument()
})

test('Delete all the drafts asks first, then deletes every draft', async () => {
  let drafts = [card('10', 'ABS-003', { status: 'draft' }), card('11', 'ABS-004', { status: 'draft' })]
  const fetch = mockFetch((url, init) => {
    if (init.method === 'DELETE') {
      drafts = drafts.filter((d) => !url.includes(`/${d.id}/`))
      return new Response(null, { status: 204 })
    }
    return json(page([card('1', 'ABS-001', { status: 'completed' }), ...drafts]))
  })
  renderDashboard()
  fireEvent.click(await screen.findByRole('button', { name: 'Delete ▾' }))
  expect(screen.getByRole('menuitem', { name: 'Delete the selected drafts' })).toBeDisabled()
  fireEvent.click(screen.getByRole('menuitem', { name: 'Delete all the drafts' }))
  const dialog = await screen.findByRole('dialog', { name: 'Delete 2 drafts' })
  expect(calls(fetch)).toContain('/api/experiments/?page=1&page_size=200&mine=true&status=draft')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(drafts).toEqual([])
})

test('a selection with other experiments deletes only the drafts, after saying so', async () => {
  mockFetch(() => json(page([card('1', 'ABS-001', { status: 'completed' }), card('2', 'ABS-002', { status: 'draft' })])))
  renderDashboard()
  fireEvent.click(await screen.findByRole('button', { name: 'Select All' }))
  fireEvent.click(screen.getByRole('button', { name: 'Delete ▾' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Delete the selected drafts' }))
  const dialog = screen.getByRole('dialog', { name: 'Only drafts can be deleted' })
  expect(within(dialog).getByRole('alert')).toHaveTextContent('ABS-001 is not a draft and cannot be deleted. Delete only the drafts among those selected?')
  expect(within(dialog).getByRole('button', { name: 'Delete the 1 draft' })).toBeInTheDocument()
})
