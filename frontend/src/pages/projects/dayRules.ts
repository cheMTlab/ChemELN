import type { DayPlan, PlanBlock, PlanItem } from '../../api/generated'

/** 545 → "09:05" (minutes from midnight; past midnight wraps to the next day). */
export function clock(minutes: number): string {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

/** "1 h 30" / "45 min" / "16 h". */
export function span(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = Math.round(minutes % 60)
  if (!h) return `${m} min`
  return m ? `${h} h ${String(m).padStart(2, '0')}` : `${h} h`
}

export type Row = { kind: 'task'; start: number; item: PlanItem } | { kind: 'block'; start: number; block: PlanBlock }

/** Tasks and fixed blocks of the day in time order (a block before a task at the same time). */
export function timeline(plan: Pick<DayPlan, 'items' | 'blocks'>): Row[] {
  const rows: Row[] = [
    ...plan.items.map((item) => ({ kind: 'task' as const, start: item.start, item })),
    ...plan.blocks.map((block) => ({ kind: 'block' as const, start: block.start, block })),
  ]
  return rows.sort((a, b) => a.start - b.start || (a.kind === 'block' ? -1 : 1))
}

/** Reactions and calculations running at `now` (their hands-on part done, the run not). */
export function running(items: PlanItem[], now: number): PlanItem[] {
  return items.filter((i) => i.run_end > i.end && now >= i.end && now < i.run_end)
}

/** What to do now or next: the first task not done that has not ended yet. */
export function nextUp(items: PlanItem[], now: number, n = 3): PlanItem[] {
  return items.filter((i) => !i.done && i.end > now).slice(0, n)
}

export function progressOfDay(items: PlanItem[]): { done: number; total: number } {
  return { done: items.filter((i) => i.done).length, total: items.length }
}

export const minutesNow = (d = new Date()) => d.getHours() * 60 + d.getMinutes()

export function shiftDate(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d + days))
  return t.toISOString().slice(0, 10)
}

export function todayIso(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
