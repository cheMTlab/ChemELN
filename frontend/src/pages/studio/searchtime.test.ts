import { describe, expect, it } from 'vitest'

import { estimateSeconds, formatDuration } from './searchtime'

describe('search time estimate', () => {
  it('grows with the atoms and the map, shrinks for a quick search', () => {
    const base = estimateSeconds(12, { depth: 'thorough' })
    expect(estimateSeconds(24, { depth: 'thorough' }).typical).toBeGreaterThan(base.typical)
    expect(estimateSeconds(12, { depth: 'thorough', grid: 10 }).typical).toBeGreaterThan(base.typical)
    expect(estimateSeconds(12, { depth: 'quick' }).slow).toBeLessThan(base.slow)
  })
  it('reads like a person would say it', () => {
    expect(formatDuration(4)).toBe('10 s')
    expect(formatDuration(28)).toBe('30 s')
    expect(formatDuration(70)).toBe('about a minute')
    expect(formatDuration(400)).toBe('7 min')
  })
})
