import { describe, expect, it } from 'vitest'

import { alertsOf, describe as say, dominantClass, fillColor, fillOf, iso, itemColor, rotate, S, shade, type Stats } from './iso'
import { buildingLayout, type SceneMap } from './Scene3D'

const stats = (over: Partial<Stats> = {}): Stats => ({
  bottles: 10, classes: { general: 6, flam_liquid: 4 }, expired: 0, expiring: 0, low: 0,
  peroxide: 0, conflicts: 0, missing: 0, hits: 0, clashes: [], ...over,
})

describe('isometric geometry', () => {
  it('projects x right-down, y left-down and z up', () => {
    expect(iso(0, 0, 0)).toEqual([0, 0])
    const [x1, y1] = iso(1, 0, 0)
    expect(x1).toBeGreaterThan(0)
    expect(y1).toBeCloseTo(S / 2)
    expect(iso(0, 0, 1)[1]).toBe(-S)
  })

  it('turns a rectangle back to where it was after four quarter turns', () => {
    const r = { x: 1, y: 2, w: 3, h: 1 }
    let t = r
    let size: [number, number] = [10, 6]
    for (let i = 0; i < 4; i++) {
      t = rotate(t, 1, size[0], size[1])
      size = [size[1], size[0]]
    }
    expect(t).toEqual(r)
    expect(rotate(r, 2, 10, 6)).toEqual({ x: 6, y: 3, w: 3, h: 1 })
  })

  it('shades colours towards white and black', () => {
    expect(shade('#808080', 1)).toBe('#ffffff')
    expect(shade('#808080', -1)).toBe('#000000')
  })
})

describe('what the colours say', () => {
  it('names the main hazard class, not general', () => {
    expect(dominantClass(stats())).toBe('flam_liquid')
    expect(dominantClass(stats({ classes: { general: 3 } }))).toBe('general')
    expect(dominantClass(stats({ bottles: 0, classes: {} }))).toBeNull()
  })

  it('fills against the set size, else against the fullest in view', () => {
    expect(fillOf(stats(), 20, 99)).toBe(0.5)
    expect(fillOf(stats(), 0, 40)).toBe(0.25)
    expect(fillColor(1.2)).toBe('#b91c1c')
    expect(fillColor(0.3)).toBe('#22c55e')
  })

  it('puts clashes and expired bottles first', () => {
    const s = stats({ expiring: 2, expired: 1, clashes: [['flam_liquid', 'oxidizer']] })
    expect(alertsOf(s).map((a) => a.key)).toEqual(['clash', 'expired', 'expiring'])
    expect(itemColor('storage', '', '', 'hazard', s, 0, 10)).toBe('#dc2626')
    expect(say('Cabinet A', s)).toContain('1 expired')
  })

  it('greys out things that store nothing in the data modes', () => {
    expect(itemColor('bench', '', '', 'fill', undefined, 0, 10)).toBe('#e5e7eb')
    expect(itemColor('storage', 'Flammables', '', 'look', undefined, 0, 10)).toBe('#facc15')
  })
})

describe('building layout', () => {
  const floor = (id: string, level: number, width = 20): SceneMap => ({ id, name: id, kind: 'floor', width, height: 10, level, items: [] })

  it('stacks floors by number and puts maps on the same number side by side', () => {
    const { placed } = buildingLayout([floor('first', 1), floor('a', 0, 8), floor('b', 0, 8)], 0)
    expect(placed.map((p) => p.f.id)).toEqual(['a', 'b', 'first'])
    expect(placed[0].z).toBe(placed[1].z)
    expect(placed[1].ox).toBe(10)
    expect(placed[2].z).toBeGreaterThan(0)
  })
})
