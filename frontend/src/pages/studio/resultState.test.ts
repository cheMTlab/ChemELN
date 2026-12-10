import type { Query } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'

import { untilComplete } from './resultState'

type D = { complete?: boolean }
const q = (data?: D, error: Error | null = null) => ({ state: { data, error } }) as unknown as Query<D, Error, D, readonly unknown[]>

describe('untilComplete', () => {
  const poll = untilComplete(5000)
  it('polls while running and stops when complete', () => {
    expect(poll(q(undefined))).toBe(5000)
    expect(poll(q({ complete: false }))).toBe(5000)
    expect(poll(q({ complete: true }))).toBe(false)
  })
  it('stops when the calculation never loaded, keeps going on a failed refresh', () => {
    expect(poll(q(undefined, new Error('No such study.')))).toBe(false)
    expect(poll(q({ complete: false }, new Error('502')))).toBe(5000)
  })
})
