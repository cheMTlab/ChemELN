// Views of the Lab Book page, in the URL (/eln?view=...) (ported from abspace views.js, where the parameter was
// ?vista= with Italian values); the left panel has a button for each.
export const VIEW_PARAM = 'view'
export const TRASH_VIEW = 'trash'
export const LIST_VIEW = 'list'
export const NOTEBOOKS_VIEW = 'labbooks'
// One lab book's experiments as cards (/eln?view=labbook&notebook=ABS); abspace defined it in ElnPage
export const NOTEBOOK_VIEW = 'labbook'
export type LabBookView = typeof TRASH_VIEW | typeof LIST_VIEW | typeof NOTEBOOKS_VIEW | typeof NOTEBOOK_VIEW

/** The address of a lab book's cards */
export const notebookViewUrl = (code: string) => `/eln?${VIEW_PARAM}=${NOTEBOOK_VIEW}&notebook=${encodeURIComponent(code)}`

// Experiment ids in /eln/:id: ChemELN's UUIDs (digits too, as abspace's, for old links and tests); /eln/print and the
// other pages under /eln are not experiments
const EXPERIMENT_ID = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
export const isExperimentId = (id: string | null | undefined): id is string => !!id && EXPERIMENT_ID.test(id)

/** The experiment open at this address (/eln/<id>), or null */
export function experimentIdOf(pathname: string): string | null {
  const m = pathname.replace(/\/$/, '').match(/^\/eln\/([^/]+)$/)
  return m && isExperimentId(m[1]) ? m[1] : null
}
