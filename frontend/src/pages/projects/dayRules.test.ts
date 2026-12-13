import { describe, expect, it } from 'vitest'

import type { PlanBlock, PlanItem } from '../../api/generated'
import { clock, nextUp, running, shiftDate, span, timeline } from './dayRules'

const item = (id: string, start: number, end: number, run_end = end, done = false) =>
  ({ task: { id }, start, end, run_end, done, pinned: false, overnight: false }) as unknown as PlanItem
const block = (title: string, start: number, end: number) => ({ title, kind: 'meeting', start, end }) as PlanBlock

describe('clock and span', () => {
  it('formats minutes', () => {
    expect(clock(545)).toBe('09:05')
    expect(clock(1500)).toBe('01:00') // after midnight
    expect(span(90)).toBe('1 h 30')
    expect(span(45)).toBe('45 min')
    expect(span(960)).toBe('16 h')
  })
})

describe('timeline', () => {
  it('merges tasks and blocks in time order', () => {
    const rows = timeline({ items: [item('b', 720, 780), item('a', 540, 600)], blocks: [block('Meeting', 660, 720)] })
    expect(rows.map((r) => (r.kind === 'task' ? r.item.task.id : r.block.title))).toEqual(['a', 'Meeting', 'b'])
  })
})

describe('running and nextUp', () => {
  const items = [item('rxn', 540, 600, 780), item('nmr', 600, 690, 690, true), item('col', 690, 810)]
  it('knows what is running', () => {
    expect(running(items, 700).map((i) => i.task.id)).toEqual(['rxn'])
    expect(running(items, 800)).toEqual([])
  })
  it('skips what is done or over', () => {
    expect(nextUp(items, 620).map((i) => i.task.id)).toEqual(['col'])
  })
})

describe('shiftDate', () => {
  it('moves across months', () => {
    expect(shiftDate('2026-12-31', 1)).toBe('2027-01-01')
    expect(shiftDate('2026-03-01', -1)).toBe('2026-02-28')
  })
})
