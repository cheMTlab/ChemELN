/** What the search finds among the site's own functions: every page and section (from the one
 * navigation model), plus things inside pages (a tab, a "new" form, a setting), each with the
 * words people might type for it. */
import { sectionHome, type Section } from './nav'

export type FunctionHit = { key: string; label: string; to: string; hint: string; score: number }

/** Extra words for each page, so "budgets", "backup", "TS finder" or "users" find it. */
export const SYNONYMS: Record<string, string> = {
  '/': 'home dashboard start my day overview',
  '/projects/today': 'daily work today to do tasks plan agenda',
  '/projects': 'projects dashboard goals progress organizer deadlines',
  '/projects/ideas': 'ideas suggestions proposals brainstorm',
  '/projects/characterisation': 'characterisation characterization analysis nmr hrms queue samples',
  '/projects/training': 'training safety induction courses certificates',
  '/eln': 'lab book experiments entries reactions eln electronic lab notebook procedures dashboard',
  '/eln?view=labbooks': 'lab books notebooks students journal codes archive',
  '/screening': 'screening campaigns hte high throughput doe optimisation optimization bayesian',
  '/instruments': 'instruments inbox nmr spectra files hplc ms uploads',
  '/studio': 'comp chem computational chemistry studio orca gaussian xtb crest dft ts finder transition state scan irc conformers rotational barrier dihedral atropisomer calculations jobs cluster',
  '/viewer': '3d viewer molecule xyz orbitals visualise',
  '/search': 'structure search substructure similarity smiles draw',
  '/tools': 'lab tools calculators dilution molarity concentration buffer unit converter',
  '/bio': 'biology plasmids enzymes strains registry antibodies cell lines',
  '/plates': 'plates assays wells ic50 96 well',
  '/inventory': 'inventory chemicals stock bottles containers reagents solvents',
  '/orders': 'orders purchase buy reagents suppliers requests approvals',
  '/stocktake': 'scan stock take stocktake barcode scanner audit',
  '/locations': 'locations rooms cabinets shelves fridges storage',
  '/import': 'import upload spreadsheet csv excel migrate',
  '/labs': 'lab maps benches fume hoods floor plan seats',
  '/people': 'people users accounts permissions groups roles members invite',
  '/network': 'partner network federation share borrow other institutions',
  '/safety/cmr': 'cmr carcinogen mutagen reprotoxic exposure safety record coshh',
  '/backups': 'backups backup restore archive copies schedule retention recovery disaster',
  '/instance': 'instance branding logo colours colors name setup administration',
}

/** Functions that live inside a page. */
export const EXTRA_FUNCTIONS: { label: string; to: string; hint: string; words: string; needs?: string }[] = [
  { label: 'Budgets', to: '/orders?tab=budgets', hint: 'Orders → Budgets tab: spending limits per group or grant', words: 'budgets budget money spending grant funds costs' },
  { label: 'New experiment', to: '/eln?new=1', hint: 'Lab books', words: 'new experiment create entry reaction write up' },
  { label: 'Add a bottle', to: '/inventory/new', hint: 'Inventory', words: 'add bottle new container register chemical receive' },
  { label: 'New order', to: '/orders?new=1', hint: 'Orders', words: 'new order request buy purchase' },
  { label: 'Back up now', to: '/backups', hint: 'Lab Management → Backups', words: 'back up now backup restore test', needs: '/backups' },
  { label: 'Messages', to: '/messages', hint: 'Group messages and notifications', words: 'messages chat notifications inbox announcements' },
  { label: 'My settings', to: '/settings', hint: 'Your profile, email notifications, password', words: 'settings profile account password email notifications preferences orcid' },
  { label: 'TS finder', to: '/studio', hint: 'Comp-chem studio: find a transition state from a scan', words: 'ts finder transition state scan irc barrier', needs: '/studio' },
]

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()

/** How well `q` matches a label and its words: 0 means not at all. Every word of the query
 * must start a word of the text ("bud" finds "budgets"); the label counts more than synonyms. */
export function score(q: string, label: string, words = ''): number {
  const terms = norm(q).split(' ').filter(Boolean)
  if (!terms.length) return 0
  const l = norm(label).split(' ')
  const w = norm(`${label} ${words}`).split(' ')
  let s = 0
  for (const t of terms) {
    if (l.some((x) => x === t)) s += 4
    else if (l.some((x) => x.startsWith(t))) s += 3
    else if (w.some((x) => x === t)) s += 2
    else if (t.length >= 2 && w.some((x) => x.startsWith(t))) s += 1
    else return 0
  }
  return s + (norm(label).startsWith(norm(q)) ? 2 : 0)
}

/** The pages and functions this person can open that match `q`, best first. */
export function findFunctions(q: string, sections: Section[], limit = 8): FunctionHit[] {
  const hits: FunctionHit[] = []
  const visible = new Set<string>()
  for (const s of sections) {
    const sw = s.pages.map((p) => p.label).join(' ')
    const ss = score(q, s.label, `${s.hint} ${sw}`)
    if (ss) hits.push({ key: `section:${s.id}`, label: s.label, to: sectionHome(s), hint: 'Section', score: ss - 0.5 })
    for (const p of s.pages) {
      visible.add(p.to)
      const ps = score(q, p.label, `${SYNONYMS[p.to] ?? ''} ${p.hint}`)
      if (ps) hits.push({ key: `page:${p.to}`, label: p.label, to: p.to, hint: `${s.label} · ${p.hint}`, score: ps })
    }
  }
  for (const f of EXTRA_FUNCTIONS) {
    if (f.needs && !visible.has(f.needs)) continue
    const fs = score(q, f.label, f.words)
    if (fs) hits.push({ key: `fn:${f.label}`, label: f.label, to: f.to, hint: f.hint, score: fs })
  }
  const seen = new Set<string>()
  return hits
    .sort((a, b) => b.score - a.score || a.label.localeCompare(b.label))
    .filter((h) => (seen.has(h.key) ? false : (seen.add(h.key), true)))
    .slice(0, limit)
}
