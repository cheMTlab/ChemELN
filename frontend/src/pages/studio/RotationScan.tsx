/** Find a TS, rotation around a bond: the scan settings (step, direction) and the result, shown
 * as in the rotational-barrier tool: the curve (forward and backward sweeps, 360° or 720°), the
 * barrier with half-life and atropisomer class, and the rotational TS. */
import { Badge, Box, Button, Card, Group, Paper, SegmentedControl, SimpleGrid, Stack, Table, Text } from '@mantine/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'

import { api } from '../../api/client'
import type { ComputeJob, ScanResult } from '../../api/modules'
import { ScanSummary } from './RotationBarrier'
import { ScanStudy, StudyResults } from './Study'
import type { Vec } from './rxngeom'
import Viewer3D, { ModeViewer } from './Viewer3D'

export type Direction = 'forward' | 'reverse' | 'both'
export type SweepPoint = { angle: number; energy_eh: number }
export type RotationStudy = { workflow: string; sweep: 'forward' | 'back'; gs: number; ts: number; done: boolean }
export type Rotation = {
  direction: Direction; forward: SweepPoint[]; back: SweepPoint[]; back_status: string | null
  summary?: ScanResult; min_eh?: number; hysteresis_kcal?: number; ts_barrier_kcal?: number
  scan_id?: string; back_id?: string | null; studies?: RotationStudy[]
}

const KCAL = 627.509474
export const STEPS = ['5', '10', '15', '30']
/** Scan points for a full turn in `step`° steps (both ends included). */
export const pointsFor = (step: number) => Math.round(360 / step) + 1
export const stepOf = (points?: number | null) => {
  const s = points && points > 1 ? Math.round(360 / (points - 1)) : 10
  return STEPS.includes(String(s)) ? String(s) : '10'
}

export function dihedralDeg(p0: Vec, p1: Vec, p2: Vec, p3: Vec): number {
  const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
  const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const b0 = sub(p0, p1), b1 = sub(p2, p1), b2 = sub(p3, p2)
  const n = Math.hypot(...b1) || 1
  const u: Vec = [b1[0] / n, b1[1] / n, b1[2] / n]
  const v = sub(b0, u.map((x) => x * dot(b0, u)) as Vec)
  const w = sub(b2, u.map((x) => x * dot(b2, u)) as Vec)
  return (Math.atan2(dot(cross(u, v), w), dot(v, w)) * 180) / Math.PI
}

/** Step and direction of the rotation scan (Find a TS, last steps and Edit and re-run). */
export function RotationOptions({ step, setStep, direction, setDirection, now }: {
  step: string; setStep: (s: string) => void; direction: Direction; setDirection: (d: Direction) => void; now?: number | null
}) {
  const n = pointsFor(Number(step))
  return (
    <Card withBorder padding="sm" radius="md">
      <Group justify="space-between" mb={6}>
        <Text size="sm" fw={600}>Rotation scan</Text>
        {now != null && <Badge variant="light" style={{ textTransform: 'none' }}>now {now.toFixed(0)}°</Badge>}
      </Group>
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
        <div>
          <Text size="xs" c="dimmed" mb={4}>Step</Text>
          <SegmentedControl size="xs" fullWidth value={step} onChange={setStep} data={STEPS.map((v) => ({ value: v, label: `${v}°` }))} />
        </div>
        <div>
          <Text size="xs" c="dimmed" mb={4}>Direction</Text>
          <SegmentedControl size="xs" fullWidth value={direction} onChange={(v) => setDirection(v as Direction)}
            data={[{ value: 'forward', label: '+ forward' }, { value: 'reverse', label: '− reverse' }, { value: 'both', label: 'both' }]} />
        </div>
      </SimpleGrid>
      <Text size="xs" c="dimmed" mt={6}>
        {direction === 'forward' ? `−180° → +180° in +${step}° steps` : direction === 'reverse' ? `+180° → −180° in −${step}° steps` : `−180° → +180°, then back to −180° (−${step}° steps) from where it ended: the two curves show hysteresis`}
        {` · ${direction === 'both' ? 2 * n : n} constrained optimisations. The TS is optimised from the top of the easier way round; no complex, product or IRC for a rotation.`}
      </Text>
    </Card>
  )
}

/** Measured angles of a sweep, unwrapped so they run continuously from `start`. */
function unwrap(sweep: SweepPoint[], start: number): number[] {
  let prev = start
  return sweep.map((p) => {
    let a = p.angle
    while (a - prev > 180) a -= 360
    while (prev - a > 180) a += 360
    prev = a
    return a
  })
}

type Line = { pts: { x: number; e: number; angle: number }[]; colour: string; dashed?: boolean; label: string }

/** Energy against the dihedral: forward and backward overlaid on 360°, or the whole sweep on 720°. */
export function RotationCurve({ rot, view, tsAngle }: { rot: Rotation; view: '360' | '720'; tsAngle?: number }) {
  const lines = useMemo<Line[]>(() => {
    const all = [...rot.forward, ...rot.back]
    if (!all.length) return []
    const e0 = rot.min_eh ?? Math.min(...all.map((p) => p.energy_eh))
    const kcal = (p: SweepPoint) => (p.energy_eh - e0) * KCAL
    const fStart = rot.direction === 'reverse' ? 180 : -180
    const fa = unwrap(rot.forward, fStart)
    const ba = unwrap(rot.back, 180)
    const fwdLabel = rot.direction === 'reverse' ? 'reverse (+180° → −180°)' : 'forward (−180° → +180°)'
    const BLUE = 'var(--mantine-color-blue-6)', ORANGE = 'var(--mantine-color-orange-6)'
    if (view === '360') {
      return [
        { pts: rot.forward.map((p, i) => ({ x: fa[i], e: kcal(p), angle: fa[i] })), colour: BLUE, label: fwdLabel },
        ...(rot.back.length ? [{ pts: rot.back.map((p, i) => ({ x: ba[i], e: kcal(p), angle: ba[i] })), colour: ORANGE, label: 'backward (+180° → −180°)' }] : []),
      ]
    }
    // 720°: the distance turned. Both ways: forward, then back. One way: the turn and its repeat.
    const sign = rot.direction === 'reverse' ? -1 : 1
    const first = rot.forward.map((p, i) => ({ x: (fa[i] - fStart) * sign, e: kcal(p), angle: fa[i] }))
    if (rot.back.length) {
      const off = first.length ? first[first.length - 1].x : 360
      return [
        { pts: first, colour: BLUE, label: fwdLabel },
        { pts: rot.back.map((p, i) => ({ x: off + (180 - ba[i]), e: kcal(p), angle: ba[i] })), colour: ORANGE, label: 'then backward' },
      ]
    }
    return [
      { pts: first, colour: BLUE, label: 'the turn' },
      { pts: first.map((p) => ({ ...p, x: p.x + 360 })), colour: BLUE, dashed: true, label: 'repeated (the next turn)' },
    ]
  }, [rot, view])
  if (!lines.length) return null
  const W = 640, H = 270, L = 46, B = 34, T = 14, R = 14
  const xs = lines.flatMap((l) => l.pts.map((p) => p.x))
  const x0 = view === '360' ? -180 : 0, x1 = view === '360' ? 180 : 720
  const lo = Math.min(x0, ...xs), hi = Math.max(x1, ...xs)
  const emax = Math.max(1, ...lines.flatMap((l) => l.pts.map((p) => p.e)))
  const top = emax <= 5 ? Math.ceil(emax) : Math.ceil(emax / 5) * 5
  const x = (v: number) => L + ((v - lo) / (hi - lo)) * (W - L - R)
  const y = (e: number) => T + (1 - e / top) * (H - T - B)
  const yt = Array.from({ length: 6 }, (_, i) => (top / 5) * i)
  const tickStep = view === '360' ? 60 : 90
  const ticks = Array.from({ length: Math.floor((x1 - x0) / tickStep) + 1 }, (_, i) => x0 + i * tickStep)
  const sign = rot.direction === 'reverse' ? -1 : 1
  const tickLabel = (v: number) => {
    // the dihedral at that point (on 720°: of the sweep), with a real minus sign
    const start = rot.direction === 'reverse' ? 180 : -180
    const raw = view === '360' ? v : rot.back.length && v > 360 ? 180 - (v - 360) : start + sign * v
    const a = ((raw + 180) % 360 + 360) % 360 - 180
    return a === -180 ? '±180°' : `${a < 0 ? '−' : ''}${Math.abs(a)}°`
  }
  const barrier = rot.summary?.barrier_kcal
  return (
    <Box>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: 'block' }} role="img" aria-label="Energy against the dihedral angle">
        {view === '720' && <rect x={x(360)} y={T} width={x(720) - x(360)} height={H - T - B} fill="var(--mantine-color-gray-light)" opacity={0.5} />}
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
        <text x={(L + W - R) / 2} y={H - 4} fontSize="10" textAnchor="middle" fill="var(--mantine-color-dimmed)">{view === '360' ? 'dihedral' : 'dihedral along the sweep (720°)'}</text>
        <text x={12} y={T + (H - T - B) / 2} fontSize="10" fill="var(--mantine-color-dimmed)" transform={`rotate(-90 12 ${T + (H - T - B) / 2})`} textAnchor="middle">kcal/mol</text>
        {barrier !== undefined && barrier > 0 && (
          <g>
            <line x1={L} x2={W - R} y1={y(barrier)} y2={y(barrier)} stroke="var(--mantine-color-red-5)" strokeDasharray="5 4" strokeWidth={1} />
            <text x={W - R - 4} y={y(barrier) - 4} fontSize="10" textAnchor="end" fill="var(--mantine-color-red-6)">ΔE‡ {barrier} kcal/mol</text>
          </g>
        )}
        {view === '360' && tsAngle !== undefined && <line x1={x(tsAngle)} x2={x(tsAngle)} y1={T} y2={H - B} stroke="var(--mantine-color-red-5)" strokeWidth={1} opacity={0.6} />}
        {lines.map((l, k) => (
          <g key={k}>
            <path d={l.pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.x).toFixed(1)},${y(p.e).toFixed(1)}`).join(' ')} fill="none" stroke={l.colour} strokeWidth={2.2} strokeLinejoin="round" strokeDasharray={l.dashed ? '6 4' : undefined} opacity={l.dashed ? 0.6 : 1} />
            {!l.dashed && l.pts.map((p, i) => (
              <circle key={i} cx={x(p.x)} cy={y(p.e)} r={2.4} fill={l.colour}><title>{`${l.label}: ${p.angle.toFixed(0)}°, ${p.e.toFixed(2)} kcal/mol`}</title></circle>
            ))}
          </g>
        ))}
      </svg>
      <Group gap="md" justify="center">
        {lines.map((l, k) => (
          <Group key={k} gap={6}>
            <svg width={22} height={8}><line x1={0} x2={22} y1={4} y2={4} stroke={l.colour} strokeWidth={2.4} strokeDasharray={l.dashed ? '5 3' : undefined} /></svg>
            <Text size="xs" c="dimmed">{l.label}</Text>
          </Group>
        ))}
      </Group>
    </Box>
  )
}

/** The result of a rotation search: curve, barrier and kinetics, and the rotational TS. */
export function RotationResult({ rot, tsXyz, g98, tsFreq, tsOk, name, running, finder }: {
  rot: Rotation; tsXyz?: string; g98?: string; tsFreq?: number; tsOk: boolean; name: string; running: boolean; finder?: string
}) {
  const [view, setView] = useState<'360' | '720'>('360')
  const both = rot.direction === 'both'
  const h = rot.hysteresis_kcal
  return (
    <Stack gap="sm">
      <SimpleGrid cols={{ base: 1, lg: 3 }} spacing="sm">
        <Card withBorder radius="lg" padding="sm" style={{ gridColumn: 'span 2' }}>
          <Group justify="space-between" mb={4} wrap="wrap">
            <Text fw={600}>Rotational profile</Text>
            <SegmentedControl size="xs" value={view} onChange={(v) => setView(v as '360' | '720')}
              data={[{ value: '360', label: both ? '360° (overlaid)' : '360°' }, { value: '720', label: both ? '720° (forward + back)' : '720°' }]} />
          </Group>
          <RotationCurve rot={rot} view={view} tsAngle={rot.summary?.ts_angle} />
          {both && rot.back_status && rot.back_status !== 'done' && rot.back_status !== 'failed' && <Text size="xs" c="dimmed" mt={4}>The backward sweep is running…</Text>}
          {both && rot.back_status === 'failed' && <Text size="xs" c="orange" mt={4}>The backward sweep failed: only the forward curve is shown.</Text>}
          {h != null && (
            <Text size="xs" mt={4} c={h > 1 ? 'orange' : 'teal'}>
              {h > 1
                ? `Hysteresis: forward and backward differ by up to ${h} kcal/mol. The relaxed scan followed different conformations (another group turned or got stuck); the barrier uses the lower curve. Look at the frames where they part, or start from another conformer.`
                : `No hysteresis: forward and backward agree within ${Math.max(h, 0.1).toFixed(1)} kcal/mol.`}
            </Text>
          )}
        </Card>
        <Card withBorder radius="lg" padding="sm">
          <Text fw={600} mb={4} c={tsXyz && !tsOk && !running ? 'orange' : undefined}>Rotational TS</Text>
          {tsXyz ? (g98 ? <ModeViewer xyz={tsXyz} g98={g98} height={230} name={`${name} TS`} /> : <Viewer3D xyz={tsXyz} height={230} name={`${name} TS`} />) : <Text size="sm" c="dimmed">{running ? 'Optimising from the top of the barrier…' : 'None found.'}</Text>}
          {tsOk && (
            <Group gap="xs" mt={6}>
              {tsFreq != null && <Badge variant="light" color="teal">{Math.abs(tsFreq).toFixed(0)}i cm⁻¹</Badge>}
              {rot.ts_barrier_kcal != null && <Badge variant="light" color="red">ΔE‡ {rot.ts_barrier_kcal} kcal/mol (optimised TS)</Badge>}
            </Group>
          )}
        </Card>
      </SimpleGrid>
      {rot.summary && (
        <Paper withBorder radius="lg" p="sm">
          <ScanSummary r={rot.summary} />
        </Paper>
      )}
      {rot.scan_id && <RotationStudies rot={rot} finder={finder} />}
    </Stack>
  )
}

type Thermo = { e_elec: number; g: number; g_qh: number }
export type StudyRowLite = { id: string; role: string; frame: number | null; status: string; imaginary: number | null; thermo: Thermo | null }
export type NeighbourBarrier = { ts: number; angle: number; ok: boolean; sides: { gs: number; angle: number; dE: number; dG: number }[] }

/** Each TS of a rotation against the minimum on either side of it along the dihedral (the next
 * labelled ground state going down in angle, and going up; the circle wraps round). Angles in
 * degrees; energies in kcal/mol, ΔG quasi-harmonic. */
export function neighbourBarriers(rows: StudyRowLite[], angleOf: (frame: number) => number | undefined): NeighbourBarrier[] {
  const pts = rows
    .filter((r) => r.status === 'done' && r.thermo && r.frame != null && angleOf(r.frame) != null)
    .map((r) => ({ r, a: ((angleOf(r.frame!)! + 180) % 360 + 360) % 360 - 180 }))
    .sort((x, y) => x.a - y.a)
  const gs = pts.filter((p) => p.r.role === 'gs')
  if (!gs.length) return []
  return pts.filter((p) => p.r.role === 'ts').map((t) => {
    const below = [...gs].reverse().find((g) => g.a < t.a) ?? gs[gs.length - 1]
    const above = gs.find((g) => g.a > t.a) ?? gs[0]
    const sides = (below === above ? [below] : [below, above]).map((g) => ({
      gs: g.r.frame!, angle: g.a,
      dE: (t.r.thermo!.e_elec - g.r.thermo!.e_elec) * KCAL,
      dG: (t.r.thermo!.g_qh - g.r.thermo!.g_qh) * KCAL,
    }))
    return { ts: t.r.frame!, angle: t.a, ok: t.r.imaginary === 1, sides }
  })
}

const deg = (a: number) => `${a < 0 ? '−' : ''}${Math.abs(Math.round(a))}°`

/** The barriers of a study, each TS from the minima next to it. */
function NeighbourTable({ workflow, scanId }: { workflow: string; scanId: string }) {
  const study = useQuery({
    queryKey: ['study-neighbours', workflow],
    queryFn: () => api<{ rows: StudyRowLite[]; complete: boolean }>(`/api/chem/studies/${workflow}/`),
    refetchInterval: (q) => ((q.state.data as { complete?: boolean } | undefined)?.complete ? false : 5000),
  })
  const scan = useQuery({ queryKey: ['compute-job', scanId], queryFn: () => api<ComputeJob>(`/api/compute-jobs/${scanId}/`), staleTime: 60_000 })
  const rows = useMemo(() => {
    const ens = scan.data?.ensemble ?? []
    return study.data ? neighbourBarriers(study.data.rows, (f) => ens[f]?.angle ?? undefined) : []
  }, [study.data, scan.data])
  if (!rows.length) return null
  return (
    <Box>
      <Text size="sm" fw={600} mb={2}>Each barrier from the minimum next to it</Text>
      <Table fz="xs" verticalSpacing={3} withRowBorders={false}>
        <Table.Thead>
          <Table.Tr><Table.Th>Transition state</Table.Th><Table.Th>From the minimum at</Table.Th><Table.Th ta="right">ΔE‡</Table.Th><Table.Th ta="right">ΔG‡ (quasi-harmonic)</Table.Th></Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.flatMap((b) => b.sides.map((sd, k) => (
            <Table.Tr key={`${b.ts}-${sd.gs}`}>
              <Table.Td>{k === 0 && <Text span size="xs" fw={600} c={b.ok ? undefined : 'orange'}>{deg(b.angle)} (point {b.ts}){b.ok ? '' : ' · not a clean TS'}</Text>}</Table.Td>
              <Table.Td>{deg(sd.angle)} (point {sd.gs})</Table.Td>
              <Table.Td ta="right" ff="ui-monospace, Menlo, monospace">{sd.dE.toFixed(2)}</Table.Td>
              <Table.Td ta="right" ff="ui-monospace, Menlo, monospace">{sd.dG.toFixed(2)}</Table.Td>
            </Table.Tr>
          )))}
        </Table.Tbody>
      </Table>
      <Text size="10px" c="dimmed">kcal/mol. The minima on either side are the nearest ground states you labelled going down and going up in angle (the circle wraps round): the barrier to turn that way out of that rotamer.</Text>
    </Box>
  )
}

/** Several barriers at once: ground states and TSs picked on a sweep (as in the rotational-barrier
 * tool), each optimised (opt + freq, P-RFO + freq) and compared as ΔE‡, ΔH‡, ΔG‡. */
export function RotationStudies({ rot, finder }: { rot: Rotation; finder?: string }) {
  const qc = useQueryClient()
  const [sweep, setSweep] = useState<'forward' | 'back'>('forward')
  const id = sweep === 'back' && rot.back_id ? rot.back_id : rot.scan_id!
  const job = useQuery({ queryKey: ['compute-job', id], queryFn: () => api<ComputeJob>(`/api/compute-jobs/${id}/`), staleTime: 60_000 })
  const studies = rot.studies ?? []
  const [open, setOpen] = useState<string | null>(null)
  const shown = open ?? studies[0]?.workflow ?? null
  const label = (w: RotationStudy) => `${w.gs} GS + ${w.ts} TS${rot.back_id ? (w.sweep === 'back' ? ' · backward' : ' · forward') : ''}${w.done ? '' : ' …'}`
  return (
    <Card withBorder radius="lg" padding="sm">
      <Group justify="space-between" mb={4} wrap="wrap">
        <Text fw={600}>Several barriers: pick ground states and transition states</Text>
        {rot.back_id && (
          <SegmentedControl size="xs" value={sweep} onChange={(v) => setSweep(v as 'forward' | 'back')}
            data={[{ value: 'forward', label: rot.direction === 'reverse' ? 'reverse sweep' : 'forward sweep' }, { value: 'back', label: 'backward sweep' }]} />
        )}
      </Group>
      <Text size="xs" c="dimmed" mb="xs">A rotation can have several minima (rotamers) and several tops. Label any points of the scan: each one is optimised on its own, and all the barriers between them are compared with frequencies (ΔE‡, ΔH‡, ΔG‡ and half-life). This runs beside the search.</Text>
      {job.data && <ScanStudy key={id} job={job.data} onStarted={(wf) => { setOpen(wf); if (finder) qc.invalidateQueries({ queryKey: ['finder', finder] }) }} />}
      {shown && (
        <Stack gap="xs" mt="sm">
          {studies.length > 0 && (
            <Group gap={6}>
              <Text size="sm" fw={600}>Barrier studies</Text>
              {studies.map((w) => (
                <Button key={w.workflow} size="compact-xs" variant={w.workflow === shown ? 'filled' : 'light'} color="orange" onClick={() => setOpen(w.workflow)}>{label(w)}</Button>
              ))}
            </Group>
          )}
          <NeighbourTable key={`n-${shown}`} workflow={shown}
            scanId={(studies.find((w) => w.workflow === shown)?.sweep ?? sweep) === 'back' && rot.back_id ? rot.back_id : rot.scan_id!} />
          <StudyResults key={shown} workflow={shown} />
        </Stack>
      )}
    </Card>
  )
}
