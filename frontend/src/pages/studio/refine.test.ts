import { describe, expect, it } from 'vitest'

import { type DftOptions, dftInput } from './dft'
import { barScale, readme, type RefineInfo, refineInputs, type RefineSpecies, runScripts } from './refine'
import { crc32, zip } from './zip'

const XYZ = '4\nformaldehyde\nC 0 0 0\nO 1.21 0 0\nH -0.55 0.94 0\nH -0.55 -0.94 0\n'
const o: DftOptions = { program: 'orca', method: 'r2SCAN-3c', basis: 'def2-TZVP', task: 'optfreq', solvent: '', dispersion: true, nprocs: 8, memGb: 16, nroots: 5 }
const sp = (key: string, task: RefineSpecies['task'], charge = 0, mult = 1, done = true): RefineSpecies =>
  ({ key, label: key, task, charge, mult, solvent: 'ch2cl2', xyz: XYZ, file: `0${key.length}-${key}`, job: key, done })

describe('Refine with DFT inputs', () => {
  it('writes one input per finished species, named for matching back, with its own job', () => {
    const files = refineInputs([sp('ground', 'optfreq'), sp('cation', 'optfreq', 1, 2), sp('s1', 'tdopt'), sp('late', 'ts', 0, 1, false)], o, 'H2CO', true)
    expect(files.map((f) => f.name)).toEqual(['06-ground.inp', '06-cation.inp', '02-s1.inp'])
    expect(files[0].text).toContain('! r2SCAN-3c Opt Freq TightSCF CPCM(dichloromethane)')
    expect(files[1].text).toContain('! UKS r2SCAN-3c Opt Freq')
    expect(files[1].text).toContain('* xyz 1 2')
    expect(files[2].text).toContain('%tddft\n  nroots 5\n  iroot 1\nend')
  })
  it('uses the chosen solvent when not the original one', () => {
    const [f] = refineInputs([sp('ground', 'optfreq')], { ...o, solvent: 'water' }, 'H2CO', false)
    expect(f.text).toContain('CPCM(water)')
  })
  it('writes a Gaussian TD-DFT optimisation of root 1', () => {
    const t = dftInput({ ...o, program: 'gaussian', method: 'CAM-B3LYP', basis: 'def2SVP', task: 'tdopt', dispersion: false }, XYZ, 0, 1, 's1')
    expect(t).toContain('#P CAM-B3LYP/def2SVP opt td=(nstates=5,root=1) int=ultrafine')
  })
  it('run scripts for every input, here and on SLURM', () => {
    const [run, slurm] = runScripts(o, ['01-a.inp', '02-b.inp'])
    expect(run.text).toContain('for f in 01-a.inp 02-b.inp')
    expect(run.text).toContain('> "${f%.inp}.out"')
    expect(slurm.text).toContain('--cpus-per-task=8 --mem=18G')
    expect(slurm.text).toContain('module load orca')
    const [g] = runScripts({ ...o, program: 'gaussian' }, ['01-a.gjf'])
    expect(g.text).toContain('g16 < "$f" > "${f%.gjf}.log"')
  })
  it('the README lists the outputs to drop', () => {
    const info = { title: 'Redox', original: 'GFN2-xTB', species: [sp('ground', 'optfreq')] } as unknown as RefineInfo
    expect(readme(info, o)).toContain('06-ground.out  ←  ground (charge 0, multiplicity 1): Opt + Freq')
  })
  it('scales the two bars of one value to the larger', () => {
    expect(barScale(2, -4)).toEqual({ a: 0.5, b: 1 })
    expect(barScale(null, 0)).toEqual({ a: 0, b: 0 })
  })
})

describe('zip', () => {
  it('has the standard CRC-32', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926)
  })
  it('writes local headers, a central directory and its end record', () => {
    const z = zip([{ name: 'a.inp', text: 'hello' }, { name: 'b.gjf', text: 'world!' }])
    const dv = new DataView(z.buffer)
    expect(dv.getUint32(0, true)).toBe(0x04034b50)
    const end = z.length - 22
    expect(dv.getUint32(end, true)).toBe(0x06054b50)
    expect(dv.getUint16(end + 10, true)).toBe(2)
    const dir = dv.getUint32(end + 16, true)
    expect(dv.getUint32(dir, true)).toBe(0x02014b50)
    expect(new TextDecoder().decode(z.slice(30, 35))).toBe('a.inp')
  })
})
