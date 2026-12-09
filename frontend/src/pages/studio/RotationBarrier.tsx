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

export function EnergyCurve({ points, ts }: { points: { angle: number; energy: number }[]; ts?: number }) {
  const W = 520, H = 240, L = 44, B = 30, T = 12, Rr = 12
  const emax = Math.max(1, ...points.map((p) => p.energy))
  const top = Math.ceil(emax / 5) * 5 || 5
  const x = (a: number) => L + ((a - points[0].angle) / 360) * (W - L - Rr)
  const y = (e: number) => T + (1 - e / top) * (H - T - B)
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.angle).toFixed(1)},${y(p.energy).toFixed(1)}`).join(' ')
  const yt = Array.from({ length: 6 }, (_, i) => (top / 5) * i)
  const start = points[0].angle
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxWidth: W, display: 'block' }} role="img" aria-label="Energy against dihedral angle">
      {yt.map((v) => (
        <g key={v}>
          <line x1={L} x2={W - Rr} y1={y(v)} y2={y(v)} stroke="var(--ct-line, #e5e5ea)" />
          <text x={L - 6} y={y(v) + 4} fontSize="10" textAnchor="end" fill="#86868b">{Number(v.toFixed(1))}</text>
        </g>
      ))}
      {[0, 90, 180, 270, 360].map((o) => (
        <text key={o} x={x(start + o)} y={H - 10} fontSize="10" textAnchor="middle" fill="#86868b">{start + o}°</text>
      ))}
      <text x={12} y={T + (H - T - B) / 2} fontSize="10" fill="#86868b" transform={`rotate(-90 12 ${T + (H - T - B) / 2})`} textAnchor="middle">kcal/mol</text>
      {ts !== undefined && <line x1={x(ts)} x2={x(ts)} y1={T} y2={H - B} stroke="#ff9500" strokeDasharray="4 3" />}
      <path d={d} fill="none" stroke="var(--mantine-color-apple-6, #0071e3)" strokeWidth={2.2} strokeLinejoin="round" />
      {points.map((p) => <circle key={p.angle} cx={x(p.angle)} cy={y(p.energy)} r={2.2} fill="var(--mantine-color-apple-6, #0071e3)"><title>{`${p.angle}°: ${p.energy} kcal/mol`}</title></circle>)}
    </svg>
  )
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
    </Stack>
  )
}

export default function RotationBarrier({ molfile, xtbAvailable, external, locked }: { molfile: string; xtbAvailable: boolean; external?: ScanResult | null; locked?: Locked | null }) {
  const qc = useQueryClient()
  const [pick, setPick] = useState<string | null>(null)
  const [step, setStep] = useState('10')
  const [shown, setShown] = useState<ScanResult | null>(null)
  const choices = useQuery({
    queryKey: ['dihedrals', molfile],
    queryFn: () => post<{ dihedrals: Dihedral[]; svg: string }>('/api/chem/dihedral-scan/', { structure: molfile }),
    enabled: !!molfile,
  })
  const list = choices.data?.dihedrals ?? []
  useEffect(() => { setPick(list.length ? '0' : null); setShown(null) }, [choices.data]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (external) setShown(external) }, [external])
  const chosen = pick !== null ? list[Number(pick)] : undefined
  const scan = useMutation({
    mutationFn: () => post<ScanResult>('/api/chem/dihedral-scan/', { structure: molfile, atoms: chosen!.atoms, step: Number(step) }),
    onSuccess: setShown,
    onError: notifyError,
  })
  const xtb = useMutation({
    mutationFn: () => post('/api/compute-jobs/', {
      kind: 'xtb_scan', title: `rotation ${chosen!.label}`,
      // the studio's 3D geometry with its charge and multiplicity (a radical ion stays one);
      // its atoms follow the drawing, as the dihedral's do
      ...(locked ? { input_xyz: locked.xyz, smiles: locked.smiles } : { structure: molfile }),
      options: {
        dihedral: chosen!.atoms, scan_steps: Math.round(360 / Number(step)) + 1,
        ...(locked ? { charge: locked.charge, multiplicity: locked.mult, ...(locked.keep.length ? { keep_conformations: locked.keep } : {}) } : {}),
      },
    }),
    onSuccess: () => { notifyOk('xtb scan queued: it appears under Your calculations'); qc.invalidateQueries({ queryKey: ['compute-jobs'] }) },
    onError: notifyError,
  })
  const svg = shown?.svg ?? choices.data?.svg
  return (
    <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg">
      <Stack gap="xs">
        {svg && <Box style={{ maxWidth: 420, overflow: 'hidden' }} dangerouslySetInnerHTML={{ __html: responsiveSvg(svg) }} />}
        {choices.isSuccess && !list.length && <Alert color="gray">No freely rotating bond in this structure.</Alert>}
        <Select
          label="Bond to rotate"
          data={list.map((d, i) => ({ value: String(i), label: `${d.label} · ${d.kind} (dihedral ${d.atoms.map((a) => a + 1).join('-')})` }))}
          value={pick}
          onChange={setPick}
          allowDeselect={false}
        />
        <Group align="end" gap="xs">
          <div>
            <Text size="sm" fw={500} mb={4}>Step</Text>
            <SegmentedControl size="xs" data={['5', '10', '15', '30'].map((v) => ({ value: v, label: `${v}°` }))} value={step} onChange={setStep} />
          </div>
          <Button leftSection={<IconRotate size={15} />} onClick={() => scan.mutate()} loading={scan.isPending} disabled={!chosen}>Quick estimate (MMFF94)</Button>
          <Button variant="light" leftSection={<IconPlayerPlay size={14} />} onClick={() => xtb.mutate()} loading={xtb.isPending} disabled={!chosen || !xtbAvailable}>
            Run with xtb (GFN2)
          </Button>
        </Group>
        {!xtbAvailable && <Text size="xs" c="dimmed">xtb is not installed on this server, so only the force-field estimate is available.</Text>}
      </Stack>
      <Stack gap="xs">
        {scan.isPending && <Text size="sm" c="dimmed">Scanning 360° with everything else relaxed…</Text>}
        {shown ? (
          <>
            <EnergyCurve points={shown.points} ts={shown.ts_angle} />
            <ScanSummary r={shown} />
          </>
        ) : (
          !scan.isPending && <Text size="sm" c="dimmed">Pick a bond and run the quick estimate. Biaryl axes and amides are listed first. Rough guide: below 20 kcal/mol it rotates freely at room temperature; above 30 kcal/mol the atropisomers are stable and separable.</Text>
        )}
      </Stack>
    </SimpleGrid>
  )
}
