/** Find a property: a guided list. Instant descriptors (drug-likeness, logP, solubility), logP and
 * pKa with xtb, bond dissociation energies, excited states (triplet energy, phosphorescence,
 * UV-Vis and fluorescence with sTDA-xTB, singlets with OMNI-P3x), redox potentials. */
import { Accordion, Alert, Badge, Box, Button, Card, Group, Loader, NumberInput, Paper, Select, SimpleGrid, Stack, Table, Text } from '@mantine/core'
import { IconBolt, IconCube, IconDroplet, IconFlask, IconListDetails, IconPlayerPlay, IconScissors, IconSun } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useState } from 'react'

import { api, post } from '../../api/client'
import { notifyError, notifyOk } from '../../components/pickers'
import { DescriptorsCard, LogpCard, PkaCard, StericsCard } from './FindProperty'
import { PhotoredoxResults, PhotoredoxStart } from './Photoredox'
import Viewer3D from './Viewer3D'
import { NoResultYet, untilComplete } from './resultState'
import { type Locked, lockedBody } from './locked'
import { Refs } from './Refs'
import { GXTB_REFS, xtbRefs } from './refsFor'
import RefineDft from './RefineDft'
import { BDE_ENERGY } from './energy'
import { ExcitedOptPanel } from './ExcitedOpt'
import { useChartPalette } from '../../components/chartPalette'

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
  const q = useQuery({ queryKey: ['bde', workflow], queryFn: () => api<Bde>(`/api/chem/bde/${workflow}/`), refetchInterval: untilComplete(5000) })
  const d = q.data
  if (!d) return <NoResultYet q={q} what="bond dissociation energies" />
  const done = d.bonds.filter((b) => b.dH != null)
  const weakest = done.length ? done.reduce((a, b) => (b.dH! < a.dH! ? b : a)) : null
  return (
    <Stack gap="xs">
      <Table.ScrollContainer minWidth={560}>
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
      </Table.ScrollContainer>
      {weakest && done.length > 1 && <Text size="sm">Weakest: <b>{weakest.bond}</b> ({weakest.dH!.toFixed(1)} kcal/mol): the preferred site for H-atom abstraction or homolysis.</Text>}
      {d.failed.length > 0 && <Alert color="red" p="xs">{d.failed.join('; ')}</Alert>}
      <Text size="10px" c="dimmed">kcal/mol, gas phase, 1 atm, {d.temperature} K. Radicals are spin-polarised doublets, each optimised with frequencies. GFN2-xTB BDEs carry systematic errors of several kcal/mol: compare bonds within a molecule or a series, and refine key values with DFT.</Text>
      <RefineDft workflow={workflow} ready={d.complete} energyScope={BDE_ENERGY} />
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
          <Refs ids={xtbRefs('gfn2', solvent)} />
          {wf && <BdeResults workflow={wf} />}
        </Stack>
      </SimpleGrid>
    </Card>
  )
}

type Transition = { from: string; to: string; weight: number; from_type?: string; to_type?: string }
type Excited = {
  states: { role: string; status: string; error: string }[]; complete: boolean; stda_available: boolean
  e_t_adiabatic_ev?: number; e_t_free_ev?: number; e_00_ev?: number; vertical_s0_t1_ev?: number; phosphorescence_ev?: number; phosphorescence_nm?: number | null
  absorption?: { state: number; ev: number; nm: number; f: number }[]; emission?: { state: number; ev: number; nm: number; f: number }[]
  fluorescence_ev?: number; fluorescence_nm?: number; lambda_max_nm?: number
  s1_vertical_ev?: number; s1_vertical_nm?: number; s1_f?: number; delta_est_ev?: number
  s1_analysis?: { transitions?: Transition[]; character?: string }
  t1_analysis?: { character?: string; somo_low?: { type: string; atoms: string[] }; somo_high?: { type: string; atoms: string[] } }
  t1_job?: string | null; s0_job?: string | null
  gxtb_available?: boolean
  mlp_available?: boolean
  omnip3x?: { excitations: { state: string; ev: number; nm: number | null; f: number; spread_ev?: number }[]; s1_ev?: number; s1_nm?: number; lambda_max_nm?: number; dipole_debye?: number; uncertain?: boolean }
  gxtb?: { s1_ev?: number; t1_ev?: number; delta_est_ev?: number; s1_config?: string; t1_config?: string; s1_s2?: number
    runs: { state: string; config: string; ev?: number; s2?: number; ok: boolean; collapsed: boolean }[] }
}

const CONFIG_LABEL: Record<string, string> = { HL: 'HOMO→LUMO', H1L: 'HOMO−1→LUMO', HL1: 'HOMO→LUMO+1', H1L1: 'HOMO−1→LUMO+1' }

/** S1, T1 and the gap from excited-state g-xTB (ΔSCF): the OLED-emitter screen (TADF, INVEST). */
function GxtbCard({ g }: { g: NonNullable<Excited['gxtb']> }) {
  const gap = g.delta_est_ev
  const kind = gap == null ? null : gap < 0 ? { c: 'grape', t: 'inverted gap (INVEST): S₁ below T₁' } : gap < 0.2 ? { c: 'teal', t: 'small gap: TADF candidate' } : { c: 'gray', t: 'ordinary gap' }
  return (
    <Card withBorder padding="sm">
      <Group gap={6} mb={4} wrap="wrap">
        <Text fw={600} size="sm">S<sub>1</sub> and T<sub>1</sub> by excited-state g-xTB (ΔSCF)</Text>
        {kind && <Badge color={kind.c} variant="light" style={{ textTransform: 'none' }}>{kind.t}</Badge>}
      </Group>
      <Refs ids={GXTB_REFS} mt={-2} />
      <SimpleGrid cols={{ base: 2, sm: 3 }} spacing="xs">
        <Value label={<>E(S<sub>1</sub>), vertical</>} ev={g.s1_ev} extra={g.s1_config ? CONFIG_LABEL[g.s1_config] : ''} />
        <Value label={<>E(T<sub>1</sub>), vertical</>} ev={g.t1_ev} extra={g.t1_config ? CONFIG_LABEL[g.t1_config] : ''} />
        <Value label={<>ΔE<sub>ST</sub> = S<sub>1</sub> − T<sub>1</sub></>} ev={gap} extra={gap != null ? `${(gap * 1000).toFixed(0)} meV` : ''} />
      </SimpleGrid>
      <Accordion variant="contained" mt={6} chevronPosition="left">
        <Accordion.Item value="runs">
          <Accordion.Control><Text size="xs">All eight ΔSCF solutions</Text></Accordion.Control>
          <Accordion.Panel>
            <Stack gap={2}>
              {g.runs.map((r) => (
                <Text key={`${r.state}${r.config}`} size="xs" ff={MONO} c={!r.ok || r.collapsed ? 'dimmed' : undefined}>
                  {r.state} {CONFIG_LABEL[r.config] ?? r.config}: {r.ok ? `${r.ev?.toFixed(3)} eV` : 'did not converge'}{r.collapsed ? ' (fell back to S₀)' : ''}{r.s2 != null ? ` · ⟨S²⟩ ${r.s2.toFixed(2)}` : ''}
                </Text>
              ))}
            </Stack>
          </Accordion.Panel>
        </Accordion.Item>
      </Accordion>
      <Text size="10px" c="dimmed" mt={4}>At the GFN2-xTB S<sub>0</sub> geometry. Each state is the lowest of four maximum-overlap SCF solutions (HOMO, HOMO−1 to LUMO, LUMO+1) that converged and did not collapse to S<sub>0</sub>; S<sub>1</sub> is the broken-symmetry open-shell singlet (⟨S²⟩ ≈ 1), not spin-purified. Unlike sTDA, ΔSCF can give the inverted singlet–triplet gaps of INVEST emitters. Method: Grimme group, ChemRxiv 2026 (doi 10.26434/chemrxiv.15013339).</Text>
    </Card>
  )
}

/** The singlets again from the OMNI-P3x machine-learning potential (TDA-ωB97X-D quality, seconds),
 * next to sTDA-xTB's: two independent estimates; trust them where they agree. */
function OmniCard({ o, stdaS1 }: { o: NonNullable<Excited['omnip3x']>; stdaS1?: number }) {
  const bright = o.excitations.filter((x) => (x.nm ?? 0) >= 200)
  return (
    <Card withBorder padding="sm">
      <Group gap={6} mb={4} wrap="wrap">
        <Text fw={600} size="sm">Singlets by OMNI-P3x (machine-learning potential)</Text>
        {o.uncertain && <Badge color="orange" variant="light" style={{ textTransform: 'none' }}>uncertain: the four networks disagree (unusual molecule for the model)</Badge>}
      </Group>
      <Refs ids={['omnip3x', 'omnip2x']} mt={-2} />
      <SimpleGrid cols={{ base: 2, sm: 3 }} spacing="xs">
        <Value label={<>E(S<sub>1</sub>), vertical</>} ev={o.s1_ev} extra={o.s1_nm ? `${o.s1_nm.toFixed(0)} nm` : ''} />
        {stdaS1 != null && o.s1_ev != null && <Value label={<>vs sTDA-xTB S<sub>1</sub></>} ev={stdaS1} extra={`differ by ${Math.abs(o.s1_ev - stdaS1).toFixed(2)} eV`} />}
        {o.lambda_max_nm != null && <Value label="λmax (strongest above 200 nm)" ev={1239.84 / o.lambda_max_nm} extra={`${o.lambda_max_nm.toFixed(0)} nm`} />}
      </SimpleGrid>
      <Stack gap={0} mt={6}>
        {o.excitations.map((x) => (
          <Text key={x.state} size="xs" ff={MONO} c={(x.nm ?? 0) < 200 ? 'dimmed' : undefined}>
            {x.state}: {x.ev.toFixed(2)} eV{x.nm ? ` · ${x.nm.toFixed(0)} nm` : ''} · f {x.f.toFixed(3)}{x.spread_ev != null ? ` · ±${x.spread_ev.toFixed(2)} eV` : ''}
          </Text>
        ))}
      </Stack>
      {bright.length > 0 && <Spectrum lines={bright} />}
      <Text size="10px" c="dimmed" mt={4}>At the GFN2-xTB S<sub>0</sub> geometry. A neural-network ensemble trained on TDA-ωB97X-D/def2-SVP singlets of closed-shell organic molecules (H, B, C, N, O, F, Si, P, S, Cl, Br, I); ± is the spread of the four networks. No triplets.</Text>
    </Card>
  )
}

/** Gaussian-broadened spectrum (σ in eV) on a wavelength axis. */
export function Spectrum({ lines, sigma = 0.25, emission }: { lines: { ev: number; f: number }[]; sigma?: number; emission?: number | null }) {
  const pal = useChartPalette()
  const c0 = pal.style(0).colour, c1 = pal.style(1).colour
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
      <path d={`M${x(nmMin)},${y(0)} ` + pts.map((p) => `L${x(p.nm).toFixed(1)},${y(p.y).toFixed(1)}`).join(' ') + ` L${x(nmMax)},${y(0)} Z`} fill={c0} fillOpacity={0.15} stroke={c0} strokeWidth={1.5} />
      {lines.filter((l) => 1239.84 / l.ev >= nmMin && 1239.84 / l.ev <= nmMax).map((l, i) => <line key={i} x1={x(1239.84 / l.ev)} x2={x(1239.84 / l.ev)} y1={y(0)} y2={y(Math.min(ymax, l.f / (Math.max(...lines.map((z) => z.f)) || 1) * ymax))} stroke="#1d1d1f" strokeWidth={1} />)}
      {emission && emission > nmMin && emission < nmMax && <g><line x1={x(emission)} x2={x(emission)} y1={10} y2={H - B} stroke={c1} strokeDasharray="4 3" /><text x={x(emission) + 3} y={20} fontSize="10" fill={c1}>emission</text></g>}
    </svg>
  )
}

/** S<sub>0</sub>, T<sub>1</sub>… with real subscripts. */
const St = ({ s, n }: { s: string; n: string | number }) => <>{s}<sub>{n}</sub></>

function Value({ label, ev, extra, kcal }: { label: ReactNode; ev?: number | null; extra?: ReactNode; kcal?: boolean }) {
  if (ev == null) return null
  return (
    <Paper p={8} radius="md" bg="#f5f5f7">
      <Text size="10px" c="dimmed">{label}</Text>
      <Text size="sm" fw={700} ff={MONO}>{ev.toFixed(2)} eV <Text span size="xs" c="dimmed">{extra}</Text></Text>
      {kcal && <Text size="10px" c="dimmed" ff={MONO}>{(ev * 23.06).toFixed(1)} kcal/mol</Text>}
    </Paper>
  )
}

function SpinDensity({ jobId }: { jobId: string }) {
  const q = useQuery({
    queryKey: ['cube', jobId, 'spin'],
    queryFn: () => api<{ cube: string; signed: boolean }>(`/api/compute-jobs/${jobId}/cube/?what=spin`),
    staleTime: Infinity,
  })
  const job = useQuery({ queryKey: ['compute-job', jobId, 'geom'], queryFn: () => api<{ result_xyz: string; input_xyz: string }>(`/api/compute-jobs/${jobId}/`), staleTime: Infinity })
  const xyz = job.data?.result_xyz || job.data?.input_xyz
  if (q.isError) return <Text size="xs" c="dimmed">Spin density not available for this geometry.</Text>
  if (!q.data || !xyz) return <Group gap="xs"><Loader size="xs" /><Text size="xs" c="dimmed">Computing the T<sub>1</sub> spin density…</Text></Group>
  return <Viewer3D xyz={xyz} volume={{ cube: q.data.cube, iso: 0.004, signed: q.data.signed }} height={260} name="T1 spin density" />
}

const orbitalKey = (label: string) => label.toLowerCase().replace('−', '-').replace(/\s+/g, '')

function OrbitalView({ jobId, what, label, xyz }: { jobId: string; what: string; label: string; xyz: string }) {
  const q = useQuery({
    queryKey: ['cube', jobId, what],
    queryFn: () => api<{ cube: string; signed: boolean; label: string }>(`/api/compute-jobs/${jobId}/cube/?what=${encodeURIComponent(what)}`),
    staleTime: Infinity,
  })
  return (
    <Box>
      <Text size="xs" fw={600} mb={2}>{label}</Text>
      {q.isError ? <Text size="xs" c="dimmed">Not available for this geometry.</Text>
        : !q.data ? <Group gap="xs" h={220} justify="center"><Loader size="xs" /><Text size="xs" c="dimmed">Computing the grid…</Text></Group>
        : <Viewer3D xyz={xyz} volume={{ cube: q.data.cube, iso: 0.05, signed: q.data.signed }} height={220} name={label} />}
    </Box>
  )
}

/** The orbitals of the dominant S0→S1 excitations, drawn like the T1 spin density: the
 * orbital the electron leaves and the one it goes to, at the S0 geometry. */
function TransitionOrbitals({ jobId, transitions }: { jobId: string; transitions: Transition[] }) {
  const [k, setK] = useState(0)
  const job = useQuery({ queryKey: ['compute-job', jobId, 'geom'], queryFn: () => api<{ result_xyz: string; input_xyz: string }>(`/api/compute-jobs/${jobId}/`), staleTime: Infinity })
  const xyz = job.data?.result_xyz || job.data?.input_xyz
  const top = transitions.filter((x, i) => i === 0 || x.weight >= 5).slice(0, 3)
  const t = top[Math.min(k, top.length - 1)]
  if (!t) return null
  return (
    <Box>
      {top.length > 1 && (
        <Group gap={4} mb={6}>
          {top.map((x, i) => (
            <Button key={i} size="compact-xs" variant={i === k ? 'filled' : 'light'} color="gray" onClick={() => setK(i)}>{x.from} → {x.to} · {x.weight}%</Button>
          ))}
        </Group>
      )}
      {!xyz ? <Loader size="xs" /> : (
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
          <OrbitalView jobId={jobId} what={orbitalKey(t.from)} label={`${t.from}${t.from_type ? ` (${t.from_type})` : ''}: the electron leaves`} xyz={xyz} />
          <OrbitalView jobId={jobId} what={orbitalKey(t.to)} label={`${t.to}${t.to_type ? ` (${t.to_type})` : ''}: the electron arrives`} xyz={xyz} />
        </SimpleGrid>
      )}
    </Box>
  )
}

export function ExcitedResults({ workflow }: { workflow: string }) {
  const q = useQuery({ queryKey: ['excited', workflow], queryFn: () => api<Excited>(`/api/chem/excited/${workflow}/`), refetchInterval: untilComplete(5000) })
  const d = q.data
  if (!d) return <NoResultYet q={q} what="excited-state results" />
  const nm = (ev?: number | null) => (ev && ev > 0.1 ? `${Math.round(1239.84 / ev)} nm` : '—')
  const s1 = d.s1_analysis
  const t1 = d.t1_analysis
  return (
    <Stack gap="xs">
      <SimpleGrid cols={{ base: 2, sm: 3 }} spacing="xs">
        <Value label={<>Triplet energy E<sub>T</sub> (adiabatic)</>} ev={d.e_t_adiabatic_ev} extra="ΔE" kcal />
        <Value label={<>E<sub>0-0</sub> (T<sub>1</sub>, with ZPE)</>} ev={d.e_00_ev} />
        <Value label={<>S<sub>1</sub> (vertical, sTDA)</>} ev={d.s1_vertical_ev} extra={d.s1_vertical_nm ? `${Math.round(d.s1_vertical_nm)} nm · f ${d.s1_f?.toFixed(3)}` : ''} kcal />
        <Value label={<>Vertical <St s="S" n={0} />→<St s="T" n={1} /></>} ev={d.vertical_s0_t1_ev} extra={nm(d.vertical_s0_t1_ev)} />
        <Value label={<>ΔE<sub>ST</sub> (S<sub>1</sub> − T<sub>1</sub>, vertical)</>} ev={d.delta_est_ev} extra={d.delta_est_ev != null && d.delta_est_ev < 0.3 ? 'small: TADF / fast ISC possible' : ''} />
        <Value label={<>Phosphorescence (vertical <St s="T" n={1} />→<St s="S" n={0} />)</>} ev={d.phosphorescence_ev} extra={d.phosphorescence_nm ? `${d.phosphorescence_nm} nm` : '—'} />
        <Value label="Absorption λmax (sTDA)" ev={d.lambda_max_nm ? 1239.84 / d.lambda_max_nm : undefined} extra={d.lambda_max_nm ? `${Math.round(d.lambda_max_nm)} nm` : ''} />
        <Value label={<>Fluorescence estimate (S<sub>1</sub> at the T<sub>1</sub> geometry)</>} ev={d.fluorescence_ev} extra={d.fluorescence_nm ? `${Math.round(d.fluorescence_nm)} nm` : ''} />
      </SimpleGrid>
      {(s1?.transitions?.length || t1?.character) && (
        <Card withBorder padding="sm">
          <Text fw={600} size="sm" mb={4}>Which orbitals, what character</Text>
          {s1?.transitions?.length ? (
            <Group gap={6} align="center" mb={4} wrap="wrap">
              <Text size="sm"><St s="S" n={0} />→<St s="S" n={1} /></Text>
              {s1.character && <Badge color={s1.character.includes('n,') ? 'grape' : 'blue'} variant="filled" style={{ textTransform: 'none' }}>{s1.character}</Badge>}
              {s1.transitions.slice(0, 3).map((t, i) => (
                <Badge key={i} variant="light" color="gray" style={{ textTransform: 'none' }}>
                  {t.from}{t.from_type ? ` (${t.from_type})` : ''} → {t.to}{t.to_type ? ` (${t.to_type})` : ''} · {t.weight}%
                </Badge>
              ))}
            </Group>
          ) : null}
          {t1?.character && (
            <Group gap={6} align="center" wrap="wrap">
              <Text size="sm"><St s="T" n={1} /></Text>
              <Badge color={t1.character.includes('n,') ? 'grape' : 'blue'} variant="filled" style={{ textTransform: 'none' }}>{t1.character}</Badge>
              {t1.somo_low && <Text size="xs" c="dimmed">singly occupied orbitals on {[...new Set([...(t1.somo_low.atoms ?? []), ...(t1.somo_high?.atoms ?? [])])].join(', ')}</Text>}
            </Group>
          )}
          <Text size="10px" c="dimmed" mt={4}>(n,π*) states (carbonyls, aza-arenes) cross to triplets fast (El-Sayed) and do HAT; (π,π*) states fluoresce and do energy transfer. Character from the orbitals' out-of-plane π weight and in-plane lone-pair weight.</Text>
        </Card>
      )}
      {d.s0_job && !!s1?.transitions?.length && (
        <Card withBorder padding="sm">
          <Text fw={600} size="sm" mb={4}>Orbitals of the main <St s="S" n={0} />→<St s="S" n={1} /> excitations (blue +, red −)</Text>
          <TransitionOrbitals jobId={d.s0_job} transitions={s1.transitions} />
          <Text size="10px" c="dimmed" mt={4}>Where the excitation moves charge: compare the two lobes (charge transfer when they sit on different parts of the molecule). GFN2-xTB orbitals at the S<sub>0</sub> geometry; the percentages are the sTDA weights.</Text>
        </Card>
      )}
      {d.t1_job && (
        <Card withBorder padding="sm">
          <Text fw={600} size="sm" mb={4}>Spin density of T<sub>1</sub> (blue α, red β)</Text>
          <SpinDensity jobId={d.t1_job} />
          <Text size="10px" c="dimmed" mt={4}>Where the two unpaired electrons sit in the relaxed triplet: the reactive sites for HAT and radical addition.</Text>
        </Card>
      )}
      {d.gxtb && <GxtbCard g={d.gxtb} />}
      {d.omnip3x && <OmniCard o={d.omnip3x} stdaS1={d.s1_vertical_ev} />}
      {!d.complete && <Alert color="gray" p="xs">Running: <St s="S" n={0} /> and <St s="T" n={1} /> optimisations with frequencies, then the vertical single points{d.stda_available ? ' and the sTDA-xTB spectra' : ''}.</Alert>}
      {d.absorption && d.absorption.length > 0 && <Spectrum lines={d.absorption} emission={d.fluorescence_nm} />}
      {d.gxtb_available === false && <Text size="xs" c="dimmed">S<sub>1</sub>–T<sub>1</sub> gaps for OLED emitters (TADF, inverted gaps) need excited-state g-xTB (xtb_ST-gxtb) on the server: your administrator can add it.</Text>}
      {d.gxtb_available === false && <Refs label="About it" ids={GXTB_REFS} />}
      {!d.stda_available && <Text size="xs" c="dimmed">UV-Vis, S<sub>1</sub> and fluorescence need sTDA-xTB (stda + xtb4stda) on the server; the triplet energy and phosphorescence come from xtb alone.</Text>}
      {!d.stda_available && <Refs label="About it" ids={['stda', 'stdaXtb']} />}
      {d.states.filter((s) => s.status === 'failed').map((s) => <Alert key={s.role} color="red" p="xs">{s.role}: {s.error}</Alert>)}
      <Text size="10px" c="dimmed">ΔSCF with spin-polarised GFN2-xTB for T<sub>1</sub>; S<sub>1</sub> from sTDA-xTB (vertical). Phosphorescence = vertical T<sub>1</sub>→S<sub>0</sub> gap at the T<sub>1</sub> geometry; the fluorescence estimate uses the T<sub>1</sub> geometry as a stand-in for the relaxed S<sub>1</sub>. Good for ranking and screening; refine with TD-DFT (DFT input from any geometry).</Text>
      <RefineDft workflow={workflow} ready={d.complete} />
    </Stack>
  )
}

function ExcitedPanel({ molfile, xyz, charge, mult, locked }: { molfile?: string; xyz?: string; charge: number; mult: number; locked?: Locked | null }) {
  const avail = useQuery({ queryKey: ['compute-availability'], queryFn: () => api<{ gxtb?: boolean }>('/api/chem/compute/availability/') })
  const geom = locked?.xyz ?? xyz
  const qc = useQueryClient()
  const [v, setV] = useState({ charge, solvent: '' })
  const [wf, setWf] = useState<string | null>(null)
  const run = useMutation({
    mutationFn: () => post<{ workflow: string; stda: boolean }>('/api/chem/excited/', { structure: molfile, ...v, multiplicity: mult, ...lockedBody(locked) }),
    onSuccess: (r) => { setWf(r.workflow); notifyOk(r.stda ? 'Excited states started (with sTDA spectra)' : 'Excited states started'); qc.invalidateQueries({ queryKey: ['compute-jobs'] }) },
    onError: notifyError,
  })
  return (
    <Card withBorder>
      <Group gap={6} mb={4}><IconSun size={16} /><Text fw={600}>Excited states: triplet energy, S<sub>1</sub>–T<sub>1</sub> gap, emission, UV-Vis</Text></Group>
      <Group gap="xs" align="end" mb="xs">
        <NumberInput size="xs" w={90} label="Charge" value={v.charge} onChange={(x) => setV({ ...v, charge: Number(x) || 0 })} />
        <Select size="xs" w={180} label="Solvent (ALPB)" placeholder="gas phase" clearable data={SOLVENTS} value={v.solvent || null} onChange={(x) => setV({ ...v, solvent: x ?? '' })} />
        <Button size="xs" leftSection={<IconPlayerPlay size={14} />} disabled={!molfile || mult !== 1} loading={run.isPending} onClick={() => run.mutate()}>Run</Button>
      </Group>
      {mult !== 1 && <Alert color="gray" p="xs" mb="xs">This structure has multiplicity {mult}. S<sub>0</sub>, T<sub>1</sub>, S<sub>1</sub> and the S–T gap start from a closed-shell (singlet) ground state: go back to the drawn state, or use the redox potentials below for a radical.</Alert>}
      {wf && <ExcitedResults workflow={wf} />}
      {geom && (
        <Box mt="sm">
          <ExcitedOptPanel xyz={geom} smiles={locked?.smiles} charge={v.charge} mult={mult} label={locked ? 'the locked 3D geometry' : 'the drawn structure (RDKit/MMFF 3D)'} gxtb={!!avail.data?.gxtb} />
        </Box>
      )}
    </Card>
  )
}

export default function PropertiesPanel({ molfile, xyz, charge, mult, locked }: { molfile?: string; xyz?: string; charge: number; mult: number; locked?: Locked | null }) {
  const [redox, setRedox] = useState<string | null>(null)
  const [open, setOpen] = useState<string[]>(['descriptors'])
  // what each property needs and how long it takes, so the list can be worked through top-down
  const item = (value: string, icon: ReactNode, title: string, what: string, time: string, body: ReactNode) => (
    <Accordion.Item value={value} key={value}>
      <Accordion.Control icon={icon}>
        <Group gap={8} wrap="wrap">
          <Text fw={600} size="sm">{title}</Text>
          <Badge size="xs" variant="light" color={time === 'instant' ? 'teal' : 'gray'} style={{ textTransform: 'none' }}>{time}</Badge>
        </Group>
        <Text size="xs" c="dimmed">{what}</Text>
      </Accordion.Control>
      <Accordion.Panel>{open.includes(value) ? body : null}</Accordion.Panel>
    </Accordion.Item>
  )
  return (
    <Stack gap="xs">
      <Text size="sm" c="dimmed">Open the property you need. Instant ones come from the structure; the others start calculations that keep running (and are kept in Your calculations) when you move on.</Text>
      <Accordion multiple value={open} onChange={setOpen} variant="separated" chevronPosition="right">
        {item('descriptors', <IconListDetails size={18} />, 'Drug-likeness and descriptors', 'logP, TPSA, solubility (ESOL), QED, rule of five, H-bond donors/acceptors, synthetic accessibility', 'instant', <DescriptorsCard molfile={molfile} />)}
        {item('sterics', <IconCube size={18} />, 'Sterics: Sterimol, buried volume, surface', 'Sterimol L/B1/B5 of a substituent, % buried volume around an atom, surface area and volume, on the 3D model', 'instant', <StericsCard xyz={xyz} />)}
        {item('logp', <IconDroplet size={18} />, 'Lipophilicity: logP from physics', 'The molecule in water and in octanol (GFN2-xTB, ALPB)', '1–2 min', <LogpCard molfile={molfile} charge={charge} mult={mult} locked={locked} />)}
        {item('pka', <IconFlask size={18} />, 'Acidity and basicity: pKa', 'Acidic protons and basic atoms found for you; isodesmic against a matched reference', 'a few minutes', <PkaCard molfile={molfile} charge={charge} mult={mult} locked={locked} />)}
        {item('bde', <IconScissors size={18} />, 'Bond dissociation energies', 'Pick bonds on the 3D model; homolytic BDEs (ΔH298)', 'minutes', <BdePanel molfile={molfile} xyz={xyz} locked={locked} />)}
        {item('excited', <IconSun size={18} />, 'Excited states and UV-Vis', 'Triplet energy, phosphorescence, UV-Vis and fluorescence (sTDA-xTB), singlets by OMNI-P3x, S₁–T₁ gap, S₁ and T₁ minima', 'minutes', <ExcitedPanel key={`ex-${charge}-${mult}`} molfile={molfile} xyz={xyz} charge={charge} mult={mult} locked={locked} />)}
        {item('redox', <IconBolt size={18} />, 'Redox potentials', 'E(ox), E(red) vs SCE and the excited-state potentials for photocatalysis', 'minutes', (
          <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm">
            <PhotoredoxStart key={`pr-${charge}-${mult}`} molfile={molfile} charge={charge} mult={mult} locked={locked} onStarted={setRedox} />
            <Box>{redox ? <PhotoredoxResults workflow={redox} /> : <Text size="sm" c="dimmed">E(ox), E(red) vs SCE, triplet energy and the excited-state potentials appear here.</Text>}</Box>
          </SimpleGrid>
        ))}
      </Accordion>
    </Stack>
  )
}
