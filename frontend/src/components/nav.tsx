/** The site's sections and their pages: one list for the top bar, the second row, the menu
 * drawer, the section landing pages and Home's quick functions. */
import { Box } from '@mantine/core'
import {
  IconArchive,
  IconAtom2,
  IconBarcode,
  IconBook2,
  IconBrush,
  IconBuildingWarehouse,
  IconBulb,
  IconCalendarTime,
  IconChartDots3,
  IconCube,
  IconDna,
  IconDna2,
  IconFileImport,
  IconFlask,
  IconFolder,
  IconFolders,
  IconGridDots,
  IconHexagons,
  IconInbox,
  IconMap2,
  IconMicroscope,
  IconNotebook,
  IconPackages,
  IconSettings,
  IconShieldCheck,
  IconShieldHalfFilled,
  IconShoppingCart,
  IconTool,
  IconUsers,
  IconWorld,
} from '@tabler/icons-react'
import type { ReactNode } from 'react'

import type { InstanceConfig, Me } from '../api/client'
import { hasResearchAccess, isStudentOnly } from './context'

type Feature = keyof NonNullable<InstanceConfig['features']>
export type NavIcon = (p: { size?: number; stroke?: number }) => ReactNode

export type Page = {
  to: string
  label: string
  icon: NavIcon
  /** one line for the section's landing page */
  hint: string
  /** other paths that belong to this page (e.g. a container's detail page) */
  match?: string[]
  /** paths under `to` that belong to another page */
  not?: string[]
  feature?: Feature
  show?: 'root' | 'research' | 'backups'
}

export type Section = {
  id: string
  label: string
  icon: NavIcon
  hint: string
  /** research sections are hidden from technicians, who have no research role */
  research?: boolean
  /** the page the section opens on (its own button, the drawer title); the first visible page if hidden */
  home: string
  pages: Page[]
}

const ic = (C: typeof IconFolder): NavIcon => {
  const Icon = ({ size = 18, stroke = 1.6 }: { size?: number; stroke?: number }) => <C size={size} stroke={stroke} />
  return Icon
}

/** Lab Management: a flask with a small settings gear (Tabler has no single icon for it). */
function FlaskGear({ size = 18, stroke = 1.6 }: { size?: number; stroke?: number }) {
  const g = Math.round(size * 0.55)
  return (
    <Box component="span" pos="relative" display="inline-flex" w={size} h={size} style={{ flexShrink: 0 }}>
      <IconFlask size={size} stroke={stroke} />
      <Box
        component="span"
        pos="absolute"
        right={-Math.round(size * 0.18)}
        bottom={-Math.round(size * 0.12)}
        display="inline-flex"
        style={{ background: 'var(--ct-gear-bg, #fff)', borderRadius: '50%' }}
      >
        <IconSettings size={g} stroke={Math.max(stroke, 1.8)} />
      </Box>
    </Box>
  )
}

export const SECTIONS: Section[] = [
  {
    id: 'projects',
    label: 'Projects',
    icon: ic(IconFolder),
    hint: 'Your day, your projects and ideas, what needs characterising, training.',
    research: true,
    home: '/projects',
    pages: [
      { to: '/projects', label: 'Dashboard project', icon: ic(IconFolders), hint: 'Projects and the experiments that belong to them.', not: ['/projects/ideas', '/projects/today', '/projects/characterisation', '/projects/training'] },
      { to: '/projects/today', label: 'Daily work', icon: ic(IconCalendarTime), hint: 'What is on today: reactions running, tasks, bookings.' },
      { to: '/projects/ideas', label: 'Ideas', icon: ic(IconBulb), hint: 'Ideas to try, and who picked them up.' },
      { to: '/projects/characterisation', label: 'Characterisation', icon: ic(IconMicroscope), hint: 'Compounds still waiting for NMR, MS and the rest.' },
      { to: '/projects/training', label: 'Training & safety', icon: ic(IconShieldCheck), hint: 'Inductions, training records and safety sign-offs.' },
    ],
  },
  {
    id: 'notebooks',
    label: 'Lab book',
    icon: ic(IconNotebook),
    hint: 'Lab books, experiments, reaction screening and instrument files.',
    research: true,
    home: '/eln',
    pages: [
      { to: '/eln', label: 'Experiment', icon: ic(IconNotebook), hint: 'Your lab book first: the experiments of any lab book or project, quick filters by role.', match: ['/labbooks'] },
      { to: '/eln?view=labbooks', label: 'Lab books', icon: ic(IconBook2), hint: 'Your lab book and the ones of your group.' },
      { to: '/screening', label: 'Reaction screening', icon: ic(IconChartDots3), hint: 'Screening campaigns and their plates of runs.' },
      { to: '/instruments', label: 'Instrument inbox', icon: ic(IconInbox), hint: 'Files from the instruments, waiting to be attached.' },
    ],
  },
  {
    id: 'chemistry',
    label: 'Chemistry',
    icon: ic(IconHexagons),
    hint: 'Calculations, 3D structures, structure search and lab calculators.',
    home: '/studio',
    pages: [
      { to: '/studio', label: 'Comp-chem studio', icon: ic(IconAtom2), hint: 'xtb, CREST and ORCA calculations, spectra and transition states.', show: 'research' },
      { to: '/search', label: 'Structure search', icon: ic(IconHexagons), hint: 'Draw a structure and find it in the stock and the lab books.' },
      { to: '/viewer', label: '3D viewer', icon: ic(IconCube), hint: 'Look at a structure in 3D.' },
      { to: '/tools', label: 'Lab tools', icon: ic(IconTool), hint: 'Molar amounts, dilutions, unit conversions and more.' },
    ],
  },
  {
    id: 'biology',
    label: 'Biology',
    icon: ic(IconDna2),
    hint: 'Plasmids, enzymes and strains; plates, assays and sequences.',
    research: true,
    home: '/bio',
    pages: [
      { to: '/bio', label: 'Plasmids, enzymes, strains', icon: ic(IconDna2), hint: 'The registry of biological materials.' },
      { to: '/plates', label: 'Plates & assays', icon: ic(IconGridDots), hint: 'Well plates and the assays run on them.' },
      { to: '/bio/sequence', label: 'Sequence bench', icon: ic(IconDna), hint: 'Read a DNA or protein sequence: GC, Tm, reading frames, restriction sites, primers.' },
    ],
  },
  {
    id: 'inventory',
    label: 'Inventory',
    icon: ic(IconPackages),
    hint: 'Chemical stock, orders, stock-takes, storage places and imports.',
    home: '/inventory',
    pages: [
      { to: '/inventory', label: 'Chemical stock', icon: ic(IconFlask), hint: 'Every bottle: where it is, how much is left, its hazards.', match: ['/containers'] },
      { to: '/orders', label: 'Orders', icon: ic(IconShoppingCart), hint: 'Order reagents, approve and receive orders.' },
      { to: '/stocktake', label: 'Scan & stock-take', icon: ic(IconBarcode), hint: 'Scan labels to find, move or check bottles.' },
      { to: '/locations', label: 'Locations', icon: ic(IconBuildingWarehouse), hint: 'Buildings, rooms, cabinets and shelves.' },
      { to: '/import', label: 'Import', icon: ic(IconFileImport), hint: 'Bring in stock lists from spreadsheets.' },
    ],
  },
  {
    id: 'lab',
    label: 'Lab Management',
    icon: FlaskGear,
    hint: 'Lab maps, people and permissions, partners, safety records, backups, branding.',
    home: '/people',
    pages: [
      { to: '/people', label: 'People & permissions', icon: ic(IconUsers), hint: 'Accounts, groups and what each person may do.' },
      { to: '/labs', label: 'Lab maps', icon: ic(IconMap2), hint: 'Benches, fume hoods and who works where.', feature: 'lab_maps' },
      { to: '/safety/cmr', label: 'CMR exposure record', icon: ic(IconShieldHalfFilled), hint: 'Who worked with carcinogens, mutagens and reprotoxins.' },
      { to: '/network', label: 'Partner network', icon: ic(IconWorld), hint: 'Find chemicals at partner institutions.', feature: 'partner_network' },
      { to: '/backups', label: 'Backups', icon: ic(IconArchive), hint: 'Scheduled copies of the lab books and inventory; test and restore.', show: 'backups' },
      { to: '/instance', label: 'Instance & branding', icon: ic(IconBrush), hint: 'Name, logo, colours and set-up profile.', show: 'root' },
    ],
  },
]

/** Students get a simpler set of pages: their day, projects, lab book, chemicals. */
const NOT_FOR_STUDENTS = new Set(['/screening', '/instruments', '/studio', '/viewer', '/bio', '/plates', '/locations', '/import', '/people', '/network', '/safety/cmr', '/instance'])

/** Group backups are for PIs, IT technicians, lab managers and administrators. */
export function canSeeBackups(me: Me | undefined): boolean {
  return !!me && (me.is_staff || me.capabilities?.includes('lab_manager') || me.memberships.some((m) => m.role === 'pi' || m.role === 'it'))
}

export function showPage(p: Page, s: Section, config: InstanceConfig, me: Me | undefined): boolean {
  if (p.feature && config.features?.[p.feature] === false) return false
  if (p.show === 'root' && !(me?.is_staff || me?.capabilities?.includes('root'))) return false
  if (p.show === 'backups' && !canSeeBackups(me)) return false
  if ((s.research || p.show === 'research') && !hasResearchAccess(me)) return false
  return !(isStudentOnly(me) && NOT_FOR_STUDENTS.has(p.to))
}

/** The sections this person can use, each with only the pages they can open. */
export function visibleSections(config: InstanceConfig, me: Me | undefined): Section[] {
  return SECTIONS.map((s) => ({ ...s, pages: s.pages.filter((p) => showPage(p, s, config, me)) })).filter((s) => s.pages.length > 0)
}

/** Pages with a query (Lab books: /eln?view=labbooks) */
const QUERY_PAGES = SECTIONS.flatMap((s) => s.pages.map((p) => p.to)).filter((to) => to.includes('?'))

/** Whether the address (a path, with or without its query) belongs to the page. A page with a query is active
 * on that address only, and the plain page of the same path (/eln) is not active there. */
export function pageMatches(p: Page, here: string): boolean {
  if (p.to.includes('?')) return here.startsWith(p.to)
  if (QUERY_PAGES.some((q) => q.startsWith(`${p.to}?`) && here.startsWith(q))) return false
  const pathname = here.split('?')[0]
  if ((p.not ?? []).some((m) => pathname === m || pathname.startsWith(m + '/'))) return false
  return pathname === p.to || pathname.startsWith(p.to + '/') || (p.match ?? []).some((m) => pathname === m || pathname.startsWith(m + '/'))
}

export const sectionPath = (id: string) => `/section/${id}`

/** Where a section's button leads: its home page, or the first page this person can open. */
export function sectionHome(s: Section): string {
  return (s.pages.find((p) => p.to === s.home) ?? s.pages[0])?.to ?? '/'
}

/** Which section (and page) a path belongs to; the section landing pages count too. */
export function locate(here: string, sections: Section[] = SECTIONS): { section: Section; page?: Page } | null {
  const pathname = here.split('?')[0]
  const landing = pathname.match(/^\/section\/([\w-]+)\/?$/)
  if (landing) {
    const section = sections.find((s) => s.id === landing[1])
    return section ? { section } : null
  }
  for (const section of sections) {
    const page = section.pages.find((p) => pageMatches(p, here))
    if (page) return { section, page }
  }
  return null
}
