/** "Find the TS": a four-step, touch-friendly guide. What you have → how to look for the TS →
 * tap the atoms → find it. The server scans, optimises and verifies the TS, follows it down to
 * the reaction complex and the product (quasi-IRC) and draws the profile. */
import { Alert, Badge, Box, Button, Card, Group, NumberInput, Paper, SegmentedControl, Select, SimpleGrid, Slider, Stack, Stepper, Text, ThemeIcon, UnstyledButton } from '@mantine/core'
import { IconArrowsJoin, IconAtom2, IconBolt, IconBox, IconFlask, IconLink, IconMathFunction, IconRefresh, IconRotate360, IconTarget } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useEffect, useMemo, useState } from 'react'

import { api, post } from '../../api/client'
import type { ComputeJob } from '../../api/modules'
import type { Page } from '../../api/types'
import { useApp } from '../../components/context'
import { notifyError, notifyOk } from '../../components/pickers'
import { energeticSpan, Profile } from './Mechanism'
import { type Reactant, ReactantCard, useGeometry } from './ReactionBuilder'
import { type Mol, type Move, NO_MOVE, parseXyzMol, placeBeside, placeComplex, placeConcerted, RADII, toXyz, transformFragment, type Vec } from './rxngeom'
import Viewer3D, { ModeViewer } from './Viewer3D'
import type { Locked } from './locked'

type Start = 'pair' | 'single' | 'complex' | 'guess'
type Approach = 'bond' | 'concerted' | 'dihedral' | 'direct'
const SOLVENTS = ['acetonitrile', 'water', 'methanol', 'dmso', 'dmf', 'ch2cl2', 'chcl3', 'thf', 'toluene', 'benzene', 'hexane']

function BigChoice({ icon, title, text, active, onClick, disabled }: { icon: ReactNode; title: string; text: string; active: boolean; onClick: () => void; disabled?: boolean }) {
  return (
    <UnstyledButton onClick={onClick} disabled={disabled} style={{ opacity: disabled ? 0.45 : 1 }}>
      <Paper p="md" radius="lg" withBorder style={{ minHeight: 120, borderWidth: active ? 2 : 1, borderColor: active ? 'var(--mantine-color-apple-6, #0071e3)' : undefined, background: active ? 'var(--mantine-color-blue-light)' : undefined, transition: 'all 120ms' }}>
        <Group gap="sm" wrap="nowrap" align="flex-start">
          <ThemeIcon size={44} radius="xl" variant={active ? 'filled' : 'light'}>{icon}</ThemeIcon>
          <div>
            <Text fw={700} size="md">{title}</Text>
            <Text size="sm" c="dimmed">{text}</Text>
          </div>
        </Group>
      </Paper>
    </UnstyledButton>
  )
}

const dist = (a: Vec, b: Vec) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

export default function TsFinder({ locked }: { locked?: Locked | null } = {}) {
  const { config } = useApp()
  const qc = useQueryClient()
  const jobsQ = useQuery({ queryKey: ['compute-jobs'], queryFn: () => api<Page<ComputeJob>>('/api/compute-jobs/?page_size=100'), refetchInterval: 6000 })
  const jobs = jobsQ.data?.results ?? []
  const [active, setActive] = useState(() => (localStorage.getItem('ct-ts-finder') ? 3 : 0))
  const [start, setStart] = useState<Start>('pair')
  const [approach, setApproach] = useState<Approach>('bond')
  const [ra, setRa] = useState<Reactant>(() => (locked ? { source: 'studio', smiles: '', jobId: null, charge: null, mult: null } : { source: 'smiles', smiles: 'CBr', jobId: null, charge: null, mult: null }))
  const [rb, setRb] = useState<Reactant>({ source: 'smiles', smiles: '[Cl-]', jobId: null, charge: null, mult: null })
  // extra partners (catalyst, base, second substrate): placed beside the complex, moved by hand
  const blank: Reactant = { source: 'smiles', smiles: '', jobId: null, charge: null, mult: null }
  const [rc, setRc] = useState<Reactant>(blank)
  const [rd, setRd] = useState<Reactant>(blank)
  const [extras, setExtras] = useState(0)
  const ga = useGeometry(ra, jobs, locked)
  const gb = useGeometry(rb, jobs, locked)
  const gc = useGeometry(rc, jobs, locked)
  const gd = useGeometry(rd, jobs, locked)
  const [moves, setMoves] = useState<Move[]>([NO_MOVE, NO_MOVE, NO_MOVE, NO_MOVE])
  const [frag, setFrag] = useState('0')
  const [taps, setTaps] = useState<number[]>([])
  const [d0, setD0] = useState(3.2)
  const [deg, setDeg] = useState(0)
  const [end, setEnd] = useState<number | ''>('')
  const [solvent, setSolvent] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [finder, setFinderState] = useState<string | null>(() => localStorage.getItem('ct-ts-finder'))
  const setFinder = (f: string | null) => { setFinderState(f); if (f) localStorage.setItem('ct-ts-finder', f); else localStorage.removeItem('ct-ts-finder') }

  const A = useMemo<Mol | null>(() => (ga.xyz ? parseXyzMol(ga.xyz, ga.charge, ga.mult) : null), [ga.xyz, ga.charge, ga.mult])
  const B = useMemo<Mol | null>(() => (gb.xyz ? parseXyzMol(gb.xyz, gb.charge, gb.mult) : null), [gb.xyz, gb.charge, gb.mult])
  const C = useMemo<Mol | null>(() => (extras >= 1 && gc.xyz ? parseXyzMol(gc.xyz, gc.charge, gc.mult) : null), [extras, gc.xyz, gc.charge, gc.mult])
  const D = useMemo<Mol | null>(() => (extras >= 2 && gd.xyz ? parseXyzMol(gd.xyz, gd.charge, gd.mult) : null), [extras, gd.xyz, gd.charge, gd.mult])
  const nA = A?.sym.length ?? 0
  const nB = B?.sym.length ?? 0
  useEffect(() => setTaps([]), [start, approach, ga.xyz, gb.xyz])
  const needTaps = approach === 'bond' ? 2 : approach === 'direct' ? 2 : 4

  // the structure the user taps on
  const structure = useMemo(() => {
    if (!A) return null
    if (start !== 'pair') return { sym: A.sym, pos: transformFragment(A.pos, moves[0]) }
    if (!B) return null
    let pos: Vec[]
    if (taps.length >= 2) {
      const a = taps[0], b = taps[1] - nA
      pos = approach === 'concerted' && taps.length === 4
        ? placeConcerted(A, B, a, b, taps[2], taps[3] - nA, d0, (deg * Math.PI) / 180)
        : placeComplex(A, B, a, b, d0, (deg * Math.PI) / 180)
    } else {
      const w = Math.max(...A.pos.map((p) => p[0])) - Math.min(...B.pos.map((p) => p[0])) + 4
      pos = B.pos.map((p) => [p[0] + w, p[1], p[2]] as Vec)
    }
    // each fragment as placed, then as you moved it
    const posA = transformFragment(A.pos, moves[0])
    const posB = transformFragment(pos, moves[1])
    let sym = [...A.sym, ...B.sym]
    let all = [...posA, ...posB]
    ;[C, D].forEach((M, k) => {
      if (!M) return
      const placed = transformFragment(placeBeside([...A.pos, ...pos], M.pos, k), moves[2 + k])
      sym = [...sym, ...M.sym]
      all = [...all, ...placed]
    })
    return { sym, pos: all }
  }, [A, B, C, D, start, taps, approach, d0, deg, nA, moves])
  const xyz = structure ? toXyz(structure.sym, structure.pos, 'reaction complex') : ''

  const onTap = (i: number) => {
    if (start === 'pair') {
      const wantA = taps.length % 2 === 0
      if (i >= nA + nB) { notifyError(new Error('The bond to scan is between A and B: the extra partners are spectators (move them with the arrows).')); return }
      if (wantA !== i < nA) { notifyError(new Error(`Tap an atom of ${wantA ? 'A (left)' : 'B'} next`)); return }
    }
    setTaps(taps.length >= needTaps ? [i] : [...taps, i])
  }
  // forming or breaking, and sensible distances
  const coord = useMemo(() => {
    if (!structure || taps.length < 2 || approach === 'dihedral') return null
    const [a, b] = taps
    const now = dist(structure.pos[a], structure.pos[b])
    const bonded = (RADII[structure.sym[a]] ?? 0.8) + (RADII[structure.sym[b]] ?? 0.8)
    const breaking = now < 1.3 * bonded
    return { now: +now.toFixed(2), target: breaking ? +(now + 1.6).toFixed(2) : +(1.05 * bonded).toFixed(2), breaking }
  }, [structure, taps, approach])
  const partners = start === 'pair' ? [ga, gb, ...(C ? [gc] : []), ...(D ? [gd] : [])] : [ga]
  const charge = partners.reduce((q, g) => q + g.charge, 0)
  const mult = partners.reduce((m, g) => m + g.mult - 1, 0) + 1
  const nudge = (k: keyof Move, v: number) => setMoves((ms) => ms.map((m, i) => (i === Number(frag) ? { ...m, [k]: m[k] + v } : m)))
  const label = (i: number) => (structure ? `${structure.sym[i]}${i + 1}` : '')
  const ready = !!xyz && taps.length === needTaps
  const plan = !ready ? '' : approach === 'dihedral'
    ? `Rotate ${taps.map(label).join('–')} through 360°, optimise the TS at the top of the barrier, then follow it down to both minima.`
    : approach === 'direct'
      ? `Optimise your guess as a TS following ${label(taps[0])}···${label(taps[1])}, check it has one imaginary mode, then follow it down to both sides.`
      : `${coord?.breaking ? 'Stretch' : 'Bring together'} ${label(taps[0])}···${label(taps[1])}${approach === 'concerted' ? ` and ${label(taps[2])}···${label(taps[3])}` : ''} from ${coord?.now} to ${end || coord?.target} Å, optimise the TS at the top, check it, then follow it down to the reaction complex and the product.`

  const run = useMutation({
    mutationFn: () => post<{ finder: string }>('/api/chem/ts-finder/', {
      title: title || (start === 'pair' ? `${ga.label} + ${gb.label}` : ga.label || 'Reaction'),
      complex_xyz: xyz,
      reactants: start === 'pair' ? partners.map((g) => ({ xyz: g.xyz, charge: g.charge, multiplicity: g.mult, label: g.label, smiles: g.smiles, keep_conformations: g.keep })) : [],
      approach,
      atoms: approach === 'concerted' ? [taps[0], taps[1]] : taps,
      atoms2: approach === 'concerted' ? [taps[2], taps[3]] : [],
      scan_start: approach === 'dihedral' ? -180 : coord?.now,
      scan_end: approach === 'dihedral' ? undefined : Number(end || coord?.target),
      steps: 20, charge, multiplicity: mult, solvent: solvent ?? '',
    }),
    onSuccess: (r) => { setFinder(r.finder); setActive(3); notifyOk('Looking for the TS…'); qc.invalidateQueries({ queryKey: ['compute-jobs'] }) },
    onError: notifyError,
  })

  const done = jobs.filter((j) => j.status === 'done' && (j.result_xyz || j.input_xyz) && j.kind !== 'xtb_scan')
  const fromJob = start === 'complex' || start === 'guess'
  return (
    <Stack gap="md">
      <Group gap={8}><ThemeIcon radius="xl" size="lg"><IconTarget size={20} /></ThemeIcon><Text fw={700} fz="lg">Find the transition state</Text></Group>
      <Stepper active={active} onStepClick={(s) => (s < 3 || finder) && setActive(s)} size="sm" allowNextStepsSelect={false}>
        <Stepper.Step label="What do you have?">
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm" mt="md">
            <BigChoice icon={<IconArrowsJoin />} title="Two reactants" text="A + B: an addition, a substitution, a cycloaddition, a radical attack…" active={start === 'pair'} onClick={() => { setStart('pair'); setApproach('bond'); setRa({ ...ra, source: locked ? 'studio' : 'smiles' }) }} />
            <BigChoice icon={<IconAtom2 />} title="One molecule" text="Intramolecular: a cyclisation, a rearrangement, a rotation" active={start === 'single'} onClick={() => { setStart('single'); setRa(locked ? { source: 'studio', smiles: '', jobId: null, charge: null, mult: null } : { source: 'smiles', smiles: 'C=CCCC[CH2]', jobId: null, charge: null, mult: null }) }} />
            <BigChoice icon={<IconBox />} title="A complex I already computed" text="Start from an optimised reaction complex in your calculations" active={start === 'complex'} onClick={() => { setStart('complex'); setRa({ ...ra, source: 'job' }) }} />
            <BigChoice icon={<IconFlask />} title="A TS guess" text="A structure near the top of the barrier: optimise it straight away" active={start === 'guess'} onClick={() => { setStart('guess'); setApproach('direct'); setRa({ ...ra, source: 'job' }) }} />
          </SimpleGrid>
          <Box mt="md">
            {start === 'pair' ? (
              <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm">
                <ReactantCard name="A" r={ra} set={setRa} geom={ga} jobs={jobs} editorKind={config.structure_editor} locked={locked} />
                <ReactantCard name="B" r={rb} set={setRb} geom={gb} jobs={jobs} editorKind={config.structure_editor} locked={locked} />
                {extras >= 1 && <ReactantCard name="C (extra partner)" r={rc} set={setRc} geom={gc} jobs={jobs} editorKind={config.structure_editor} locked={locked} onRemove={() => { setExtras(extras - 1); if (extras === 1) setRc(blank) }} />}
                {extras >= 2 && <ReactantCard name="D (extra partner)" r={rd} set={setRd} geom={gd} jobs={jobs} editorKind={config.structure_editor} locked={locked} onRemove={() => { setExtras(1); setRd(blank) }} />}
                {extras < 2 && (
                  <Button variant="light" onClick={() => setExtras(extras + 1)} style={{ alignSelf: 'center' }}>
                    + Add a partner (catalyst, base, second substrate)
                  </Button>
                )}
              </SimpleGrid>
            ) : fromJob ? (
              <Select size="md" label={start === 'guess' ? 'Your TS guess' : 'Your reaction complex'} placeholder="tap to choose" searchable value={ra.jobId} onChange={(v) => setRa({ ...ra, source: 'job', jobId: v, charge: null, mult: null })}
                data={done.map((j) => ({ value: j.id, label: `${j.title || j.smiles || 'structure'} · ${j.kind.replace('xtb_', '')}${j.results?.imaginary === 1 ? ' (1 imaginary)' : ''}` }))} />
            ) : (
              <ReactantCard name="A" r={ra} set={setRa} geom={ga} jobs={jobs} editorKind={config.structure_editor} locked={locked} />
            )}
          </Box>
          <Group justify="flex-end" mt="md"><Button size="md" disabled={!A || (start === 'pair' && !B)} onClick={() => setActive(1)}>Next</Button></Group>
        </Stepper.Step>

        <Stepper.Step label="How to look for it?">
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm" mt="md">
            <BigChoice icon={<IconLink />} title="Form or break a bond" text="Tap the two atoms. I'll work out whether it forms or breaks." active={approach === 'bond'} onClick={() => setApproach('bond')} disabled={start === 'guess'} />
            <BigChoice icon={<IconMathFunction />} title="Two bonds at once" text="Concerted: Diels–Alder, [3+2], ene… tap two pairs of atoms." active={approach === 'concerted'} onClick={() => setApproach('concerted')} disabled={start === 'guess'} />
            <BigChoice icon={<IconRotate360 />} title="Rotate around a bond" text="Atropisomers, amide or biaryl rotation: tap four atoms (a dihedral)." active={approach === 'dihedral'} onClick={() => setApproach('dihedral')} disabled={start === 'pair' || start === 'guess'} />
            <BigChoice icon={<IconBolt />} title="Optimise my guess directly" text="Skip the scan. Tap the two atoms of the bond that forms or breaks." active={approach === 'direct'} onClick={() => setApproach('direct')} disabled={start === 'pair'} />
          </SimpleGrid>
          <Group justify="space-between" mt="md">
            <Button size="md" variant="default" onClick={() => setActive(0)}>Back</Button>
            <Button size="md" onClick={() => setActive(2)}>Next</Button>
          </Group>
        </Stepper.Step>

        <Stepper.Step label="Tap the atoms">
          <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md" mt="md">
            <Box>{xyz ? <Viewer3D xyz={xyz} labels highlight={taps} onPick={onTap} height={420} /> : <Alert>Choose the structure first.</Alert>}</Box>
            <Stack gap="sm">
              <Text fw={600}>
                {start === 'pair' ? (taps.length % 2 === 0 ? 'Tap an atom of A (left)…' : '…then the atom of B it bonds to') : `Tap ${needTaps} atoms`}
                {' '}<Badge variant="light">{taps.length}/{needTaps}</Badge>
              </Text>
              <Group gap={6}>{taps.map((t, k) => <Badge key={k} size="lg" variant="filled" style={{ textTransform: 'none' }}>{label(t)}</Badge>)}</Group>
              <Button size="sm" variant="subtle" leftSection={<IconRefresh size={16} />} w="fit-content" onClick={() => setTaps([])}>Start again</Button>
              {start === 'pair' && taps.length >= 2 && (
                <Card withBorder padding="sm">
                  <Text size="sm" fw={500}>Distance between them: {d0.toFixed(1)} Å</Text>
                  <Slider size="lg" min={2.2} max={4.5} step={0.1} value={d0} onChange={setD0} mb="md" />
                  <Text size="sm" fw={500}>Turn B: {deg}°</Text>
                  <Slider size="lg" min={0} max={357} step={3} value={deg} onChange={setDeg} />
                </Card>
              )}
              {xyz && (
                <Card withBorder padding="sm">
                  <Text size="sm" fw={500} mb={4}>Move a fragment by hand</Text>
                  <SegmentedControl size="sm" fullWidth value={frag} onChange={setFrag}
                    data={(start === 'pair' ? ['A', 'B', ...(C ? ['C'] : []), ...(D ? ['D'] : [])] : ['Molecule']).map((l, i) => ({ value: String(i), label: l }))} />
                  <SimpleGrid cols={3} spacing={6} mt="xs">
                    {([['dx', 'x'], ['dy', 'y'], ['dz', 'z']] as const).map(([k, l]) => (
                      <Group key={k} gap={4} justify="center" wrap="nowrap">
                        <Button size="compact-sm" variant="default" onClick={() => nudge(k, -0.25)}>−{l}</Button>
                        <Button size="compact-sm" variant="default" onClick={() => nudge(k, 0.25)}>+{l}</Button>
                      </Group>
                    ))}
                    {([['rx', 'x'], ['ry', 'y'], ['rz', 'z']] as const).map(([k, l]) => (
                      <Group key={k} gap={4} justify="center" wrap="nowrap">
                        <Button size="compact-sm" variant="light" onClick={() => nudge(k, -15)}>⟲{l}</Button>
                        <Button size="compact-sm" variant="light" onClick={() => nudge(k, 15)}>⟳{l}</Button>
                      </Group>
                    ))}
                  </SimpleGrid>
                  <Group justify="space-between" mt={6}>
                    <Text size="xs" c="dimmed">Shift 0.25 Å, turn 15° per tap{taps.length >= 2 && structure ? ` · ${label(taps[0])}···${label(taps[1])} now ${dist(structure.pos[taps[0]], structure.pos[taps[1]]).toFixed(2)} Å` : ''}</Text>
                    <Button size="compact-xs" variant="subtle" color="gray" onClick={() => setMoves((ms) => ms.map((m, i) => (i === Number(frag) ? NO_MOVE : m)))}>Reset</Button>
                  </Group>
                </Card>
              )}
              {coord && approach !== 'direct' && (
                <Card withBorder padding="sm">
                  <Text size="sm">{coord.breaking ? 'Breaking' : 'Forming'} a bond: now {coord.now} Å</Text>
                  <NumberInput size="md" label="End distance (Å)" step={0.05} decimalScale={2} placeholder={String(coord.target)} value={end} onChange={(x) => setEnd(x === '' ? '' : Number(x))} />
                </Card>
              )}
              <Text size="sm" c="dimmed">Charge {charge}, multiplicity {mult}{mult > 1 ? ' (open shell, spin-polarised)' : ''}</Text>
            </Stack>
          </SimpleGrid>
          <Group justify="space-between" mt="md">
            <Button size="md" variant="default" onClick={() => setActive(1)}>Back</Button>
            <Button size="md" disabled={!ready} onClick={() => setActive(3)}>Next</Button>
          </Group>
        </Stepper.Step>

        <Stepper.Step label="Find it">
          {!finder ? (
            <Stack gap="md" mt="md">
              <Paper p="lg" radius="lg" bg="var(--mantine-color-blue-light)">
                <Text fw={600} mb={4}>The plan</Text>
                <Text>{plan || 'Go back and tap the atoms.'}</Text>
                {start === 'pair' && <Text size="sm" c="dimmed" mt={4}>The separated reactants are optimised too, so the profile starts from A + B.</Text>}
                <Text size="sm" c="dimmed" mt={4}>Every structure is checked: no imaginary mode for minima, exactly one for the TS (with automatic retries).</Text>
              </Paper>
              <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
                <Select size="md" label="Solvent" placeholder="gas phase" clearable data={SOLVENTS} value={solvent} onChange={setSolvent} />
                <Select size="md" label="Name" searchable placeholder={start === 'pair' ? `${ga.label} + ${gb.label}` : 'my reaction'} data={title ? [title] : []} value={title || null} onSearchChange={setTitle} />
              </SimpleGrid>
              <Group justify="space-between">
                <Button size="md" variant="default" onClick={() => setActive(2)}>Back</Button>
                <Button size="lg" radius="xl" leftSection={<IconTarget size={20} />} disabled={!ready} loading={run.isPending} onClick={() => run.mutate()}>Find the TS</Button>
              </Group>
            </Stack>
          ) : <FinderProgress finder={finder} onNew={() => { setFinder(null); setActive(0); setTaps([]) }} />}
        </Stepper.Step>
      </Stepper>
    </Stack>
  )
}

type Brief = { id: string; kind: string; status: string; error: string; imaginary: number | null; imaginary_freqs: number[]; verified: boolean | null; note: string; energy_eh: number | null }
type Status = { stages: Record<string, Brief[]>; mechanism: string | null; geometries: { ts?: string; rc?: string; pc?: string }; complete: boolean; ts_id: string | null }

function FinderProgress({ finder, onNew }: { finder: string; onNew: () => void }) {
  const q = useQuery({ queryKey: ['finder', finder], queryFn: () => api<Status>(`/api/chem/ts-finder/${finder}/`), refetchInterval: (qq) => ((qq.state.data as Status | undefined)?.complete ? false : 5000) })
  const ts = useQuery({ queryKey: ['compute-job', q.data?.ts_id], queryFn: () => api<ComputeJob>(`/api/compute-jobs/${q.data!.ts_id}/`), enabled: !!q.data?.ts_id && !!q.data?.geometries.ts })
  const energies = useQuery({
    queryKey: ['finder-energies', q.data?.mechanism],
    queryFn: () => api<{ species: { id: string; label: string; kind: string; g: number | null; e: number | null }[] }>(`/api/mechanisms/${q.data!.mechanism}/energies/`),
    enabled: !!q.data?.mechanism,
  })
  const s = q.data?.stages ?? {}
  const steps: [string, string, Brief[] | undefined][] = [
    ['reactant', 'Reactants', s.reactant],
    ['scan', 'Scan', s.scan],
    ['ts', 'Transition state', s.ts],
    ['irc', 'Down to both sides', [...(s.irc_plus ?? []), ...(s.irc_minus ?? [])]],
  ]
  const colour = (b: Brief[] | undefined) => (!b?.length ? 'gray' : b.some((x) => x.status === 'failed') ? 'red' : b.every((x) => x.status === 'done') ? 'teal' : 'blue')
  const sp = energies.data?.species ?? []
  const tsB = s.ts?.[0]
  return (
    <Stack gap="md" mt="md">
      <Group gap="xs">
        {steps.filter(([k, , b]) => b?.length || k === 'ts' || k === 'irc').map(([k, l, b]) => (
          <Badge key={k} size="xl" radius="md" variant="light" color={colour(b)} style={{ textTransform: 'none' }}>
            {l}{b?.length ? (b.every((x) => x.status === 'done') ? ' ✓' : b.some((x) => x.status === 'failed') ? ' ✗' : ' …') : ''}
          </Badge>
        ))}
      </Group>
      {tsB?.status === 'done' && (
        <Alert color={tsB.imaginary === 1 ? 'teal' : 'orange'} radius="lg">
          {tsB.imaginary === 1 ? `Transition state found: one imaginary mode at ${Math.abs(tsB.imaginary_freqs[0] ?? 0).toFixed(0)}i cm⁻¹.` : tsB.note || 'The TS search did not give a clean saddle point.'}
        </Alert>
      )}
      {(q.data?.geometries.rc || q.data?.geometries.ts || q.data?.geometries.pc) && (
        <SimpleGrid cols={{ base: 1, md: 3 }} spacing="sm">
          {([['rc', 'Reaction complex'], ['ts', 'Transition state'], ['pc', 'Product']] as const).map(([k, l]) => (
            <Card key={k} withBorder padding="xs" radius="lg">
              <Text fw={600} mb={4}>{l}</Text>
              {k === 'ts' && ts.data?.files?.['normal-modes.g98.out'] && q.data?.geometries.ts
                ? <ModeViewer xyz={q.data.geometries.ts} g98={ts.data.files['normal-modes.g98.out']} height={240} />
                : q.data?.geometries[k] ? <Viewer3D xyz={q.data.geometries[k]!} height={240} /> : <Text size="sm" c="dimmed">…</Text>}
            </Card>
          ))}
        </SimpleGrid>
      )}
      {sp.some((x) => x.g != null) && (
        <Card withBorder radius="lg">
          <Profile species={sp.map((x) => ({ id: x.id, label: x.label, kind: x.kind as 'int' | 'ts', terms: [] }))} values={sp.map((x) => x.g)} span={energeticSpan(sp.map((x) => x.g), sp.map((x) => x.kind), false)} />
          <Text size="sm">ΔG (quasi-harmonic, 298 K, 1 M){sp[0] ? ` relative to ${sp[0].label}` : ''}. ΔE: {sp.map((x) => `${x.label} ${x.e ?? '…'}`).join(' · ')} kcal/mol.</Text>
          <Text size="xs" c="dimmed">Saved in Mechanisms. GFN2-xTB energies: refine the three structures with DFT for publication numbers.</Text>
        </Card>
      )}
      {!q.data?.complete && <Text size="sm" c="dimmed">Working: each step starts by itself when the previous one is done. You can leave this page; everything stays in Your calculations.</Text>}
      <Group><Button variant="default" size="md" onClick={onNew}>Find another TS</Button></Group>
    </Stack>
  )
}
