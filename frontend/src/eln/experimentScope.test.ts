import { expect, test } from 'vitest'

import {
  NO_PROJECT, ownNotebookCode, projectViewUrl, quickFilters, scopeFromParams, scopeSearch, scopeTitle, scopeUrl,
} from './experimentScope'

const params = (query: string) => new URLSearchParams(query)

test('the quick filters follow the role', () => {
  expect(quickFilters('manager').map((f) => f.label)).toEqual(['Mine', 'My PhDs', 'My PostDocs', 'My students', 'My group'])
  expect(quickFilters('researcher').map((f) => f.label)).toEqual(['Mine', 'My students', 'My group'])
  expect(quickFilters('student').map((f) => f.label)).toEqual(['Mine', 'My group'])
  expect(quickFilters('admin').map((f) => f.id)).toEqual(['mine'])
  expect(quickFilters(null)).toEqual([])
})

test('/eln opens the own lab book; without one, my experiments wherever they are', () => {
  expect(scopeFromParams(params(''), 'researcher', 'ABS')).toMatchObject({ kind: 'labbook', notebook: 'ABS', own: true, who: null })
  expect(scopeFromParams(params(''), 'researcher', null)).toMatchObject({ kind: 'labbook', notebook: null, who: 'mine' })
  // not known yet: nothing narrowed (the page waits)
  expect(scopeFromParams(params(''), 'researcher', undefined)).toMatchObject({ notebook: null, who: null, own: true })
})

test('a lab book, every lab book, a project; the quick filters on top, only those of the role', () => {
  expect(scopeFromParams(params('view=labbook&notebook=NM&who=group'), 'student', 'ABS'))
    .toMatchObject({ kind: 'labbook', notebook: 'NM', who: 'group', own: false })
  expect(scopeFromParams(params('view=labbook'), 'student', 'ABS')).toMatchObject({ notebook: null, who: null })
  // a student has no "My PhDs": ignored
  expect(scopeFromParams(params('view=labbook&who=phds'), 'student', 'ABS').who).toBeNull()
  expect(scopeFromParams(params('view=project&project=p1&exploratory=1'), 'manager', 'ABS'))
    .toMatchObject({ kind: 'project', project: 'p1', exploratory: true })
  // a quick filter alone (an old bookmark): every lab book
  expect(scopeFromParams(params('who=mine'), 'manager', 'ABS')).toMatchObject({ kind: 'labbook', notebook: null, who: 'mine' })
})

test('scopes go to the address and back', () => {
  for (const url of ['/eln?view=labbook&notebook=NM', '/eln?view=labbook&who=phds', '/eln?view=project&project=p1&who=students&exploratory=1',
    `/eln?view=project&project=${NO_PROJECT}`]) {
    const scope = scopeFromParams(params(url.split('?')[1]), 'manager', 'ABS')
    expect(scopeUrl(scope)).toBe(url)
  }
  expect(scopeUrl({ kind: 'labbook', notebook: 'ABS', own: true })).toBe('/eln')
  expect(projectViewUrl('p 1')).toBe('/eln?view=project&project=p+1')
})

test('the API filters and the heading of a scope', () => {
  const book = scopeFromParams(params('view=labbook&notebook=NM&who=phds'), 'manager', 'ABS')
  expect(scopeSearch(book)).toEqual({ notebook: 'NM', mine: false, people: 'phds', exploratory: null })
  const project = scopeFromParams(params('view=project&project=p1&who=mine&exploratory=1'), 'manager', 'ABS')
  expect(scopeSearch(project)).toEqual({ project: 'p1', mine: true, people: null, exploratory: true })
  expect(scopeTitle(project, 'Ligands')).toBe('Ligands · Mine · Exploratory')
  expect(scopeTitle(scopeFromParams(params(''), 'manager', null))).toBe('My experiments')
  expect(scopeTitle(scopeFromParams(params('view=project&project=none'), 'manager', 'ABS'))).toBe('Not assigned to a project')
})

test('the own lab book: the one owned and not archived first', () => {
  const books = [
    { code: 'OLD', owner_user_id: 'u3', archived: true },
    { code: 'NM', owner_user_id: 'u9', archived: false },
    { code: 'ABS', owner_user_id: 'u3', archived: false },
  ]
  expect(ownNotebookCode(books, 'u3')).toBe('ABS')
  expect(ownNotebookCode(books.slice(0, 2), 'u3')).toBe('OLD')
  expect(ownNotebookCode(books, 'u1')).toBeNull()
  expect(ownNotebookCode(books, null)).toBeNull()
})
