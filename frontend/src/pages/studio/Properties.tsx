/** One-click molecular properties: bond dissociation energies, excited states (triplet energy,
 * phosphorescence, UV-Vis and fluorescence with sTDA-xTB), redox potentials. */
import { Alert, Badge, Box, Button, Card, Group, NumberInput, Paper, Select, SimpleGrid, Stack, Table, Text } from '@mantine/core'
import { IconBolt, IconPlayerPlay, IconScissors, IconSun } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api, post } from '../../api/client'
import { notifyError, notifyOk } from '../../components/pickers'
import { PhotoredoxResults, PhotoredoxStart } from './Photoredox'
import Viewer3D from './Viewer3D'
import { type Locked, lockedBody } from './locked'

const MONO = 'ui-monospace, Menlo, monospace'
const SOLVENTS = ['acetonitrile', 'water', 'methanol', 'dmso', 'dmf', 'ch2cl2', 'thf', 'toluene', 'benzene', 'hexane']

/** Bonds of an XYZ geometry from covalent radii (for clicking pairs in 3D). */
const RADII: Record<string, number> = { H: 0.31, C: 0.76, N: 0.71, O: 0.66, F: 0.57, P: 1.07, S: 1.05, Cl: 1.02, Br: 1.2, I: 1.39, B: 0.84, Si: 1.11 }
function bonded(xyz: string, a: number, b: number) {
  const lines = xyz.trim().split('\n').slice(2)
  const p = (i: number) => lines[i].trim().split(/\s+/)
  const A = p(a), B = p(b)
  const d = Math.hypot(+A[1] - +B[1], +A[2] - +B[2], +A[3] - +B[3])
  return d < 1.2 * ((RADII[A[0]] ?? 0.8) + (RADII[B[0]] ?? 0.8))
}
const sym = (xyz: string, i: number) => xyz.trim().split('\n')[2 + i]?.trim().split(/\s+/)[0] ?? '?'

type Bde = { bonds: { bond: string; fragments: string[]; status: string; dE?: number; dH?: number; dG?: number; dH_qh?: number; dG_qh?: number }[]; failed: string[]; complete: boolean; temperature: number }

export function BdeResults({ workflow }: { workflow: string }) {
  const q = useQuery({ queryKey: ['bde', workflow], queryFn: () => api<Bde>(`/api/chem/bde/${workflow}/`), refetchInterval: (qq) => ((qq.state.data as Bde | undefined)?.complete ? false : 5000) })
  const d = q.data
  if (!d) return null
  const done = d.bonds.filter((b) => b.dH != null)
  const weakest = done.length ? done.reduce((a, b) => (b.dH! < a.dH! ? b : a)) : null
  return (
    <Stack gap="xs">
      <Table fz="sm" verticalSpacing={4}>
        <Table.Thead><Table.Tr><Table.Th>Bond</Table.Th><Table.Th>Radicals</Table.Th><Table.Th ta="right">BDE ΔH₂₉₈</Table.Th><Table.Th ta="right">ΔG₂₉₈</Table.Th><Table.Th ta="right">ΔE</Table.Th></Table.Tr></Table.Thead>
        <Table.Tbody>
          {d.bonds.map((b) => (
            <Table.Tr key={b.bond} style={weakest && b.bond === weakest.bond && done.length > 1 ? { background: 'var(--mantine-color-orange-light)' } : undefined}>
              <Table.Td fw={600}>{b.bond}</Table.Td>
              <Table.Td><Text size="xs" ff={MONO}>{b.fragments.join(' + ')}</Text></Table.Td>
              {b.dH != null ? (
                <>
                  <Table.Td ta="right" ff={MONO} fw={700}>{b.dH.toFixed(1)}</Table.Td>
                  <Table.Td ta="right" ff={MONO}>{b.dG!.toFixed(1)}</Table.Td>
                  <Table.Td ta="right" ff={MONO}>{b.dE!.toFixed(1)}</Table.Td>
                </>
              ) : <Table.Td colSpan={3} ta="right"><Badge size="xs" variant="light" color="gray">{b.status}</Badge></Table.Td>}
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      {weakest && done.length > 1 && <Text size="sm">Weakest: <b>{weakest.bond}</b> ({weakest.dH!.toFixed(1)} kcal/mol): the preferred site for H-atom abstraction or homolysis.</Text>}
      {d.failed.length > 0 && <Alert color="red" p="xs">{d.failed.join('; ')}</Alert>}
      <Text size="10px" c="dimmed">kcal/mol, gas phase, 1 atm, {d.temperature} K. Radicals are spin-polarised doublets, each optimised with frequencies. GFN2-xTB BDEs carry systematic errors of several kcal/mol: compare bonds within a molecule or a series, and refine key values with DFT.</Text>
    </Stack>
  )
}

function BdePanel({ molfile, xyz, locked }: { molfile?: string; xyz?: string; locked?: Locked | null }) {
  const qc = useQueryClient()
  const [sel, setSel] = useState<number[]>([])
  const [bonds, setBonds] = useState<[number, number][]>([])
  const [wf, setWf] = useState<string | null>(null)
  const [solvent, setSolvent] = useState<string | null>(null)
  const pick = (i: number) => {
    if (!xyz) return
    const next = sel.includes(i) ? sel.filter((x) => x !== i) : [...sel, i]
    if (next.length === 2) {
      const [a, b] = next
      if (bonded(xyz, a, b) && !bonds.some(([x, y]) => (x === a && y === b) || (x === b && y === a))) setBonds([...bonds, [a, b] as [number, number]].slice(0, 6))
      else if (!bonded(xyz, a, b)) notifyError(new Error(`${sym(xyz, a)}${a + 1} and ${sym(xyz, b)}${b + 1} are not bonded`))
      setSel([])
    } else setSel(next)
  }
  const run = useMutation({
    mutationFn: () => post<{ workflow: string }>('/api/chem/bde/', { structure: molfile, bonds, solvent: solvent ?? '', ...lockedBody(locked) }),
    onSuccess: (r) => { setWf(r.workflow); notifyOk('BDE calculations started'); qc.invalidateQueries({ queryKey: ['compute-jobs'] }) },
    onError: notifyError,
  })
  return (
    <Card withBorder>
      <Group gap={6} mb={4}><IconScissors size={16} /><Text fw={600}>Bond dissociation energies</Text></Group>
      <Text size="xs" c="dimmed" mb="xs">Click two bonded atoms to add a bond (up to 6), e.g. every C–H of a substrate to see where a HAT catalyst will abstract.</Text>
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm">
        {xyz ? <Viewer3D xyz={xyz} labels highlight={[...sel, ...bonds.flat()]} onPick={pick} height={260} /> : <Text size="sm">Convert a structure first.</Text>}
        <Stack gap="xs">
          <Group gap={4}>
            {bonds.map(([a, b], k) => (
              <Badge key={k} variant="light" rightSection={<span style={{ cursor: 'pointer' }} onClick={() => setBonds(bonds.filter((_, i) => i !== k))}>×</span>} style={{ textTransform: 'none' }}>
                {xyz && `${sym(xyz, a)}${a + 1}–${sym(xyz, b)}${b + 1}`}
              </Badge>
            ))}
            {!bonds.length && <Text size="xs" c="dimmed">No bonds chosen yet.</Text>}
          </Group>
          <Select size="xs" label="Solvent (ALPB)" placeholder="gas phase (usual for BDEs)" clearable data={SOLVENTS} value={solvent} onChange={setSolvent} />
          <Button size="xs" leftSection={<IconPlayerPlay size={14} />} disabled={!bonds.length || !molfile} loading={run.isPending} onClick={() => run.mutate()}>Compute {bonds.length || ''} BDE{bonds.length === 1 ? '' : 's'}</Button>
          {wf && <BdeResults workflow={wf} />}
        </Stack>
      </SimpleGrid>
    </Card>
  )
}

type Excited = {
  states: { role: string; status: string; error: string }[]; complete: boolean; stda_available: boolean
  e_t_adiabatic_ev?: number; e_t_free_ev?: number; e_00_ev?: number; vertical_s0_t1_ev?: number; phosphorescence_ev?: number; phosphorescence_nm?: number | null
  absorption?: { state: number; ev: number; nm: number; f: number }[]; emission?: { state: number; ev: number; nm: number; f: number }[]
  fluorescence_ev?: number; fluorescence_nm?: number; lambda_max_nm?: number
}

/** Gaussian-broadened spectrum (σ in eV) on a wavelength axis. */
export function Spectrum({ lines, sigma = 0.25, emission }: { lines: { ev: number; f: number }[]; sigma?: number; emission?: number | null }) {
  const W = 520, H = 200, L = 40, B = 28
  const nmMin = 200, nmMax = 800
  const pts = Array.from({ length: 300 }, (_, i) => {
    const nm = nmMin + ((nmMax - nmMin) * i) / 299
    const e = 1239.84 / nm
    const y = lines.reduce((s, l) => s + l.f * Math.exp(-((e - l.ev) ** 2) / (2 * sigma ** 2)), 0)
    return { nm, y }
  })
  const ymax = Math.max(1e-6, ...pts.map((p) => p.y))
  const x = (nm: number) => L + ((nm - nmMin) / (nmMax - nmMin)) * (W - L - 10)
  const y = (v: number) => 10 + (1 - v / ymax) * (H - 10 - B)
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxWidth: W }} role="img" aria-label="Simulated UV-Vis spectrum">
      {[200, 300, 400, 500, 600, 700, 800].map((nm) => <g key={nm}><line x1={x(nm)} x2={x(nm)} y1={H - B} y2={H - B + 4} stroke="#86868b" /><text x={x(nm)} y={H - 10} fontSize="10" textAnchor="middle" fill="#86868b">{nm}</text></g>)}
      <text x={W / 2} y={H - 0} fontSize="10" textAnchor="middle" fill="#86868b">nm</text>
      <path d={`M${x(nmMin)},${y(0)} ` + pts.map((p) => `L${x(p.nm).toFixed(1)},${y(p.y).toFixed(1)}`).join(' ') + ` L${x(nmMax)},${y(0)} Z`} fill="rgba(0,113,227,0.15)" stroke="#0071e3" strokeWidth={1.5} />
      {lines.filter((l) => 1239.84 / l.ev >= nmMin && 1239.84 / l.ev <= nmMax).map((l, i) => <line key={i} x1={x(1239.84 / l.ev)} x2={x(1239.84 / l.ev)} y1={y(0)} y2={y(Math.min(ymax, l.f / Math.max(...lines.map((z) => z.f)) * ymax))} stroke="#1d1d1f" strokeWidth={1} />)}
      {emission && emission > nmMin && emission < nmMax && <g><line x1={x(emission)} x2={x(emission)} y1={10} y2={H - B} stroke="#ff9500" strokeDasharray="4 3" /><text x={x(emission) + 3} y={20} fontSize="10" fill="#ff9500">emission</text></g>}
    </svg>
  )
}

export function ExcitedResults({ workflow }: { workflow: string }) {
  const q = useQuery({ queryKey: ['excited', workflow], queryFn: () => api<Excited>(`/api/chem/excited/${workflow}/`), refetchInterval: (qq) => ((qq.state.data as Excited | undefined)?.complete ? false : 5000) })
  const d = q.data
  if (!d) return null
  const nm = (ev?: number | null) => (ev && ev > 0.1 ? `${Math.round(1239.84 / ev)} nm` : '—')
  return (
    <Stack gap="xs">
      <SimpleGrid cols={{ base: 2, sm: 3 }} spacing="xs">
        {([
          ['Triplet energy E_T (adiabatic)', d.e_t_adiabatic_ev, 'ΔE'],
          ['E_0-0 (with ZPE)', d.e_00_ev, ''],
          ['Vertical S₀→T₁', d.vertical_s0_t1_ev, nm(d.vertical_s0_t1_ev)],
          ['Phosphorescence (vertical T₁→S₀)', d.phosphorescence_ev, d.phosphorescence_nm ? `${d.phosphorescence_nm} nm` : '—'],
          ['Absorption λmax (sTDA)', d.lambda_max_nm ? 1239.84 / d.lambda_max_nm : undefined, d.lambda_max_nm ? `${Math.round(d.lambda_max_nm)} nm` : ''],
          ['Fluorescence estimate (sTDA)', d.fluorescence_ev, d.fluorescence_nm ? `${Math.round(d.fluorescence_nm)} nm` : ''],
        ] as const).filter(([, v]) => v != null).map(([k, v, extra]) => (
          <Paper key={k} p={8} radius="md" bg="#f5f5f7">
            <Text size="10px" c="dimmed">{k}</Text>
            <Text size="sm" fw={700} ff={MONO}>{(v as number).toFixed(2)} eV <Text span size="xs" c="dimmed">{extra}</Text></Text>
            {k.startsWith('Triplet') && <Text size="10px" c="dimmed" ff={MONO}>{((v as number) * 23.06).toFixed(1)} kcal/mol</Text>}
          </Paper>
        ))}
      </SimpleGrid>
      {!d.complete && <Alert color="gray" p="xs">Running: S₀ and T₁ optimisations with frequencies, then the vertical single points{d.stda_available ? ' and the sTDA-xTB spectra' : ''}.</Alert>}
      {d.absorption && d.absorption.length > 0 && <Spectrum lines={d.absorption} emission={d.fluorescence_nm} />}
      {!d.stda_available && <Text size="xs" c="dimmed">UV-Vis and fluorescence need sTDA-xTB (stda + xtb4stda) on the server; the triplet energy and phosphorescence come from xtb alone.</Text>}
      {d.states.filter((s) => s.status === 'failed').map((s) => <Alert key={s.role} color="red" p="xs">{s.role}: {s.error}</Alert>)}
      <Text size="10px" c="dimmed">ΔSCF with spin-polarised GFN2-xTB. Phosphorescence = vertical T₁→S₀ gap at the T₁ geometry; the sTDA fluorescence estimate uses the T₁ geometry as a stand-in for the relaxed S₁. Good for ranking and screening; refine with TD-DFT (ORCA input from any geometry).</Text>
    </Stack>
  )
}

function ExcitedPanel({ molfile, charge, locked }: { molfile?: string; charge: number; locked?: Locked | null }) {
  const qc = useQueryClient()
  const [v, setV] = useState({ charge, solvent: '' })
  const [wf, setWf] = useState<string | null>(null)
  const run = useMutation({
    mutationFn: () => post<{ workflow: string; stda: boolean }>('/api/chem/excited/', { structure: molfile, ...v, ...lockedBody(locked) }),
    onSuccess: (r) => { setWf(r.workflow); notifyOk(r.stda ? 'Excited states started (with sTDA spectra)' : 'Excited states started'); qc.invalidateQueries({ queryKey: ['compute-jobs'] }) },
    onError: notifyError,
  })
  return (
    <Card withBorder>
      <Group gap={6} mb={4}><IconSun size={16} /><Text fw={600}>Excited states: triplet energy, emission, UV-Vis</Text></Group>
      <Group gap="xs" align="end" mb="xs">
        <NumberInput size="xs" w={90} label="Charge" value={v.charge} onChange={(x) => setV({ ...v, charge: Number(x) || 0 })} />
        <Select size="xs" w={180} label="Solvent (ALPB)" placeholder="gas phase" clearable data={SOLVENTS} value={v.solvent || null} onChange={(x) => setV({ ...v, solvent: x ?? '' })} />
        <Button size="xs" leftSection={<IconPlayerPlay size={14} />} disabled={!molfile} loading={run.isPending} onClick={() => run.mutate()}>Run</Button>
      </Group>
      {wf && <ExcitedResults workflow={wf} />}
    </Card>
  )
}

export default function PropertiesPanel({ molfile, xyz, charge, mult, locked }: { molfile?: string; xyz?: string; charge: number; mult: number; locked?: Locked | null }) {
  const [redox, setRedox] = useState<string | null>(null)
  return (
    <Stack gap="md">
      <BdePanel molfile={molfile} xyz={xyz} locked={locked} />
      <ExcitedPanel key={`ex-${charge}`} molfile={molfile} charge={charge} locked={locked} />
      <Card withBorder>
        <Group gap={6} mb={4}><IconBolt size={16} /><Text fw={600}>Redox potentials (and excited-state potentials)</Text></Group>
        <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm">
          <PhotoredoxStart key={`pr-${charge}-${mult}`} molfile={molfile} charge={charge} mult={mult} locked={locked} onStarted={setRedox} />
          <Box>{redox ? <PhotoredoxResults workflow={redox} /> : <Text size="sm" c="dimmed">E(ox), E(red) vs SCE, triplet energy and the excited-state potentials appear here.</Text>}</Box>
        </SimpleGrid>
      </Card>
    </Stack>
  )
}
