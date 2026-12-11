/** Rotational barriers: pick a bond, get a relaxed scan (MMFF94 in seconds, or xtb as a job). */
import { Alert, Badge, Box, Button, Group, NumberInput, Paper, SegmentedControl, Select, SimpleGrid, Stack, Text } from '@mantine/core'
import { IconPlayerPlay, IconRotate } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { post } from '../../api/client'
import type { ScanResult } from '../../api/modules'
import { notifyError, notifyOk } from '../../components/pickers'
import { responsiveSvg } from '../../components/svg'
import type { Locked } from './locked'
import { type Direction, type Pt, pointsFor, RotationSettings, SweepCurve, type Sweeps, sweepRanges, unwrap, xyzDihedral } from './rotationView'
import { Refs } from './Refs'

type Dihedral = { atoms: number[]; bond: number[]; label: string; kind: string }

export function halfLife(s: number) {
  if (!isFinite(s)) return '—'
  const units: [number, string][] = [[3.156e7, 'years'], [86400, 'days'], [3600, 'h'], [60, 'min'], [1, 's'], [1e-3, 'ms'], [1e-6, 'µs'], [1e-9, 'ns']]
  if (s > 3.156e7 * 1000) return '> 1000 years'
  for (const [f, u] of units) if (s >= f) return `${(s / f).toPrecision(2)} ${u}`
  return '< 1 ns'
}

// --- kinetics from a barrier (ΔG‡ in kcal/mol) ---------------------------------------------
const KB = 1.380649e-23, HP = 6.62607015e-34, RK = 1.987204e-3
/** Eyring rate constant (1/s) at temperature T (K). */
export function eyringK(dg: number, T: number) {
  return (KB * T / HP) * Math.exp(-dg / (RK * T))
}
/** Coalescence temperature (K) for two exchanging NMR signals Δν (Hz) apart:
 * ΔG‡ = 4.575e-3 · Tc · (9.97 + log10(Tc/Δν)) kcal/mol, solved by bisection. */
export function coalescenceK(dg: number, dnu: number) {
  const f = (T: number) => 4.575e-3 * T * (9.97 + Math.log10(T / dnu)) - dg
  let lo = 50, hi = 1500
  if (f(lo) > 0) return lo
  if (f(hi) < 0) return hi
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (f(mid) > 0) hi = mid; else lo = mid }
  return (lo + hi) / 2
}

function Conditions({ dg }: { dg: number }) {
  const [tC, setTC] = useState<number | ''>(80)
  const [hours, setHours] = useState<number | ''>(16)
  const [dnu, setDnu] = useState<number | ''>(20)
  const T = Number(tC === '' ? 25 : tC) + 273.15
  const k = eyringK(dg, T)
  const eeLeft = Math.exp(-2 * k * Number(hours || 0) * 3600) * 100
  const tc = coalescenceK(dg, Number(dnu || 20)) - 273.15
  const nmr = tc > 35 ? 'two sets of signals (separate rotamers)' : tc > 15 ? 'broad, coalescing signals' : 'one averaged set of signals'
  return (
    <Paper withBorder p="sm" radius="md">
      <Text size="sm" fw={600} mb={6}>Under your conditions</Text>
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
        <Stack gap={6}>
          <Group gap="xs" grow>
            <NumberInput size="xs" label="Temperature (°C)" value={tC} onChange={(x) => setTC(x === '' ? '' : Number(x))} />
            <NumberInput size="xs" label="Time (h)" min={0} value={hours} onChange={(x) => setHours(x === '' ? '' : Number(x))} />
          </Group>
          <Text size="sm">Half-life <b>{halfLife(Math.log(2) / k)}</b> at {tC === '' ? 25 : tC} °C.</Text>
          <Text size="sm" c={eeLeft > 98 ? 'teal' : eeLeft > 80 ? 'orange' : 'red'}>
            An enantiopure atropisomer keeps <b>{eeLeft >= 99.95 ? '> 99.9' : eeLeft < 0.1 ? '< 0.1' : eeLeft.toFixed(1)}% ee</b> after {hours || 0} h.
          </Text>
        </Stack>
        <Stack gap={6}>
          <NumberInput size="xs" label="NMR shift difference Δν (Hz)" description="e.g. 0.05 ppm at 400 MHz = 20 Hz" min={1} value={dnu} onChange={(x) => setDnu(x === '' ? '' : Number(x))} />
          <Text size="sm">Coalescence at about <b>{Math.round(tc)} °C</b>: at 25 °C expect {nmr}.</Text>
        </Stack>
      </SimpleGrid>
    </Paper>
  )
}

type QuickScan = ScanResult & {
  direction?: Direction; start_angle?: number; forward?: Pt[]; reverse?: Pt[]; hysteresis_kcal?: number
  sweep?: { angle: number; energy_eh: number }[]  // an xtb scan: every point in the order it ran
}
const KCAL = 627.509474

/** The sweeps of a scan, for the curve: the quick estimate gives them; an xtb scan gives its
 * points in the order they ran (forwards or backwards from where it started). */
export function toSweeps(r: QuickScan): Sweeps {
  const extra = { barrier: r.barrier_kcal, tsAngle: r.ts_angle }
  if (r.forward || r.reverse) {
    return { direction: r.direction ?? 'both', start: r.start_angle ?? 0, forward: r.forward ?? [], reverse: r.reverse ?? [], ...extra }
  }
  if (r.sweep?.length) {
    const ang = unwrap(r.sweep.map((p) => p.angle))
    const e0 = Math.min(...r.sweep.map((p) => p.energy_eh))
    const pts = r.sweep.map((p, i) => ({ angle: ang[i], energy: (p.energy_eh - e0) * KCAL }))
    const back = ang[ang.length - 1] < ang[0]
    return { direction: back ? 'reverse' : 'forward', start: ang[0], forward: back ? [] : pts, reverse: back ? pts : [], ...extra }
  }
  return { direction: 'forward', start: r.points[0]?.angle ?? -180, forward: r.points, reverse: [], ...extra }
}

export function ScanSummary({ r }: { r: ScanResult }) {
  const cls = r.barrier_kcal < 20 ? 'teal' : r.barrier_kcal < 30 ? 'orange' : 'red'
  return (
    <Stack gap="xs">
      <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="xs">
        {[
          ['Barrier', `${r.barrier_kcal} kcal/mol`],
          ['', `${r.barrier_kj} kJ/mol`],
          ['Half-life at 25 °C', halfLife(r.half_life_s_25C)],
          ['Transition state', `${r.ts_angle}°`],
        ].map(([k, v], i) => (
          <Paper key={i} p={8} radius="md" bg="#f5f5f7">
            <Text size="10px" c="dimmed">{k || 'Barrier'}</Text>
            <Text size="sm" fw={700} ff="ui-monospace, Menlo, monospace">{v}</Text>
          </Paper>
        ))}
      </SimpleGrid>
      <Group gap="xs">
        <Badge color={cls} variant="light">{r.class}</Badge>
        <Badge color="gray" variant="light">{r.method}</Badge>
      </Group>
      {r.full_rotation_kcal > r.barrier_kcal + 0.5 && (
        <Text size="xs" c="dimmed">The other way round costs {r.full_rotation_kcal} kcal/mol; the molecule takes the easier path.</Text>
      )}
      <Conditions dg={r.barrier_kcal} />
      <Text size="xs" c="dimmed">
        Minima at {r.minima.join('°, ')}°. Electronic energy used as ΔG‡ in the Eyring equation (no entropy, no solvent).
        {r.method !== 'GFN2-xTB' && ' MMFF94 tends to overestimate hindered biaryls and underestimate amides: confirm with xtb or DFT.'}
      </Text>
      <Refs ids={[...(r.method === 'GFN2-xTB' ? ['xtb', 'gfn2'] as const : ['etkdg', 'mmff'] as const), 'eyring', 'atropClass', 'coalescence']} />
    </Stack>
  )
}

export default function RotationBarrier({ molfile, xtbAvailable, external, locked }: { molfile: string; xtbAvailable: boolean; external?: ScanResult | null; locked?: Locked | null }) {
  const qc = useQueryClient()
  const [pick, setPick] = useState<string | null>(null)
  const [step, setStep] = useState('10')
  const [direction, setDirection] = useState<Direction>('both')
  const [view, setView] = useState<'360' | '720'>('360')
  const [shown, setShown] = useState<QuickScan | null>(null)
  const choices = useQuery({
    queryKey: ['dihedrals', molfile],
    queryFn: () => post<{ dihedrals: Dihedral[]; svg: string }>('/api/chem/dihedral-scan/', { structure: molfile }),
    enabled: !!molfile,
  })
  const list = choices.data?.dihedrals ?? []
  useEffect(() => { setPick(list.length ? '0' : null); setShown(null) }, [choices.data]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (external) setShown(external) }, [external])
  const chosen = pick !== null ? list[Number(pick)] : undefined
  // the angle as drawn: every sweep starts there (the studio's 3D geometry, atoms as drawn)
  const now = chosen && locked ? xyzDihedral(locked.xyz, chosen.atoms) : null
  const scan = useMutation({
    mutationFn: () => post<QuickScan>('/api/chem/dihedral-scan/', { structure: molfile, atoms: chosen!.atoms, step: Number(step), direction }),
    onSuccess: setShown,
    onError: notifyError,
  })
  const xtb = useMutation({
    mutationFn: async () => {
      // one xtb job per sweep, each from the drawn angle (both: two at once, 720° in all)
      const ranges = now != null ? sweepRanges(direction, now) : [{}]
      for (const range of ranges) {
        await post('/api/compute-jobs/', {
          kind: 'xtb_scan', title: `rotation ${chosen!.label}${ranges.length > 1 ? (range === ranges[0] ? ' (forward)' : ' (reverse)') : ''}`,
          // the studio's 3D geometry with its charge and multiplicity (a radical ion stays one);
          // its atoms follow the drawing, as the dihedral's do
          ...(locked ? { input_xyz: locked.xyz, smiles: locked.smiles } : { structure: molfile }),
          options: {
            dihedral: chosen!.atoms, scan_steps: pointsFor(Number(step)), ...range,
            ...(locked ? { charge: locked.charge, multiplicity: locked.mult, ...(locked.keep.length ? { keep_conformations: locked.keep } : {}) } : {}),
          },
        })
      }
      return ranges.length
    },
    onSuccess: (n) => { notifyOk(`xtb scan${n > 1 ? 's' : ''} queued: ${n > 1 ? 'they appear' : 'it appears'} under Your calculations`); qc.invalidateQueries({ queryKey: ['compute-jobs'] }) },
    onError: notifyError,
  })
  const svg = shown?.svg ?? choices.data?.svg
  const sweeps = shown ? toSweeps(shown) : null
  const both = !!sweeps && sweeps.forward.length > 0 && sweeps.reverse.length > 0
  const h = shown?.hysteresis_kcal
  return (
    // split by the tool's own width (it often sits in half the page), not the window's
    <SimpleGrid type="container" cols={{ base: 1, '820px': 2 }} spacing={{ base: 'md', '820px': 'lg' }}>
      <Stack gap="xs">
        {svg && <Box style={{ maxWidth: 420, overflow: 'hidden' }} dangerouslySetInnerHTML={{ __html: responsiveSvg(svg) }} />}
        {choices.isSuccess && !list.length && <Alert color="gray">No freely rotating bond in this structure.</Alert>}
        <Select
          label="Bond to rotate"
          data={list.map((d, i) => ({ value: String(i), label: `${d.label} · ${d.kind}` }))}
          description={chosen ? `Dihedral ${chosen.atoms.map((a) => a + 1).join('–')} (atom numbers as in the drawing)` : undefined}
          value={pick}
          onChange={setPick}
          allowDeselect={false}
        />
        <RotationSettings step={step} setStep={setStep} direction={direction} setDirection={setDirection} now={now} />
        {/* side by side when there is room, one under the other (full width) when not */}
        <Group gap="xs">
          <Button size="sm" style={{ flex: '1 1 170px' }} leftSection={<IconRotate size={15} />} onClick={() => scan.mutate()} loading={scan.isPending} disabled={!chosen}>MMFF94 estimate</Button>
          <Button size="sm" style={{ flex: '1 1 170px' }} variant="light" leftSection={<IconPlayerPlay size={14} />} onClick={() => xtb.mutate()} loading={xtb.isPending} disabled={!chosen || !xtbAvailable}>
            xtb (GFN2) scan
          </Button>
        </Group>
        {!xtbAvailable && <Text size="xs" c="dimmed">xtb is not installed on this server, so only the force-field estimate is available.</Text>}
      </Stack>
      <Stack gap="xs">
        {scan.isPending && <Text size="sm" c="dimmed">Scanning with everything else relaxed…</Text>}
        {shown && sweeps ? (
          <>
            <Group justify="space-between" wrap="wrap">
              <Text fw={600}>Rotational profile</Text>
              <SegmentedControl size="xs" value={view} onChange={(v) => setView(v as '360' | '720')}
                data={[{ value: '360', label: both ? '360° (overlaid)' : '360°' }, { value: '720', label: both ? '720° (reverse + forward)' : '720°' }]} />
            </Group>
            <SweepCurve s={sweeps} view={view} />
            {h != null && (
              <Text size="xs" c={h > 1 ? 'orange' : 'teal'}>
                {h > 1
                  ? `Hysteresis: forward and reverse differ by up to ${h} kcal/mol. The relaxed scan followed different conformations (another group turned or got stuck). The barrier below uses the lower energy at each angle.`
                  : `No hysteresis: forward and reverse agree within ${Math.max(h, 0.1).toFixed(1)} kcal/mol.`}
              </Text>
            )}
            <ScanSummary r={shown} />
          </>
        ) : (
          !scan.isPending && <Text size="sm" c="dimmed">Pick a bond and run the MMFF94 estimate (seconds), or the xtb scan (minutes, more reliable). Biaryl axes and amides are listed first. Rough guide: below 20 kcal/mol it rotates freely at room temperature; above 30 kcal/mol the atropisomers are stable and separable.</Text>
        )}
      </Stack>
    </SimpleGrid>
  )
}
