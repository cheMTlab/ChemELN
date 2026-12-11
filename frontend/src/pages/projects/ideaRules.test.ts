import { describe, expect, it } from 'vitest'

import type { Idea } from '../../api/generated'
import { cleanDois, moveNeeds, toColumns } from './ideaRules'

const idea = (id: string, status: string, priority: number | null, created_at: string) =>
  ({ id, status, priority, created_at }) as unknown as Idea

describe('toColumns', () => {
  it('groups by state and sorts by priority, then newest', () => {
    const cols = toColumns([
      idea('a', 'proposed', null, '2026-12-01'),
      idea('b', 'discussing', 1, '2026-11-01'),
      idea('c', 'proposed', null, '2026-12-05'),
      idea('d', 'in_progress', 2, '2026-12-02'),
      idea('e', 'rejected', null, '2026-10-01'),
    ])
    expect(cols.new.map((i) => i.id)).toEqual(['b', 'c', 'a'])
    expect(cols.work.map((i) => i.id)).toEqual(['d'])
    expect(cols.closed.map((i) => i.id)).toEqual(['e'])
  })
})

describe('moveNeeds', () => {
  it('asks for a reason or an outcome', () => {
    expect(moveNeeds('rejected')).toBe('reason')
    expect(moveNeeds('failed')).toBe('outcome')
    expect(moveNeeds('accepted')).toBeNull()
  })
})

describe('cleanDois', () => {
  it('strips links and duplicates', () => {
    expect(cleanDois(['https://doi.org/10.1/x', 'doi: 10.1/x', ' 10.2/y ', ''])).toEqual(['10.1/x', '10.2/y'])
  })
})
