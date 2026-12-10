import { describe, expect, it } from 'vitest'

import { defaultTask, type DftOptions, dftInput, dftWarnings, dispersionFor, electronCount } from './dft'
import { coords, makeInput } from './xyz'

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
    expect(t).toContain('#P UM062X/def2SVP EmpiricalDispersion=GD3 td=(nstates=10) int=ultrafine scrf=(smd,solvent=water)')
    expect(t).toContain('\n1 2\nO 0 0 0')
  })
  it('suggests the task from the calculation', () => {
    expect(defaultTask('xtb_ts')).toBe('ts')
    expect(defaultTask('xtb_hess', 1)).toBe('ts')
    expect(defaultTask('xtb_hess', 0)).toBe('optfreq')
    expect(defaultTask('uvvis')).toBe('td')
  })
  it('spells M06-2X the ORCA way, with a finer grid', () => {
    const t = dftInput({ ...base, method: 'M062X', solvent: 'acetonitrile' }, XYZ, 0, 1, 'w')
    expect(t).toContain('! M062X def2-TZVP D3ZERO RIJCOSX def2/J DefGrid3 Opt Freq TightSCF CPCM(acetonitrile)')
    expect(t).not.toContain('M06-2X')
  })
  it('runs DLPNO-CCSD(T) as a UHF single point whatever the task', () => {
    const t = dftInput({ ...base, method: 'DLPNO-CCSD(T)', basis: 'ma-def2-TZVP', task: 'ts' }, XYZ, 1, 2, 'cation')
    expect(t).toContain('! UHF DLPNO-CCSD(T) ma-def2-TZVP AutoAux TightPNO SP TightSCF')
    expect(t).not.toContain('UKS')
    expect(t).not.toContain('Calc_Hess')
    expect(dftWarnings({ ...base, method: 'DLPNO-CCSD(T)', task: 'ts' }, XYZ, 1, 2).join(' ')).toContain('single point')
  })
  it('asks for triplets only from a closed shell, and computes the IRC Hessian once', () => {
    expect(dftInput({ ...base, task: 'td' }, XYZ, 0, 1, 'w')).toContain('triplets true')
    expect(dftInput({ ...base, task: 'td' }, XYZ, 1, 2, 'w')).not.toContain('triplets')
    const irc = dftInput({ ...base, task: 'irc' }, XYZ, 0, 1, 'w')
    expect(irc).toContain(' IRC TightSCF')
    expect(irc).not.toContain('Freq IRC')
  })
  it('writes Gaussian memory in whole MB and drops GD3 for MN15', () => {
    const t = dftInput({ ...base, program: 'gaussian', method: 'MN15', basis: 'def2SVP', memGb: 6.4, solvent: 'hexane' }, XYZ, 0, 1, 'w')
    expect(t).toContain('%mem=5570MB')
    expect(t).not.toContain('GD3')
    expect(t).toContain('scrf=(smd,solvent=n-Hexane)')
  })
  it('keeps titles on one line and never empty', () => {
    expect(dftInput(base, XYZ, 0, 1, 'two\nlines')).toContain('# two lines\n# CheMTlab')
    expect(dftInput({ ...base, program: 'gaussian', basis: 'def2SVP' }, XYZ, 0, 1, '')).toContain('\n\nCheMTlab structure\n\n0 1')
    expect(makeInput('gaussian-ts', XYZ, 0, 1, '')).toContain('\n\nCheMTlab structure\n\n0 1')
  })
  it('warns about the electron count and too little memory per core', () => {
    expect(electronCount(XYZ, 0)).toBe(10)
    expect(dftWarnings(base, XYZ, 0, 2)[0]).toContain('cannot have multiplicity 2')
    expect(dftWarnings(base, XYZ, 0, 1)).toEqual([])
    const low = dftWarnings({ ...base, nprocs: 16, memGb: 6.4 }, XYZ, 0, 1)
    expect(low.join(' ')).toContain('307 MB per core')
  })
  it('keeps only the element and x, y, z of each atom', () => {
    expect(coords('1\nextended\nO 0 0 0 -0.8 0.01 0.02\n')).toBe('O 0 0 0')
  })
})
