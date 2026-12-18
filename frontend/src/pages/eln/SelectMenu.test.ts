import { describe, expect, it } from 'vitest'

import { SELECTIONS, selectionIds } from './SelectMenu'

const row = (id: string, extra: Record<string, unknown> = {}) =>
  ({ id, status: 'draft', outcome: null, signed: false, signed_at: null, is_locked: false, rating: null, ...extra }) as never

const rows = [
  row('a'),
  row('b', { status: 'in_progress', rating: 2 }),
  row('c', { status: 'completed', rating: 5 }),
  row('d', { status: 'completed', signed: true, signed_at: '2026-12-01' }),
  row('e', { status: 'discarded', outcome: 'failed' }),
]
const mine = (e: { id: string }) => e.id === 'a' || e.id === 'c'
const pick = (id: string) => selectionIds(rows, id, mine)

describe('dashboard selections', () => {
  it('ticks by status, signature, rating and author', () => {
    expect(pick('all')).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(pick('draft')).toEqual(['a'])
    expect(pick('in_progress')).toEqual(['b'])
    expect(pick('finished')).toEqual(['c', 'd', 'e'])
    expect(pick('discarded')).toEqual(['e'])
    expect(pick('signed')).toEqual(['d'])
    expect(pick('not-signed')).toEqual(['a', 'b', 'c', 'e'])
    expect(pick('to-sign')).toEqual(['c', 'e'])
    expect(pick('starred')).toEqual(['b', 'c'])
    expect(pick('rated-4')).toEqual(['c'])
    expect(pick('mine')).toEqual(['a', 'c'])
    expect(pick('my-drafts')).toEqual(['a'])
  })
  it('every selection has a distinct id', () => {
    expect(new Set(SELECTIONS.map((s) => s.id)).size).toBe(SELECTIONS.length)
  })
})
