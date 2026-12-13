import { describe, expect, it } from 'vitest'

import { canRun, type Method, methodOptions, methodProblem, XTB_METHODS } from './methods'

const omni: Method = { key: 'omnip3x', name: 'OMNI-P3x', builtin: true, available: true, capabilities: ['energy', 'opt'], kinds: ['xtb_sp', 'xtb_opt'], reference: '', reference_url: '', ref_key: 'omnip3x' }
const added: Method = { ...omni, key: 'gfn3', name: 'GFN3', builtin: false, available: false, capabilities: ['opt', 'solvent'], kinds: ['xtb_opt'] }

describe('method registry in the pickers', () => {
  it('xtb levels run everything', () => {
    expect(XTB_METHODS.every((m) => canRun(m, 'xtb_ts'))).toBe(true)
  })
  it('says why a method cannot run a step', () => {
    expect(methodProblem(omni, 'xtb_opt')).toBeNull()
    expect(methodProblem(omni, 'xtb_hess')).toMatch(/single points and optimisations only/)
    expect(methodProblem(omni, 'xtb_opt', { solvent: 'water' })).toMatch(/no implicit solvent/)
    expect(methodProblem(omni, 'xtb_opt', { multiplicity: 3 })).toMatch(/singlets/)
    expect(methodProblem(added, 'xtb_opt')).toMatch(/not installed/)
  })
  it('greys out what cannot run this kind', () => {
    const opts = methodOptions([...XTB_METHODS, omni, added], 'xtb_hess')
    expect(opts.find((o) => o.value === 'omnip3x')?.disabled).toBe(true)
    expect(opts.find((o) => o.value === 'gfn2')?.disabled).toBe(false)
    expect(opts.find((o) => o.value === 'gfn3')?.label).toBe('GFN3 (not installed)')
  })
})
