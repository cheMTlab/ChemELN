import { MantineProvider } from '@mantine/core'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { dihedralDeg, pointsFor, type Rotation, RotationCurve, stepOf } from './RotationScan'

const sweep = (from: number, to: number, step: number, bump = 0) => {
  const out = []
  for (let a = from; step > 0 ? a <= to : a >= to; a += step) {
    const shown = a === 180 && step > 0 ? -180 : a // xtb reports +180° as −180°
    out.push({ angle: shown, energy_eh: -10 + 0.0045 * (1 + Math.cos((3 * a * Math.PI) / 180)) + (Math.abs(a) < 30 ? bump : 0) })
  }
  return out
}
const html = (rot: Rotation, view: '360' | '720') =>
  renderToStaticMarkup(<MantineProvider><RotationCurve rot={rot} view={view} /></MantineProvider>)
const paths = (s: string) => (s.match(/<path d="M/g) ?? []).length

describe('rotation scan', () => {
  it('turns a step into scan points and back', () => {
    expect(pointsFor(5)).toBe(73)
    expect(stepOf(73)).toBe('5')
    expect(stepOf(37)).toBe('10')
    expect(stepOf(20)).toBe('10') // an older search: the nearest offered step
  })
  it('measures a dihedral with its sign', () => {
    expect(dihedralDeg([1, 1, 0], [0, 0, 0], [0, 0, 1], [1, 1, 1])).toBeCloseTo(0)
    expect(dihedralDeg([1, 0, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1])).toBeCloseTo(90)
    expect(dihedralDeg([1, 0, 0], [0, 0, 0], [0, 0, 1], [0, -1, 1])).toBeCloseTo(-90)
  })
  it('overlays both sweeps on 360° and runs them on after each other on 720°', () => {
    const rot: Rotation = { direction: 'both', forward: sweep(-180, 180, 10), back: sweep(180, -180, -10, 0.0016), back_status: 'done' }
    const a = html(rot, '360')
    expect(paths(a)).toBe(2)
    expect(a).toContain('backward (+180° → −180°)')
    const b = html(rot, '720')
    expect(paths(b)).toBe(2)
    expect(b).toContain('then backward')
    expect(b).toContain('±180°') // the turning point in the middle of the sweep
  })
  it('repeats a one-way sweep on 720°', () => {
    const rot: Rotation = { direction: 'reverse', forward: sweep(180, -180, -10), back: [], back_status: null }
    const s = html(rot, '720')
    expect(paths(s)).toBe(2)
    expect(s).toContain('repeated (the next turn)')
    // backwards from +180°: the dihedral falls along the sweep, and starts again after 360°
    const ticks = [...s.matchAll(/text-anchor="middle"[^>]*>([^<]*°)</g)].map((m) => m[1])
    expect(ticks).toEqual(['±180°', '90°', '0°', '−90°', '±180°', '90°', '0°', '−90°', '±180°'])
  })
  it('labels the 360° axis with real minus signs', () => {
    const rot: Rotation = { direction: 'forward', forward: sweep(-180, 180, 10), back: [], back_status: null }
    const ticks = [...html(rot, '360').matchAll(/text-anchor="middle"[^>]*>([^<]*°)</g)].map((m) => m[1])
    expect(ticks).toEqual(['±180°', '−120°', '−60°', '0°', '60°', '120°', '±180°'])
  })
})
