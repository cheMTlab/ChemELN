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
import { degLabel, type Direction, pointsFor, RotationSettings, STEPS, SweepCurve, type Sweeps, unwrap } from './rotationView'

export { type Direction, pointsFor }

export type SweepPoint = { angle: number; energy_eh: number }
export type RotationStudy = { workflow: string; sweep: 'forward' | 'back'; gs: number; ts: number; done: boolean }
export type Rotation = {
  direction: Direction; forward: SweepPoint[]; back: SweepPoint[]; back_status: string | null
  summary?: ScanResult; min_eh?: number; hysteresis_kcal?: number; ts_barrier_kcal?: number
  start?: number; back_start?: number | null
  scan_id?: string; back_id?: string | null; studies?: RotationStudy[]
}

const KCAL = 627.509474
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

/** Step and direction of the rotation scan (Find a TS, last steps and Edit and re-run): the
 * rotational-barrier tool's settings, plus what the search does next. */
export function RotationOptions(props: {
  step: string; setStep: (s: string) => void; direction: Direction; setDirection: (d: Direction) => void; now?: number | null
}) {
  return (
    <Stack gap={4}>
      <RotationSettings {...props} />
      <Text size="xs" c="dimmed">Then you label the ground states and transition states on the curve, and each is optimised with frequencies. No complex, product or IRC for a rotation.</Text>
    </Stack>
  )
}

/** A sweep's measured angles, unwrapped and moved by whole turns to run on from `start`. */
function sweepPts(sweep: SweepPoint[], start: number, kcal: (p: SweepPoint) => number) {
  const a = unwrap(sweep.map((p) => p.angle))
  const k = a.length ? Math.round((start - a[0]) / 360) * 360 : 0
  return sweep.map((p, i) => ({ angle: a[i] + k, energy: kcal(p) }))
}

/** The search's sweeps in the rotational-barrier tool's form. Older searches started forwards
 * at −180° (or backwards at +180°) and the backward sweep at +180°: the same angle, a turn apart. */
export function toSweeps(rot: Rotation, tsAngle?: number): Sweeps {
  const all = [...rot.forward, ...rot.back]
  const e0 = rot.min_eh ?? (all.length ? Math.min(...all.map((p) => p.energy_eh)) : 0)
  const kcal = (p: SweepPoint) => (p.energy_eh - e0) * KCAL
  const start = rot.start ?? (rot.direction === 'reverse' ? 180 : -180)
  const first = sweepPts(rot.forward, start, kcal)
  const back = sweepPts(rot.back, start, kcal)
  const reverseOnly = rot.direction === 'reverse'
  return {
    direction: rot.direction, start,
    forward: reverseOnly ? [] : first,
    reverse: reverseOnly ? first : back,
    barrier: rot.summary?.barrier_kcal, tsAngle,
  }
}

/** Energy against the dihedral, drawn as in the rotational-barrier tool. */
export function RotationCurve({ rot, view, tsAngle }: { rot: Rotation; view: '360' | '720'; tsAngle?: number }) {
  const s = useMemo(() => toSweeps(rot, tsAngle), [rot, tsAngle])
  return <SweepCurve s={s} view={view} />
}

/** The result of a rotation search: the curve, then the ground states and TSs the user picks on
 * it (each optimised), then the rough estimate from the scan alone. A TS optimised directly from
 * a scan point (a re-run) is shown too. */
export function RotationResult({ rot, tsXyz, g98, tsFreq, tsOk, name, running, finder }: {
  rot: Rotation; tsXyz?: string; g98?: string; tsFreq?: number; tsOk: boolean; name: string; running: boolean; finder?: string
}) {
  const [view, setView] = useState<'360' | '720'>('360')
  const both = rot.direction === 'both'
  const h = rot.hysteresis_kcal
  const profile = (
    <Card withBorder radius="lg" padding="sm" style={tsXyz ? { gridColumn: 'span 2' } : undefined}>
      <Group justify="space-between" mb={4} wrap="wrap">
        <Text fw={600}>Rotational profile</Text>
        <SegmentedControl size="xs" value={view} onChange={(v) => setView(v as '360' | '720')}
          data={[{ value: '360', label: both ? '360° (overlaid)' : '360°' }, { value: '720', label: both ? '720° (backward + forward)' : '720°' }]} />
      </Group>
      <RotationCurve rot={rot} view={view} tsAngle={rot.summary?.ts_angle} />
      {both && rot.back_status && rot.back_status !== 'done' && rot.back_status !== 'failed' && <Text size="xs" c="dimmed" mt={4}>The backward sweep is running…</Text>}
      {both && rot.back_status === 'failed' && <Text size="xs" c="orange" mt={4}>The backward sweep failed: only the forward curve is shown.</Text>}
      {h != null && (
        <Text size="xs" mt={4} c={h > 1 ? 'orange' : 'teal'}>
          {h > 1
            ? `Hysteresis: forward and backward differ by up to ${h} kcal/mol. The relaxed scan followed different conformations (another group turned or got stuck). Pick the ground states and TSs on the lower curve, or look at the frames where they part, or start from another conformer.`
            : `No hysteresis: forward and backward agree within ${Math.max(h, 0.1).toFixed(1)} kcal/mol.`}
        </Text>
      )}
    </Card>
  )
  return (
    <Stack gap="sm">
      {tsXyz ? (
        <SimpleGrid cols={{ base: 1, lg: 3 }} spacing="sm">
          {profile}
          <Card withBorder radius="lg" padding="sm">
            <Text fw={600} mb={4} c={!tsOk && !running ? 'orange' : undefined}>Rotational TS (from the scan point you chose)</Text>
            {g98 ? <ModeViewer xyz={tsXyz} g98={g98} height={230} name={`${name} TS`} /> : <Viewer3D xyz={tsXyz} height={230} name={`${name} TS`} />}
            {tsOk && (
              <Group gap="xs" mt={6}>
                {tsFreq != null && <Badge variant="light" color="teal">{Math.abs(tsFreq).toFixed(0)}i cm⁻¹</Badge>}
                {rot.ts_barrier_kcal != null && <Badge variant="light" color="red">ΔE‡ {rot.ts_barrier_kcal} kcal/mol (optimised TS)</Badge>}
              </Group>
            )}
          </Card>
        </SimpleGrid>
      ) : profile}
      {rot.scan_id && !running && <RotationStudies rot={rot} finder={finder} />}
      {rot.summary && (
        <Paper withBorder radius="lg" p="sm">
          <Text size="sm" fw={600}>Rough estimate from the scan alone</Text>
          <Text size="xs" c="dimmed" mb="xs">Scan points are not optimised structures (no frequencies, the dihedral held). Use the ground states and transition states you optimise above for the barriers.</Text>
          <ScanSummary r={rot.summary} />
        </Paper>
      )}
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
      <Table.ScrollContainer minWidth={420}>
      <Table fz="xs" verticalSpacing={3} withRowBorders={false}>
        <Table.Thead>
          <Table.Tr><Table.Th>Transition state</Table.Th><Table.Th>From the minimum at</Table.Th><Table.Th ta="right">ΔE‡</Table.Th><Table.Th ta="right">ΔG‡ (quasi-harmonic)</Table.Th></Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.flatMap((b) => b.sides.map((sd, k) => (
            <Table.Tr key={`${b.ts}-${sd.gs}`}>
              <Table.Td>{k === 0 && <Text span size="xs" fw={600} c={b.ok ? undefined : 'orange'}>{degLabel(b.angle)} (point {b.ts}){b.ok ? '' : ' · not a clean TS'}</Text>}</Table.Td>
              <Table.Td>{degLabel(sd.angle)} (point {sd.gs})</Table.Td>
              <Table.Td ta="right" ff="ui-monospace, Menlo, monospace">{sd.dE.toFixed(2)}</Table.Td>
              <Table.Td ta="right" ff="ui-monospace, Menlo, monospace">{sd.dG.toFixed(2)}</Table.Td>
            </Table.Tr>
          )))}
        </Table.Tbody>
      </Table>
      </Table.ScrollContainer>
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
        <Text fw={600}>Ground states and transition states: pick them on the curve</Text>
        {rot.back_id && (
          <SegmentedControl size="xs" value={sweep} onChange={(v) => setSweep(v as 'forward' | 'back')}
            data={[{ value: 'forward', label: rot.direction === 'reverse' ? 'reverse sweep' : 'forward sweep' }, { value: 'back', label: 'backward sweep' }]} />
        )}
      </Group>
      <Text size="xs" c="dimmed" mb="xs">Nothing is chosen for you. Click points of the scan and label them ground state (a minimum, a rotamer) or transition state (a top): each one is optimised on its own with frequencies (ground states must come out as minima, TSs with one imaginary mode), and the barriers between them are given as ΔE‡, ΔH‡, ΔG‡ with the half-life.</Text>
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
