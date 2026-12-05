import { describe, expect, it } from 'vitest'

import { chimeraxBundle, formatOf, sniff } from './molio'

describe('molecule files', () => {
  it('knows formats by extension and by content', () => {
    expect(formatOf('protein.PDB')).toBe('pdb')
    expect(formatOf('orb.cube')).toBe('cube')
    expect(formatOf('x.mmcif')).toBe('mcif')
    expect(formatOf('notes.txt')).toBeNull()
    expect(sniff('HETATM    1  C1  LIG A   1')).toBe('pdb')
    expect(sniff('3\nwater\nO 0 0 0\n')).toBe('xyz')
    expect(sniff('\n  RDKit\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\nM  END')).toBe('sdf')
  })
  it('bundles structures, cubes and a ChimeraX script', () => {
    const z = chimeraxBundle('HOMO of X', [{ name: 'X', data: '1\n\nH 0 0 0\n', format: 'xyz' }], [{ name: 'HOMO', cube: 'CUBE', iso: 0.05, signed: true }])
    const text = new TextDecoder().decode(z)
    expect(text).toContain('X.xyz')
    expect(text).toContain('HOMO.cube')
    expect(text).toContain('open X.xyz')
    expect(text).toContain('open HOMO.cube format cube')
    expect(text).toContain('volume #2 level -0.05 color #ff3b30 level 0.05 color #0071e3')
  })
})
