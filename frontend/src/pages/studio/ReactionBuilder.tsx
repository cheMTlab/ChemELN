/** Bimolecular reaction profiles: place B against A in 3D, pick the forming bond(s), run.
 * The server optimises A and B, scans the forming bond(s) from the reactant complex, then
 * optimises (and verifies) RC, TS and PC and assembles the profile. */
import { Alert, Badge, Box, Button, Card, Group, NumberInput, Select, SimpleGrid, Slider, Stack, Switch, Text, TextInput } from '@mantine/core'
import { IconArrowsJoin, IconPlayerPlay } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'

import { api, post } from '../../api/client'
import type { ComputeJob, StudioResult } from '../../api/modules'
import type { Page } from '../../api/types'
import { notifyError, notifyOk } from '../../components/pickers'
import { energeticSpan, Profile } from './Mechanism'
import Viewer3D from './Viewer3D'

type Vec = [number, number, number]
type Mol = { sym: string[]; pos: Vec[]; charge: number; mult: number; label: string }

const RADII: Record<string, number> = { H: 0.31, C: 0.76, N: 0.71, O: 0.66, F: 0.57, P: 1.07, S: 1.05, Cl: 1.02, Br: 1.2, I: 1.39, B: 0.84, Si: 1.11 }
const SOLVENTS = ['acetonitrile', 'water', 'methanol', 'dmso', 'dmf', 'ch2cl2', 'thf', 'toluene', 'benzene', 'hexane']

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const mul = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k, a[2] * k]
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a: Vec): Vec => { const l = Math.hypot(...a) || 1; return mul(a, 1 / l) }
const dist = (a: Vec, b: Vec) => Math.hypot(...sub(a, b))
/** Rodrigues rotation of v about a unit axis k by angle t. */
const rot = (v: Vec, k: Vec, t: number): Vec => add(add(mul(v, Math.cos(t)), mul(cross(k, v), Math.sin(t))), mul(k, dot(k, v) * (1 - Math.cos(t))))
const centroid = (p: Vec[]): Vec => mul(p.reduce((s, x) => add(s, x), [0, 0, 0] as Vec), 1 / p.length)

export function parseXyzMol(xyz: string, charge = 0, mult = 1, label = ''): Mol {
  const lines = xyz.trim().split('\n')
  const n = parseInt(lines[0], 10)
  const sym: string[] = [], pos: Vec[] = []
  for (const l of lines.slice(2, 2 + n)) { const p = l.trim().split(/\s+/); sym.push(p[0]); pos.push([+p[1], +p[2], +p[3]]) }
  return { sym, pos, charge, mult, label }
}
export const toXyz = (sym: string[], pos: Vec[], title: string) => `${sym.length}\n${title}\n${sym.map((s, i) => `${s} ${pos[i].map((v) => v.toFixed(6)).join(' ')}`).join('\n')}\n`

/** Place B so that its atom b faces A's atom a along A's outward direction, at distance d,
 * then rotate B about that axis by theta (radians). */
export function placeComplex(A: Mol, B: Mol, a: number, b: number, d: number, theta: number): Vec[] {
  let uA = sub(A.pos[a], centroid(A.pos))
  uA = Math.hypot(...uA) < 1e-3 ? [0, 0, 1] : norm(uA)
  let uB = sub(B.pos[b], centroid(B.pos))
  uB = Math.hypot(...uB) < 1e-3 ? [0, 0, 1] : norm(uB)
  const target = mul(uA, -1)
  // rotation taking uB onto -uA
  const axis = cross(uB, target)
  const s = Math.hypot(...axis), c = dot(uB, target)
  const k: Vec = s < 1e-6 ? (Math.abs(uB[0]) < 0.9 ? norm(cross(uB, [1, 0, 0])) : norm(cross(uB, [0, 1, 0]))) : mul(axis, 1 / s)
  const ang = s < 1e-6 ? (c > 0 ? 0 : Math.PI) : Math.atan2(s, c)
  const bAtom = B.pos[b]
  return B.pos.map((p) => {
    let v = rot(sub(p, bAtom), k, ang)
    v = rot(v, uA, theta)
    return add(add(A.pos[a], mul(uA, d)), v)
  })
}

/** Local plane normal of a molecule at a pair of atoms: from the atom farthest from their line. */
function pairNormal(M: Mol, i: number, j: number): Vec {
  const e = norm(sub(M.pos[j], M.pos[i]))
  let best: Vec | null = null, bd = 0.3
  M.pos.forEach((p, k) => {
    if (k === i || k === j) return
    const v = sub(p, M.pos[i])
    const perp = sub(v, mul(e, dot(v, e)))
    if (Math.hypot(...perp) > bd) { bd = Math.hypot(...perp); best = perp }
  })
  const ref: Vec = best ?? (Math.abs(e[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])
  return norm(cross(e, ref))
}

/** Face-to-face approach for a concerted cycloaddition: B's pair (b, b2) is laid parallel
 * over A's pair (a, a2), the two π-faces facing each other, midpoints d apart; then B is
 * turned by theta about the approach normal. */
export function placeConcerted(A: Mol, B: Mol, a: number, b: number, a2: number, b2: number, d: number, theta = 0): Vec[] {
  const e1 = norm(sub(A.pos[a2], A.pos[a])), e3 = pairNormal(A, a, a2), e2 = cross(e3, e1)
  const f1 = norm(sub(B.pos[b2], B.pos[b])), f3 = pairNormal(B, b, b2), f2 = cross(f3, f1)
  const midA = mul(add(A.pos[a], A.pos[a2]), 0.5), midB = mul(add(B.pos[b], B.pos[b2]), 0.5)
  // put B on the side of A's face that points away from A's own centre
  const side = dot(sub(centroid(A.pos), midA), e3) > 0 ? -1 : 1
  const n = mul(e3, side)
  const tgt: [Vec, Vec, Vec] = [e1, mul(e2, -side), mul(e3, -side)] // f1, f2, f3 map onto these
  return B.pos.map((p) => {
    const v = sub(p, midB)
    const c: Vec = [dot(v, f1), dot(v, f2), dot(v, f3)]
    let w = add(add(mul(tgt[0], c[0]), mul(tgt[1], c[1])), mul(tgt[2], c[2]))
    w = rot(w, n, theta)
    return add(add(midA, mul(n, d)), w)
  })
}

/** Rotation about the approach axis that brings a second pair of atoms closest (concerted). */
export function bestTheta(A: Mol, B: Mol, a: number, b: number, d: number, a2: number, b2: number) {
  let best = 0, bd = Infinity
  for (let deg = 0; deg < 360; deg += 3) {
    const p = placeComplex(A, B, a, b, d, (deg * Math.PI) / 180)
    const x = dist(A.pos[a2], p[b2])
    if (x < bd) { bd = x; best = deg }
  }
  return best
}

function useMolecule(smiles: string) {
  return useQuery({
    queryKey: ['rxn-mol', smiles],
    queryFn: () => post<StudioResult>('/api/chem/studio/', { structure: smiles, outputs: ['ids', 'xyz'] }),
    enabled: smiles.trim().length > 0,
    staleTime: Infinity,
    retry: false,
  })
}

export default function ReactionBuilder() {
  const qc = useQueryClient()
  const [sa, setSa] = useState('CBr')
  const [sb, setSb] = useState('[Cl-]')
  const ra = useMolecule(sa)
  const rb = useMolecule(sb)
  const [qa, setQa] = useState<number | null>(null)
  const [qb, setQb] = useState<number | null>(null)
  const A = useMemo(() => (ra.data?.xyz ? parseXyzMol(ra.data.xyz, qa ?? ra.data.charge, ra.data.multiplicity, sa) : null), [ra.data, qa, sa])
  const B = useMemo(() => (rb.data?.xyz ? parseXyzMol(rb.data.xyz, qb ?? rb.data.charge, rb.data.multiplicity, sb) : null), [rb.data, qb, sb])
  const [pick, setPick] = useState<number[]>([]) // complex indices: a, b(+nA), a2, b2(+nA)
  const [concerted, setConcerted] = useState(false)
  const [d, setD] = useState<number | ''>(3.2)
  const [deg, setDeg] = useState(0)
  const [dEnd, setDEnd] = useState<number | ''>('')
  const [steps, setSteps] = useState<number | ''>(18)
  const [solvent, setSolvent] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [wf, setWf] = useState<string | null>(null)

  const nA = A?.sym.length ?? 0
  const pairs = useMemo(() => {
    const p: [number, number][] = []
    for (let i = 0; i + 1 < pick.length; i += 2) p.push([pick[i], pick[i + 1] - nA])
    return p
  }, [pick, nA])
  const placed = useMemo(() => {
    if (!A || !B) return null
    if (!pairs.length) {
      // side by side so atoms can be picked
      const wA = Math.max(...A.pos.map((p) => p[0])) - Math.min(...B.pos.map((p) => p[0])) + 4
      return B.pos.map((p) => add(p, [wA, 0, 0] as Vec))
    }
    const [a, b] = pairs[0]
    if (concerted && pairs[1]) return placeConcerted(A, B, a, b, pairs[1][0], pairs[1][1], Number(d || 3.2), (deg * Math.PI) / 180)
    return placeComplex(A, B, a, b, Number(d || 3.2), (deg * Math.PI) / 180)
  }, [A, B, pairs, d, deg, concerted])
  const complexXyz = A && B && placed ? toXyz([...A.sym, ...B.sym], [...A.pos, ...placed], 'reactant complex') : ''
  const onPick = (i: number) => {
    const want = pick.length % 2 === 0 ? 'A' : 'B'
    if ((want === 'A' && i >= nA) || (want === 'B' && i < nA)) { notifyError(new Error(`Pick an atom of ${want === 'A' ? 'molecule A (left)' : 'molecule B'} next`)); return }
    const max = concerted ? 4 : 2
    const next = pick.length >= max ? [i] : [...pick, i]
    setPick(next)
    if (next.length === 4) setDeg(0)
  }
  const bondLabel = (a: number, bIdx: number) => (A && B ? `${A.sym[a]}${a + 1}(A) ··· ${B.sym[bIdx]}${bIdx + 1}(B)` : '')
  const productLen = pairs.length && A && B ? +(1.05 * ((RADII[A.sym[pairs[0][0]]] ?? 0.8) + (RADII[B.sym[pairs[0][1]]] ?? 0.8))).toFixed(2) : 1.6

  const run = useMutation({
    mutationFn: () => post<{ workflow: string }>('/api/chem/reaction-profile/', {
      title: title || `${sa} + ${sb}`, a_xyz: ra.data!.xyz, b_xyz: rb.data!.xyz, complex_xyz: complexXyz,
      a_charge: A!.charge, b_charge: B!.charge, a_multiplicity: A!.mult, b_multiplicity: B!.mult,
      bond: [pairs[0][0], pairs[0][1] + nA], bond2: pairs[1] ? [pairs[1][0], pairs[1][1] + nA] : [],
      d_start: Number(d || 3.2), d_end: Number(dEnd || productLen), steps: Number(steps || 18), solvent: solvent ?? '',
      spinpol: A!.mult > 1 || B!.mult > 1,
    }),
    onSuccess: (r) => { setWf(r.workflow); notifyOk('Reaction profile started'); qc.invalidateQueries({ queryKey: ['compute-jobs'] }) },
    onError: notifyError,
  })
  const optComplex = useMutation({
    mutationFn: () => post('/api/chem/workflows/', { title: `${title || `${sa} + ${sb}`} · complex`, input_xyz: complexXyz, options: { charge: (A?.charge ?? 0) + (B?.charge ?? 0), multiplicity: (A?.mult ?? 1) + (B?.mult ?? 1) - 1, solvent: solvent || undefined }, steps: [{ kind: 'xtb_hess' }] }),
    onSuccess: () => { notifyOk('Optimising the complex (with verification)'); qc.invalidateQueries({ queryKey: ['compute-jobs'] }) },
    onError: notifyError,
  })

  return (
    <Stack gap="sm">
      <Group gap={6}><IconArrowsJoin size={16} /><Text fw={600}>Reaction profile: A + B</Text></Group>
      <Text size="xs" c="dimmed">Enter two reactants, click the atom of A then the atom of B that bond (for a concerted cycloaddition switch on the second bond and pick a second pair). B is turned to face A along A's outward direction (backside attack for SN2), at the chosen distance; rotate it about the approach axis as you like.</Text>
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
        <Group gap="xs" align="end" wrap="nowrap">
          <TextInput size="xs" style={{ flex: 1 }} label="A (SMILES)" value={sa} onChange={(e) => { setSa(e.target.value); setPick([]) }} error={ra.isError ? 'not a structure' : undefined} />
          <NumberInput size="xs" w={70} label="charge" value={qa ?? ra.data?.charge ?? 0} onChange={(x) => setQa(Number(x) || 0)} />
        </Group>
        <Group gap="xs" align="end" wrap="nowrap">
          <TextInput size="xs" style={{ flex: 1 }} label="B (SMILES)" value={sb} onChange={(e) => { setSb(e.target.value); setPick([]) }} error={rb.isError ? 'not a structure' : undefined} />
          <NumberInput size="xs" w={70} label="charge" value={qb ?? rb.data?.charge ?? 0} onChange={(x) => setQb(Number(x) || 0)} />
        </Group>
      </SimpleGrid>
      <Group gap="xs">
        {[['SN2: CH3Br + Cl⁻', 'CBr', '[Cl-]'], ['Diels–Alder: butadiene + ethylene', 'C=CC=C', 'C=C'], ['Radical addition: CH3• + ethylene', '[CH3]', 'C=C'], ['HAT: CH3• + methanol', '[CH3]', 'CO']].map(([l, x, y]) => (
          <Button key={l} size="compact-xs" variant="light" onClick={() => { setSa(x); setSb(y); setPick([]); setQa(null); setQb(null); setConcerted(l.startsWith('Diels')) }}>{l}</Button>
        ))}
      </Group>
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm">
        <Box>
          {complexXyz ? <Viewer3D xyz={complexXyz} labels highlight={pick} onPick={onPick} height={340} /> : <Text size="sm" c="dimmed">Enter both reactants.</Text>}
        </Box>
        <Stack gap="xs">
          <Switch size="xs" label="Concerted: a second bond forms at the same time (cycloaddition)" checked={concerted} onChange={(e) => { setConcerted(e.currentTarget.checked); setPick(pick.slice(0, 2)) }} />
          <Group gap={4}>
            {pairs.map(([a, b], k) => <Badge key={k} variant="light" style={{ textTransform: 'none' }}>{k === 0 ? 'bond' : 'second bond'}: {bondLabel(a, b)}</Badge>)}
            {!pairs.length && <Text size="xs" c="orange">Click an atom of A, then an atom of B{concerted ? ' (twice: two pairs)' : ''}.</Text>}
            {pick.length % 2 === 1 && <Text size="xs" c="dimmed">now an atom of B…</Text>}
          </Group>
          <Group grow gap="xs">
            <NumberInput size="xs" label="Start distance (Å)" min={2} max={5} step={0.1} decimalScale={2} value={d} onChange={(x) => setD(x === '' ? '' : Number(x))} />
            <NumberInput size="xs" label="End: bond length (Å)" min={0.9} max={3} step={0.05} decimalScale={2} placeholder={String(productLen)} value={dEnd} onChange={(x) => setDEnd(x === '' ? '' : Number(x))} />
            <NumberInput size="xs" label="Points" min={8} max={40} value={steps} onChange={(x) => setSteps(x === '' ? '' : Number(x))} />
          </Group>
          {pairs.length > 0 && (
            <Box>
              <Text size="xs" fw={500}>Rotation of B about the approach axis: {deg}°</Text>
              <Slider size="sm" min={0} max={357} step={3} value={deg} onChange={setDeg} label={(v) => `${v}°`} />
            </Box>
          )}
          <Group grow gap="xs">
            <Select size="xs" label="Solvent (ALPB)" placeholder="gas phase" clearable data={SOLVENTS} value={solvent} onChange={setSolvent} />
            <TextInput size="xs" label="Title" placeholder={`${sa} + ${sb}`} value={title} onChange={(e) => setTitle(e.target.value)} />
          </Group>
          {A && B && <Text size="xs" c="dimmed">Total charge {A.charge + B.charge}, multiplicity {A.mult + B.mult - 1}{A.mult > 1 || B.mult > 1 ? ' (spin-polarised)' : ''}.</Text>}
          <Group gap="xs">
            <Button size="xs" leftSection={<IconPlayerPlay size={14} />} disabled={!pairs.length || (concerted && pairs.length < 2)} loading={run.isPending} onClick={() => run.mutate()}>Run reaction profile</Button>
            <Button size="xs" variant="default" disabled={!pairs.length} loading={optComplex.isPending} onClick={() => optComplex.mutate()}>Only optimise this complex</Button>
          </Group>
          <Text size="10px" c="dimmed">Runs: A and B (opt + freq), a relaxed scan of the forming bond{concerted ? 's (concerted)' : ''} from the complex, then RC, TS (P-RFO) and PC with frequencies, each verified (no imaginary mode for minima, exactly one for the TS, up to 10 min of displaced retries).</Text>
        </Stack>
      </SimpleGrid>
      {wf && <ProfileProgress workflow={wf} />}
    </Stack>
  )
}

function ProfileProgress({ workflow }: { workflow: string }) {
  const jobs = useQuery({
    queryKey: ['rxn-jobs', workflow],
    queryFn: () => api<Page<ComputeJob>>('/api/compute-jobs/?page_size=100'),
    refetchInterval: 5000,
  })
  const mine = (jobs.data?.results ?? []).filter((j) => j.workflow === workflow).sort((a, b) => a.step - b.step)
  const scan = mine.find((j) => j.kind === 'xtb_scan')
  const mechId = scan?.results?.profile_mechanism
  const studyWf = scan?.results?.profile_study
  const study = (jobs.data?.results ?? []).filter((j) => studyWf && j.workflow === studyWf)
  const energies = useQuery({
    queryKey: ['rxn-energies', mechId, study.map((j) => j.status).join()],
    queryFn: () => api<{ species: { id: string; label: string; kind: string; g: number | null; e: number | null }[] }>(`/api/mechanisms/${mechId}/energies/`),
    enabled: !!mechId,
  })
  const sp = energies.data?.species ?? []
  return (
    <Card withBorder padding="sm">
      <Group gap={4} mb={6}>
        {[...mine, ...study].map((j) => (
          <Badge key={j.id} size="sm" variant="light" color={{ done: 'teal', failed: 'red', running: 'blue', queued: 'gray', waiting: 'gray' }[j.status]} style={{ textTransform: 'none' }}>
            {String(j.options?.role ?? j.kind).replace('reactant', 'reactant').toUpperCase()} {j.status}
          </Badge>
        ))}
      </Group>
      {sp.length > 0 && sp.some((x) => x.g != null) ? (
        <>
          <Profile species={sp.map((x) => ({ id: x.id, label: x.label, kind: x.kind as 'int' | 'ts', terms: [] }))} values={sp.map((x) => x.g)} span={energeticSpan(sp.map((x) => x.g), sp.map((x) => x.kind), false)} />
          <Text size="xs" c="dimmed">ΔG (quasi-harmonic, 298 K, 1 M) relative to the separated reactants; ΔE: {sp.map((x) => `${x.label} ${x.e ?? '…'}`).join(' · ')}. Saved as a profile in the mechanism builder.</Text>
        </>
      ) : <Alert color="gray" p="xs">Running: reactants, then the scan; RC, TS and PC start automatically when the scan is done.</Alert>}
    </Card>
  )
}
