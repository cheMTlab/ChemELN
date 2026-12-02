import { describe, expect, it } from 'vitest'

import { coords, makeInput, parseG98Modes, trajectory, xyzWithMode } from './xyz'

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


const G98 = ` Frequencies --  1557.4087              3672.8917              3684.0298
 Red. masses --     1.0832                 1.0820                 1.0449
 IR Inten    --   132.9418                14.4573                 6.0668
 Atom AN      X      Y      Z        X      Y      Z        X      Y      Z
   1   8    -0.00  -0.00   0.27     0.00  -0.27   0.00    -0.00   0.00   0.19
   2   1     0.00   0.43  -0.53     0.00   0.53   0.43     0.00   0.57   0.39
   3   1     0.00  -0.43  -0.53     0.00   0.53  -0.43    -0.00  -0.57   0.39

`

describe('normal modes', () => {
  it('parses frequencies, intensities and displacements', () => {
    const m = parseG98Modes(G98)
    expect(m.map((x) => x.freq)).toEqual([1557.4087, 3672.8917, 3684.0298])
    expect(m[0].ir).toBeCloseTo(132.94)
    expect(m[1].vectors[0]).toEqual([0, -0.27, 0])
    expect(m[2].vectors).toHaveLength(3)
  })
  it('adds displacement columns for the viewer', () => {
    const out = xyzWithMode(WATER, parseG98Modes(G98)[0]).trim().split('\n')
    expect(out[2].split(/\s+/)).toHaveLength(7)
  })
})
