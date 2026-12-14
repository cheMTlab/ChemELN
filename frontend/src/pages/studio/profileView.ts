/** What an energy profile shows: some points hidden, some species summed into one level (two
 * reagents as "A + B", two products as "P + Q"). Energies are summed from the absolute values
 * (Eh) and every level is then given relative to the first one shown. */
import type { EnergyRow } from './energy'

export type ProfileView = { hidden: string[]; groups: { label: string; members: string[] }[] }
export const EMPTY_VIEW: ProfileView = { hidden: [], groups: [] }

export type AbsRow = {
  id: string; label: string; kind: string; ok?: boolean; codes?: string[]
  e_eh?: number | null; e_zpe_eh?: number | null; h_eh?: number | null; h_rrho_eh?: number | null; g_eh?: number | null; g_rrho_eh?: number | null
} & EnergyRow

export type ShownRow = { id: string; label: string; kind: string; members: string[]; codes?: string[] } & EnergyRow

const KCAL = 627.5094740631
const KEYS: [keyof EnergyRow, keyof AbsRow][] = [
  ['e', 'e_eh'], ['e_zpe', 'e_zpe_eh'], ['h', 'h_eh'], ['h_rrho', 'h_rrho_eh'], ['g', 'g_eh'], ['g_rrho', 'g_rrho_eh'],
]

export const isDefault = (v: ProfileView) => !v.hidden.length && !v.groups.length

/** The levels to draw, in reaction order: a group sits where its first member was. */
export function applyView(rows: AbsRow[], view: ProfileView): ShownRow[] {
  const byId = new Map(rows.map((r) => [r.id, r]))
  const groupOf = new Map<string, number>()
  view.groups.forEach((g, k) => {
    const free = g.members.filter((m) => byId.has(m) && !groupOf.has(m))
    if (free.length >= 2) free.forEach((m) => groupOf.set(m, k)) // a group of one is no group
  })
  const levels: { id: string; label: string; kind: string; members: AbsRow[] }[] = []
  const placed = new Set<number>()
  for (const r of rows) {
    const k = groupOf.get(r.id)
    if (k === undefined) {
      if (!view.hidden.includes(r.id)) levels.push({ id: r.id, label: r.label, kind: r.kind, members: [r] })
      continue
    }
    if (placed.has(k)) continue
    placed.add(k)
    const members = rows.filter((m) => groupOf.get(m.id) === k)
    levels.push({ id: `group:${k}`, label: view.groups[k].label || members.map((m) => m.label).join(' + '), kind: 'int', members })
  }
  const abs = (lv: (typeof levels)[number], key: keyof AbsRow): number | null => {
    let s = 0
    for (const m of lv.members) {
      const v = m[key]
      if (m.ok === false || typeof v !== 'number') return null
      s += v
    }
    return s
  }
  const ref = levels.find((lv) => abs(lv, 'e_eh') != null)
  return levels.map((lv) => {
    const out: ShownRow = { id: lv.id, label: lv.label, kind: lv.kind, members: lv.members.map((m) => m.id), codes: lv.members.flatMap((m) => m.codes ?? []), e: null, g: null }
    for (const [rel, key] of KEYS) {
      const a = abs(lv, key)
      const r0 = ref ? abs(ref, key) : null
      out[rel] = a != null && r0 != null ? Math.round((a - r0) * KCAL * 100) / 100 : null
    }
    return out
  })
}
