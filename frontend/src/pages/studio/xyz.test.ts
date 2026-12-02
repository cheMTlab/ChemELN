import { describe, expect, it } from 'vitest'

import { coords, makeInput, trajectory } from './xyz'

const WATER = '3\nwater\nO 0.000 0.000 0.117\nH 0.000 0.757 -0.469\nH 0.000 -0.757 -0.469\n'

describe('xyz helpers', () => {
  it('keeps only the coordinate lines', () => {
    expect(coords(WATER).split('\n')).toHaveLength(3)
  })
  it('joins frames into a multi-XYZ trajectory with energies and angles', () => {
    const t = trajectory([{ xyz: WATER, energy_eh: -5.07, angle: -180 }, { xyz: WATER, energy_eh: -5.06, angle: -165 }])
    const lines = t.trim().split('\n')
    expect(lines).toHaveLength(10)
    expect(lines[1]).toContain('dihedral -180')
    expect(lines[6]).toContain('E -5.06 Eh')
  })
  it('writes TS inputs with charge, multiplicity and solvent', () => {
    const orca = makeInput('orca-ts-xtb', WATER, -1, 2, 'TS guess', 'water')
    expect(orca).toContain('! XTB2 OptTS Freq ALPB(water)')
    expect(orca).toContain('Calc_Hess true')
    expect(orca).toContain('* xyz -1 2')
    const g = makeInput('gaussian-ts', WATER, 0, 1, 'TS guess')
    expect(g).toContain('opt=(ts,calcfc,noeigentest) freq')
    expect(g.trim().endsWith('H 0.000 -0.757 -0.469')).toBe(true)
  })
})
