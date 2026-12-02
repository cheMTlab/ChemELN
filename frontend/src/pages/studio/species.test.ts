import { describe, expect, it } from 'vitest'

import type { ComputeJob } from '../../api/modules'
import { byProfile, reactionColor, reactionOf, speciesLabel, speciesOf } from './species'

const job = (options: Record<string, unknown>, kind = 'xtb_hess', title = 'SN2: reactant A', created_at = '2026-12-01T10:00:00Z') =>
  ({ id: Math.random().toString(), kind, title, options, created_at } as unknown as ComputeJob)

describe('reaction species', () => {
  it('names each calculation by what it is in the reaction', () => {
    expect(speciesLabel(job({ role: 'reactant', reaction: 'r1' }))).toBe('Reactant A')
    expect(speciesLabel(job({ role: 'reactant' }, 'xtb_hess', 'Rxn: diene'))).toBe('Reactant · diene')
    expect(speciesOf(job({ role: 'irc_plus' }))).toBe('irc')
    expect(speciesOf(job({ role: 'irc_plus', species: 'pc' }))).toBe('pc')
    expect(speciesOf(job({ role: 'gs', species: 'rc' }))).toBe('rc')
    expect(speciesOf(job({ reaction: 'r1' }, 'xtb_scan'))).toBe('scan')
    expect(speciesLabel(job({ role: 'ts', frame: 4 }))).toBe('TS (point 5)')
    expect(speciesOf(job({}))).toBeNull()
  })

  it('orders a reaction along its profile and keeps one colour per reaction', () => {
    const list = [job({ species: 'pc' }), job({ role: 'ts' }), job({ role: 'reactant' }), job({ species: 'rc' }), job({ role: 'scan' })]
    expect(list.sort(byProfile).map((j) => speciesOf(j))).toEqual(['reactant', 'scan', 'rc', 'ts', 'pc'])
    expect(reactionColor('abc')).toBe(reactionColor('abc'))
    expect(reactionOf(job({ finder: 'f1' }))).toBe('f1')
    expect(reactionOf(job({ reaction: 'r1', finder: 'f1' }))).toBe('r1')
  })
})
