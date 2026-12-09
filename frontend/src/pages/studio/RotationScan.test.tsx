import { MantineProvider } from '@mantine/core'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { dihedralDeg, neighbourBarriers, pointsFor, type Rotation, RotationCurve, stepOf } from './RotationScan'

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
  it('gives each TS from the minima on either side, round the circle', () => {
    const eh = (kcal: number) => -10 + kcal / 627.509474
    const row = (frame: number, role: string, kcal: number) => ({ id: String(frame), role, frame, status: 'done', imaginary: role === 'ts' ? 1 : 0, thermo: { e_elec: eh(kcal), g: eh(kcal), g_qh: eh(kcal) } })
    const angle = (f: number) => [-180, -120, -70, 0, 70][f]
    // anti (0), TS −120° (3.5), gauche −70° (0.9), syn TS 0° (5.6), gauche +70° (0.9)
    const b = neighbourBarriers([row(0, 'gs', 0), row(1, 'ts', 3.5), row(2, 'gs', 0.9), row(3, 'ts', 5.6), row(4, 'gs', 0.9)], angle)
    expect(b.map((x) => [x.angle, x.sides.map((s) => [s.angle, +s.dG.toFixed(2)])])).toEqual([
      [-120, [[-180, 3.5], [-70, 2.6]]],
      [0, [[-70, 4.7], [70, 4.7]]],
    ])
    // one minimum only: both ways from it, shown once
    expect(neighbourBarriers([row(0, 'gs', 0), row(3, 'ts', 5.6)], angle)[0].sides).toHaveLength(1)
    // a TS past +180° wraps to the minimum at −180°
    const wrap = neighbourBarriers([row(0, 'gs', 0), row(2, 'gs', 0.9), row(4, 'ts', 2)], (f) => [-180, 0, -70, 0, 150][f])
    expect(wrap[0].sides.map((s) => s.angle)).toEqual([-70, -180])
  })
})
