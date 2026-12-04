import { describe, expect, it } from 'vitest'

import { mentionAt, mentionedIn } from './Messages'

describe('@mentions', () => {
  it('finds the @word being typed', () => {
    expect(mentionAt('hello @Bo', 9)).toEqual({ start: 6, query: 'Bo' })
    expect(mentionAt('@', 1)).toEqual({ start: 0, query: '' })
    expect(mentionAt('mail me at a@b.org', 18)).toBeNull()
    expect(mentionAt('@Bob Ray done', 13)).toBeNull()
  })
  it('keeps only the people still named in the text', () => {
    const people = [{ id: '1', name: 'Bob Ray' }, { id: '2', name: 'Ann Lee' }]
    expect(mentionedIn('@Bob Ray please', people).map((p) => p.id)).toEqual(['1'])
  })
})
