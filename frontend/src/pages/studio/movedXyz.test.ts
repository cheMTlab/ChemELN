import { describe, expect, it } from 'vitest'

import { movedXyz } from './Viewer3D'

const XYZ = '2\nHCl\nH 0.000000 0.000000 0.000000\nCl 1.300000 0.000000 0.000000\n'

describe('movedXyz', () => {
  it('gives the new geometry when atoms moved in the full-page viewer', () => {
    const out = movedXyz(XYZ, [[0, 0, 0], [2, 0.5, 0]])
    expect(out).toBe('2\nHCl\nH 0.000000 0.000000 0.000000\nCl 2.000000 0.500000 0.000000\n')
  })
  it('gives null when nothing moved or the atoms do not fit', () => {
    expect(movedXyz(XYZ, [[0, 0, 0], [1.3002, 0, 0]])).toBeNull()
    expect(movedXyz(XYZ, [[0, 0, 0]])).toBeNull()
  })
})
