/** The rotational-barrier tool's scan settings (step, direction) and its curve (forward and
 * reverse sweeps, 360° or 720°), laid out as the Find a TS rotation: every sweep starts from the
 * structure as drawn, at its own dihedral θ0; forward runs θ0 → θ0 + 360°, reverse θ0 → θ0 − 360°,
 * both does the two (720° in all). */
import { Badge, Box, Card, Group, SegmentedControl, Stack, Text } from '@mantine/core'
import { useMemo } from 'react'
import { dashArray, useChartPalette } from '../../components/chartPalette'

export type Direction = 'forward' | 'reverse' | 'both'
/** One point of a sweep: the dihedral turned so far (continuous from the start) and kcal/mol. */
export type Pt = { angle: number; energy: number }
export type Sweeps = { direction: Direction; start: number; forward: Pt[]; reverse: Pt[]; barrier?: number; tsAngle?: number }

export const STEPS = ['5', '10', '15', '30']
/** Scan points for a full turn in `step`° steps (both ends included). */
export const pointsFor = (step: number) => Math.round(360 / step) + 1
export const wrapDeg = (a: number) => ((a + 180) % 360 + 360) % 360 - 180
export const degLabel = (a: number) => {
  const w = Math.round(wrapDeg(a))
  return w === -180 ? '±180°' : `${w < 0 ? '−' : ''}${Math.abs(w)}°`
}

type V = [number, number, number]
/** Dihedral (degrees) of four atoms, 0-based, in an XYZ block; null if they are not there. */
export function xyzDihedral(xyz: string, atoms: number[]): number | null {
  const rows = xyz.trim().split('\n').slice(2).map((l) => l.trim().split(/\s+/).slice(1, 4).map(Number) as V)
  const p = atoms.map((i) => rows[i])
  if (atoms.length !== 4 || p.some((v) => !v || v.some((c) => !Number.isFinite(c)))) return null
  const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
  const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const b0 = sub(p[0], p[1]), b1 = sub(p[2], p[1]), b2 = sub(p[3], p[2])
  const n = Math.hypot(...b1) || 1
  const u: V = [b1[0] / n, b1[1] / n, b1[2] / n]
  const v = sub(b0, u.map((x) => x * dot(b0, u)) as V)
  const w = sub(b2, u.map((x) => x * dot(b2, u)) as V)
  return (Math.atan2(dot(cross(u, v), w), dot(v, w)) * 180) / Math.PI
}

/** The xtb scan ranges of one run: one job per sweep, each from θ0. */
export function sweepRanges(direction: Direction, theta0: number): { scan_start: number; scan_end: number }[] {
  const t = Math.round(theta0 * 10) / 10
  const f = { scan_start: t, scan_end: t + 360 }, r = { scan_start: t, scan_end: t - 360 }
  return direction === 'forward' ? [f] : direction === 'reverse' ? [r] : [f, r]
}

/** Measured angles of a sweep, unwrapped so they run continuously from the first. */
export function unwrap(angles: number[]): number[] {
  let prev = angles[0] ?? 0
  return angles.map((a0) => {
    let a = a0
    while (a - prev > 180) a -= 360
    while (prev - a > 180) a += 360
    prev = a
    return a
  })
}

/** Step and direction of the scan, as in Find a TS. */
export function RotationSettings({ step, setStep, direction, setDirection, now }: {
  step: string; setStep: (s: string) => void; direction: Direction; setDirection: (d: Direction) => void; now?: number | null
}) {
  const n = pointsFor(Number(step))
  const a = now != null ? degLabel(now) : 'the angle drawn'
  return (
    <Card withBorder padding="sm" radius="md">
      <Group justify="space-between" mb={6}>
        <Text size="sm" fw={600}>Rotation scan</Text>
        {now != null && <Badge variant="light" style={{ textTransform: 'none' }}>now {degLabel(now)}</Badge>}
      </Group>
      {/* one row each: the card often sits in a narrow column, where side by side clips them */}
      <Stack gap={8}>
        <Group gap="sm" wrap="nowrap">
          <Text size="xs" c="dimmed" w={58} style={{ flexShrink: 0 }}>Step</Text>
          <SegmentedControl size="xs" fullWidth style={{ flex: 1 }} value={step} onChange={setStep} data={STEPS.map((v) => ({ value: v, label: `${v}°` }))} />
        </Group>
        <Group gap="sm" wrap="nowrap">
          <Text size="xs" c="dimmed" w={58} style={{ flexShrink: 0 }}>Direction</Text>
          <SegmentedControl size="xs" fullWidth style={{ flex: 1 }} value={direction} onChange={(v) => setDirection(v as Direction)}
            data={[{ value: 'forward', label: '+ forward' }, { value: 'reverse', label: '− reverse' }, { value: 'both', label: 'both' }]} />
        </Group>
      </Stack>
      <Text size="xs" c="dimmed" mt={8} lh={1.45}>
        {direction === 'forward' ? `From ${a} (the structure as drawn), a full turn in +${step}° steps`
          : direction === 'reverse' ? `From ${a} (the structure as drawn), a full turn in −${step}° steps`
            : `Both ways from the structure as drawn (${a}): a full turn in +${step}° steps and a full turn in −${step}° steps, 720° in all. Where the two curves differ, the scan shows hysteresis`}
        {` · ${direction === 'both' ? 2 * n : n} constrained optimisations.`}
      </Text>
    </Card>
  )
}

type Line = { pts: { x: number; e: number; angle: number }[]; colour: string; dashed?: boolean; label: string }

/** Energy against the dihedral. On 360° both sweeps lie over the turn from the start angle; on
 * 720° the reverse sweep runs to the left of the start and the forward one to the right. */
export function SweepCurve({ s, view }: { s: Sweeps; view: '360' | '720' }) {
  const { start, forward, reverse } = s
  const pal = useChartPalette()
  const c0 = pal.style(0).colour, c1 = pal.style(1).colour
  const onlyReverse = !forward.length && reverse.length > 0
  const lo360 = onlyReverse ? start - 360 : start
  const lines = useMemo<Line[]>(() => {
    const BLUE = c0, ORANGE = c1
    const fl = `forward (from ${degLabel(start)}, +steps)`, rl = `reverse (from ${degLabel(start)}, −steps)`
    if (view === '360') {
      // each sweep moved by whole turns to lie over the same 360° window
      const place = (pts: Pt[]) => {
        const k = pts.length ? Math.round((lo360 - Math.min(...pts.map((p) => p.angle))) / 360) * 360 : 0
        return pts.map((p) => ({ x: p.angle + k, e: p.energy, angle: p.angle }))
      }
      return [
        ...(forward.length ? [{ pts: place(forward), colour: BLUE, label: fl }] : []),
        ...(reverse.length ? [{ pts: place(reverse), colour: ORANGE, label: rl }] : []),
      ]
    }
    if (forward.length && reverse.length) {
      return [
        { pts: reverse.map((p) => ({ x: p.angle - start, e: p.energy, angle: p.angle })), colour: ORANGE, label: 'reverse (−360°)' },
        { pts: forward.map((p) => ({ x: p.angle - start, e: p.energy, angle: p.angle })), colour: BLUE, label: 'forward (+360°)' },
      ]
    }
    // one way: the turn and its repeat
    const one = (forward.length ? forward : reverse).map((p) => ({ x: Math.abs(p.angle - start), e: p.energy, angle: p.angle }))
    const colour = forward.length ? BLUE : ORANGE
    return [
      { pts: one, colour, label: 'the turn' },
      { pts: one.map((p) => ({ ...p, x: p.x + 360 })), colour, dashed: true, label: 'repeated (the next turn)' },
    ]
  }, [view, start, forward, reverse, lo360, c0, c1])
  if (!lines.length) return null
  const W = 640, H = 270, L = 46, B = 34, T = 14, R = 14
  const both720 = view === '720' && forward.length > 0 && reverse.length > 0
  const x0 = view === '360' ? lo360 : both720 ? -360 : 0
  const x1 = x0 + (view === '360' ? 360 : 720)
  const emax = Math.max(1, ...lines.flatMap((l) => l.pts.map((p) => p.e)))
  const top = emax <= 5 ? Math.ceil(emax) : Math.ceil(emax / 5) * 5
  const x = (v: number) => L + ((Math.min(Math.max(v, x0), x1) - x0) / (x1 - x0)) * (W - L - R)
  const y = (e: number) => T + (1 - e / top) * (H - T - B)
  const yt = Array.from({ length: 6 }, (_, i) => (top / 5) * i)
  const ticks = view === '360'
    ? [x0, ...Array.from({ length: 7 }, (_, i) => Math.ceil(x0 / 60) * 60 + i * 60).filter((v) => v > x0 + 15 && v < x1 - 15), x1]
    : Array.from({ length: 9 }, (_, i) => x0 + i * 90)
  // the dihedral at that point, with a real minus sign
  const tickLabel = (v: number) => degLabel(view === '360' ? v : both720 ? start + v : start + (onlyReverse ? -v : v))
  const ts = s.tsAngle
  const tsX = view === '360' && ts !== undefined ? ts + Math.round((lo360 + 180 - ts) / 360) * 360 : undefined
  return (
    <Box>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: 'block', maxHeight: 360, margin: '0 auto' }} role="img" aria-label="Energy against the dihedral angle">
        {view === '720' && <rect x={x(both720 ? -360 : 360)} y={T} width={x(both720 ? 0 : 720) - x(both720 ? -360 : 360)} height={H - T - B} fill="var(--mantine-color-gray-light)" opacity={0.5} />}
        {both720 && <text x={x(0)} y={T + 10} fontSize="10" textAnchor="middle" fill="var(--mantine-color-dimmed)">start</text>}
        {yt.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--mantine-color-default-border)" strokeWidth={0.7} />
            <text x={L - 6} y={y(v) + 4} fontSize="10" textAnchor="end" fill="var(--mantine-color-dimmed)">{Number(v.toFixed(1))}</text>
          </g>
        ))}
        {ticks.map((v) => (
          <g key={v}>
            <line x1={x(v)} x2={x(v)} y1={T} y2={H - B} stroke="var(--mantine-color-default-border)" strokeWidth={0.5} strokeDasharray="2 3" />
            <text x={x(v)} y={H - B + 14} fontSize="10" textAnchor="middle" fill="var(--mantine-color-dimmed)">{tickLabel(v)}</text>
          </g>
        ))}
        <text x={(L + W - R) / 2} y={H - 4} fontSize="10" textAnchor="middle" fill="var(--mantine-color-dimmed)">{view === '360' ? 'dihedral' : both720 ? 'dihedral: ← reverse sweep · start · forward sweep →' : 'dihedral along the sweep (720°)'}</text>
        <text x={12} y={T + (H - T - B) / 2} fontSize="10" fill="var(--mantine-color-dimmed)" transform={`rotate(-90 12 ${T + (H - T - B) / 2})`} textAnchor="middle">kcal/mol</text>
        {s.barrier !== undefined && s.barrier > 0 && (
          <g>
            <line x1={L} x2={W - R} y1={y(s.barrier)} y2={y(s.barrier)} stroke="var(--mantine-color-red-5)" strokeDasharray="5 4" strokeWidth={1} />
            <text x={W - R - 4} y={y(s.barrier) - 4} fontSize="10" textAnchor="end" fill="var(--mantine-color-red-6)">ΔE‡ {s.barrier} kcal/mol</text>
          </g>
        )}
        {tsX !== undefined && <line x1={x(tsX)} x2={x(tsX)} y1={T} y2={H - B} stroke="var(--mantine-color-red-5)" strokeWidth={1} opacity={0.6} />}
        {lines.map((l, k) => (
          <g key={k}>
            <path d={l.pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.x).toFixed(1)},${y(p.e).toFixed(1)}`).join(' ')} fill="none" stroke={l.colour} strokeWidth={2.2} strokeLinejoin="round" strokeDasharray={l.dashed ? '6 4' : l.colour === c1 && pal.style(1).dash ? dashArray(pal.style(1).dash, 2.2) : undefined} opacity={l.dashed ? 0.6 : 1} />
            {!l.dashed && l.pts.map((p, i) => (
              <circle key={i} cx={x(p.x)} cy={y(p.e)} r={2.4} fill={l.colour}><title>{`${l.label}: ${degLabel(p.angle)}, ${p.e.toFixed(2)} kcal/mol`}</title></circle>
            ))}
          </g>
        ))}
      </svg>
      <Group gap="md" justify="center">
        {lines.map((l, k) => (
          <Group key={k} gap={6}>
            <svg width={22} height={8}><line x1={0} x2={22} y1={4} y2={4} stroke={l.colour} strokeWidth={2.4} strokeDasharray={l.dashed ? '5 3' : l.colour === c1 && pal.style(1).dash ? dashArray(pal.style(1).dash, 2) : undefined} /></svg>
            <Text size="xs" c="dimmed">{l.label}</Text>
          </Group>
        ))}
      </Group>
    </Box>
  )
}
