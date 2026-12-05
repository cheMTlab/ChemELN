/** "Find the TS": a four-step, touch-friendly guide. What you have → how to look for the TS →
 * tap the atoms → find it. The server scans, optimises and verifies the TS, follows it down to
 * the reaction complex and the product (quasi-IRC) and draws the profile. */
import { Accordion, Alert, Badge, Box, Button, Card, Checkbox, Collapse, Group, NumberInput, Paper, SegmentedControl, Select, SimpleGrid, Slider, Stack, Stepper, Text, TextInput, ThemeIcon, UnstyledButton } from '@mantine/core'
import { IconArrowsJoin, IconAtom2, IconBolt, IconBox, IconEdit, IconFlask, IconLink, IconMathFunction, IconRefresh, IconRotate360, IconTarget } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useEffect, useMemo, useState } from 'react'

import { api, post } from '../../api/client'
import type { ComputeJob } from '../../api/modules'
import type { Page } from '../../api/types'
import { whileBusy } from './polling'
import { useApp } from '../../components/context'
import { notifyError, notifyOk } from '../../components/pickers'
import ReactionProfile from './ReactionProfile'
import { type Reactant, ReactantCard, useGeometry } from './ReactionBuilder'
import { type Mol, type Move, NO_MOVE, parseXyzMol, bondChange, type Pair, placeBeside, placeForPairs, RADII, toXyz, transformFragment, type Vec } from './rxngeom'
import Viewer3D, { ModeViewer } from './Viewer3D'
import type { Locked } from './locked'

type Start = 'pair' | 'single' | 'complex' | 'guess'
type Approach = 'bond' | 'concerted' | 'dihedral' | 'direct'
const MAX_PAIRS = 4

/** What to tap for common reaction types. Atoms may be shared between bonds. */
const GUIDE: { name: string; how: string }[] = [
  { name: 'SN2', how: 'Nu···C (forms), then C–X (breaks): the carbon is in both bonds.' },
  { name: 'SN1 / E1 (ionisation)', how: 'One molecule: C–X (breaks). Then a second search from the cation.' },
  { name: 'E2', how: 'Base···H (forms), C–H (breaks), C–X (breaks). Two bonds are often enough: base···H and C–X.' },
  { name: 'Radical addition (Giese)', how: 'R•···C of the alkene (forms). Use the radical tools on the reactant (doublet).' },
  { name: '[2+1] carbene / nitrene', how: 'Carbene C···C1 and carbene C···C2 (both form): tap the carbene atom twice.' },
  { name: 'Carbene C–H insertion', how: 'Carbene C···C and carbene C···H (form), C–H (breaks).' },
  { name: '[2+2], [3+2], [4+2]', how: 'The two new σ bonds between the termini (both form).' },
  { name: '[3,3] sigmatropic (Cope, Claisen)', how: 'One molecule: C1···C6 (forms) and C3–C4 (breaks).' },
  { name: 'Electrocyclisation', how: 'One molecule: the two termini (forms). Start from the right s-cis/s-trans conformer.' },
  { name: '1,2-shift, rearrangements', how: 'Migrating atom···new carbon (forms) and migrating atom–old carbon (breaks).' },
  { name: 'Proton or H-atom transfer', how: 'H···acceptor (forms) and donor–H (breaks): H is in both bonds.' },
]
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
  const jobsQ = useQuery({ queryKey: ['compute-jobs'], queryFn: () => api<Page<ComputeJob>>('/api/compute-jobs/?page_size=100'), refetchInterval: whileBusy(6000) })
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
  const [ends, setEnds] = useState<Record<number, number | ''>>({})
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
  useEffect(() => { setTaps([]); setEnds({}) }, [start, approach, ga.xyz, gb.xyz])
  const isPairs = approach !== 'dihedral'
  const maxPairs = approach === 'direct' ? 1 : MAX_PAIRS
  const minTaps = approach === 'concerted' || approach === 'dihedral' ? 4 : 2
  const pairs = useMemo<Pair[]>(() => (isPairs ? Array.from({ length: Math.floor(taps.length / 2) }, (_, k) => [taps[2 * k], taps[2 * k + 1]] as Pair) : []), [taps, isPairs])

  // the structure the user taps on
  const structure = useMemo(() => {
    if (!A) return null
    if (start !== 'pair') return { sym: A.sym, pos: transformFragment(A.pos, moves[0]) }
    if (!B) return null
    // A and B face each other along the bonds between them (head-on, apex or face to face)
    let pos = pairs.length ? placeForPairs(A, B, pairs, d0, (deg * Math.PI) / 180) : null
    if (!pos || pos.some((p) => p.some((x) => !Number.isFinite(x)))) {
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
  }, [A, B, C, D, start, pairs, d0, deg, moves])
  const xyz = structure ? toXyz(structure.sym, structure.pos, 'reaction complex') : ''

  const fragOf = (i: number) => (i < nA ? 'A' : i < nA + nB ? 'B' : 'extra')
  const onTap = (i: number) => {
    if (!isPairs) {
      // a dihedral: four different atoms
      if (taps.length < 4 && taps.includes(i)) { notifyError(new Error('Pick four different atoms for a dihedral.')); return }
      setTaps(taps.length >= 4 ? [i] : [...taps, i])
      return
    }
    const full = taps.length >= maxPairs * 2
    const next = full ? [i] : [...taps, i]
    if (next.length % 2 === 0) {
      const a = next[next.length - 2]
      if (a === i) { notifyError(new Error('A bond needs two different atoms. (The same atom can be in several bonds, e.g. a carbene in a [2+1].)')); return }
      if (pairs.some(([x, y]) => (x === a && y === i) || (x === i && y === a))) { notifyError(new Error('You already picked this bond.')); return }
      // the first bond in a two-reactant search sets how A and B approach: it has to join them
      if (start === 'pair' && next.length === 2 && !(fragOf(a) !== fragOf(i) && fragOf(a) !== 'extra' && fragOf(i) !== 'extra')) {
        notifyError(new Error('Start with a bond between A and B (it sets how they approach); bonds inside a partner, like the C–X of an SN2, come next.'))
        return
      }
    }
    setTaps(next)
  }
  // each bond: forming or breaking, and a sensible end distance
  const changes = useMemo(() => (structure ? pairs.map(([a, b]) => bondChange(structure.sym, structure.pos, a, b, RADII)) : []), [structure, pairs])
  const coord = changes[0] ?? null
  const endOf = (k: number) => Number(ends[k] || changes[k]?.target)
  const partners = start === 'pair' ? [ga, gb, ...(C ? [gc] : []), ...(D ? [gd] : [])] : [ga]
  const charge = partners.reduce((q, g) => q + g.charge, 0)
  const mult = partners.reduce((m, g) => m + g.mult - 1, 0) + 1
  const nudge = (k: keyof Move, v: number) => setMoves((ms) => ms.map((m, i) => (i === Number(frag) ? { ...m, [k]: m[k] + v } : m)))
  const label = (i: number) => (structure ? `${structure.sym[i]}${i + 1}` : '')
  const ready = !!xyz && taps.length >= minTaps && (isPairs ? taps.length % 2 === 0 : taps.length === 4)
  const describe = (k: number) => `${label(pairs[k][0])}···${label(pairs[k][1])} ${changes[k]?.breaking ? 'stretched' : 'brought together'} ${changes[k]?.now}→${endOf(k)} Å`
  const plan = !ready ? '' : approach === 'dihedral'
    ? `Rotate ${taps.map(label).join('–')} through 360°, optimise the TS at the top of the barrier, then follow it down to both minima.`
    : approach === 'direct'
      ? `Optimise your guess as a TS following ${label(taps[0])}···${label(taps[1])}, check it has one imaginary mode, then follow it down to both sides.`
      : `Scan ${pairs.length > 1 ? 'together: ' : ''}${pairs.map((_, k) => describe(k)).join('; ')}. Then optimise the TS at the top, check it, and follow it down to the reaction complex and the product.`

  const run = useMutation({
    mutationFn: () => post<{ finder: string }>('/api/chem/ts-finder/', {
      title: title || (start === 'pair' ? `${ga.label} + ${gb.label}` : ga.label || 'Reaction'),
      complex_xyz: xyz,
      reactants: start === 'pair' ? partners.map((g) => ({ xyz: g.xyz, charge: g.charge, multiplicity: g.mult, label: g.label, smiles: g.smiles, keep_conformations: g.keep })) : [],
      approach: approach === 'dihedral' || approach === 'direct' ? approach : pairs.length > 1 ? 'concerted' : 'bond',
      atoms: isPairs ? pairs[0] : taps,
      atoms2: approach !== 'direct' && pairs.length > 1 ? pairs[1] : [],
      pairs: approach !== 'direct' && pairs.length > 1 ? pairs.map((pr, k) => ({ atoms: pr, start: changes[k].now, end: endOf(k) })) : [],
      bonds: approach === 'direct' ? pairs : undefined,
      scan_start: approach === 'dihedral' ? -180 : coord?.now,
      scan_end: approach === 'dihedral' ? undefined : endOf(0),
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
            <BigChoice icon={<IconLink />} title="Bonds that form or break" text="Tap pairs of atoms: one bond (Giese, ionisation) or several (SN2, E2, 1,2-shift). I work out which form and which break." active={approach === 'bond'} onClick={() => setApproach('bond')} disabled={start === 'guess'} />
            <BigChoice icon={<IconMathFunction />} title="Concerted, two or more bonds" text="Cycloadditions [2+1], [2+2], [3+2], [4+2], [3,3] shifts: tap at least two pairs. An atom may be in two bonds (carbenes)." active={approach === 'concerted'} onClick={() => setApproach('concerted')} disabled={start === 'guess'} />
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
              <Text fw={600} component="div">
                {!isPairs ? 'Tap the four atoms of the dihedral'
                  : taps.length % 2 === 1 ? '…then the atom it bonds to (or leaves)'
                    : start === 'pair' && !taps.length ? 'Tap an atom of A, then the atom of B it bonds to'
                      : pairs.length >= maxPairs ? 'All bonds picked' : pairs.length ? 'Tap another bond that changes, or go on' : 'Tap the first atom of a bond that forms or breaks'}
                {' '}<Badge variant="light">{isPairs ? `${pairs.length} bond${pairs.length === 1 ? '' : 's'}` : `${taps.length}/4`}</Badge>
              </Text>
              <Group gap={6}>
                {isPairs
                  ? [...pairs.map((pr, k) => <Badge key={k} size="lg" variant="filled" color={changes[k]?.breaking ? 'orange' : 'blue'} style={{ textTransform: 'none' }}>{label(pr[0])}···{label(pr[1])} {changes[k]?.breaking ? 'breaks' : 'forms'}</Badge>),
                    ...(taps.length % 2 ? [<Badge key="open" size="lg" variant="outline" style={{ textTransform: 'none' }}>{label(taps[taps.length - 1])}···?</Badge>] : [])]
                  : taps.map((t, k) => <Badge key={k} size="lg" variant="filled" style={{ textTransform: 'none' }}>{label(t)}</Badge>)}
              </Group>
              <Group gap={4}>
                <Button size="sm" variant="subtle" leftSection={<IconRefresh size={16} />} onClick={() => { setTaps([]); setEnds({}) }}>Start again</Button>
                {taps.length > 0 && <Button size="sm" variant="subtle" color="gray" onClick={() => setTaps(taps.slice(0, taps.length % 2 ? -1 : -2))}>Undo last</Button>}
              </Group>
              {isPairs && approach !== 'direct' && (
                <Accordion variant="contained" radius="md">
                  <Accordion.Item value="guide">
                    <Accordion.Control><Text size="sm" fw={500}>What to tap for my reaction?</Text></Accordion.Control>
                    <Accordion.Panel>
                      <Stack gap={4}>{GUIDE.map((g) => <Text key={g.name} size="xs"><b>{g.name}</b>: {g.how}</Text>)}</Stack>
                    </Accordion.Panel>
                  </Accordion.Item>
                </Accordion>
              )}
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
              {approach !== 'direct' && changes.length > 0 && (
                <Card withBorder padding="sm">
                  <Text size="sm" fw={500} mb={4}>End distances (all bonds move together)</Text>
                  <Stack gap={6}>
                    {changes.map((c, k) => (
                      <Group key={k} gap="xs" wrap="nowrap">
                        <Text size="sm" w={150} component="div">{label(pairs[k][0])}···{label(pairs[k][1])} <Text span c="dimmed" size="xs">{c.breaking ? 'breaks' : 'forms'}, now {c.now} Å</Text></Text>
                        <NumberInput size="sm" step={0.05} decimalScale={2} min={0.5} max={6} placeholder={String(c.target)} value={ends[k] ?? ''} onChange={(x) => setEnds({ ...ends, [k]: x === '' ? '' : Number(x) })} w={110} />
                      </Group>
                    ))}
                  </Stack>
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
                <Text size="sm" c="dimmed" mt={4}>Every structure is checked: no imaginary mode for minima, exactly one for the TS. If the search fails, it retries by itself once with other settings or slightly moved geometries (up to 10 min).</Text>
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
          ) : <FinderProgress finder={finder} onRerun={setFinder} onNew={() => { setFinder(null); setActive(0); setTaps([]); setEnds({}) }} />}
        </Stepper.Step>
      </Stepper>
    </Stack>
  )
}

type Brief = { id: string; kind: string; status: string; error: string; imaginary: number | null; imaginary_freqs: number[]; verified: boolean | null; note: string; energy_eh: number | null }
type ScanPair = { atoms: number[]; start?: number | null; end?: number | null }
export type FinderRequest = {
  title: string; complex_xyz: string; charge: number; multiplicity: number; solvent: string; method: 'gfn2' | 'gfn1'
  bonds: number[][]; reactants: { xyz: string; charge: number; multiplicity: number; label: string; smiles: string; status: string }[]
  approach: Approach; atoms: number[]; pairs?: ScanPair[]; scan_start?: number | null; scan_end?: number | null; steps?: number
}
type Status = { stages: Record<string, Brief[]>; mechanism: string | null; geometries: { ts?: string; rc?: string; pc?: string }; complete: boolean; ts_id: string | null; rescue?: { attempts: number; seconds: number; budget: number }; request?: FinderRequest | null }

/** Progress and result of one TS search: stages, the reaction complex / TS / product side by
 * side, the energy profile, and "Edit and re-run" with any earlier setting changed. */
export function FinderProgress({ finder, onNew, onRerun }: { finder: string; onNew?: () => void; onRerun?: (finder: string) => void }) {
  const q = useQuery({ queryKey: ['finder', finder], queryFn: () => api<Status>(`/api/chem/ts-finder/${finder}/`), refetchInterval: (qq) => ((qq.state.data as Status | undefined)?.complete ? false : 5000) })
  const ts = useQuery({ queryKey: ['compute-job', q.data?.ts_id], queryFn: () => api<ComputeJob>(`/api/compute-jobs/${q.data!.ts_id}/`), enabled: !!q.data?.ts_id && !!q.data?.geometries.ts })
  const [editing, setEditing] = useState(false)
  const s = q.data?.stages ?? {}
  const steps: [string, string, Brief[] | undefined][] = [
    ['reactant', 'Reactants', s.reactant],
    ['scan', 'Scan', s.scan],
    ['ts', 'Transition state', s.ts],
    ['irc', 'Down to both sides', [...(s.irc_plus ?? []), ...(s.irc_minus ?? [])]],
  ]
  const colour = (b: Brief[] | undefined) => (!b?.length ? 'gray' : b.some((x) => x.status === 'failed') ? 'red' : b.every((x) => x.status === 'done') ? 'teal' : 'blue')
  const tsB = s.ts?.[s.ts.length - 1]
  const rescue = q.data?.rescue
  const rejected = s.ts_rejected ?? []
  const req = q.data?.request
  return (
    <Stack gap="md" mt="md">
      <Group gap="xs">
        {steps.filter(([k, , b]) => b?.length || k === 'ts' || k === 'irc').map(([k, l, b]) => (
          <Badge key={k} size="xl" radius="md" variant="light" color={colour(b)} style={{ textTransform: 'none' }}>
            {l}{b?.length ? (b.every((x) => x.status === 'done') ? ' ✓' : b.some((x) => x.status === 'failed') ? ' ✗' : ' …') : ''}
          </Badge>
        ))}
      </Group>
      {(rejected.length > 0 || !!rescue?.attempts) && (
        <Text size="sm" c="dimmed">
          {rejected.length > 0 && `${rejected.length} candidate${rejected.length === 1 ? '' : 's'} rejected (${rejected[rejected.length - 1].note.split('.')[0]}). `}
          {!!rescue?.attempts && `Automatic rescue: ${rescue.attempts} extra attempt${rescue.attempts === 1 ? '' : 's'} with other settings or slightly moved geometries, ${Math.round(rescue.seconds / 60)} of ${rescue.budget / 60} min used.`}
        </Text>
      )}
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
                ? <ModeViewer xyz={q.data.geometries.ts} g98={ts.data.files['normal-modes.g98.out']} height={240} name={`${req?.title ?? 'reaction'} TS`} />
                : q.data?.geometries[k] ? <Viewer3D xyz={q.data.geometries[k]!} height={240} name={`${req?.title ?? 'reaction'} ${l}`} /> : <Text size="sm" c="dimmed">…</Text>}
            </Card>
          ))}
        </SimpleGrid>
      )}
      {q.data?.mechanism && (
        <Card withBorder radius="lg">
          <ReactionProfile mechanism={q.data.mechanism} refresh={String(q.data.complete)} name={req?.title ?? 'TS profile'} />
          <Text size="xs" c="dimmed" mt={4}>Saved in Mechanisms. GFN2-xTB energies: refine the three structures with DFT for publication numbers.</Text>
        </Card>
      )}
      {!q.data?.complete && <Text size="sm" c="dimmed">Working: each step starts by itself when the previous one is done. You can leave this page; everything stays in Your calculations.</Text>}
      <Group>
        {req && onRerun && <Button variant={editing ? 'filled' : 'light'} size="md" leftSection={<IconEdit size={16} />} onClick={() => setEditing((e) => !e)}>Edit and re-run</Button>}
        {onNew && <Button variant="default" size="md" onClick={onNew}>Find another TS</Button>}
      </Group>
      {req && onRerun && (
        <Collapse in={editing}>
          <RerunForm finder={finder} req={req} geometries={q.data?.geometries ?? {}} onStarted={(f) => { setEditing(false); onRerun(f) }} />
        </Collapse>
      )}
    </Stack>
  )
}

/** Change anything before the TS step (start geometry, bonds' ranges, scan points, level,
 * solvent, charge, spin) and run the search again; finished reactants are reused if nothing
 * that changes them was touched. */
function RerunForm({ finder, req, geometries, onStarted }: { finder: string; req: FinderRequest; geometries: Status['geometries']; onStarted: (finder: string) => void }) {
  const qc = useQueryClient()
  const [title, setTitle] = useState(`${req.title} (re-run)`)
  const [method, setMethod] = useState<'gfn2' | 'gfn1'>(req.method)
  const [solvent, setSolvent] = useState<string | null>(req.solvent || null)
  const [charge, setCharge] = useState(req.charge)
  const [mult, setMult] = useState(req.multiplicity)
  const [steps, setSteps] = useState(req.steps ?? 20)
  const [from, setFrom] = useState<'original' | 'rc' | 'ts'>('original')
  const [range, setRange] = useState<[number | '', number | '']>([req.scan_start ?? '', req.scan_end ?? ''])
  const [pairs, setPairs] = useState<ScanPair[]>(req.pairs ?? [])
  const [reuse, setReuse] = useState(true)
  const levelChanged = method !== req.method || (solvent ?? '') !== req.solvent || charge !== req.charge || mult !== req.multiplicity
  const canReuse = req.reactants.length > 0 && req.reactants.every((r) => r.status === 'done') && !levelChanged
  const direct = from === 'ts' || req.approach === 'direct'
  const run = useMutation({
    mutationFn: () => {
      const xyz = from === 'rc' ? geometries.rc : from === 'ts' ? geometries.ts : req.complex_xyz
      const body: Record<string, unknown> = {
        title, complex_xyz: xyz, charge, multiplicity: mult, solvent: solvent ?? '', method, bonds: req.bonds,
        reactants: req.reactants.map(({ xyz: rx, charge: c, multiplicity: m, label, smiles }) => ({ xyz: rx, charge: c, multiplicity: m, label, smiles })),
        reuse_from: reuse && canReuse ? finder : null,
      }
      if (direct) Object.assign(body, { approach: 'direct', atoms: (req.atoms.length ? req.atoms : req.pairs?.[0]?.atoms ?? []).slice(0, 4) })
      else if (req.approach === 'concerted') Object.assign(body, { approach: 'concerted', atoms: pairs[0]?.atoms ?? req.atoms, pairs, steps, scan_start: pairs[0]?.start ?? req.scan_start, scan_end: pairs[0]?.end ?? req.scan_end })
      else Object.assign(body, { approach: req.approach, atoms: req.atoms, steps, ...(range[0] !== '' ? { scan_start: range[0] } : {}), ...(range[1] !== '' ? { scan_end: range[1] } : {}) })
      return post<{ finder: string }>('/api/chem/ts-finder/', body)
    },
    onSuccess: (r) => { notifyOk('New search started'); qc.invalidateQueries({ queryKey: ['compute-jobs'] }); onStarted(r.finder) },
    onError: notifyError,
  })
  const unit = req.approach === 'dihedral' ? '°' : 'Å'
  return (
    <Card withBorder radius="lg" bg="var(--mantine-color-gray-0)">
      <Stack gap="sm">
        <TextInput label="Title" value={title} onChange={(e) => setTitle(e.currentTarget.value)} />
        <SegmentedControl
          value={from}
          onChange={(v) => setFrom(v as typeof from)}
          data={[
            { value: 'original', label: 'Start from the original geometry' },
            { value: 'rc', label: 'From the reaction complex found', disabled: !geometries.rc },
            { value: 'ts', label: 'Refine the TS found directly', disabled: !geometries.ts },
          ]}
        />
        {!direct && req.approach !== 'concerted' && (
          <Group grow>
            <NumberInput label={`Scan from (${unit})`} decimalScale={2} step={0.1} value={range[0]} onChange={(v) => setRange([v === '' ? '' : Number(v), range[1]])} placeholder="automatic" />
            <NumberInput label={`Scan to (${unit})`} decimalScale={2} step={0.1} value={range[1]} onChange={(v) => setRange([range[0], v === '' ? '' : Number(v)])} placeholder="automatic" />
          </Group>
        )}
        {!direct && req.approach === 'concerted' && pairs.map((p, i) => (
          <Group key={i} grow>
            <Text size="sm" fw={600}>Bond {i + 1}: atoms {p.atoms.map((a) => a + 1).join('–')}</Text>
            <NumberInput size="xs" label="from (Å)" decimalScale={2} step={0.1} value={p.start ?? ''} onChange={(v) => setPairs(pairs.map((x, k) => (k === i ? { ...x, start: v === '' ? null : Number(v) } : x)))} />
            <NumberInput size="xs" label="to (Å)" decimalScale={2} step={0.1} value={p.end ?? ''} onChange={(v) => setPairs(pairs.map((x, k) => (k === i ? { ...x, end: v === '' ? null : Number(v) } : x)))} />
          </Group>
        ))}
        {!direct && (
          <Box>
            <Text size="sm">Scan points: {steps}</Text>
            <Slider min={8} max={60} step={1} value={steps} onChange={setSteps} />
          </Box>
        )}
        <Group grow>
          <Select label="Method" data={[{ value: 'gfn2', label: 'GFN2-xTB' }, { value: 'gfn1', label: 'GFN1-xTB' }]} value={method} onChange={(v) => setMethod((v as 'gfn2' | 'gfn1') ?? 'gfn2')} />
          <Select label="Solvent" placeholder="gas phase" clearable data={SOLVENTS} value={solvent} onChange={setSolvent} />
          <NumberInput label="Charge" value={charge} onChange={(v) => setCharge(Number(v) || 0)} />
          <NumberInput label="Multiplicity" min={1} value={mult} onChange={(v) => setMult(Math.max(1, Number(v) || 1))} />
        </Group>
        {req.reactants.length > 0 && (
          <Checkbox
            checked={reuse && canReuse}
            disabled={!canReuse}
            onChange={(e) => setReuse(e.currentTarget.checked)}
            label={canReuse ? 'Reuse the finished reactant calculations (faster)' : 'Reactants are recalculated (level, solvent, charge or spin changed)'}
          />
        )}
        <Group justify="flex-end"><Button loading={run.isPending} leftSection={<IconRefresh size={16} />} onClick={() => run.mutate()}>Re-run the search</Button></Group>
      </Stack>
    </Card>
  )
}
