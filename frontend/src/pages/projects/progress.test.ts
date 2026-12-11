import { describe, expect, it } from 'vitest'

import type { OrganizerProject } from '../../api/generated'
import { daysLeft, sortProjects } from './progress'

const p = (name: string, status: string, level: string) =>
  ({ name, status, progress: { health: { level } } }) as unknown as OrganizerProject

describe('sortProjects', () => {
  it('puts active projects in trouble first and completed ones last', () => {
    const out = sortProjects([
      p('Done', 'archived', 'muted'),
      p('Fine', 'active', 'ok'),
      p('Paused', 'on_hold', 'muted'),
      p('Late', 'active', 'bad'),
      p('Slow', 'active', 'warn'),
    ]).map((x) => x.name)
    expect(out).toEqual(['Late', 'Slow', 'Fine', 'Paused', 'Done'])
  })
})

describe('daysLeft', () => {
  const today = new Date(2026, 11, 10)
  it('counts whole days', () => {
    expect(daysLeft('2026-12-15', today)).toBe(5)
    expect(daysLeft('2026-12-10', today)).toBe(0)
    expect(daysLeft('2026-12-01', today)).toBe(-9)
    expect(daysLeft(null, today)).toBeNull()
  })
})
