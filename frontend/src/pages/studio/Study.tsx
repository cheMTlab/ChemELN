/** Barrier studies: pick scan points as ground states / transition states in 3D, optimise them
 * (opt + freq, P-RFO + freq) and compare ΔE‡, ΔH‡, ΔG‡ with GoodVibes-style corrections. */
import { Alert, Badge, Button, Card, Group, NumberInput, Paper, SegmentedControl, SimpleGrid, Stack, Switch, Table, Text, Tooltip } from '@mantine/core'
import { IconFlag, IconMountain, IconPlayerPlay } from '@tabler/icons-react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'

import { api, post } from '../../api/client'
import type { ComputeJob } from '../../api/modules'
import { notifyError, notifyOk } from '../../components/pickers'
import { eyringK, halfLife } from './RotationBarrier'
import Viewer3D, { ModeViewer } from './Viewer3D'
import { NoResultYet, untilComplete } from './resultState'
import { Refs } from './Refs'
import { QH_REFS } from './refsFor'
import RefineDft from './RefineDft'
import { useChartPalette } from '../../components/chartPalette'

const MONO = 'ui-monospace, Menlo, monospace'
const KCAL = 627.5095

type Label = 'gs' | 'ts'

/** Scan curve with clickable points; labelled points get a colour. */
export function ScanCurve({ points, selected, labels, onSelect, unit, xLabel }: {
  points: { x: number; energy: number }[]; selected: number | null; labels: Record<number, Label>
  onSelect: (i: number) => void; unit: string; xLabel: string
}) {
  const pal = useChartPalette()
  const c0 = pal.style(0).colour, c1 = pal.style(1).colour
  const W = 560, H = 230, L = 46, B = 34, T = 12, Rr = 14
  const xs = points.map((p) => p.x)
  const xmin = Math.min(...xs), xmax = Math.max(...xs)
  const emin = Math.min(0, ...points.map((p) => p.energy)), emax = Math.max(1, ...points.map((p) => p.energy))
  const x = (v: number) => L + ((v - xmin) / (xmax - xmin || 1)) * (W - L - Rr)
  const y = (e: number) => T + (1 - (e - emin) / (emax - emin || 1)) * (H - T - B)
  const order = points.map((p, i) => ({ ...p, i })).sort((a, b) => a.x - b.x)
  const d = order.map((p, k) => `${k ? 'L' : 'M'}${x(p.x).toFixed(1)},${y(p.energy).toFixed(1)}`).join(' ')
  const ticks = 5
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxWidth: W, display: 'block', cursor: 'pointer' }} role="img" aria-label="Scan energy profile; click a point">
      {Array.from({ length: ticks + 1 }, (_, k) => emin + ((emax - emin) * k) / ticks).map((v) => (
        <g key={v}><line x1={L} x2={W - Rr} y1={y(v)} y2={y(v)} stroke="#e5e5ea" /><text x={L - 6} y={y(v) + 4} fontSize="10" textAnchor="end" fill="#86868b">{v.toFixed(0)}</text></g>
      ))}
      {Array.from({ length: 5 }, (_, k) => xmin + ((xmax - xmin) * k) / 4).map((v) => (
        <text key={v} x={x(v)} y={H - 16} fontSize="10" textAnchor="middle" fill="#86868b">{Number(v.toFixed(unit === 'Å' ? 2 : 0))}{unit}</text>
      ))}
      <text x={(W + L) / 2} y={H - 3} fontSize="10" textAnchor="middle" fill="#86868b">{xLabel}</text>
      <text x={12} y={T + (H - T - B) / 2} fontSize="10" fill="#86868b" transform={`rotate(-90 12 ${T + (H - T - B) / 2})`} textAnchor="middle">ΔE (kcal/mol)</text>
      <path d={d} fill="none" stroke={c0} strokeWidth={2} strokeLinejoin="round" />
      {points.map((p, i) => {
        const lab = labels[i]
        const fill = lab === 'gs' ? pal.style(2).colour : lab === 'ts' ? c1 : c0
        return (
          <g key={i} onClick={() => onSelect(i)}>
            <circle cx={x(p.x)} cy={y(p.energy)} r={10} fill="transparent" />
            <circle cx={x(p.x)} cy={y(p.energy)} r={selected === i ? 6.5 : lab ? 5.5 : 3.2} fill={fill} stroke={selected === i ? '#1d1d1f' : 'white'} strokeWidth={selected === i ? 2 : 1} />
            {lab && <text x={x(p.x)} y={y(p.energy) - 10} fontSize="10" fontWeight={700} textAnchor="middle" fill={fill}>{lab === 'gs' ? 'GS' : 'TS'}</text>}
            <title>{`point ${i}: ${p.x}${unit}, ${p.energy.toFixed(2)} kcal/mol`}</title>
          </g>
        )
      })}
    </svg>
  )
}

/** Points of a scan job as {x, energy (kcal/mol)}, in frame order. */
export function scanPoints(job: ComputeJob): { x: number; energy: number }[] {
  const frames = job.ensemble ?? []
  const e0 = Math.min(...frames.map((f) => f.energy_eh ?? Infinity))
  return frames.map((f, i) => ({ x: (f.angle ?? (f as { x?: number }).x ?? i) as number, energy: f.energy_eh != null ? (f.energy_eh - e0) * KCAL : 0 }))
}

export function scanAtoms(job: ComputeJob): number[] {
  const o = job.options ?? {}
  return ((o.atoms as number[] | undefined) ?? (o.dihedral as number[] | undefined) ?? []).map(Number)
}

export function ScanStudy({ job, onStarted }: { job: ComputeJob; onStarted: (workflow: string) => void }) {
  const qc = useQueryClient()
  const pts = useMemo(() => scanPoints(job), [job])
  const atoms = scanAtoms(job)
  const kind = atoms.length === 2 ? 'distance' : atoms.length === 3 ? 'angle' : 'dihedral'
  const unit = kind === 'distance' ? ' Å' : '°'
  // sensible starting labels: the lowest point and the scan's (lower-path) transition state
  const initial = useMemo(() => {
    const out: Record<number, Label> = {}
    if (!pts.length) return out
    const iMin = pts.reduce((b, p, i) => (p.energy < pts[b].energy ? i : b), 0)
    let iTs = pts.reduce((b, p, i) => (p.energy > pts[b].energy ? i : b), 0)
    const r = job.results ?? {}
    if (kind === 'dihedral' && r.ts_angle != null) {
      const near = pts.reduce((b, p, i) => (Math.abs(((p.x - r.ts_angle! + 540) % 360) - 180) < Math.abs(((pts[b].x - r.ts_angle! + 540) % 360) - 180) ? i : b), 0)
      iTs = near
    } else if (typeof (r as { ts_index?: number }).ts_index === 'number') iTs = (r as { ts_index: number }).ts_index
    out[iMin] = 'gs'
    if (iTs !== iMin) out[iTs] = 'ts'
    return out
  }, [pts, job.results, kind])
  const [labels, setLabels] = useState<Record<number, Label>>(initial)
  const [sel, setSel] = useState<number | null>(Number(Object.keys(initial).find((k) => initial[+k] === 'ts') ?? 0))
  const setLabel = (i: number, l: Label | null) => {
    const n = { ...labels }
    if (l) n[i] = l
    else delete n[i]
    setLabels(n)
  }
  const gs = Object.keys(labels).filter((k) => labels[+k] === 'gs').map(Number)
  const ts = Object.keys(labels).filter((k) => labels[+k] === 'ts').map(Number)
  const start = useMutation({
    mutationFn: () => post<{ workflow: string }>(`/api/compute-jobs/${job.id}/study/`, { gs, ts }),
    onSuccess: (r) => { notifyOk(`Optimising ${gs.length} ground state(s) and ${ts.length} transition state(s)`); qc.invalidateQueries({ queryKey: ['compute-jobs'] }); onStarted(r.workflow) },
    onError: notifyError,
  })
  if (!pts.length) return null
  const frame = sel != null ? job.ensemble[sel] : null
  return (
    <Stack gap="xs">
      <Group gap={6}><IconMountain size={16} /><Text fw={600} size="sm">Barrier study: pick ground states and transition states</Text></Group>
      <Text size="xs" c="dimmed">Click a point to see it in 3D, then label it. Ground states are re-optimised with frequencies; transition states are optimised with P-RFO (following the scanned {kind}) and checked for one imaginary mode.</Text>
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm">
        <ScanCurve points={pts} selected={sel} labels={labels} onSelect={setSel} unit={unit} xLabel={kind === 'dihedral' ? 'dihedral' : kind === 'angle' ? 'angle' : 'bond length'} />
        <Stack gap={6}>
          {frame && <Viewer3D xyz={frame.xyz} highlight={atoms} height={230} />}
          {sel != null && (
            <Group gap="xs" justify="space-between">
              <Text size="xs" ff={MONO}>point {sel} · {pts[sel].x}{unit} · {pts[sel].energy.toFixed(2)} kcal/mol</Text>
              <Group gap={4}>
                <Button size="compact-xs" color="teal" variant={labels[sel] === 'gs' ? 'filled' : 'light'} onClick={() => setLabel(sel, labels[sel] === 'gs' ? null : 'gs')}>Ground state</Button>
                <Button size="compact-xs" color="red" variant={labels[sel] === 'ts' ? 'filled' : 'light'} onClick={() => setLabel(sel, labels[sel] === 'ts' ? null : 'ts')}>Transition state</Button>
              </Group>
            </Group>
          )}
        </Stack>
      </SimpleGrid>
      <Group justify="space-between">
        <Group gap={4}>
          {gs.map((i) => <Badge key={`g${i}`} color="teal" variant="light" style={{ textTransform: 'none' }}>GS · point {i}</Badge>)}
          {ts.map((i) => <Badge key={`t${i}`} color="red" variant="light" style={{ textTransform: 'none' }}>TS · point {i}</Badge>)}
        </Group>
        <Button size="xs" leftSection={<IconPlayerPlay size={14} />} disabled={!gs.length || !ts.length || gs.length + ts.length > 8} loading={start.isPending} onClick={() => start.mutate()}>
          Optimise {gs.length} GS + {ts.length} TS
        </Button>
      </Group>
    </Stack>
  )
}

type StudyRow = { id: string; role: string; frame: number | null; kind: string; status: string; error: string; imaginary: number | null; imaginary_freqs: number[]; ts_converged?: boolean; ts_note?: string; xyz: string; thermo: null | { e_elec: number; h: number; g: number; h_qh: number; g_qh: number; zpe: number } }
type Study = { temperature: number; cutoff: number; concentration: string; rows: StudyRow[]; complete: boolean; delta?: { dE: number; dH: number; dG: number; dH_qh: number; dG_qh: number }; half_life_s?: number; gs_id?: string; ts_id?: string }

export function StudyResults({ workflow }: { workflow: string }) {
  const [qh, setQh] = useState(true)
  const [t, setT] = useState<number | ''>(298.15)
  const [cutoff, setCutoff] = useState<number | ''>(100)
  const [conc, setConc] = useState('1M')
  const [view, setView] = useState<string | null>(null)
  const q = useQuery({
    queryKey: ['study', workflow, t, cutoff, conc],
    queryFn: () => api<Study>(`/api/chem/studies/${workflow}/?T=${t || 298.15}&cutoff=${cutoff === '' ? 100 : cutoff}&conc=${conc}`),
    refetchInterval: untilComplete(5000),
    // a new temperature or cutoff keeps the panel (and the field being typed in) on screen
    placeholderData: keepPreviousData,
  })
  const d = q.data
  if (!d) return <NoResultYet q={q} what="barrier study" />
  const rel = (row: StudyRow, key: 'e_elec' | 'h' | 'g' | 'h_qh' | 'g_qh') => {
    const gsRow = d.rows.find((r) => r.id === d.gs_id)
    if (!row.thermo || !gsRow?.thermo) return '—'
    return ((row.thermo[key] - gsRow.thermo[key]) * KCAL).toFixed(2)
  }
  const shown = d.rows.find((r) => r.id === view)
  return (
    <Stack gap="sm">
      {d.delta ? (
        <SimpleGrid cols={{ base: 3 }} spacing="xs">
          {([['ΔE‡', d.delta.dE], ['ΔH‡', qh ? d.delta.dH_qh : d.delta.dH], ['ΔG‡', qh ? d.delta.dG_qh : d.delta.dG]] as const).map(([k, v]) => (
            <Paper key={k} p={10} radius="md" bg={k === 'ΔG‡' ? 'var(--mantine-color-orange-light)' : '#f5f5f7'}>
              <Text size="xs" c="dimmed">{k}{k !== 'ΔE‡' && qh ? ' (quasi-harmonic)' : ''}</Text>
              <Text size="lg" fw={700} ff={MONO}>{v.toFixed(1)} <Text span size="xs">kcal/mol</Text></Text>
              <Text size="10px" c="dimmed" ff={MONO}>{(v * 4.184).toFixed(1)} kJ/mol</Text>
            </Paper>
          ))}
        </SimpleGrid>
      ) : (
        <Alert color="gray" p="xs">{d.complete ? 'The study needs at least one finished ground state and transition state.' : 'Optimising… results appear as each structure finishes.'}</Alert>
      )}
      {d.delta && <Text size="sm">Half-life at {d.temperature} K: <b>{halfLife(Math.log(2) / eyringK(qh ? d.delta.dG_qh : d.delta.dG, d.temperature))}</b> (Eyring, from ΔG‡{qh ? ' quasi-harmonic' : ''}).</Text>}

      <Card withBorder padding="xs">
        <Group justify="space-between" wrap="wrap" gap="xs">
          <Tooltip label="Grimme quasi-RRHO entropy and Head-Gordon enthalpy for modes below the cutoff, as GoodVibes does (Luchini et al., F1000Research 2020)" multiline maw={320}>
            <Switch size="sm" label="GoodVibes correction (quasi-harmonic)" checked={qh} onChange={(e) => setQh(e.currentTarget.checked)} />
          </Tooltip>
          <Group gap="xs">
            <NumberInput size="xs" w={100} label="T (K)" value={t} min={50} max={2000} onChange={(x) => setT(x === '' ? '' : Number(x))} />
            <NumberInput size="xs" w={110} label="Cutoff (cm⁻¹)" value={cutoff} min={0} max={1000} disabled={!qh} onChange={(x) => setCutoff(x === '' ? '' : Number(x))} />
            <div>
              <Text size="xs" fw={500} mb={2}>Standard state</Text>
              <SegmentedControl size="xs" value={conc} onChange={setConc} data={[{ value: '1M', label: '1 M' }, { value: '1atm', label: '1 atm' }]} />
            </div>
          </Group>
        </Group>
      </Card>

      <Table.ScrollContainer minWidth={420}>
      <Table fz="xs" verticalSpacing={4} highlightOnHover>
        <Table.Thead>
          <Table.Tr><Table.Th>Structure</Table.Th><Table.Th>Check</Table.Th><Table.Th ta="right">ΔE</Table.Th><Table.Th ta="right">ΔH</Table.Th><Table.Th ta="right">ΔG</Table.Th><Table.Th /></Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {d.rows.map((r) => (
            <Table.Tr key={r.id} style={r.id === d.gs_id || r.id === d.ts_id ? { fontWeight: 600 } : undefined}>
              <Table.Td>
                <Group gap={4} wrap="nowrap">
                  <Badge size="xs" color={r.role === 'ts' ? 'red' : 'teal'}>{r.role.toUpperCase()}</Badge>
                  <Text size="xs">point {r.frame}</Text>
                </Group>
              </Table.Td>
              <Table.Td>
                {r.status !== 'done' ? <Badge size="xs" variant="light" color={r.status === 'failed' ? 'red' : 'gray'}>{r.status}</Badge>
                  : r.role === 'ts'
                    ? r.imaginary === 1 ? <Badge size="xs" color="teal" variant="light">1 imaginary ({Math.abs(r.imaginary_freqs[0]).toFixed(0)}i) ✓</Badge>
                      : <Tooltip label={r.ts_note || 'Not a clean first-order saddle point: inspect the modes'}><Badge size="xs" color="orange" variant="light">{r.imaginary} imaginary</Badge></Tooltip>
                    : r.imaginary === 0 ? <Badge size="xs" color="teal" variant="light">minimum ✓</Badge> : <Badge size="xs" color="orange" variant="light">{r.imaginary} imaginary</Badge>}
                {r.error && <Text size="10px" c="red">{r.error}</Text>}
              </Table.Td>
              <Table.Td ta="right" ff={MONO}>{rel(r, 'e_elec')}</Table.Td>
              <Table.Td ta="right" ff={MONO}>{rel(r, qh ? 'h_qh' : 'h')}</Table.Td>
              <Table.Td ta="right" ff={MONO}>{rel(r, qh ? 'g_qh' : 'g')}</Table.Td>
              <Table.Td ta="right">{r.xyz && <Button size="compact-xs" variant="subtle" onClick={() => setView(view === r.id ? null : r.id)}>3D</Button>}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      </Table.ScrollContainer>
      {shown?.xyz && <StudyStructure id={shown.id} xyz={shown.xyz} />}
      <Text size="10px" c="dimmed">
        Relative to the lowest ground state; the lowest TS sets ΔE‡/ΔH‡/ΔG‡. {qh ? `Quasi-harmonic: Grimme qRRHO entropy and Head-Gordon enthalpy below ${cutoff || 100} cm⁻¹ (GoodVibes defaults). ` : 'Rigid-rotor harmonic oscillator. '}
        Standard state {conc === '1M' ? '1 mol/L' : '1 atm'}; imaginary modes left out. <IconFlag size={10} /> xtb level: rank and screen, then refine with DFT.
      </Text>
      <Refs ids={[...(qh ? QH_REFS : []), 'eyring']} />
      <RefineDft workflow={workflow} ready={d.complete} />
    </Stack>
  )
}


/** An optimised structure of a study; with its normal modes when it has frequencies. */
function StudyStructure({ id, xyz }: { id: string; xyz: string }) {
  const job = useQuery({ queryKey: ['compute-job', id], queryFn: () => api<ComputeJob>(`/api/compute-jobs/${id}/`) })
  const g98 = job.data?.files?.['normal-modes.g98.out']
  return g98 ? <ModeViewer xyz={xyz} g98={g98} height={280} /> : <Viewer3D xyz={xyz} height={260} />
}
