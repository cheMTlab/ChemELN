import { describe, expect, it } from 'vitest'

import { type DftOptions, dftInput } from './dft'
import { barScale, calcPrefix, comparisonTable, dftEnergiesTable, energyQuery, readme, type RefineInfo, refineInputs, type RefineSpecies, runScripts, unavailable } from './refine'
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

describe('Refine with DFT energy choice', () => {
  const all = { e: true, zpe: true, h: true, g: true, reason: '' }
  const info = (dft = all, original = all): RefineInfo => ({
    property: 'redox', title: 'Redox', note: '', original: 'GFN2-xTB', temperature: 298.15, species: [],
    values: [{ key: 'e_ox', label: 'E(M•+/M), V vs SCE, from ΔG', unit: 'V', original: 1.2, dft: 1.5 }],
    energies: [{ key: 'ground', label: 'the molecule', original: -11.4, dft: -114.45 }],
    available: { original, dft },
  })

  it('sends the Studio choice for both levels', () => {
    expect(energyQuery({ kind: 'g', qh: true })).toBe('energy=g&qh=1')
    expect(energyQuery({ kind: 'h', qh: false })).toBe('energy=h&qh=0')
  })

  it('greys out what a level without frequencies cannot give, and says why', () => {
    expect(unavailable(info()).kinds).toEqual([])
    const off = unavailable(info({ e: true, zpe: false, h: false, g: false, reason: 'No frequencies for S₁: only ΔE.' }))
    expect(off.kinds).toEqual(['zpe', 'h', 'g'])
    expect(off.reason).toBe('DFT: No frequencies for S₁: only ΔE.')
  })

  it('exports the comparison and the energies used, labelled with the choice', () => {
    const rows = comparisonTable(info(), { kind: 'g', qh: false })
    expect(rows[1]).toEqual(['E(M•+/M), V vs SCE, from ΔG', 'V', 1.2, 1.5, 'ΔG (harmonic RRHO, 298.15 K, 1 mol/L)'])
    expect(rows.at(-1)).toEqual(['the molecule', 'ΔG (harmonic RRHO, 298.15 K, 1 mol/L)', -11.4, -114.45])
    expect(comparisonTable({ ...info(), concentration: '1atm', cutoff: 100 }, { kind: 'g', qh: true })[1][4]).toBe('ΔG (quasi-harmonic, cutoff 100 cm⁻¹, 298.15 K, 1 atm)')
    expect(comparisonTable(info(), { kind: 'e', qh: true })[1][4]).toBe('ΔE (electronic)')
  })
})

describe('Refine with DFT: codes and the DFT energies CSV', () => {
  const lv = (e: number, imaginary = 0) => ({ e, zpe: 0.0265, h_qh: e + 0.03, h_rrho: e + 0.031, g_qh: e + 0.005, g_rrho: e + 0.004, imaginary })
  const info: RefineInfo = {
    property: 'redox', title: 'Redox', note: '', original: 'GFN2-xTB', temperature: 298.15, cutoff: 100, concentration: '1M',
    species: [{ ...sp('ground', 'optfreq'), code: 'NM-3-gs1' }], values: [],
    energy_table: [{
      code: 'NM-3-gs1', key: 'ground', label: 'the molecule', file: 'a.out', expected_file: '01-ground_NM-3-gs1', program: 'orca',
      method: 'r2SCAN-3c', basis: '(built in)', charge: 0, mult: 1, dft: lv(-114.468), original: lv(-11.4),
    }],
  }

  it('names the inputs, the README and the zip by the calculation code with its initials', () => {
    expect(calcPrefix(info)).toBe('NM-3')
    expect(refineInputs(info.species, o, 'H2CO', true)[0].text).toContain('NM-3-gs1 H2CO: ground')
    expect(readme(info, o)).toContain('NM-3-gs1, ground (charge 0')
  })

  it('has one row per species, DFT and xtb energies side by side', () => {
    const t = dftEnergiesTable(info)
    expect(t[0].slice(0, 9)).toEqual(['code', 'species', 'file', 'program', 'method', 'basis set', 'charge', 'multiplicity', 'DFT E (Eh)'])
    expect(t[0]).toContain('GFN2-xTB G quasi-harmonic (Eh)')
    expect(t[0]).toHaveLength(8 + 7 * 2)
    expect(t[1].slice(0, 9)).toEqual(['NM-3-gs1', 'the molecule', 'a.out', 'orca', 'r2SCAN-3c', '(built in)', 0, 1, -114.468])
    expect(t[1][8 + 7]).toBe(-11.4) // the xtb E in the same row
    expect(String(t.at(-1)?.[0])).toContain('298.15 K')
  })
})
