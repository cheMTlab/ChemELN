import { describe, expect, it } from 'vitest'

import { defaultTask, type DftOptions, dftInput, dispersionFor } from './dft'

const XYZ = '3\nwater\nO 0 0 0\nH 0.757 0.586 0\nH -0.757 0.586 0\n'
const base: DftOptions = { program: 'orca', method: 'B3LYP', basis: 'def2-TZVP', task: 'optfreq', solvent: '', dispersion: true, nprocs: 8, memGb: 16, nroots: 10 }

describe('DFT inputs', () => {
  it('writes ORCA with dispersion, RIJCOSX, open shell and a TS block', () => {
    const t = dftInput({ ...base, task: 'ts', solvent: 'toluene' }, XYZ, 0, 2, 'radical TS')
    expect(t).toContain('! UKS B3LYP def2-TZVP D3BJ RIJCOSX def2/J OptTS Freq TightSCF CPCM(toluene)')
    expect(t).toContain('Calc_Hess true')
    expect(t).toContain('* xyz 0 2\nO 0 0 0')
  })
  it('composite methods carry their own basis and dispersion', () => {
    const t = dftInput({ ...base, method: 'r2SCAN-3c' }, XYZ, 0, 1, 'w')
    expect(t).toContain('! r2SCAN-3c Opt Freq TightSCF')
    expect(dispersionFor('orca', 'wB97X-D3')).toBe('')
    expect(dispersionFor('orca', 'M06-2X')).toBe('D3ZERO')
  })
  it('writes Gaussian with U for open shells, SMD and TD-DFT', () => {
    const t = dftInput({ ...base, program: 'gaussian', method: 'M062X', basis: 'def2SVP', task: 'td', solvent: 'water' }, XYZ, 1, 2, 'cation')
    expect(t).toContain('#P UM062X/def2SVP EmpiricalDispersion=GD3 td=(nstates=10,50-50) int=ultrafine scrf=(smd,solvent=water)')
    expect(t).toContain('\n1 2\nO 0 0 0')
  })
  it('suggests the task from the calculation', () => {
    expect(defaultTask('xtb_ts')).toBe('ts')
    expect(defaultTask('xtb_hess', 1)).toBe('ts')
    expect(defaultTask('xtb_hess', 0)).toBe('optfreq')
    expect(defaultTask('uvvis')).toBe('td')
  })
})
