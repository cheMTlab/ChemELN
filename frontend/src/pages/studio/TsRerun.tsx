/** TS finder, after a search: the scan profile (any point can be the TS guess) and "Edit and
 * re-run" with the structure in 3D, the same tools as when setting the search up (tap the bonds,
 * move a piece, set a distance) and the scan ranges. */
import { Alert, Badge, Box, Button, Card, Checkbox, Group, NumberInput, SegmentedControl, Select, SimpleGrid, Slider, Stack, Text, TextInput } from '@mantine/core'
import { IconBolt, IconEdit, IconRefresh } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'

import { api, post } from '../../api/client'
import type { ComputeJob } from '../../api/modules'
import { notifyError, notifyOk } from '../../components/pickers'
import { fragments, type Move, moveFragments, NO_MOVE, type Pair, pairChanges, parseXyzMol, RADII, shiftToDistance, toggleSwitch, toXyz, type Vec, withSwitches } from './rxngeom'
import { type Depth, estimateSeconds, formatDuration } from './searchtime'
import GridMap, { type Grid, type GridAnalysis, KIND_TEXT } from './GridMap'
import Viewer3D from './Viewer3D'
import { type Direction, pointsFor, RotationOptions, stepOf } from './RotationScan'
import { FollowAtoms, followColours, toggleAtom } from './FollowAtoms'
import { Refs } from './Refs'
import { TS_REFS, xtbRefs } from './refsFor'
import { useChartPalette } from '../../components/chartPalette'

export type Approach = 'bond' | 'concerted' | 'dihedral' | 'inversion' | 'direct' | 'mecp'
export type ScanPair = { atoms: number[]; start?: number | null; end?: number | null }
export type FinderRequest = {
  title: string; complex_xyz: string; charge: number; multiplicity: number; solvent: string; method: 'gfn2' | 'gfn1'
  bonds: number[][]; reactants: { xyz: string; charge: number; multiplicity: number; label: string; smiles: string; status: string }[]
  approach: Approach; atoms: number[]; pairs?: ScanPair[]; scan_start?: number | null; scan_end?: number | null; steps?: number; direction?: Direction
  grid?: number | null; depth?: Depth; on_bonded?: OnBonded; follow_atoms?: number[]
  // bonds held at their starting length through the scan (a side reaction kept from happening)
  hold_bonds?: number[][]
  // bonds made or broken by the step before, held through the scan (a closure from an intermediate)
  keep_bonds?: number[][]
  // electronic temperature (K) for a smeared, open-shell-like singlet (biradicals); null is 300 K
  etemp?: number | null
  // '' the ground state of the multiplicity, 'S1' the first excited singlet
  state?: '' | 'S1'
}
export type Geometries = { ts?: string; rc?: string; pc?: string }
export const SOLVENTS = ['acetonitrile', 'water', 'methanol', 'dmso', 'dmf', 'ch2cl2', 'chcl3', 'thf', 'toluene', 'benzene', 'hexane']

const KCAL = 627.509
const dist = (a: Vec, b: Vec) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

/** The bonds a search followed, as pairs of atoms. */
export function requestPairs(req: FinderRequest): Pair[] {
  if (req.pairs?.length) return req.pairs.map((p) => [p.atoms[0], p.atoms[1]] as Pair)
  if (req.approach === 'direct' && req.bonds?.length) return req.bonds.map((b) => [b[0], b[1]] as Pair)
  return req.approach !== 'dihedral' && req.approach !== 'inversion' && req.atoms.length >= 2 ? [[req.atoms[0], req.atoms[1]]] : []
}

/** Body for a direct TS optimisation from a geometry (scan point, TS found, edited guess). */
function directBody(req: FinderRequest, xyz: string, title: string, pairs: Pair[], finder: string, extra: Record<string, unknown> = {}) {
  const canReuse = req.reactants.length > 0 && req.reactants.every((r) => r.status === 'done')
  const four = req.approach === 'dihedral' || req.approach === 'inversion'
  const atoms = four ? req.atoms.slice(0, 4) : (pairs[0] ?? req.atoms.slice(0, 2))
  return {
    title, complex_xyz: xyz, charge: req.charge, multiplicity: req.multiplicity, solvent: req.solvent, method: req.method,
    approach: 'direct', atoms, bonds: pairs,
    // four atoms of an inversion: the planar TS of a pyramid (with the IRC), not a rotation
    ...(req.approach === 'inversion' ? { coordinate_kind: 'inversion' } : {}),
    reactants: req.reactants.map(({ xyz: rx, charge, multiplicity, label, smiles }) => ({ xyz: rx, charge, multiplicity, label, smiles })),
    reuse_from: canReuse ? finder : null,
    // the scan, complex and product of this search go on being used
    rerun_of: finder,
    // the bonds of the TS's two sides are judged against the structure the search started from
    reference_xyz: req.complex_xyz,
    ...(req.depth ? { depth: req.depth } : {}), ...(req.on_bonded ? { on_bonded: req.on_bonded } : {}),
    follow_atoms: req.follow_atoms ?? [],
    ...(req.state === 'S1' ? { state: 'S1' } : {}),
    ...extra,
  }
}

type Point = { i: number; x: number; e: number; xyz: string }

/** Energy along the scan, every point clickable. */
function ScanCurve({ points, unit, selected, onSelect, tried, from, axis = 'scan, start → end (first bond)' }: { points: Point[]; unit: string; selected: number; onSelect: (i: number) => void; tried: number[]; from?: number; axis?: string }) {
  const pal = useChartPalette()
  const c0 = pal.style(0).colour, c1 = pal.style(1).colour
  const W = 560, H = 230, L = 46, B = 34, T = 14, R = 14
  // points in scan order, left to right (a forming bond's distance gets shorter as you go)
  const n = points.length
  const e0 = Math.min(0, ...points.map((p) => p.e)), e1 = Math.max(1, ...points.map((p) => p.e))
  const span = e1 - e0 || 1
  const X = (k: number) => L + (k / (n - 1 || 1)) * (W - L - R)
  const Y = (e: number) => T + (1 - (e - e0) / span) * (H - T - B)
  const d = points.map((p, k) => `${k ? 'L' : 'M'}${X(k).toFixed(1)},${Y(p.e).toFixed(1)}`).join(' ')
  const ticks = Array.from({ length: 5 }, (_, k) => e0 + (span * k) / 4)
  const sel = points[selected]
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxWidth: W, display: 'block', touchAction: 'manipulation' }} role="img" aria-label="Energy along the scan">
      {ticks.map((v) => (
        <g key={v}>
          <line x1={L} x2={W - R} y1={Y(v)} y2={Y(v)} stroke="var(--ct-line, #e5e5ea)" />
          <text x={L - 6} y={Y(v) + 4} fontSize="10" textAnchor="end" fill="#86868b">{v.toFixed(1)}</text>
        </g>
      ))}
      {[0, Math.floor((n - 1) / 2), n - 1].map((k) => <text key={k} x={X(k)} y={H - 16} fontSize="10" textAnchor={k === 0 ? 'start' : k === n - 1 ? 'end' : 'middle'} fill="#86868b">{points[k].x.toFixed(unit === '°' ? 0 : 2)}{unit}</text>)}
      <text x={W / 2} y={H - 3} fontSize="10" textAnchor="middle" fill="#86868b">{axis}</text>
      <text x={12} y={T + (H - T - B) / 2} fontSize="10" fill="#86868b" transform={`rotate(-90 12 ${T + (H - T - B) / 2})`} textAnchor="middle">kcal/mol</text>
      {sel && <line x1={X(selected)} x2={X(selected)} y1={T} y2={H - B} stroke={c1} strokeDasharray="4 3" />}
      <path d={d} fill="none" stroke={c0} strokeWidth={2.2} strokeLinejoin="round" />
      {points.map((p, k) => (
        <g key={p.i} onClick={() => onSelect(k)} style={{ cursor: 'pointer' }}>
          <circle cx={X(k)} cy={Y(p.e)} r={11} fill="transparent" />
          <circle cx={X(k)} cy={Y(p.e)} r={k === selected ? 6 : tried.includes(p.i) ? 4.5 : 3}
            fill={k === selected ? c1 : tried.includes(p.i) ? '#fff' : c0}
            stroke={k === selected ? '#fff' : tried.includes(p.i) ? '#86868b' : 'none'} strokeWidth={1.6} />
          {p.i === from && <text x={X(k) + 9} y={Y(p.e) + 14} fontSize="9" fill="#86868b">TS search started here</text>}
          <title>{`point ${p.i + 1}: ${p.x.toFixed(unit === '°' ? 0 : 3)}${unit}, ${p.e.toFixed(2)} kcal/mol`}</title>
        </g>
      ))}
    </svg>
  )
}

/** The relaxed scan of a search: pick its maximum (or any point) and optimise it as the TS. */
export function ScanProfile({ scanId, finder, req, tsFrame, failed, onStarted, onEdit }: {
  scanId: string; finder: string; req: FinderRequest; tsFrame?: number; failed: boolean
  onStarted: (finder: string) => void; onEdit: (p: { xyz: string; label: string }) => void
}) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['compute-job', scanId], queryFn: () => api<ComputeJob>(`/api/compute-jobs/${scanId}/`), staleTime: 60_000 })
  const job = q.data
  const r = (job?.results ?? {}) as { linear_points?: { x: number }[]; unit?: string; ts_candidates?: number[]; scan_type?: string; grid?: Grid; grid_analysis?: GridAnalysis; barrierless?: boolean; barrier_height?: number; method?: string }
  const grid = r.scan_type === 'grid2d' && r.grid ? r.grid : null
  const points = useMemo<Point[]>(() => {
    const ens = job?.ensemble ?? []
    const base = ens[0]?.energy_eh
    if (base == null) return []
    return ens.flatMap((f, i) => (f.energy_eh == null || !f.xyz ? [] : [{
      i, xyz: f.xyz, e: (f.energy_eh - base) * KCAL,
      x: r.linear_points?.length === ens.length ? r.linear_points[i].x : f.angle ?? f.x ?? i + 1,
    }]))
  }, [job, r.linear_points])
  // the top: the highest point of a 1D scan; on a 2D map, the highest saddle of the lowest path
  const saddle = grid ? r.grid_analysis?.saddles?.[0] : undefined
  const top = saddle ? Math.max(0, points.findIndex((pt) => pt.i === saddle.frame))
    : points.length ? points.reduce((b, p, k) => (p.e > points[b].e ? k : b), 0) : 0
  const [sel, setSel] = useState<number | null>(null)
  const k = sel ?? top
  const p = points[k]
  const pairs = requestPairs(req)
  const unit = r.unit ?? (req.approach === 'dihedral' ? '°' : r.linear_points ? 'Å' : '')
  const run = useMutation({
    mutationFn: () => {
      // on a 2D map the TS follows the bond that changes most across the chosen saddle
      const sd = grid ? r.grid_analysis?.saddles.find((x) => x.frame === p.i) : undefined
      const lead = sd && grid ? grid.bonds[(sd.bond ?? 1) - 1] : null
      const ordered = lead ? [lead as Pair, ...pairs.filter(([a, b]) => !(a === lead[0] && b === lead[1]))] : pairs
      return post<{ finder: string }>('/api/chem/ts-finder/', directBody(req, p.xyz, `${req.title} (${cell ? `cell ${cell.i + 1}, ${cell.j + 1}` : `scan point ${p.i + 1}`})`, ordered, finder))
    },
    onSuccess: (res) => { notifyOk('Optimising that point as the TS…'); qc.invalidateQueries({ queryKey: ['compute-jobs'] }); onStarted(res.finder) },
    onError: notifyError,
  })
  if (q.isLoading) return null
  if (points.length < 3) return null
  const parsed = parseXyzMol(p.xyz)
  const atEnd = !grid && !r.barrierless && (top === points.length - 1 || top === 0)
  const bondLabel = (ab?: number[]) => (ab ? `${parsed.sym[ab[0]]}${ab[0] + 1}···${parsed.sym[ab[1]]}${ab[1] + 1}` : '')
  const cell = grid ? { i: Math.floor(p.i / grid.n), j: p.i % grid.n } : null
  return (
    <Card withBorder radius="lg">
      <Group justify="space-between" mb={4} wrap="wrap">
        <Text fw={600}>{grid ? '2D scan: energy map' : 'Scan profile'}</Text>
        <Text size="xs" c="dimmed">{grid ? 'Tap a cell to see it · ◆ saddle (TS guess) · I intermediate · dashed = lowest path · ○ tried' : 'Tap a point to see it · orange = chosen · white = tried by the TS search'}</Text>
      </Group>
      {failed && <Text size="sm" mb="xs">No clean TS came out of the search. Try the highest point of the scan as your TS guess, or any point you think is closer to the top.</Text>}
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
        <Box>
          {grid && r.grid_analysis && (
            <Group gap="xs" mb={6} wrap="nowrap" align="flex-start">
              <Badge color={r.grid_analysis.kind === 'stepwise' ? 'grape' : r.grid_analysis.kind === 'barrierless' ? 'gray' : 'teal'} variant="light" style={{ flexShrink: 0 }}>{r.grid_analysis.kind}</Badge>
              <Text size="xs">{KIND_TEXT[r.grid_analysis.kind]}</Text>
            </Group>
          )}
          {grid
            ? <GridMap grid={grid} analysis={r.grid_analysis} selected={p.i} labels={[bondLabel(grid.bonds[0]), bondLabel(grid.bonds[1])]} tried={r.ts_candidates ?? []}
                onSelect={(f) => { const at = points.findIndex((pt) => pt.i === f); if (at >= 0) setSel(at) }} />
            : <ScanCurve points={points} unit={unit} selected={k} onSelect={setSel} tried={r.ts_candidates ?? []} from={tsFrame}
              {...(req.approach === 'inversion' ? { axis: 'out-of-plane angle of the top, pyramid → planar → inverted' } : {})} />}
          <Group gap="xs" mt={4} wrap="wrap">
            <Badge variant="light" size="lg" style={{ textTransform: 'none' }}>
              {cell ? `Cell ${cell.i + 1}, ${cell.j + 1}` : `Point ${p.i + 1} of ${points.length}`}: {p.e.toFixed(1)} kcal/mol{k === top ? (grid ? ' (highest saddle)' : ' (maximum)') : ''}
            </Badge>
            {pairs.map(([a, b]) => (
              <Badge key={`${a}-${b}`} variant="outline" size="lg" style={{ textTransform: 'none' }}>
                {parsed.sym[a]}{a + 1}···{parsed.sym[b]}{b + 1} {dist(parsed.pos[a], parsed.pos[b]).toFixed(2)} Å
              </Badge>
            ))}
            {k !== top && <Button size="compact-sm" variant="subtle" onClick={() => setSel(top)}>{grid ? 'Go to the highest saddle' : 'Go to the maximum'}</Button>}
            {grid && r.grid_analysis?.kind === 'stepwise' && r.grid_analysis.saddles.map((sd) => (
              <Button key={sd.frame} size="compact-sm" variant="subtle" onClick={() => { const at = points.findIndex((pt) => pt.i === sd.frame); if (at >= 0) setSel(at) }}>TS{sd.step}</Button>
            ))}
          </Group>
          {r.barrierless && <Alert color="gray" mt="xs" p="xs">No barrier along this scan at this level{r.method ? ` (${r.method})` : ''}: the energy only falls as the bond forms (largest bump {(r.barrier_height ?? 0).toFixed(1)} kcal/mol). A TS guess from here ends in a loose complex, not a TS; the end of the scan is the product.</Alert>}
          {atEnd && <Alert color="orange" mt="xs" p="xs">The highest point is at the {top === 0 ? 'start' : 'end'} of the scan, so the real top may be beyond it. Extend the scan range in Edit and re-run.</Alert>}
        </Box>
        <Viewer3D xyz={p.xyz} labels highlight={pairs.flat()} height={260} name={`${req.title} scan point ${p.i + 1}`} />
      </SimpleGrid>
      <Group justify="flex-end" mt="sm" gap="xs">
        <Button variant="default" leftSection={<IconEdit size={16} />} onClick={() => onEdit({ xyz: p.xyz, label: cell ? `scan cell ${cell.i + 1}, ${cell.j + 1}` : `scan point ${p.i + 1}` })}>Edit this point first</Button>
        <Button leftSection={<IconBolt size={16} />} loading={run.isPending} onClick={() => run.mutate()}>Use as TS guess and optimise</Button>
      </Group>
    </Card>
  )
}

type From = 'original' | 'rc' | 'ts' | 'scan' | 'pc'
/** A further search from the product side of a TS (an intermediate, or a product that reacts on). */
export type NextStep = {
  job: string; intermediate: boolean; pairs: number[][]; fragments: number; charge: number; multiplicity: number
  // bonds the steps so far changed: held through the next scan
  keep?: number[][]
  // from a triplet biradical: the next step runs on the singlet after intersystem crossing
  isc?: boolean; from_multiplicity?: number; radical_centres?: number[]; etemp?: number
}

/** "Map both bonds (2D scan)": every combination of the two distances is optimised (n × n points),
 * which shows whether the reaction is concerted, asynchronous or stepwise. */
export function GridOption({ on, setOn, n, setN }: { on: boolean; setOn: (v: boolean) => void; n: number; setN: (v: number) => void }) {
  return (
    <Card withBorder padding="sm">
      <Checkbox checked={on} onChange={(e) => setOn(e.currentTarget.checked)} label="Map both bonds (2D scan)"
        description="Scans the two bonds independently on a grid instead of together: finds the real lowest path, and tells a concerted reaction from an asynchronous or stepwise one. Slower." />
      {on && (
        <Box mt="xs">
          <Text size="sm">Grid: {n} × {n} = {n * n} optimisations</Text>
          <Slider min={6} max={12} step={1} value={n} onChange={setN} marks={[{ value: 6 }, { value: 8 }, { value: 10 }, { value: 12 }]} />
        </Box>
      )}
    </Card>
  )
}

export type { Depth }
export type OnBonded = 'ask' | 'auto'
export type SearchPrefs = { depth: Depth; on_bonded: OnBonded }
const PREFS_KEY = 'ct-ts-search-prefs'

/** The search settings, remembered between searches (on this device). */
export function useSearchPrefs(initial?: Partial<SearchPrefs>): [SearchPrefs, (p: SearchPrefs) => void] {
  const [prefs, setPrefs] = useState<SearchPrefs>(() => {
    let saved: Partial<SearchPrefs> = {}
    try { saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') } catch { /* ignore */ }
    return { depth: 'thorough', on_bonded: 'ask', ...saved, ...initial }
  })
  const set = (p: SearchPrefs) => { setPrefs(p); localStorage.setItem(PREFS_KEY, JSON.stringify(p)) }
  return [prefs, set]
}

/** Search depth and what to do when the reaction complex bonds, with the expected time. */
export function SearchSettings({ prefs, setPrefs, nAtoms, grid, direct }: { prefs: SearchPrefs; setPrefs: (p: SearchPrefs) => void; nAtoms: number; grid?: number | null; direct?: boolean }) {
  const t = estimateSeconds(nAtoms, { grid, depth: prefs.depth, direct })
  return (
    <Card withBorder padding="sm">
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
        <Box>
          <Text size="sm" fw={500} mb={4}>Search depth</Text>
          <SegmentedControl fullWidth size="sm" value={prefs.depth} onChange={(v) => setPrefs({ ...prefs, depth: v as Depth })}
            data={[{ value: 'quick', label: 'Quick' }, { value: 'thorough', label: 'Thorough' }]} />
          <Text size="xs" c="dimmed" mt={4}>
            {prefs.depth === 'quick'
              ? 'A first look: a coarser scan and one TS attempt. If that is not a clean TS, it says so and stops.'
              : 'Tries every candidate point of the scan (two at a time when a worker is free) and retries with other settings if they all fail.'}
          </Text>
        </Box>
        <Box>
          <Text size="sm" fw={500} mb={4}>If the reaction complex forms a bond</Text>
          <SegmentedControl fullWidth size="sm" value={prefs.on_bonded} onChange={(v) => setPrefs({ ...prefs, on_bonded: v as OnBonded })}
            data={[{ value: 'ask', label: 'Ask me' }, { value: 'auto', label: 'Fix it automatically' }]} />
          <Text size="xs" c="dimmed" mt={4}>
            {prefs.on_bonded === 'ask'
              ? 'You see what happened and choose whether to re-optimise it as a complex.'
              : 'It is re-optimised as a complex straight away (bonds held apart, then released); the result says what was done.'}
          </Text>
        </Box>
      </SimpleGrid>
      <Text size="sm" mt="xs">Expected time: <b>{formatDuration(t.typical)}</b>{' '}<Text span size="xs" c="dimmed">(up to {formatDuration(t.slow)} if it has to retry; {nAtoms} atoms{grid ? `, ${grid} × ${grid} map` : ''})</Text></Text>
    </Card>
  )
}

/** Change anything before the TS step and run the search again. The start geometry is shown in
 * 3D and can be edited as when the search was set up: tap the bonds that form or break, move a
 * piece by hand, bring two pieces to a distance. Finished reactants are reused when nothing that
 * changes them was touched. */
export function RerunForm({ finder, req, geometries, scanPoint, next, oneMolecule, onStarted }: { finder: string; req: FinderRequest; geometries: Geometries; scanPoint?: { xyz: string; label: string } | null; next?: NextStep | null; oneMolecule?: boolean; onStarted: (finder: string) => void }) {
  const pal = useChartPalette()
  const qc = useQueryClient()
  const [title, setTitle] = useState(next ? `${req.title} (next step)` : `${req.title} (re-run)`)
  const [method, setMethod] = useState<'gfn2' | 'gfn1'>(req.method)
  const [solvent, setSolvent] = useState<string | null>(req.solvent || null)
  const [charge, setCharge] = useState(next?.charge ?? req.charge)
  const [mult, setMult] = useState(next?.multiplicity ?? req.multiplicity)
  const [etemp, setEtemp] = useState<string>(String(next?.etemp ?? req.etemp ?? 300))
  // picked bonds switched between forming and breaking
  const [switched, setSwitched] = useState<string[]>([])
  const [steps, setSteps] = useState(req.steps ?? 20)
  const [prefs, setPrefs] = useSearchPrefs({ ...(req.depth ? { depth: req.depth } : {}), ...(req.on_bonded ? { on_bonded: req.on_bonded } : {}) })
  const [from, setFrom] = useState<From>(next ? 'pc' : scanPoint ? 'scan' : 'original')
  useEffect(() => { if (scanPoint) setFrom('scan') }, [scanPoint])
  const onward = from === 'pc'  // a new step: the product side is the start, the profile starts there
  const dihedral = req.approach === 'dihedral' && !onward
  const inversion = req.approach === 'inversion' && !onward
  // four atoms instead of bonds: a dihedral, or a pyramid (three base atoms, then the top)
  const four = dihedral || inversion
  const direct = !onward && (from === 'ts' || from === 'scan' || req.approach === 'direct')
  const startXyz = from === 'rc' ? geometries.rc : from === 'ts' ? geometries.ts : from === 'scan' ? scanPoint?.xyz : onward ? geometries.pc : req.complex_xyz
  const mol = useMemo(() => (startXyz ? parseXyzMol(startXyz) : null), [startXyz])
  const frags = useMemo(() => (mol ? fragments(mol.sym, mol.pos) : []), [mol])
  const [moves, setMoves] = useState<Move[]>([])
  // where the pieces were left in the full-page viewer (the buttons' moves come on top)
  const [hand, setHand] = useState<Vec[] | null>(null)
  const [piece, setPiece] = useState(0)
  // the next step starts by picking its bonds (moving pieces comes second)
  const [mode, setMode] = useState<'move' | 'bonds' | 'follow'>(next ? 'bonds' : 'move')
  const [follow, setFollow] = useState<number[]>(() => (next ? [] : req.follow_atoms ?? []))
  const [taps, setTaps] = useState<number[]>(() => (next ? next.pairs.flat() : four ? req.atoms.slice(0, 4) : requestPairs(req).flat()))
  // the product chosen by hand as the start of a new step: its bonds are new ones, to tap
  const [lastFrom, setLastFrom] = useState(from)
  if (from !== lastFrom) {
    setLastFrom(from)
    if (from === 'pc' && !next) { setTaps([]); setMode('bonds') }
  }
  const [ranges, setRanges] = useState<Record<number, { start?: number | ''; end?: number | '' }>>(() => (next ? {} :
    Object.fromEntries((req.pairs?.length ? req.pairs : [{ atoms: req.atoms, start: req.scan_start, end: req.scan_end }]).map((p, k) => [k, { start: p.start ?? '', end: p.end ?? '' }]))))
  const [useGrid, setUseGrid] = useState(!!req.grid && !next)
  const [gridN, setGridN] = useState(req.grid ?? 8)
  const [rotStep, setRotStep] = useState(stepOf(req.steps))
  const [rotDir, setRotDir] = useState<Direction>(req.direction ?? 'forward')
  useEffect(() => { setMoves(frags.map(() => NO_MOVE)); setHand(null); setPiece(0) }, [frags])
  const base = useMemo(() => (mol && hand && hand.length === mol.pos.length ? hand : mol?.pos ?? []), [mol, hand])
  const pos = useMemo(() => moveFragments(base, frags, moves), [base, frags, moves])
  const edited = !!hand || moves.some((m) => m && m !== NO_MOVE && Object.values(m).some((v) => v !== 0))
  const xyz = mol ? (edited ? toXyz(mol.sym, pos, `${req.title} edited`) : startXyz!) : ''
  const pairs: Pair[] = four ? [] : Array.from({ length: Math.floor(taps.length / 2) }, (_, k) => [taps[2 * k], taps[2 * k + 1]] as Pair)
  const changes = mol ? withSwitches(pairChanges(mol.sym, pos, pairs, RADII), mol.sym, pairs, switched, RADII) : []
  const switchBond = (k: number) => { setSwitched((sw) => toggleSwitch(sw, pairs[k])); setRanges((rg) => ({ ...rg, [k]: {} })) }
  const fragOf = (i: number) => frags.findIndex((f) => f.includes(i))
  const label = (i: number) => (mol ? `${mol.sym[i]}${i + 1}` : '')
  const bondsChanged = JSON.stringify(four ? taps : pairs) !== JSON.stringify(four ? req.atoms.slice(0, 4) : requestPairs(req))

  const onTap = (i: number) => {
    if (mode === 'move') { const f = fragOf(i); if (f >= 0) setPiece(f); return }
    if (mode === 'follow') { setFollow((f) => toggleAtom(f, i)); return }
    if (four) { setTaps(taps.length >= 4 ? [i] : taps.includes(i) ? taps : [...taps, i]); return }
    const next = taps.length >= 8 ? [i] : [...taps, i]
    if (next.length % 2 === 0) {
      const a = next[next.length - 2]
      if (a === i) { notifyError(new Error('A bond needs two different atoms.')); return }
      if (pairs.some(([x, y]) => (x === a && y === i) || (x === i && y === a))) { notifyError(new Error('You already picked this bond.')); return }
    }
    if (next.length % 2 === 0) setRanges((rg) => ({ ...rg, [next.length / 2 - 1]: {} }))
    setTaps(next)
  }
  const nudge = (key: keyof Move, v: number) => setMoves((ms) => ms.map((m, k) => (k === piece ? { ...m, [key]: m[key] + v } : m)))
  // bring two pieces to a distance: the piece of the second atom moves along the bond
  const setDistance = (a: number, b: number, d: number) => {
    const fb = fragOf(b)
    if (!mol || fb < 0 || fb === fragOf(a)) return
    setMoves((ms) => {
      const s = shiftToDistance(moveFragments(base, frags, ms), a, b, d)
      return ms.map((m, k) => (k === fb ? { ...m, dx: m.dx + s[0], dy: m.dy + s[1], dz: m.dz + s[2] } : m))
    })
  }

  const levelChanged = method !== req.method || (solvent ?? '') !== req.solvent || charge !== req.charge || mult !== req.multiplicity
  const canReuse = !onward && req.reactants.length > 0 && req.reactants.every((r) => r.status === 'done') && !levelChanged
  const [reuse, setReuse] = useState(true)
  const ready = !!xyz && (four ? taps.length === 4 : pairs.length > 0 && taps.length % 2 === 0)
  const run = useMutation({
    mutationFn: () => {
      const common = {
        title, complex_xyz: xyz, charge, multiplicity: mult, solvent: solvent ?? '', method,
        reactants: onward ? [] : req.reactants.map(({ xyz: rx, charge: c, multiplicity: m, label: l, smiles }) => ({ xyz: rx, charge: c, multiplicity: m, label: l, smiles })),
        reuse_from: reuse && canReuse ? finder : null,
        depth: prefs.depth, on_bonded: prefs.on_bonded,
        follow_atoms: follow,
        hold_bonds: req.hold_bonds ?? [],
        // the bonds earlier steps made stay made (the closure of an intermediate)
        keep_bonds: onward ? next?.keep ?? [] : req.keep_bonds ?? [],
        ...(Number(etemp) !== 300 ? { etemp: Number(etemp) } : {}),
        // the same electronic state (S1 stays S1; the next step from a product too)
        ...(req.state === 'S1' && mult === 1 ? { state: 'S1' } : {}),
        // a guess from this search keeps its scan and ends, unless the level changed
        ...(direct ? { rerun_of: levelChanged ? null : finder } : {}),
      }
      let body: Record<string, unknown>
      if (direct) body = { ...directBody({ ...req, atoms: four ? taps : req.atoms }, xyz, title, pairs, finder), ...common }
      else if (dihedral) body = { ...common, approach: 'dihedral', atoms: taps, steps: pointsFor(Number(rotStep)), direction: rotDir }
      else if (inversion) body = { ...common, approach: 'inversion', atoms: taps, steps }
      else {
        const ps = pairs.map((pr, k) => ({ atoms: pr, start: Number(ranges[k]?.start || changes[k].now), end: Number(ranges[k]?.end || changes[k].target) }))
        body = {
          ...common, approach: ps.length > 1 ? 'concerted' : 'bond', atoms: ps[0].atoms, atoms2: ps[1]?.atoms ?? [],
          pairs: ps.length > 1 ? ps : [], scan_start: ps[0].start, scan_end: ps[0].end, steps,
          ...(useGrid && ps.length === 2 ? { grid: gridN } : {}),
        }
      }
      return post<{ finder: string }>('/api/chem/ts-finder/', body)
    },
    onSuccess: (r) => { notifyOk('New search started'); qc.invalidateQueries({ queryKey: ['compute-jobs'] }); onStarted(r.finder) },
    onError: notifyError,
  })

  return (
    <Card withBorder radius="lg" bg="var(--mantine-color-gray-0)">
      <Stack gap="sm">
        <TextInput label="Title" value={title} onChange={(e) => setTitle(e.currentTarget.value)} />
        <SegmentedControl
          value={from}
          onChange={(v) => setFrom(v as From)}
          data={[
            { value: 'original', label: 'Original geometry' },
            { value: 'rc', label: req.approach === 'inversion' ? 'Pyramid found' : oneMolecule ? 'Starting structure (optimised)' : 'Reaction complex found', disabled: !geometries.rc },
            { value: 'ts', label: 'TS found (refine it)', disabled: !geometries.ts },
            ...(geometries.pc && req.approach !== 'inversion' ? [{ value: 'pc', label: next?.intermediate ? 'Intermediate found (next step)' : 'Product found (next step)' }] : []),
            ...(scanPoint ? [{ value: 'scan', label: `The ${scanPoint.label}` }] : []),
          ]}
        />
        {onward && (
          <Alert color="grape" p="xs">
            A new search starting from the {next?.intermediate ? 'intermediate' : 'product'}: its own scan, TS and profile.
            {next && next.pairs.length > 0 ? ' The bonds still to change are picked already; change them if you like.' : ' Tap the bonds that change in the next step.'}
            {frags.length > 1 ? ` It is ${frags.length} separate molecules: move them, or bring two together with the distance slider, before scanning.` : ' It is one molecule (an intramolecular step).'}
            {!!next?.keep?.length && ` The bonds the steps so far made or broke (${next.keep.map(([a, b]) => `${label(a)}–${label(b)}`).join(', ')}) are held through the scan, so the structure cannot fall back apart.`}
          </Alert>
        )}
        {onward && next?.isc && (
          <Alert color="violet" p="xs" title="From the triplet to the singlet">
            The {next.intermediate ? 'intermediate' : 'product'} is a triplet biradical{next.radical_centres?.length ? ` (unpaired electrons on ${next.radical_centres.map(label).join(' and ')})` : ''}. It closes only after intersystem crossing, on the singlet: this step runs as a singlet (multiplicity 1) with a higher electronic temperature ({next.etemp ?? 1000} K), so the open-shell biradical is described instead of falling apart to closed-shell pieces. Use “Find the S₀/T₁ crossing” on the triplet search for where the crossing happens.
          </Alert>
        )}
        {mol && (
          <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
            <Box>
              <Viewer3D xyz={xyz} labels highlight={mode === 'move' ? frags[piece] ?? [] : four ? taps : taps.length % 2 ? [taps[taps.length - 1]] : []}
                colours={[...(mode !== 'move' && !four ? pairs.flatMap((pr, k) => pr.map((index) => ({ index, colour: changes[k]?.breaking ? pal.colour(1) : pal.colour(0), radius: 0.4 }))) : []), ...followColours(follow)]} onPick={onTap} height={380} name={title}
                onEdit={(x) => { setHand(parseXyzMol(x).pos); setMoves(frags.map(() => NO_MOVE)) }} />
              <Text size="xs" c="dimmed" mt={4}>{mode === 'move' ? 'Tap an atom to choose the piece to move.' : mode === 'follow' ? 'Tap the atoms the imaginary mode should move (violet).' : inversion ? 'Tap the three atoms at the base of the pyramid, then the top (the atom that inverts).' : dihedral ? 'Tap the four atoms of the dihedral.' : 'Tap two atoms for each bond that forms or breaks (up to four bonds).'}</Text>
            </Box>
            <Stack gap="sm">
              <SegmentedControl size="sm" value={mode} onChange={(v) => setMode(v as typeof mode)}
                data={[{ value: 'move', label: 'Move a piece' }, { value: 'bonds', label: inversion ? 'Change the pyramid' : dihedral ? 'Change the dihedral' : 'Change the bonds' }, { value: 'follow', label: 'Mode atoms' }]} />
              {(mode === 'follow' || follow.length > 0) && <FollowAtoms picking={mode === 'follow'} setPicking={(on) => setMode(on ? 'follow' : 'bonds')} atoms={follow} setAtoms={setFollow} label={label} />}
              {mode === 'bonds' && (
                <Group gap={6}>
                  {four
                    ? taps.map((t, k) => <Badge key={k} size="lg" style={{ textTransform: 'none' }}>{label(t)}{inversion ? (k === 3 ? ' · top' : ' · base') : ''}</Badge>)
                    : [...pairs.map((pr, k) => (
                      <Badge key={k} size="lg" color={changes[k]?.breaking ? pal.colour(1) : pal.colour(0)} style={{ textTransform: 'none', cursor: 'pointer' }}
                        component="button" type="button" onClick={() => switchBond(k)} title="Tap to switch between forms and breaks">
                        {label(pr[0])}···{label(pr[1])} {changes[k]?.breaking ? 'breaks' : 'forms'}{changes[k]?.switched ? ' (switched)' : ''} ⇄
                      </Badge>
                    )),
                      ...(taps.length % 2 ? [<Badge key="open" size="lg" variant="outline" style={{ textTransform: 'none' }}>{label(taps[taps.length - 1])}···?</Badge>] : [])]}
                  <Button size="compact-sm" variant="subtle" onClick={() => { setTaps([]); setSwitched([]) }}>Start again</Button>
                  {bondsChanged && <Button size="compact-sm" variant="subtle" color="gray" onClick={() => setTaps(dihedral ? req.atoms.slice(0, 4) : requestPairs(req).flat())}>Back to the original</Button>}
                </Group>
              )}
              {mode === 'move' && (
                <Card withBorder padding="sm">
                  <Group justify="space-between" mb={4}>
                    <Text size="sm" fw={500}>{frags.length > 1 ? `Piece ${piece + 1} of ${frags.length} (${frags[piece]?.length ?? 0} atoms)` : 'The whole structure (one piece)'}</Text>
                    <Button size="compact-xs" variant="subtle" color="gray" disabled={!edited} onClick={() => { setMoves(frags.map(() => NO_MOVE)); setHand(null) }}>Undo all moves</Button>
                  </Group>
                  <SimpleGrid cols={3} spacing={6}>
                    {([['dx', 'x'], ['dy', 'y'], ['dz', 'z']] as const).map(([key, l]) => (
                      <Group key={key} gap={4} justify="center" wrap="nowrap">
                        <Button size="compact-sm" variant="default" onClick={() => nudge(key, -0.25)}>−{l}</Button>
                        <Button size="compact-sm" variant="default" onClick={() => nudge(key, 0.25)}>+{l}</Button>
                      </Group>
                    ))}
                    {([['rx', 'x'], ['ry', 'y'], ['rz', 'z']] as const).map(([key, l]) => (
                      <Group key={key} gap={4} justify="center" wrap="nowrap">
                        <Button size="compact-sm" variant="light" onClick={() => nudge(key, -15)}>⟲{l}</Button>
                        <Button size="compact-sm" variant="light" onClick={() => nudge(key, 15)}>⟳{l}</Button>
                      </Group>
                    ))}
                  </SimpleGrid>
                  <Text size="xs" c="dimmed" mt={6}>Shift 0.25 Å, turn 15° per tap.</Text>
                </Card>
              )}
              {pairs.length > 0 && (
                <Card withBorder padding="sm">
                  <Text size="sm" fw={500} mb={4}>{direct ? 'Bonds (now)' : 'Bonds: now, and the scan range'}</Text>
                  <Stack gap={8}>
                    {pairs.map(([a, b], k) => {
                      const now = dist(pos[a], pos[b])
                      const movable = fragOf(a) !== fragOf(b)
                      return (
                        <Box key={`${a}-${b}`}>
                          <Group gap="xs" wrap="nowrap" align="end">
                            <Text size="sm" w={120} component="div">{label(a)}···{label(b)} <Text span size="xs" c="dimmed">{now.toFixed(2)} Å</Text></Text>
                            {!direct && <NumberInput size="xs" label="from (Å)" w={92} decimalScale={2} step={0.05} placeholder={now.toFixed(2)} value={ranges[k]?.start ?? ''} onChange={(v) => setRanges({ ...ranges, [k]: { ...ranges[k], start: v === '' ? '' : Number(v) } })} />}
                            {!direct && <NumberInput size="xs" label="to (Å)" w={92} decimalScale={2} step={0.05} placeholder={String(changes[k]?.target ?? '')} value={ranges[k]?.end ?? ''} onChange={(v) => setRanges({ ...ranges, [k]: { ...ranges[k], end: v === '' ? '' : Number(v) } })} />}
                          </Group>
                          {movable && <Slider size="sm" mt={6} min={1.0} max={5} step={0.05} value={+now.toFixed(2)} onChange={(d) => setDistance(a, b, d)} label={(v) => `${v.toFixed(2)} Å`} />}
                        </Box>
                      )
                    })}
                  </Stack>
                  <Text size="xs" c="dimmed" mt={6}>The slider moves the second atom's piece along the bond. The scan starts from the distance in the structure unless you type another one.</Text>
                </Card>
              )}
            </Stack>
          </SimpleGrid>
        )}
        {!direct && dihedral && <RotationOptions step={rotStep} setStep={setRotStep} direction={rotDir} setDirection={setRotDir} />}
        {!direct && !four && pairs.length === 2 && <GridOption on={useGrid} setOn={setUseGrid} n={gridN} setN={setGridN} />}
        {!direct && !four && !(useGrid && pairs.length === 2) && (
          <Box>
            <Text size="sm">Scan points: {steps}</Text>
            <Slider min={8} max={60} step={1} value={steps} onChange={setSteps} />
          </Box>
        )}
        {mol && <SearchSettings prefs={prefs} setPrefs={setPrefs} nAtoms={mol.sym.length} grid={!direct && useGrid && pairs.length === 2 ? gridN : null} direct={direct} />}
        {direct && <Text size="sm" c="dimmed">This structure is optimised straight away as the TS (no scan), following the first bond, then checked and followed down to both sides.</Text>}
        <Group grow>
          <Select label="Method" data={[{ value: 'gfn2', label: 'GFN2-xTB' }, { value: 'gfn1', label: 'GFN1-xTB' }]} value={method} onChange={(v) => setMethod((v as 'gfn2' | 'gfn1') ?? 'gfn2')} />
          <Select label="Solvent" placeholder="gas phase" clearable data={SOLVENTS} value={solvent} onChange={setSolvent} />
          <NumberInput label="Charge" value={charge} onChange={(v) => setCharge(Number(v) || 0)} />
          <NumberInput label="Multiplicity" min={1} value={mult} onChange={(v) => setMult(Math.max(1, Number(v) || 1))} />
        </Group>
        {mult === 1 && (next?.isc || (req.etemp ?? 300) !== 300 || etemp !== '300') && (
          <Select label="Electronic temperature (singlet biradical)" value={etemp} onChange={(v) => setEtemp(v ?? '300')} allowDeselect={false}
            data={['300', '500', '750', '1000'].map((v) => ({ value: v, label: `${v} K` }))}
            description="Above 300 K the singlet's electrons spread over the frontier orbitals, so an open-shell singlet biradical is described instead of a closed-shell structure that falls apart." />
        )}
        <Refs ids={[...xtbRefs(method, solvent), ...TS_REFS]} />
        {req.reactants.length > 0 && !onward && (
          <Checkbox checked={reuse && canReuse} disabled={!canReuse} onChange={(e) => setReuse(e.currentTarget.checked)}
            label={canReuse ? 'Reuse the finished reactant calculations (faster)' : 'Reactants are recalculated (level, solvent, charge or spin changed)'} />
        )}
        <Group justify="space-between">
          <Text size="xs" c="dimmed">{edited ? 'Geometry edited.' : ''}{bondsChanged && !onward ? ' Bonds changed.' : ''}{onward && !ready ? 'Tap two atoms for each bond that forms or breaks in the next step.' : ''}</Text>
          <Button loading={run.isPending} disabled={!ready} leftSection={<IconRefresh size={16} />} onClick={() => run.mutate()}>{onward ? 'Start the next search' : 'Re-run the search'}</Button>
        </Group>
      </Stack>
    </Card>
  )
}
