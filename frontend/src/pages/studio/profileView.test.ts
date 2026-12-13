import { describe, expect, it } from 'vitest'

import { type AbsRow, applyView, EMPTY_VIEW } from './profileView'

const KCAL = 627.5094740631
const row = (id: string, eh: number, kind = 'int'): AbsRow => ({ id, label: id.toUpperCase(), kind, ok: true, e: null, g: null, e_eh: eh, g_eh: eh, e_zpe_eh: eh, h_eh: eh, h_rrho_eh: eh, g_rrho_eh: eh })
// reagent A, reagent B, complex, TS, product: A + B = -30.000 Eh
const ROWS = [row('a', -10), row('b', -20), row('rc', -30.01), row('ts', -29.98, 'ts'), row('p', -30.05)]

describe('applyView', () => {
  it('shows every species relative to the first by default', () => {
    const s = applyView(ROWS, EMPTY_VIEW)
    expect(s.map((x) => x.id)).toEqual(['a', 'b', 'rc', 'ts', 'p'])
    expect(s[0].g).toBe(0)
  })

  it('sums reagents into one level, and that level is the new zero', () => {
    const s = applyView(ROWS, { hidden: [], groups: [{ label: 'A + B', members: ['a', 'b'] }] })
    expect(s.map((x) => x.label)).toEqual(['A + B', 'RC', 'TS', 'P'])
    expect(s[0].g).toBe(0)
    expect(s[2].g).toBeCloseTo(0.02 * KCAL, 1) // the TS: 12.6 kcal/mol above the separated reagents
    expect(s[2].kind).toBe('ts')
    expect(s[0].members).toEqual(['a', 'b'])
  })

  it('hides points, and a hidden first point moves the zero', () => {
    const s = applyView(ROWS, { hidden: ['a', 'rc'], groups: [] })
    expect(s.map((x) => x.id)).toEqual(['b', 'ts', 'p'])
    expect(s[0].e).toBe(0)
    expect(s[1].e).toBeCloseTo(-9.98 * KCAL, 0)
  })

  it('leaves a level without energy empty, and skips a group of one', () => {
    const s = applyView([...ROWS.slice(0, 2), { ...row('x', -1), ok: false }], { hidden: [], groups: [{ label: '', members: ['b'] }] })
    expect(s.map((x) => x.id)).toEqual(['a', 'b', 'x'])
    expect(s[2].g).toBeNull()
  })
})
