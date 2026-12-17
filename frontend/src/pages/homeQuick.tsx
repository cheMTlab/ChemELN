/** Home's quick functions: what can be put there, the defaults, and the saved choice. */
import { IconBarcode, IconChartDots3, IconFlask, IconGridDots, IconNotebook, IconShoppingCart } from '@tabler/icons-react'

import type { InstanceConfig, Me } from '../api/client'
import { canContribute } from '../components/context'
import { visibleSections, type NavIcon } from '../components/nav'
import { sectionColors } from '../components/sectionColors'

export const MAX_QUICK = 12

export type QuickFn = { id: string; label: string; to: string; icon: NavIcon; color: string; group: string }

const ic = (C: typeof IconFlask): NavIcon => {
  const Icon = ({ size = 22, stroke = 1.6 }: { size?: number; stroke?: number }) => <C size={size} stroke={stroke} />
  return Icon
}

/** Things to start, on top of every page the person can open. `needs`: the page that must be
 * open to them (or, for a new experiment, the Notebooks section) and whether they must be able
 * to create research records. */
const ACTIONS: (QuickFn & { needs: string; contribute?: boolean })[] = [
  { id: 'new-experiment', label: 'New experiment', to: '/eln?new=1', icon: ic(IconNotebook), color: 'apple', group: 'Start something', needs: 'notebooks', contribute: true },
  { id: 'scan', label: 'Scan a label', to: '/stocktake', icon: ic(IconBarcode), color: 'dark', group: 'Start something', needs: '/stocktake' },
  { id: 'add-bottle', label: 'Add a bottle', to: '/inventory/new', icon: ic(IconFlask), color: 'teal', group: 'Start something', needs: '/inventory' },
  { id: 'order', label: 'Order reagents', to: '/orders?new=1', icon: ic(IconShoppingCart), color: 'orange', group: 'Start something', needs: '/orders' },
  { id: 'new-campaign', label: 'Screening campaign', to: '/screening?new=1', icon: ic(IconChartDots3), color: 'grape', group: 'Start something', needs: '/screening', contribute: true },
  { id: 'new-plate', label: 'New plate', to: '/plates?new=1', icon: ic(IconGridDots), color: 'green', group: 'Start something', needs: '/plates' },
]

/** Shorter names on Home for a few pages */
const QUICK_LABEL: Record<string, string> = { '/inventory': 'Inventory' }

/** Everything this person can put on Home, in menu order. Page ids are their paths. */
export function quickCatalogue(config: InstanceConfig, me: Me | undefined): QuickFn[] {
  const sections = visibleSections(config, me)
  const open = new Set([...sections.map((s) => s.id), ...sections.flatMap((s) => s.pages.map((p) => p.to))])
  const contributes = !!me && (me.is_staff || me.memberships.some((m) => canContribute(me, m.group_id)))
  const actions: QuickFn[] = ACTIONS.filter((a) => open.has(a.needs) && (!a.contribute || contributes)).map((a) => ({
    id: a.id, label: a.label, to: a.to, icon: a.icon, color: a.color, group: a.group,
  }))
  const colors = sectionColors(me)
  const pages = sections.flatMap((s) =>
    s.pages
      .filter((p) => p.to !== '/stocktake') // "Scan a label" above
      .map((p) => ({ id: p.to, label: QUICK_LABEL[p.to] ?? p.label, to: p.to, icon: p.icon, color: colors[s.id] ?? 'gray', group: s.label })),
  )
  return [...actions, ...pages]
}

/** Before anyone edits Home: the functions Home always had (PIs and students had fewer), plus
 * Daily work, Inventory and Projects. */
export function defaultQuick(kind: 'pi' | 'student' | 'researcher' | null): string[] {
  return [
    ...(kind !== 'pi' ? ['new-experiment'] : []),
    'scan',
    'add-bottle',
    'order',
    ...(kind !== 'pi' && kind !== 'student' ? ['/studio'] : []),
    '/projects/today',
    '/inventory',
    '/projects',
  ]
}

export type Slots = (string | null)[]

/** The saved slots (or the defaults), with things this person cannot use dropped. */
export function quickSlots(saved: unknown, available: QuickFn[], defaults: string[]): Slots {
  const ids = new Set(available.map((f) => f.id))
  if (Array.isArray(saved)) {
    return trim(saved.slice(0, MAX_QUICK).map((x) => (typeof x === 'string' && ids.has(x) ? x : null)))
  }
  return defaults.filter((x) => ids.has(x))
}

/** No empty slots at the end (an empty slot in the middle keeps its place). */
export function trim(slots: Slots): Slots {
  const out = [...slots]
  while (out.length && out[out.length - 1] == null) out.pop()
  return out
}

/** Put a function in slot `i` (later slots are filled with empty ones first). */
export function place(slots: Slots, i: number, id: string): Slots {
  const out: Slots = [...slots]
  while (out.length <= i) out.push(null)
  out[i] = id
  return trim(out.slice(0, MAX_QUICK))
}

export function remove(slots: Slots, i: number): Slots {
  const out = [...slots]
  out[i] = null
  return trim(out)
}
