/** "Find the TS": a four-step, touch-friendly guide. What you have → how to look for the TS →
 * tap the atoms → find it. The server scans, optimises and verifies the TS, follows it down to
 * the reaction complex and the product (quasi-IRC) and draws the profile. */
import { Accordion, Alert, Badge, Box, Button, Card, Collapse, Group, NumberInput, Paper, SegmentedControl, Select, SimpleGrid, Slider, Stack, Stepper, Switch, Text, ThemeIcon, UnstyledButton } from '@mantine/core'
import { IconArrowsJoin, IconAtom2, IconBolt, IconBox, IconEdit, IconFlask, IconLink, IconMathFunction, IconPlayerStop, IconPyramid, IconRefresh, IconRotate360, IconTarget } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useEffect, useMemo, useState } from 'react'

import { api, post } from '../../api/client'
import type { ComputeJob } from '../../api/modules'
import type { Page } from '../../api/types'
import { whileBusy } from './polling'
import { useApp } from '../../components/context'
import { notifyError, notifyOk } from '../../components/pickers'
import EnergyScheme from './EnergyScheme'
import ReactionProfile from './ReactionProfile'
import { type Reactant, ReactantCard, useGeometry } from './ReactionBuilder'
import { type Mol, type Move, NO_MOVE, parseXyzMol, pairChanges, type Pair, placeBeside, placeForPairs, RADII, moveFragments, splitPieces, toggleSwitch, toXyz, type Vec, withSwitches } from './rxngeom'
import Viewer3D, { ModeViewer } from './Viewer3D'
import type { Locked } from './locked'
import { type Approach, type FinderRequest, GridOption, type NextStep, RerunForm, ScanProfile, SearchSettings, SOLVENTS, useSearchPrefs } from './TsRerun'
import { FollowAtoms, followColours, toggleAtom } from './FollowAtoms'
import { useChartPalette } from '../../components/chartPalette'
import { type SpinMode, spinChoices, totalMultiplicity } from './spin'
import XyzImport from './XyzImport'
import { jobLabel, useGeometryJobs } from './geometryJobs'
import { dihedralDeg, type Direction, pointsFor, type Rotation, RotationOptions, RotationResult } from './RotationScan'
import { Refs } from './Refs'
import { GXTB_REFS, TS_REFS, xtbRefs } from './refsFor'

type Start = 'pair' | 'single' | 'complex' | 'guess'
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

/** What the spin choice means, in words. */
function spinNote(s: ReturnType<typeof spinChoices>, mode: SpinMode, n: number): string {
  if (s.unpaired < 2) return ''
  if (mode === 'parallel') return `: all ${s.unpaired} unpaired electrons parallel (e.g. triplet O₂ or a triplet carbene)`
  if (mode === 'singlet') return ': the singlet after intersystem crossing, a biradical described with an electronic temperature of 1000 K (the search does not model the crossing itself)'
  if (n > 1 && s.lowest === 1) return `: the ${s.unpaired} unpaired electrons pair up as the bond forms (two radicals coupling give a singlet)`
  return n > 1 ? ': spin is conserved, so a triplet partner keeps the whole search on the triplet surface' : ': the multiplicity of the molecule as drawn, kept through every calculation'
}

export default function TsFinder({ locked }: { locked?: Locked | null } = {}) {
  // bonds that break and form, in the palette's first two colours (the badges say which, too)
  const hl = useChartPalette()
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
  const [moves, setMoves] = useState<Move[]>([])  // one per separate molecule (pieces below)
  // where the molecules were left in the full-page viewer (the buttons' moves come on top)
  const [hand, setHand] = useState<Vec[] | null>(null)
  const [frag, setFrag] = useState('0')
  const [spinMode, setSpinMode] = useState<SpinMode>('conserved')
  // the first excited singlet instead of the ground state (excited-state g-xTB, ΔSCF)
  const [excited, setExcited] = useState(false)
  const avail = useQuery({ queryKey: ['compute-availability'], queryFn: () => api<{ gxtb?: boolean }>('/api/chem/compute/availability/') })
  const [taps, setTaps] = useState<number[]>([])
  // picked bonds the user switched between forming and breaking (by pair key)
  const [switched, setSwitched] = useState<string[]>([])
  const [d0, setD0] = useState(3.2)
  const [deg, setDeg] = useState(0)
  const [ends, setEnds] = useState<Record<number, number | ''>>({})
  const [solvent, setSolvent] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [useGrid, setUseGrid] = useState(false)
  const [prefs, setPrefs] = useSearchPrefs()
  const [gridN, setGridN] = useState(8)
  const [rotStep, setRotStep] = useState('10')
  const [rotDir, setRotDir] = useState<Direction>('both')
  const [follow, setFollow] = useState<number[]>([])
  // the S0 electronic temperature (K) of a crossing search
  const [etemp, setEtemp] = useState('300')
  const [pickFollow, setPickFollow] = useState(false)
  const [finder, setFinderState] = useState<string | null>(() => localStorage.getItem('ct-ts-finder'))
  const setFinder = (f: string | null) => { setFinderState(f); if (f) localStorage.setItem('ct-ts-finder', f); else localStorage.removeItem('ct-ts-finder') }

  const A = useMemo<Mol | null>(() => (ga.xyz ? parseXyzMol(ga.xyz, ga.charge, ga.mult) : null), [ga.xyz, ga.charge, ga.mult])
  const B = useMemo<Mol | null>(() => (gb.xyz ? parseXyzMol(gb.xyz, gb.charge, gb.mult) : null), [gb.xyz, gb.charge, gb.mult])
  const C = useMemo<Mol | null>(() => (extras >= 1 && gc.xyz ? parseXyzMol(gc.xyz, gc.charge, gc.mult) : null), [extras, gc.xyz, gc.charge, gc.mult])
  const D = useMemo<Mol | null>(() => (extras >= 2 && gd.xyz ? parseXyzMol(gd.xyz, gd.charge, gd.mult) : null), [extras, gd.xyz, gd.charge, gd.mult])
  const nA = A?.sym.length ?? 0
  const nB = B?.sym.length ?? 0
  useEffect(() => { setTaps([]); setEnds({}); setSwitched([]) }, [start, approach, ga.xyz, gb.xyz])
  // atom numbers belong to one structure: another structure, other atoms
  useEffect(() => { setFollow([]); setPickFollow(false) }, [start, ga.xyz, gb.xyz, gc.xyz, gd.xyz, extras])
  const inversion = approach === 'inversion'
  // bonds as pairs of atoms, or four atoms: a dihedral, or a pyramid (three base atoms, then the top)
  const isPairs = approach !== 'dihedral' && !inversion
  const maxPairs = approach === 'direct' ? 1 : MAX_PAIRS
  const minTaps = approach === 'concerted' || !isPairs ? 4 : 2
  const pairs = useMemo<Pair[]>(() => (isPairs ? Array.from({ length: Math.floor(taps.length / 2) }, (_, k) => [taps[2 * k], taps[2 * k + 1]] as Pair) : []), [taps, isPairs])

  // every separate molecule moves on its own: a partner that is a complex or an ion pair (or a
  // computed complex used as the start) gives several pieces
  const pieces = useMemo(() => {
    if (!A) return []
    if (start !== 'pair') return splitPieces([{ name: '', mol: A }])
    return splitPieces(([['A', A], ['B', B], ['C', C], ['D', D]] as [string, Mol | null][]).filter((x): x is [string, Mol] => !!x[1]).map(([name, mol]) => ({ name, mol })))
  }, [A, B, C, D, start])
  useEffect(() => { setMoves([]); setHand(null); setFrag('0') }, [pieces])

  // the structure the user taps on
  const structure = useMemo(() => {
    if (!A) return null
    const atoms = pieces.map((pc) => pc.atoms)
    if (hand && hand.length === pieces.reduce((n, pc) => n + pc.atoms.length, 0)) {
      const sym = start !== 'pair' ? A.sym : [A, B, C, D].flatMap((M) => M?.sym ?? [])
      if (sym.length === hand.length) return { sym, pos: moveFragments(hand, atoms, moves) }
    }
    if (start !== 'pair') return { sym: A.sym, pos: moveFragments(A.pos, atoms, moves) }
    if (!B) return null
    // A and B face each other along the bonds between them (head-on, apex or face to face)
    let pos = pairs.length ? placeForPairs(A, B, pairs, d0, (deg * Math.PI) / 180) : null
    if (!pos || pos.some((p) => p.some((x) => !Number.isFinite(x)))) {
      const w = Math.max(...A.pos.map((p) => p[0])) - Math.min(...B.pos.map((p) => p[0])) + 4
      pos = B.pos.map((p) => [p[0] + w, p[1], p[2]] as Vec)
    }
    // each partner as placed, then every molecule as you moved it
    let sym = [...A.sym, ...B.sym]
    let all = [...A.pos, ...pos]
    ;[C, D].forEach((M, k) => {
      if (!M) return
      sym = [...sym, ...M.sym]
      all = [...all, ...placeBeside([...A.pos, ...pos], M.pos, k)]
    })
    return { sym, pos: moveFragments(all, atoms, moves) }
  }, [A, B, C, D, start, pairs, d0, deg, moves, pieces, hand])
  const xyz = structure ? toXyz(structure.sym, structure.pos, 'reaction complex') : ''

  const fragOf = (i: number) => (i < nA ? 'A' : i < nA + nB ? 'B' : 'extra')
  const onTap = (i: number) => {
    if (pickFollow) { setFollow((f) => toggleAtom(f, i)); return }
    if (!isPairs) {
      // a dihedral: four different atoms
      if (taps.length < 4 && taps.includes(i)) { notifyError(new Error(inversion ? 'Pick four different atoms: three at the base of the pyramid, then the top.' : 'Pick four different atoms for a dihedral.')); return }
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
  // each bond: forming or breaking (from the geometry, or as the user switched it), and a
  // sensible end distance
  const changes = useMemo(() => (structure ? withSwitches(pairChanges(structure.sym, structure.pos, pairs, RADII), structure.sym, pairs, switched, RADII) : []), [structure, pairs, switched])
  const switchBond = (k: number) => { setSwitched((sw) => toggleSwitch(sw, pairs[k])); setEnds((e) => ({ ...e, [k]: '' })) }
  // the picked bonds in the 3D view: blue forms, orange breaks
  const bondColours = pairs.flatMap((pr, k) => pr.map((index) => ({ index, colour: changes[k]?.breaking ? hl.colour(1) : hl.colour(0), radius: 0.4 })))
  const coord = changes[0] ?? null
  const endOf = (k: number) => Number(ends[k] || changes[k]?.target)
  const partners = start === 'pair' ? [ga, gb, ...(C ? [gc] : []), ...(D ? [gd] : [])] : [ga]
  const charge = partners.reduce((q, g) => q + g.charge, 0)
  // spin is conserved: the lowest total spin the molecules allow (two radicals couple as a
  // singlet, a triplet partner stays a triplet), all parallel, or paired after a crossing
  const spins = spinChoices(partners.map((g) => g.mult))
  const unpaired = spins.unpaired
  const mult = totalMultiplicity(partners.map((g) => g.mult), spinMode)
  const iscSinglet = spinMode === 'singlet' && spins.paired < spins.lowest
  const s1Possible = mult === 1 && start !== 'pair'
  const s1 = excited && s1Possible
  // one molecule drawn as a triplet: its S0/T1 crossing can be found
  const isMecp = approach === 'mecp'
  const mecpPossible = start === 'single' && ga.mult === 3
  const nudge = (k: keyof Move, v: number) => setMoves((ms) => pieces.map((_, i) => { const m = ms[i] ?? NO_MOVE; return i === Number(frag) ? { ...m, [k]: m[k] + v } : m }))
  const label = (i: number) => (structure ? `${structure.sym[i]}${i + 1}` : '')
  const ready = isMecp ? !!xyz && mecpPossible : !!xyz && taps.length >= minTaps && (isPairs ? taps.length % 2 === 0 : taps.length === 4)
  const gridOk = approach !== 'direct' && isPairs && pairs.length === 2
  const dihNow = !isPairs && structure && taps.length === 4 ? dihedralDeg(...(taps.map((t) => structure.pos[t]) as [Vec, Vec, Vec, Vec])) : null
  const grid = useGrid && gridOk ? gridN : null
  const describe = (k: number) => `${label(pairs[k][0])}···${label(pairs[k][1])} ${changes[k]?.breaking ? 'stretched' : 'brought together'} ${changes[k]?.now}→${endOf(k)} Å`
  const plan = !ready ? '' : isMecp
    ? `Optimise the triplet (T₁), then find the lowest point where the singlet (S₀) and the triplet have the same energy, the minimum-energy crossing point (MECP), with xtb gradients of both states and Harvey's projected gradient. S₀ uses an electronic temperature of ${etemp} K. Then the singlet is optimised from the crossing, to show where the molecule goes after intersystem crossing.`
    : inversion
    ? `Turn the pyramid at ${label(taps[3])} inside out: the out-of-plane angle ${taps.map(label).join('–')} goes from ${dihNow?.toFixed(0)}° through 0° (planar) to ${(-(dihNow ?? 0)).toFixed(0)}° (the mirror image), everything else relaxed. Then optimise the planar TS following the mode that moves ${label(taps[3])} through the plane of ${taps.slice(0, 3).map(label).join(', ')} (the pyramidalization), check it has one imaginary mode, optimise both pyramids, and check the TS leads down to each of them.`
    : approach === 'dihedral'
    ? `Turn the dihedral ${taps.map(label).join('–')} through 360° in ${rotStep}° steps from the structure as drawn (${rotDir === 'both' ? 'both ways from that same structure, +360° and −360°, to see any hysteresis' : rotDir === 'reverse' ? 'in − steps' : 'in + steps'}), everything else relaxed. Then you pick the ground states and transition states on the curve; each is optimised with frequencies and checked, and the barriers between them come with their half-lives.`
    : approach === 'direct'
      ? `Optimise your guess as a TS following ${label(taps[0])}···${label(taps[1])}, check it has one imaginary mode, then follow it down to both sides.`
      : grid
        ? `Map both bonds on a ${grid} × ${grid} grid: ${pairs.map((_, k) => describe(k)).join('; ')}. Then find the lowest path across the map, optimise the TS at its highest saddle, check it, and follow it down to both sides.`
        : `Scan ${pairs.length > 1 ? 'together: ' : ''}${pairs.map((_, k) => describe(k)).join('; ')}. Then optimise the TS at the top, check it, and follow it down to the reaction complex and the product.`

  const run = useMutation({
    mutationFn: () => post<{ finder: string; note?: string }>('/api/chem/ts-finder/', isMecp ? {
      title: title || `${ga.label || 'Triplet'} S0/T1 crossing`, complex_xyz: xyz, reactants: [], approach: 'mecp', atoms: [],
      charge: ga.charge, multiplicity: 3, solvent: solvent ?? '', etemp: Number(etemp),
      ...(ra.source === 'job' && ra.jobId ? { start_job: ra.jobId } : {}),
    } : {
      title: title || (start === 'pair' ? `${ga.label} + ${gb.label}` : ga.label || 'Reaction'),
      complex_xyz: xyz,
      reactants: start === 'pair' ? partners.map((g) => ({ xyz: g.xyz, charge: g.charge, multiplicity: g.mult, label: g.label, smiles: g.smiles, keep_conformations: g.keep })) : [],
      approach: approach === 'dihedral' || approach === 'direct' || inversion ? approach : pairs.length > 1 ? 'concerted' : 'bond',
      atoms: isPairs ? pairs[0] : taps,
      atoms2: approach !== 'direct' && pairs.length > 1 ? pairs[1] : [],
      pairs: approach !== 'direct' && pairs.length > 1 ? pairs.map((pr, k) => ({ atoms: pr, start: changes[k].now, end: endOf(k) })) : [],
      bonds: approach === 'direct' ? pairs : undefined,
      scan_start: !isPairs ? undefined : coord?.now,
      scan_end: !isPairs ? undefined : endOf(0),
      // an inversion: an odd number of points, so the planar one is among them
      steps: approach === 'dihedral' ? pointsFor(Number(rotStep)) : inversion ? 21 : 20,
      ...(approach === 'dihedral' ? { direction: rotDir } : {}),
      charge, multiplicity: mult, solvent: solvent ?? '', ...(s1 ? { state: 'S1' } : {}),
      // a singlet biradical after intersystem crossing: smeared occupations keep it described
      ...(iscSinglet ? { etemp: 1000 } : {}),
      ...(grid ? { grid } : {}),
      depth: prefs.depth, on_bonded: prefs.on_bonded,
      follow_atoms: follow,
      // the calculation the structure came from: an optimisation at this level is not repeated
      ...((start === 'single' || start === 'complex') && ra.source === 'job' && ra.jobId ? { start_job: ra.jobId } : {}),
    }),
    onSuccess: (r) => { setFinder(r.finder); setActive(3); notifyOk(r.note ? `Looking for the TS… ${r.note}` : 'Looking for the TS…'); qc.invalidateQueries({ queryKey: ['compute-jobs'] }) },
    onError: notifyError,
  })

  // every finished structure (not only the latest 100 calculations), with the server's labels
  const geometries = useGeometryJobs()
  const done = geometries.length ? geometries : jobs.filter((j) => j.status === 'done' && (j.result_xyz || j.input_xyz) && j.kind !== 'xtb_scan')
  const fromJob = start === 'complex' || start === 'guess'
  return (
    <Stack gap="md">
      <Group gap={8}><ThemeIcon radius="xl" size="lg"><IconTarget size={20} /></ThemeIcon><Text fw={700} fz="lg">Find the transition state</Text></Group>
      <Stepper active={active} onStepClick={(s) => (s < 3 || finder) && setActive(s)} size="sm" allowNextStepsSelect={false}>
        <Stepper.Step label="What do you have?">
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm" mt="md">
            <BigChoice icon={<IconArrowsJoin />} title="Two reactants" text="A + B: an addition, a substitution, a cycloaddition, a radical attack…" active={start === 'pair'} onClick={() => { setStart('pair'); setApproach('bond'); setRa({ ...ra, source: locked ? 'studio' : 'smiles' }) }} />
            <BigChoice icon={<IconAtom2 />} title="One molecule" text="Intramolecular: a cyclisation, a rearrangement, a rotation" active={start === 'single'} onClick={() => { setStart('single'); setRa(locked ? { source: 'studio', smiles: '', jobId: null, charge: null, mult: null } : { source: 'smiles', smiles: 'C=CCCC[CH2]', jobId: null, charge: null, mult: null }) }} />
            <BigChoice icon={<IconBox />} title="A complex I already have" text="An optimised reaction complex from your calculations, or imported as XYZ" active={start === 'complex'} onClick={() => { setStart('complex'); setRa({ ...ra, source: 'job' }) }} />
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
              <Stack gap="xs">
                <SegmentedControl size="xs" value={ra.source === 'xyz' ? 'xyz' : 'job'} onChange={(v) => setRa({ ...ra, source: v as 'job' | 'xyz', charge: null, mult: null })}
                  data={[{ value: 'job', label: 'From your calculations' }, { value: 'xyz', label: 'Import XYZ' }]} />
                {ra.source === 'xyz' ? (
                  <XyzImport value={ra.xyz ?? ''} label={`${start === 'guess' ? 'Your TS guess' : 'Your reaction complex'} as XYZ (paste it, or open a .xyz file)`} onChange={(p) => setRa({ ...ra, source: 'xyz', xyz: p.xyz, charge: null, mult: null })} />
                ) : (
                  <Select size="md" label={start === 'guess' ? 'Your TS guess' : 'Your reaction complex'} placeholder="tap to choose" searchable value={ra.jobId} onChange={(v) => setRa({ ...ra, source: 'job', jobId: v, charge: null, mult: null })}
                    data={done.map((j) => ({ value: j.id, label: jobLabel(j, `${j.title || j.smiles || 'structure'} · ${j.kind.replace('xtb_', '')}${j.results?.imaginary === 1 ? ' (1 imaginary)' : ''}`) }))} />
                )}
              </Stack>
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
            <BigChoice icon={<IconPyramid />} title="Invert a pyramid" text="Amines, phosphines, sulfoxides, carbanions: tap the three atoms at the base, then the top." active={inversion} onClick={() => setApproach('inversion')} disabled={start === 'pair' || start === 'guess'} />
            <BigChoice icon={<IconBolt />} title="Optimise my guess directly" text="Skip the scan. Tap the two atoms of the bond that forms or breaks." active={approach === 'direct'} onClick={() => setApproach('direct')} disabled={start === 'pair'} />
            <BigChoice icon={<IconArrowsJoin />} title="Find the S₀/T₁ crossing (MECP)" text={mecpPossible ? 'A triplet (a carbene, a biradical, a photo-excited triplet): where it crosses to the singlet, and where the singlet goes next.' : 'For one molecule drawn as a triplet (multiplicity 3).'}
              active={isMecp} onClick={() => setApproach('mecp')} disabled={!mecpPossible} />
          </SimpleGrid>
          <Group justify="space-between" mt="md">
            <Button size="md" variant="default" onClick={() => setActive(0)}>Back</Button>
            <Button size="md" onClick={() => setActive(isMecp ? 3 : 2)}>Next</Button>
          </Group>
        </Stepper.Step>

        <Stepper.Step label="Tap the atoms">
          <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md" mt="md">
            <Box>{xyz ? <Viewer3D xyz={xyz} labels highlight={!isPairs ? taps : taps.length % 2 ? [taps[taps.length - 1]] : []} colours={[...(isPairs ? bondColours : []), ...followColours(follow)]} onPick={onTap} height={420} name={title || 'reaction complex'}
              onEdit={(x) => { setHand(parseXyzMol(x).pos); setMoves([]) }} /> : <Alert>Choose the structure first.</Alert>}</Box>
            <Stack gap="sm">
              <Text fw={600} component="div">
                {inversion ? (taps.length < 3 ? `Tap base atom ${taps.length + 1} of 3 (an atom bonded to the one that inverts)` : taps.length === 3 ? 'Now tap the top: the atom that inverts' : 'Base and top picked')
                  : !isPairs ? 'Tap the four atoms of the dihedral'
                  : taps.length % 2 === 1 ? '…then the atom it bonds to (or leaves)'
                    : start === 'pair' && !taps.length ? 'Tap an atom of A, then the atom of B it bonds to'
                      : pairs.length >= maxPairs ? 'All bonds picked' : pairs.length ? 'Tap another bond that changes, or go on' : 'Tap the first atom of a bond that forms or breaks'}
                {' '}<Badge variant="light">{isPairs ? `${pairs.length} bond${pairs.length === 1 ? '' : 's'}` : `${taps.length}/4`}</Badge>
              </Text>
              <Group gap={6}>
                {isPairs
                  ? [...pairs.map((pr, k) => (
                    <Badge key={k} size="lg" variant="filled" color={changes[k]?.breaking ? hl.colour(1) : hl.colour(0)} style={{ textTransform: 'none', cursor: 'pointer' }}
                      component="button" type="button" onClick={() => switchBond(k)} title="Tap to switch between forms and breaks">
                      {label(pr[0])}···{label(pr[1])} {changes[k]?.breaking ? 'breaks' : 'forms'}{changes[k]?.switched ? ' (switched)' : ''} ⇄
                    </Badge>
                  )),
                    ...(taps.length % 2 ? [<Badge key="open" size="lg" variant="outline" style={{ textTransform: 'none' }}>{label(taps[taps.length - 1])}···?</Badge>] : [])]
                  : taps.map((t, k) => <Badge key={k} size="lg" variant="filled" color={inversion && k === 3 ? 'grape' : undefined} style={{ textTransform: 'none' }}>{label(t)}{inversion ? (k === 3 ? ' · top' : ' · base') : ''}</Badge>)}
              </Group>
              <Group gap={4}>
                <Button size="sm" variant="subtle" leftSection={<IconRefresh size={16} />} onClick={() => { setTaps([]); setEnds({}); setSwitched([]) }}>Start again</Button>
                {taps.length > 0 && <Button size="sm" variant="subtle" color="gray" onClick={() => setTaps(taps.slice(0, taps.length % 2 ? -1 : -2))}>Undo last</Button>}
              </Group>
              {isPairs && pairs.length > 0 && <Text size="xs" c="dimmed">Blue forms, orange breaks, set from the distances (a bond present now breaks, one absent forms). Tap a bond to switch it: the scan, the checks and a re-run with bonds held follow your choice.</Text>}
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
                  <Slider size="lg" min={2.2} max={4.5} step={0.1} value={d0} onChange={(v) => { setD0(v); setHand(null) }} mb="md" />
                  <Text size="sm" fw={500}>Turn B: {deg}°</Text>
                  <Slider size="lg" min={0} max={357} step={3} value={deg} onChange={(v) => { setDeg(v); setHand(null) }} />
                </Card>
              )}
              {xyz && (
                <Card withBorder padding="sm">
                  <Text size="sm" fw={500} mb={4}>{pieces.length > 1 ? `Move a molecule by hand (${pieces.length} separate molecules)` : 'Move it by hand'}</Text>
                  {pieces.length > 4
                    ? <Select size="sm" value={frag} onChange={(v) => setFrag(v ?? '0')} allowDeselect={false} data={pieces.map((pc, i) => ({ value: String(i), label: `${pc.label} (${pc.atoms.length} atoms)` }))} />
                    : <SegmentedControl size="sm" fullWidth value={frag} onChange={setFrag} data={pieces.map((pc, i) => ({ value: String(i), label: pc.label }))} />}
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
                    <Button size="compact-xs" variant="subtle" color="gray" onClick={() => setMoves((ms) => ms.map((m, i) => (i === Number(frag) ? NO_MOVE : m)))}>Reset this one</Button>
                  </Group>
                  {hand && (
                    <Group justify="space-between" mt={4}>
                      <Text size="xs" c="dimmed">Placed in the full-page viewer.</Text>
                      <Button size="compact-xs" variant="subtle" color="gray" onClick={() => { setHand(null); setMoves([]) }}>Undo that</Button>
                    </Group>
                  )}
                </Card>
              )}
              {approach !== 'direct' && changes.length > 0 && (
                <Card withBorder padding="sm">
                  <Text size="sm" fw={500} mb={4}>End distances (all bonds move together)</Text>
                  <Stack gap={6}>
                    {changes.map((c, k) => (
                      <Group key={k} gap="xs" wrap="nowrap">
                        <Text size="sm" w={150} component="div">{label(pairs[k][0])}···{label(pairs[k][1])} <Text span c="dimmed" size="xs">{c.breaking ? 'breaks' : 'forms'}, now {c.now} Å</Text></Text>
                        <NumberInput size="sm" step={0.05} decimalScale={2} min={0.5} max={10} placeholder={String(c.target)} value={ends[k] ?? ''} onChange={(x) => setEnds({ ...ends, [k]: x === '' ? '' : Number(x) })} w={110} />
                        {!c.breaking && endOf(k) < 0.85 * (c.target / 1.05) && (
                          <Text size="xs" c="orange">Shorter than a {structure?.sym[pairs[k][0]]}–{structure?.sym[pairs[k][1]]} bond (about {(c.target / 1.05).toFixed(2)} Å): the end only squeezes it. Suggested: {c.target} Å.</Text>
                        )}
                      </Group>
                    ))}
                  </Stack>
                </Card>
              )}
              {xyz && <FollowAtoms picking={pickFollow} setPicking={setPickFollow} atoms={follow} setAtoms={setFollow} label={label} />}
              {approach === 'dihedral' && <RotationOptions step={rotStep} setStep={setRotStep} direction={rotDir} setDirection={setRotDir} now={dihNow} />}
              {inversion && taps.length === 4 && dihNow != null && (
                <Alert color={Math.abs(dihNow) < 8 ? 'orange' : 'gray'} radius="md" title="Pyramid inversion">
                  {Math.abs(dihNow) < 8
                    ? `The top is only ${Math.abs(dihNow).toFixed(0)}° out of the plane of the base: this centre is already (nearly) planar, there is nothing to invert. Start from a pyramidal structure.`
                    : `Now ${dihNow.toFixed(0)}° out of the plane (0° is planar). The scan runs to ${(-dihNow).toFixed(0)}°, the mirror image, in 21 steps.`}
                </Alert>
              )}
              {gridOk && <GridOption on={useGrid} setOn={setUseGrid} n={gridN} setN={setGridN} />}
              <Text size="sm" c="dimmed">Charge {charge}, multiplicity {mult}{mult > 1 ? ' (open shell, spin-polarised)' : ''}{spinNote(spins, spinMode, partners.length)}</Text>
              {s1Possible && (
                <Switch size="sm" checked={s1} disabled={!avail.data?.gxtb} onChange={(e) => setExcited(e.currentTarget.checked)}
                  label="Search on the first excited singlet, S₁ (photochemistry from S₁, e.g. when the T₁ biradical is unstable)"
                  description={avail.data?.gxtb
                    ? 'Every calculation runs on S₁ (HOMO→LUMO, ΔSCF with excited-state g-xTB). Frequencies come from a numerical S₁ Hessian: allow several minutes per structure.'
                    : 'Needs excited-state g-xTB (xtb_ST-gxtb), which is not installed on this server.'} />
              )}
              {s1Possible && <Refs label="S₁ method" ids={GXTB_REFS} />}
              {unpaired >= 2 && (spins.highest > spins.lowest || spins.paired < spins.lowest) && (
                <SegmentedControl size="xs" value={spinMode} onChange={(v) => setSpinMode(v as SpinMode)}
                  data={[
                    { value: 'conserved', label: `Spin kept (multiplicity ${spins.lowest})` },
                    ...(spins.highest > spins.lowest ? [{ value: 'parallel', label: `All parallel (${spins.highest})` }] : []),
                    ...(spins.paired < spins.lowest ? [{ value: 'singlet', label: 'Singlet after a crossing' }] : []),
                  ]} />
              )}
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
                {follow.length > 0 && <Text size="sm" mt={4}>The TS optimiser follows the imaginary mode that moves {follow.map(label).join(', ')} most.</Text>}
                {start === 'pair' && <Text size="sm" c="dimmed" mt={4}>The separated reactants are optimised too, so the profile starts from A + B.</Text>}
                <Text size="sm" c="dimmed" mt={4}>Every structure is checked: no imaginary mode for minima, exactly one for the TS.{prefs.depth === 'thorough' ? ' If the search fails, it retries by itself once with other settings or slightly moved geometries (up to 10 min).' : ''}</Text>
              </Paper>
              {structure && !isMecp && <SearchSettings prefs={prefs} setPrefs={setPrefs} nAtoms={structure.sym.length} grid={grid} direct={approach === 'direct'} />}
              {isMecp && <EtempSelect value={etemp} onChange={setEtemp} />}
              <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
                <Select size="md" label="Solvent" placeholder="gas phase" clearable data={SOLVENTS} value={solvent} onChange={setSolvent} />
                <Select size="md" label="Name" searchable placeholder={start === 'pair' ? `${ga.label} + ${gb.label}` : 'my reaction'} data={title ? [title] : []} value={title || null} onSearchChange={setTitle} />
              </SimpleGrid>
              <Refs ids={[...xtbRefs('gfn2', solvent), ...TS_REFS, s1 && 'mom']} />
              <Group justify="space-between">
                <Button size="md" variant="default" onClick={() => setActive(isMecp ? 1 : 2)}>Back</Button>
                <Button size="lg" radius="xl" leftSection={<IconTarget size={20} />} disabled={!ready} loading={run.isPending} onClick={() => run.mutate()}>{isMecp ? 'Find the crossing' : 'Find the TS'}</Button>
              </Group>
            </Stack>
          ) : <FinderProgress finder={finder} onRerun={setFinder} onNew={() => { setFinder(null); setActive(0); setTaps([]); setEnds({}); setSwitched([]); setFollow([]); setPickFollow(false) }} />}
        </Stepper.Step>
      </Stepper>
      <Accordion variant="contained" radius="lg">
        <Accordion.Item value="scheme">
          <Accordion.Control icon={<IconMathFunction size={18} />}>Energy scheme from your calculations</Accordion.Control>
          <Accordion.Panel><EnergyScheme jobs={geometries.length ? geometries : jobs} /></Accordion.Panel>
        </Accordion.Item>
      </Accordion>
    </Stack>
  )
}

type Brief = { id: string; kind: string; status: string; error: string; imaginary: number | null; imaginary_freqs: number[]; verified: boolean | null; note: string; energy_eh: number | null }
export type { FinderRequest }
type PairState = { atoms: number[]; change: string; distance: number }
type Check = { rc_bonded: PairState[]; rc_bonded_before: PairState[]; intermediate: PairState[]; extra_rc: { atoms: number[]; change: string }[]; extra_pc: { atoms: number[]; change: string }[]; pc_fragments: number | null }
type Ends = { rc_job: string | null; pc_job: string | null; rc_note: string; pc_note: string; rc_edited: boolean; pc_edited: boolean; running: boolean; from: string | null }
type Status = {
  stages: Record<string, Brief[]>; mechanism: string | null; geometries: { ts?: string; rc?: string; pc?: string; irc_rc?: string; irc_pc?: string; products?: string[] }; complete: boolean; ts_id: string | null; ts_ok?: boolean; rc_from?: string | null; pc_from?: string | null; one_molecule?: boolean; stopped?: boolean
  rescue?: { attempts: number; seconds: number; budget: number }; request?: FinderRequest | null
  codes?: { ts?: string; rc?: string; pc?: string }
  ends?: Ends | null; irc?: { agrees: boolean; note: string } | null; rotation?: Rotation | null; caution?: string
  check?: Check | null; rc_fix?: { status: 'running' | 'done' | 'failed'; note?: string; auto?: boolean } | null; next_step?: NextStep | null
  ts_warning?: string; ts_attempts?: Attempt[]; mecp?: Mecp | null; mecp_only?: boolean
}

const END_ROLE: Record<string, string> = { irc_plus: 'IRC end', irc_minus: 'IRC end', rc_opt: 'complex / start', rc_held: 'complex (held apart)', pc_opt: 'product', pc_frag: 'product molecule', reactant: 'reactant' }

/** The singlet's electronic temperature for a crossing search. */
function EtempSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <Select size="sm" label="Singlet electronic temperature" value={value} onChange={(v) => onChange(v ?? '300')} allowDeselect={false}
      data={[{ value: '300', label: '300 K (default: a closed-shell singlet)' }, { value: '500', label: '500 K' }, { value: '750', label: '750 K' }, { value: '1000', label: '1000 K (an open-shell singlet biradical)' }]}
      description="A higher temperature lets the singlet's electrons spread over the frontier orbitals, which describes a singlet biradical better. If the crossing does not converge, try a higher one." />
  )
}

type Mecp = {
  job: string; code: string; status: string; error: string; from: string; e_s0: number | null; e_t1: number | null; gap_kcal: number | null
  converged: boolean | null; iterations: number | null; etemp: number | null; xyz: string
  s0: { job: string; code: string; status: string; energy_eh: number | null; xyz: string; smiles: string } | null
}

/** The S0/T1 crossing: the offer on a triplet search, then the crossing and the singlet after it. */
function MecpCard({ finder, mecp, from, title }: { finder: string; mecp?: Mecp | null; from?: 'rc' | 'pc'; title: string }) {
  const qc = useQueryClient()
  const [etemp, setEtemp] = useState('1000')
  const [which, setWhich] = useState<'rc' | 'pc'>(from ?? 'pc')
  const start = useMutation({
    mutationFn: () => post<{ job: string }>(`/api/chem/ts-finder/${finder}/mecp/`, { which, etemp: Number(etemp) }),
    onSuccess: () => { notifyOk('Looking for the S₀/T₁ crossing…'); qc.invalidateQueries({ queryKey: ['finder', finder] }); qc.invalidateQueries({ queryKey: ['compute-jobs'] }) },
    onError: notifyError,
  })
  const running = !!mecp && ['queued', 'waiting', 'running'].includes(mecp.status)
  const kcal = (eh: number | null | undefined, ref: number | null | undefined) => (eh != null && ref != null ? `${((eh - ref) * 627.509).toFixed(1)} kcal/mol` : '')
  return (
    <Card withBorder radius="lg" bg="var(--mantine-color-violet-light)">
      <Text fw={600}>S₀/T₁ crossing (MECP)</Text>
      {!mecp || mecp.status === 'failed' ? (
        <Stack gap="xs" mt={4}>
          <Text size="sm">This search runs on the triplet. A triplet reacts on as a singlet only after intersystem crossing: find the lowest point where the two states meet, the minimum-energy crossing point (MECP), and where the singlet goes from there.</Text>
          {mecp?.status === 'failed' && <Alert color="orange" p="xs">{mecp.error || 'The last crossing search failed.'}</Alert>}
          <Group align="flex-end" gap="xs">
            {from === undefined && <SegmentedControl size="xs" value={which} onChange={(v) => setWhich(v as 'rc' | 'pc')} data={[{ value: 'pc', label: 'From the product' }, { value: 'rc', label: 'From the start' }]} />}
            <Box style={{ flex: 1, minWidth: 220 }}><EtempSelect value={etemp} onChange={setEtemp} /></Box>
            <Button color="violet" loading={start.isPending} onClick={() => start.mutate()}>Find the S₀/T₁ crossing</Button>
          </Group>
        </Stack>
      ) : running ? <Text size="sm" mt={4}>Looking for the crossing{mecp.code ? ` (${mecp.code})` : ''}: both states' gradients, step by step, until their energies meet…</Text> : (
        <Stack gap="xs" mt={4}>
          <Text size="sm">
            {mecp.converged ? 'Found' : 'Not converged'}{mecp.iterations ? ` in ${mecp.iterations} steps` : ''}: T₁ {mecp.e_t1?.toFixed(6)} Eh, S₀ {mecp.e_s0?.toFixed(6)} Eh, gap {mecp.gap_kcal?.toFixed(3)} kcal/mol (S₀ at {mecp.etemp ?? 300} K).
            {mecp.s0?.status === 'done' && ` From the crossing the singlet relaxes ${kcal(mecp.s0.energy_eh, mecp.e_s0)} further${mecp.s0.smiles ? `, to ${mecp.s0.smiles}` : ''}.`}
          </Text>
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
            {mecp.xyz && <Box><Text size="xs" fw={600}>{mecp.code ? `${mecp.code} · ` : ''}The crossing</Text><Viewer3D xyz={mecp.xyz} height={220} name={`${title} MECP`} /></Box>}
            {mecp.s0?.xyz && <Box><Text size="xs" fw={600}>{mecp.s0.code ? `${mecp.s0.code} · ` : ''}S₀ after the crossing</Text><Viewer3D xyz={mecp.s0.xyz} height={220} name={`${title} S0`} /></Box>}
          </SimpleGrid>
          <Text size="xs" c="dimmed">The crossing is in the energy profile. Both energies at one geometry: the crossing is the top of the way from the triplet to the singlet when no spin–orbit coupling is computed (xtb has none).</Text>
        </Stack>
      )}
    </Card>
  )
}

type Attempt = { id: string; code: string; freq: number | null; energy_eh: number | null; mode_on_bond: boolean | null; note: string; chosen: boolean; irc: string; irc_agrees: boolean | null }

/** Several TS attempts with one imaginary mode each: the user picks the one the profile uses. */
function AttemptPicker({ finder, attempts }: { finder: string; attempts: Attempt[] }) {
  const qc = useQueryClient()
  const choose = useMutation({
    mutationFn: (job: string) => post(`/api/chem/ts-finder/${finder}/choose-ts/`, { job }),
    onSuccess: () => { notifyOk('The profile now uses that TS'); qc.invalidateQueries({ queryKey: ['finder', finder] }); qc.invalidateQueries({ queryKey: ['mechanism'] }) },
    onError: notifyError,
  })
  const ref = attempts.find((a) => a.chosen)?.energy_eh ?? null
  const name = (a: Attempt, k: number) => {
    const de = a.energy_eh != null && ref != null && !a.chosen ? ` (${((a.energy_eh - ref) * 627.509 >= 0 ? '+' : '')}${((a.energy_eh - ref) * 627.509).toFixed(1)} kcal/mol)` : ''
    const irc = a.irc === 'running' ? ', IRC …' : a.irc_agrees === true ? ', IRC ✓' : a.irc_agrees === false ? ', IRC ✗' : ''
    return `${a.code || `Attempt ${k + 1}`} · ${Math.abs(a.freq ?? 0).toFixed(0)}i${a.mode_on_bond === false ? ' (off the bonds)' : ''}${irc}${de}`
  }
  return (
    <Box>
      <Text size="sm" fw={600}>TS attempts with one imaginary mode: the profile uses the one chosen</Text>
      <Select size="sm" mt={4} value={attempts.find((a) => a.chosen)?.id ?? null} allowDeselect={false} disabled={choose.isPending}
        data={attempts.map((a, k) => ({ value: a.id, label: name(a, k) }))} onChange={(v) => v && choose.mutate(v)} />
    </Box>
  )
}

/** The reaction complex or the product (an end of the scan, optimised): edit it in the
 * full-page viewer and optimise it again; the profile follows. */
function EndCard({ finder, which, label, xyz, name, note, edited, canEdit }: { finder: string; which: 'rc' | 'pc'; label: string; xyz?: string; name: string; note?: string; edited?: boolean; canEdit: boolean }) {
  const qc = useQueryClient()
  const [draft, setDraft] = useState<string | null>(null)
  useEffect(() => { setDraft(null) }, [xyz])
  const run = useMutation({
    mutationFn: () => post<{ job: string }>(`/api/chem/ts-finder/${finder}/reoptimise/`, { which, xyz: draft }),
    onSuccess: () => { notifyOk(which === 'rc' ? 'Optimising the edited complex…' : 'Optimising the edited product…'); setDraft(null); qc.invalidateQueries({ queryKey: ['finder', finder] }) },
    onError: notifyError,
  })
  // or put one of your calculations in its place: the same atoms in the same order
  const geometries = useGeometryJobs(canEdit)
  const atoms = (x?: string) => (x ? parseXyzMol(x).sym.join(',') : '')
  const mine = useMemo(() => {
    const here = atoms(xyz)
    // minima (an IRC end of this search too), not scans or TSs
    return geometries.filter((j) => j.status === 'done' && ['xtb_hess', 'xtb_opt', 'xtb_sp'].includes(j.kind) && !j.results?.imaginary
      && (j.result_xyz || j.input_xyz) !== xyz && atoms(j.result_xyz || j.input_xyz) === here)
  }, [geometries, xyz])
  const replace = useMutation({
    mutationFn: (job: string) => post<{ job: string; note?: string }>(`/api/chem/ts-finder/${finder}/reoptimise/`, { which, job }),
    onSuccess: (r) => { notifyOk(r.note || 'Replaced'); setDraft(null); qc.invalidateQueries({ queryKey: ['finder', finder] }) },
    onError: notifyError,
  })
  return (
    <Card withBorder padding="xs" radius="lg">
      <Group justify="space-between" gap={4} mb={4} wrap="nowrap">
        <Text fw={600}>{label}</Text>
        {edited && <Badge size="xs" variant="light" color="grape">edited</Badge>}
      </Group>
      {xyz ? <Viewer3D xyz={draft ?? xyz} height={240} name={name} onEdit={canEdit ? setDraft : undefined} /> : <Text size="sm" c="dimmed">…</Text>}
      {note && <Text size="xs" c="orange" mt={4}>{note}</Text>}
      {draft ? (
        <Group gap="xs" mt={6}>
          <Button size="xs" loading={run.isPending} onClick={() => run.mutate()}>Optimise this {which === 'rc' ? 'complex' : 'product'} again</Button>
          <Button size="xs" variant="default" onClick={() => setDraft(null)}>Undo the edit</Button>
        </Group>
      ) : canEdit && xyz ? <Text size="xs" c="dimmed" mt={4}>Not right? Open the full-page viewer, move the molecules, close it, then optimise again.</Text> : null}
      {canEdit && xyz && !draft && (
        <Select size="xs" mt={6} searchable clearable={false} value={null} disabled={replace.isPending}
          label={`Or use one of your calculations as the ${which === 'rc' ? 'complex' : 'product'}`}
          placeholder={mine.length ? 'tap to choose (same atoms, same order)' : 'none with the same atoms in the same order'}
          data={mine.map((j) => ({ value: j.id, label: jobLabel(j, `${j.title || j.smiles || 'structure'} · ${END_ROLE[String(j.options?.role ?? '')] ?? j.kind.replace('xtb_', '')}`) }))}
          onChange={(v) => { if (v) replace.mutate(v) }} />
      )}
    </Card>
  )
}

/** Progress and result of one TS search: stages, the reaction complex / TS / product side by
 * side, the energy profile, and "Edit and re-run" with any earlier setting changed. */
export function FinderProgress({ finder, onNew, onRerun }: { finder: string; onNew?: () => void; onRerun?: (finder: string) => void }) {
  const qc = useQueryClient()
  const q = useQuery({
    queryKey: ['finder', finder], queryFn: () => api<Status>(`/api/chem/ts-finder/${finder}/`),
    refetchInterval: (qq) => { const d = qq.state.data as Status | undefined; return d?.stopped ? false : d?.complete && d.rc_fix?.status !== 'running' && !d.ends?.running && !d.rotation?.studies?.some((w) => !w.done) ? false : 5000 },
  })
  const keep = useMutation({
    mutationFn: () => post<{ job: string }>(`/api/chem/ts-finder/${finder}/keep-complex/`, {}),
    onSuccess: () => { notifyOk('Holding the complex apart…'); qc.invalidateQueries({ queryKey: ['finder', finder] }) },
    onError: notifyError,
  })
  // the same search again, the scan holding the bonds of a side reaction at their start
  const holdRun = useMutation({
    mutationFn: (held: number[][]) => {
      const r = q.data?.request
      if (!r) throw new Error('This search cannot be re-run.')
      const key = (p: number[]) => [...p].sort((a, b) => a - b).join('-')
      const all = [...(r.hold_bonds ?? []), ...held].filter((p, k, ps) => ps.findIndex((o) => key(o) === key(p)) === k)
      const canReuse = r.reactants.length > 0 && r.reactants.every((x) => x.status === 'done')
      return post<{ finder: string }>('/api/chem/ts-finder/', {
        ...r,
        title: `${r.title} (bonds held)`,
        reactants: r.reactants.map(({ xyz, charge, multiplicity, label, smiles }) => ({ xyz, charge, multiplicity, label, smiles })),
        reuse_from: canReuse ? finder : null,
        hold_bonds: all,
      })
    },
    onSuccess: (res) => { notifyOk('New search started, with those bonds held'); qc.invalidateQueries({ queryKey: ['compute-jobs'] }); onRerun?.(res.finder) },
    onError: notifyError,
  })
  const stop = useMutation({
    mutationFn: () => post<{ stopped: number }>(`/api/chem/ts-finder/${finder}/stop/`, {}),
    onSuccess: () => { notifyOk('Search stopped'); qc.invalidateQueries({ queryKey: ['finder', finder] }); qc.invalidateQueries({ queryKey: ['compute-jobs'] }) },
    onError: notifyError,
  })
  const [next, setNext] = useState<NextStep | null>(null)
  const ts = useQuery({ queryKey: ['compute-job', q.data?.ts_id], queryFn: () => api<ComputeJob>(`/api/compute-jobs/${q.data!.ts_id}/`), enabled: !!q.data?.ts_id && !!q.data?.geometries.ts })
  const [editing, setEditing] = useState(false)
  const [scanPoint, setScanPoint] = useState<{ xyz: string; label: string } | null>(null)
  const s = q.data?.stages ?? {}
  const rotation = q.data?.rotation
  const steps: [string, string, Brief[] | undefined][] = [
    ['reactant', 'Reactants', s.reactant],
    ['scan', rotation?.direction === 'both' ? 'Forward scan' : 'Scan', s.scan],
    ...(rotation ? [['scan_back', 'Backward scan', s.scan_back] as [string, string, Brief[] | undefined]] : []),
    ...(rotation ? [] : [['ends', q.data?.request?.approach === 'inversion' ? 'Both pyramids' : 'Complex & product', s.ends] as [string, string, Brief[] | undefined]]),
    ...(s.planar_confs?.length ? [['planar_confs', 'Planar conformers', s.planar_confs] as [string, string, Brief[] | undefined]] : []),
    ...((!rotation && !q.data?.mecp_only) || s.ts?.length ? [['ts', 'Transition state', s.ts] as [string, string, Brief[] | undefined]] : []),
    ...(rotation || q.data?.mecp_only ? [] : [['irc', 'IRC check', [...(s.irc_plus ?? []), ...(s.irc_minus ?? [])]] as [string, string, Brief[] | undefined]]),
    ...(s.mecp?.length ? [['mecp', 'S₀/T₁ crossing', [...s.mecp, ...(s.mecp_s0 ?? [])]] as [string, string, Brief[] | undefined]] : []),
  ]
  const colour = (b: Brief[] | undefined) => (!b?.length ? 'gray' : b.some((x) => x.status === 'failed') ? 'red' : b.every((x) => x.status === 'done') ? 'teal' : 'blue')
  const tsB = s.ts?.[s.ts.length - 1]
  const rescue = q.data?.rescue
  const rejected = s.ts_rejected ?? []
  const req = q.data?.request
  const scanDone = [...(s.scan ?? [])].reverse().find((b) => b.status === 'done')
  const tsFailed = !!q.data?.complete && !q.data?.ts_ok
  // something of this search still runs (or waits its turn): it can be stopped
  const busy = !q.data?.stopped && Object.values(s).some((b) => b?.some((x) => ['queued', 'waiting', 'running'].includes(x.status)))
  const check = q.data?.check
  const fix = q.data?.rc_fix
  const nextStep = q.data?.next_step
  // the complex the search started from when no IRC gave one; a failed TS is not called a TS
  const placed = !rotation && !q.data?.geometries.rc && q.data?.complete ? req?.complex_xyz : undefined
  const geo = { ...(q.data?.geometries ?? {}), ...(placed ? { rc: placed } : {}) }
  const tsBad = !!geo.ts && !!q.data?.complete && !q.data?.ts_ok
  const ends = q.data?.ends
  const products = q.data?.geometries.products ?? []
  const FROM: Record<string, string> = { held: ' (held apart)', scan: ' (start of the scan, not optimised)', irc: ' (from the IRC)', reused: ' (your optimisation, used as it is)' }
  const inv = req?.approach === 'inversion'
  const startName = inv ? 'Pyramid' : q.data?.one_molecule ? 'Starting structure' : 'Reaction complex'
  const codes = q.data?.codes ?? {}
  const coded = (code: string | undefined, text: string) => (code ? `${code} · ${text}` : text)
  const rcLabel = placed ? `${startName} (as placed, not optimised)` : coded(codes.rc, `${startName}${FROM[q.data?.rc_from ?? ''] ?? ''}`)
  const pcLabel = coded(q.data?.pc_from === 'scan' ? undefined : codes.pc, `${inv ? 'Inverted pyramid' : products.length ? 'Product complex' : 'Product'}${q.data?.pc_from === 'scan' ? ' (lowest scan point, not optimised)' : q.data?.pc_from === 'irc' ? ' (from the IRC)' : ''}`)
  const canEdit = !!ends && !ends.running && (!!q.data?.complete || !!q.data?.stopped) && !!onRerun
  const tsWarning = q.data?.ts_warning
  const tsLabel = coded(codes.ts, tsBad ? `Last attempt: not a TS (${tsB?.imaginary ?? 0} imaginary modes)` : tsWarning ? 'Transition state (use with care)' : 'Transition state')
  const attempts = q.data?.ts_attempts ?? []
  const mecpOnly = !!q.data?.mecp_only
  // a search on the triplet: its crossing to the singlet can be found
  const triplet = req?.multiplicity === 3 && req?.state !== 'S1' && !rotation && !inv
  const atomsOf = (xyz?: string) => (xyz ? parseXyzMol(xyz).sym : [])
  const symTs = atomsOf(q.data?.geometries.ts ?? req?.complex_xyz)
  const bondName = (ab: number[]) => `${symTs[ab[0]] ?? ''}${ab[0] + 1}–${symTs[ab[1]] ?? ''}${ab[1] + 1}`
  const bondList = (ps: PairState[]) => ps.map((p) => `${bondName(p.atoms)} ${p.change || 'unchanged'} (${p.distance.toFixed(2)} Å)`).join(', ')
  return (
    <Stack gap="md" mt="md">
      <Group gap="xs">
        {busy && <Button size="xs" color="red" variant="light" leftSection={<IconPlayerStop size={14} />} loading={stop.isPending}
          onClick={() => { if (window.confirm('Stop this search? The running calculations end now and nothing more starts.')) stop.mutate() }}>Stop this search</Button>}
        {steps.filter(([k, , b]) => b?.length || ((k === 'ts' || k === 'irc') && !q.data?.mecp_only)).map(([k, l, b]) => (
          <Badge key={k} size="xl" radius="md" variant="light" color={colour(b)} style={{ textTransform: 'none' }}>
            {l}{b?.length ? (b.every((x) => x.status === 'done') ? ' ✓' : b.some((x) => x.status === 'failed') ? ' ✗' : ' …') : ''}
          </Badge>
        ))}
      </Group>
      {q.data?.stopped && <Alert color="gray" radius="lg" title="Stopped">You stopped this search: what had finished is kept below. Edit and re-run starts it again.</Alert>}
      {(rejected.length > 0 || !!rescue?.attempts) && (
        <Text size="sm" c="dimmed">
          {rejected.length > 0 && `${rejected.length} candidate${rejected.length === 1 ? '' : 's'} rejected (${rejected[rejected.length - 1].note.split('.')[0]}). `}
          {!!rescue?.attempts && `Automatic rescue: ${rescue.attempts} extra attempt${rescue.attempts === 1 ? '' : 's'} with other settings or slightly moved geometries, ${Math.round(rescue.seconds / 60)} of ${rescue.budget / 60} min used.`}
        </Text>
      )}
      {!tsB && scanDone?.note && <Alert color="gray" radius="lg">{scanDone.note}</Alert>}
      {!tsB && s.product?.map((b) => b.note && <Alert key={b.id} color="orange" radius="lg">{b.note}</Alert>)}
      {ends?.running && <Text size="sm" c="dimmed">Optimising the two ends of the scan: {q.data?.request?.approach === 'inversion' ? 'the pyramid and its mirror image, the inverted pyramid' : 'the reaction complex and the product'}{products.length ? ' (and its separate molecules)' : ''}…</Text>}
      {tsWarning && q.data?.ts_ok && <Alert color="yellow" radius="lg" title="Check this TS">{tsWarning}</Alert>}
      {tsB?.status === 'done' && !(rotation && tsB.imaginary === 1 && !tsB.note) && !(tsWarning && q.data?.ts_ok) && (
        <Alert color={tsB.imaginary === 1 && !tsB.note ? 'teal' : 'orange'} radius="lg">
          {tsB.imaginary === 1 && !tsB.note ? `Transition state found: one imaginary mode at ${Math.abs(tsB.imaginary_freqs[0] ?? 0).toFixed(0)}i cm⁻¹.` : tsB.note || 'The TS search did not give a clean saddle point.'}
        </Alert>
      )}
      {req?.state === 'S1' && <Alert color="grape" radius="lg" title="On the first excited singlet, S₁">Every structure, the scan and the TS are on S₁ (HOMO→LUMO, ΔSCF with excited-state g-xTB), and the energies in the profile are S₁ energies. A calculation that fell back to S₀ stops with that message: near a conical intersection S₁ has no separate minimum at this level.</Alert>}
      {q.data?.caution && tsB?.status === 'done' && <Alert color="yellow" radius="lg" title="How far to trust this barrier">{q.data.caution}</Alert>}
      {rotation && (
        <RotationResult rot={rotation} tsXyz={geo.ts} g98={ts.data?.files?.['normal-modes.g98.out']} tsFreq={tsB?.imaginary_freqs[0]} tsOk={!!q.data?.ts_ok}
          name={req?.title ?? 'rotation'} running={!q.data?.complete} finder={finder} />
      )}
      {!rotation && attempts.length > 1 && <AttemptPicker finder={finder} attempts={attempts} />}
      {mecpOnly && <MecpCard finder={finder} mecp={q.data?.mecp} from="rc" title={req?.title ?? 'triplet'} />}
      {!rotation && !mecpOnly && (geo.rc || geo.ts || geo.pc) && (
        <SimpleGrid cols={{ base: 1, md: 3 }} spacing="sm">
          {(['rc', 'ts', 'pc'] as const).map((k) => k === 'ts' ? (
            <Card key={k} withBorder padding="xs" radius="lg">
              <Text fw={600} mb={4} c={tsBad ? 'orange' : undefined}>{tsLabel}</Text>
              {ts.data?.files?.['normal-modes.g98.out'] && geo.ts
                ? <ModeViewer xyz={geo.ts} g98={ts.data.files['normal-modes.g98.out']} height={240} name={`${req?.title ?? 'reaction'} TS`} />
                : geo.ts ? <Viewer3D xyz={geo.ts} height={240} name={`${req?.title ?? 'reaction'} TS`} /> : <Text size="sm" c="dimmed">{!tsB && q.data?.complete ? 'None: no barrier on the way' : '…'}</Text>}
            </Card>
          ) : (
            <EndCard key={k} finder={finder} which={k} label={k === 'rc' ? rcLabel : pcLabel} xyz={geo[k]} name={`${req?.title ?? 'reaction'} ${k === 'rc' ? 'complex' : 'product'}`}
              note={k === 'rc' ? ends?.rc_note : ends?.pc_note} edited={k === 'rc' ? ends?.rc_edited : ends?.pc_edited} canEdit={canEdit} />
          ))}
        </SimpleGrid>
      )}
      {triplet && !mecpOnly && (q.data?.complete || q.data?.mecp) && (geo.pc || geo.rc) && <MecpCard finder={finder} mecp={q.data?.mecp} from={geo.pc ? undefined : 'rc'} title={req?.title ?? 'reaction'} />}
      {products.length > 0 && (
        <Card withBorder padding="xs" radius="lg">
          <Text fw={600} mb={4}>The products, separated (each optimised on its own)</Text>
          <SimpleGrid cols={{ base: 1, sm: Math.min(products.length, 3) }} spacing="xs">
            {products.map((x, i) => <Viewer3D key={i} xyz={x} height={200} name={`${req?.title ?? 'reaction'} product ${i + 1}`} />)}
          </SimpleGrid>
        </Card>
      )}
      {q.data?.irc && (q.data.irc.agrees
        ? <Text size="sm" c="teal">IRC check ✓: going down both ways from the TS reaches {req?.approach === 'inversion' ? 'the two pyramids, as in the scan' : 'the same complex and product as the scan'}.</Text>
        : (
          <Alert color="orange" radius="lg" title="IRC check: the TS does not join the scan's two ends">
            <Text size="sm">{q.data.irc.note}</Text>
            {(geo.irc_rc || geo.irc_pc) && (
              <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs" mt="xs">
                {geo.irc_rc && <Box><Text size="xs" fw={600}>IRC, towards the reactants</Text><Viewer3D xyz={geo.irc_rc} height={200} name={`${req?.title ?? 'reaction'} IRC reactant side`} /></Box>}
                {geo.irc_pc && <Box><Text size="xs" fw={600}>IRC, towards the product</Text><Viewer3D xyz={geo.irc_pc} height={200} name={`${req?.title ?? 'reaction'} IRC product side`} /></Box>}
              </SimpleGrid>
            )}
          </Alert>
        ))}
      {!ends && check && check.rc_bonded.length > 0 && fix?.status !== 'running' && (
        <Alert color="orange" radius="lg" title="The reaction complex is not a complex">
          <Text size="sm">Going down from the TS towards the reactants, {bondList(check.rc_bonded)} already: the structure fell into a product or an intermediate instead of stopping at a loose complex. The barrier and the profile are then measured from the wrong minimum.</Text>
          {fix?.status === 'failed' && <Text size="sm" mt={4}>The last attempt to keep it apart failed{fix.note ? `: ${fix.note}` : ''}.</Text>}
          {req && onRerun && (
            <Group mt="xs" gap="xs">
              <Button size="sm" color="orange" loading={keep.isPending} onClick={() => keep.mutate()}>Keep it a complex</Button>
              <Text size="xs" c="dimmed">Re-optimises it with those bonds held apart, then lets go: if it stays apart that complex is used, if it bonds again the held structure is kept (marked as constrained).</Text>
            </Group>
          )}
        </Alert>
      )}
      {fix?.status === 'running' && <Alert color="blue" radius="lg">{fix.auto ? 'The reaction complex formed a bond (you chose to fix it automatically). ' : ''}Keeping the reaction complex a complex: optimising with the new bonds held apart, then released…</Alert>}
      {fix?.status === 'done' && <Alert color="teal" radius="lg">{fix.auto ? 'Fixed automatically: the complex had formed a picked bond. ' : ''}{fix.note || 'The reaction complex was re-optimised as a complex; the profile now starts from it.'}</Alert>}
      {check && (check.extra_rc.length > 0 || check.extra_pc.length > 0) && (
        <Alert color="yellow" radius="lg">
          Other bonds changed than the ones you picked: {[...check.extra_rc.map((b) => `${bondName(b.atoms)} ${b.change} (complex side)`), ...check.extra_pc.map((b) => `${bondName(b.atoms)} ${b.change} (product side)`)].join(', ')}. Check the structures: the TS may belong to another reaction.
          {req && onRerun && req.approach !== 'direct' && (
            <Group mt="xs" gap="xs">
              <Button size="sm" color="yellow" variant="filled" loading={holdRun.isPending}
                onClick={() => holdRun.mutate([...check.extra_rc, ...check.extra_pc].map((b) => b.atoms))}>Search again with these bonds held</Button>
              <Text size="xs" c="dimmed" style={{ flex: 1, minWidth: 200 }}>A new search with the same settings, the scan holding those bonds at their starting length so the side reaction cannot run. The TS and both ends are then optimised freely, so check them again.</Text>
            </Group>
          )}
        </Alert>
      )}
      {nextStep && q.data?.mechanism && req && onRerun && req.approach !== 'inversion' && (
        <Card withBorder radius="lg" bg={nextStep.intermediate ? 'var(--mantine-color-grape-light)' : undefined}>
          <Group justify="space-between" wrap="wrap" gap="xs">
            <Box style={{ flex: 1, minWidth: 240 }}>
              <Text fw={600}>{nextStep.intermediate ? 'The product is an intermediate' : 'A further step?'}</Text>
              <Text size="sm">
                {nextStep.intermediate
                  ? `${check ? bondList(check.intermediate) : 'Some bonds you picked'}: not changed yet, so another step follows. `
                  : 'If the product reacts on (a rearrangement, a second addition), start the next search from it. '}
                {nextStep.fragments > 1 ? `It is ${nextStep.fragments} separate molecules (a bimolecular next step).` : 'It is one molecule (an intramolecular next step).'}
              </Text>
            </Box>
            <Button variant={nextStep.intermediate ? 'filled' : 'light'} color="grape" leftSection={<IconTarget size={16} />}
              onClick={() => { setNext(nextStep); setScanPoint(null); setEditing(true) }}>Find the next TS from it</Button>
          </Group>
        </Card>
      )}
      {scanDone && req && onRerun && !rotation && (
        <ScanProfile scanId={scanDone.id} finder={finder} req={req} tsFrame={ts.data?.options?.frame as number | undefined} failed={tsFailed}
          onStarted={onRerun} onEdit={(p) => { setScanPoint(p); setNext(null); setEditing(true) }} />
      )}
      {q.data?.mechanism && (
        <Card withBorder radius="lg">
          <ReactionProfile mechanism={q.data.mechanism} refresh={`${q.data.complete}-${fix?.status ?? ''}-${ends?.running ?? ''}-${ends?.rc_job ?? ''}-${ends?.pc_job ?? ''}`} name={req?.title ?? 'TS profile'} />
          <Text size="xs" c="dimmed" mt={4}>Saved in Mechanisms. GFN2-xTB energies: refine the three structures with DFT for publication numbers.</Text>
        </Card>
      )}
      {!q.data?.complete && !q.data?.stopped && <Text size="sm" c="dimmed">Working: each step starts by itself when the previous one is done. You can leave this page; everything stays in Your calculations.</Text>}
      <Group>
        {req && onRerun && <Button variant={editing ? 'filled' : 'light'} size="md" leftSection={<IconEdit size={16} />} onClick={() => { if (next) { setNext(null); setEditing(true) } else setEditing((e) => !e) }}>Edit and re-run</Button>}
        {onNew && <Button variant="default" size="md" onClick={onNew}>Find another TS</Button>}
      </Group>
      {req && onRerun && (
        <Collapse in={editing}>
          <RerunForm key={next ? `next-${next.job}` : scanPoint?.xyz ?? 'plain'} finder={finder} req={req} geometries={q.data?.geometries ?? {}} scanPoint={next ? null : scanPoint} next={next} oneMolecule={!!q.data?.one_molecule}
            onStarted={(f) => { setEditing(false); setNext(null); onRerun(f) }} />
        </Collapse>
      )}
    </Stack>
  )
}
