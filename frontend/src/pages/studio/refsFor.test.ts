import { describe, expect, it } from 'vitest'
import { BASES, type DftOptions, METHODS } from './dft'
import { REFS } from './references'
import { basisRefs, dftRefs, functionalRefs, STEP_REFS, xtbRefs } from './refsFor'

const base: DftOptions = { program: 'orca', method: 'B3LYP', basis: 'def2-TZVP', task: 'optfreq', solvent: '', dispersion: true, nprocs: 8, memGb: 16, nroots: 10 }

describe('references', () => {
  it('every reference links to a DOI or the publisher', () => {
    for (const r of Object.values(REFS)) expect(r.url).toMatch(/^https:\/\/(doi\.org\/10\.|gaussian\.com)/)
  })

  it('every functional and basis set offered has its papers', () => {
    for (const m of [...METHODS.orca, ...METHODS.gaussian]) expect(functionalRefs(m).length, m).toBeGreaterThan(0)
    for (const b of [...BASES.orca, ...BASES.gaussian]) expect(basisRefs(b).length, b).toBeGreaterThan(0)
  })

  it('xtb: the level, plus ALPB with a solvent', () => {
    expect(xtbRefs('gfn2')).toEqual(['xtb', 'gfn2'])
    expect(xtbRefs('gfnff', 'water')).toEqual(['xtb', 'gfnff', 'alpb'])
  })

  it('DFT: program, functional, basis, D3(BJ), solvent and task', () => {
    expect(dftRefs(base)).toEqual(['orca6', 'b3lypB', 'b3lypLYP', 'b3lypS', 'def2', 'd3', 'd3bj'])
    expect(dftRefs({ ...base, program: 'gaussian', basis: '6-31+G(d,p)', solvent: 'water', task: 'nmr', dispersion: false }))
      .toEqual(['gaussian', 'b3lypB', 'b3lypLYP', 'b3lypS', 'pople631', 'diffuse', 'smd', 'giao'])
    // composites carry their own basis; ORCA TD-DFT is TDA by default
    expect(dftRefs({ ...base, method: 'r2SCAN-3c', task: 'td', dispersion: false })).toEqual(['orca6', 'r2scan3c', 'tddft', 'tddftImpl', 'tda'])
  })

  it('workflow steps point at real references', () => {
    for (const keys of Object.values(STEP_REFS)) for (const k of keys) expect(REFS[k]).toBeDefined()
  })
})
