import type { OrganizerProject, ProjectHealth } from '../../api/generated'

export const HEALTH_COLOR: Record<ProjectHealth['level'], string> = {
  ok: 'teal',
  warn: 'yellow',
  bad: 'red',
  muted: 'gray',
}

export const STATUS_LABEL: Record<string, string> = {
  active: 'Active',
  on_hold: 'On hold',
  completed: 'Closed',
  archived: 'Signed & archived',
}

/** Order of the project list: active first, then on hold, then completed; inside a status,
 * projects in trouble first (bad, warn, ok), then by name. */
export function sortProjects(list: OrganizerProject[]): OrganizerProject[] {
  const status = ['active', 'on_hold', 'completed', 'archived']
  const level = ['bad', 'warn', 'ok', 'muted']
  const rank = (p: OrganizerProject) => [
    status.indexOf(p.status ?? 'active'),
    level.indexOf(p.progress.health.level),
  ]
  return [...list].sort((a, b) => {
    const [sa, la] = rank(a)
    const [sb, lb] = rank(b)
    return sa - sb || la - lb || a.name.localeCompare(b.name)
  })
}

/** Days until a deadline (negative: past), or null. */
export function daysLeft(deadline: string | null | undefined, today = new Date()): number | null {
  if (!deadline) return null
  const [y, m, d] = deadline.split('-').map(Number)
  const end = Date.UTC(y, m - 1, d)
  const now = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())
  return Math.round((end - now) / 86_400_000)
}
