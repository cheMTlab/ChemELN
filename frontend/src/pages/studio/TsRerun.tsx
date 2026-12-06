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
import { bondChange, fragments, type Move, moveFragments, NO_MOVE, type Pair, parseXyzMol, RADII, shiftToDistance, toXyz, type Vec } from './rxngeom'
import Viewer3D from './Viewer3D'

export type Approach = 'bond' | 'concerted' | 'dihedral' | 'direct'
export type ScanPair = { atoms: number[]; start?: number | null; end?: number | null }
export type FinderRequest = {
  title: string; complex_xyz: string; charge: number; multiplicity: number; solvent: string; method: 'gfn2' | 'gfn1'
  bonds: number[][]; reactants: { xyz: string; charge: number; multiplicity: number; label: string; smiles: string; status: string }[]
  approach: Approach; atoms: number[]; pairs?: ScanPair[]; scan_start?: number | null; scan_end?: number | null; steps?: number
}
export type Geometries = { ts?: string; rc?: string; pc?: string }
export const SOLVENTS = ['acetonitrile', 'water', 'methanol', 'dmso', 'dmf', 'ch2cl2', 'chcl3', 'thf', 'toluene', 'benzene', 'hexane']

const KCAL = 627.509
const dist = (a: Vec, b: Vec) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

/** The bonds a search followed, as pairs of atoms. */
export function requestPairs(req: FinderRequest): Pair[] {
  if (req.pairs?.length) return req.pairs.map((p) => [p.atoms[0], p.atoms[1]] as Pair)
  if (req.approach === 'direct' && req.bonds?.length) return req.bonds.map((b) => [b[0], b[1]] as Pair)
  return req.approach !== 'dihedral' && req.atoms.length >= 2 ? [[req.atoms[0], req.atoms[1]]] : []
}

/** Body for a direct TS optimisation from a geometry (scan point, TS found, edited guess). */
function directBody(req: FinderRequest, xyz: string, title: string, pairs: Pair[], finder: string, extra: Record<string, unknown> = {}) {
  const canReuse = req.reactants.length > 0 && req.reactants.every((r) => r.status === 'done')
  const atoms = req.approach === 'dihedral' ? req.atoms.slice(0, 4) : (pairs[0] ?? req.atoms.slice(0, 2))
  return {
    title, complex_xyz: xyz, charge: req.charge, multiplicity: req.multiplicity, solvent: req.solvent, method: req.method,
    approach: 'direct', atoms, bonds: pairs,
    reactants: req.reactants.map(({ xyz: rx, charge, multiplicity, label, smiles }) => ({ xyz: rx, charge, multiplicity, label, smiles })),
    reuse_from: canReuse ? finder : null,
    ...extra,
  }
}

type Point = { i: number; x: number; e: number; xyz: string }

/** Energy along the scan, every point clickable. */
function ScanCurve({ points, unit, selected, onSelect, tried, from }: { points: Point[]; unit: string; selected: number; onSelect: (i: number) => void; tried: number[]; from?: number }) {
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
      <text x={W / 2} y={H - 3} fontSize="10" textAnchor="middle" fill="#86868b">scan, start → end (first bond)</text>
      <text x={12} y={T + (H - T - B) / 2} fontSize="10" fill="#86868b" transform={`rotate(-90 12 ${T + (H - T - B) / 2})`} textAnchor="middle">kcal/mol</text>
      {sel && <line x1={X(selected)} x2={X(selected)} y1={T} y2={H - B} stroke="#ff9500" strokeDasharray="4 3" />}
      <path d={d} fill="none" stroke="var(--mantine-color-apple-6, #0071e3)" strokeWidth={2.2} strokeLinejoin="round" />
      {points.map((p, k) => (
        <g key={p.i} onClick={() => onSelect(k)} style={{ cursor: 'pointer' }}>
          <circle cx={X(k)} cy={Y(p.e)} r={11} fill="transparent" />
          <circle cx={X(k)} cy={Y(p.e)} r={k === selected ? 6 : tried.includes(p.i) ? 4.5 : 3}
            fill={k === selected ? '#ff9500' : tried.includes(p.i) ? '#fff' : 'var(--mantine-color-apple-6, #0071e3)'}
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
  const r = (job?.results ?? {}) as { linear_points?: { x: number }[]; unit?: string; ts_candidates?: number[] }
  const points = useMemo<Point[]>(() => {
    const ens = job?.ensemble ?? []
    const base = ens[0]?.energy_eh
    if (base == null) return []
    return ens.flatMap((f, i) => (f.energy_eh == null || !f.xyz ? [] : [{
      i, xyz: f.xyz, e: (f.energy_eh - base) * KCAL,
      x: r.linear_points?.length === ens.length ? r.linear_points[i].x : f.angle ?? f.x ?? i + 1,
    }]))
  }, [job, r.linear_points])
  const top = points.length ? points.reduce((b, p, k) => (p.e > points[b].e ? k : b), 0) : 0
  const [sel, setSel] = useState<number | null>(null)
  const k = sel ?? top
  const p = points[k]
  const pairs = requestPairs(req)
  const unit = r.unit ?? (req.approach === 'dihedral' ? '°' : r.linear_points ? 'Å' : '')
  const run = useMutation({
    mutationFn: () => post<{ finder: string }>('/api/chem/ts-finder/', directBody(req, p.xyz, `${req.title} (scan point ${p.i + 1})`, pairs, finder)),
    onSuccess: (res) => { notifyOk('Optimising that point as the TS…'); qc.invalidateQueries({ queryKey: ['compute-jobs'] }); onStarted(res.finder) },
    onError: notifyError,
  })
  if (q.isLoading) return null
  if (points.length < 3) return null
  const parsed = parseXyzMol(p.xyz)
  const atEnd = top === points.length - 1 || top === 0
  return (
    <Card withBorder radius="lg">
      <Group justify="space-between" mb={4} wrap="wrap">
        <Text fw={600}>Scan profile</Text>
        <Text size="xs" c="dimmed">Tap a point to see it · orange = chosen · white = tried by the TS search</Text>
      </Group>
      {failed && <Text size="sm" mb="xs">No clean TS came out of the search. Try the highest point of the scan as your TS guess, or any point you think is closer to the top.</Text>}
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
        <Box>
          <ScanCurve points={points} unit={unit} selected={k} onSelect={setSel} tried={r.ts_candidates ?? []} from={tsFrame} />
          <Group gap="xs" mt={4} wrap="wrap">
            <Badge variant="light" size="lg" style={{ textTransform: 'none' }}>Point {p.i + 1} of {points.length}: {p.e.toFixed(1)} kcal/mol{k === top ? ' (maximum)' : ''}</Badge>
            {pairs.map(([a, b]) => (
              <Badge key={`${a}-${b}`} variant="outline" size="lg" style={{ textTransform: 'none' }}>
                {parsed.sym[a]}{a + 1}···{parsed.sym[b]}{b + 1} {dist(parsed.pos[a], parsed.pos[b]).toFixed(2)} Å
              </Badge>
            ))}
            {k !== top && <Button size="compact-sm" variant="subtle" onClick={() => setSel(top)}>Go to the maximum</Button>}
          </Group>
          {atEnd && <Alert color="orange" mt="xs" p="xs">The highest point is at the {top === 0 ? 'start' : 'end'} of the scan, so the real top may be beyond it. Extend the scan range in Edit and re-run.</Alert>}
        </Box>
        <Viewer3D xyz={p.xyz} labels highlight={pairs.flat()} height={260} name={`${req.title} scan point ${p.i + 1}`} />
      </SimpleGrid>
      <Group justify="flex-end" mt="sm" gap="xs">
        <Button variant="default" leftSection={<IconEdit size={16} />} onClick={() => onEdit({ xyz: p.xyz, label: `scan point ${p.i + 1}` })}>Edit this point first</Button>
        <Button leftSection={<IconBolt size={16} />} loading={run.isPending} onClick={() => run.mutate()}>Use as TS guess and optimise</Button>
      </Group>
    </Card>
  )
}

type From = 'original' | 'rc' | 'ts' | 'scan'

/** Change anything before the TS step and run the search again. The start geometry is shown in
 * 3D and can be edited as when the search was set up: tap the bonds that form or break, move a
 * piece by hand, bring two pieces to a distance. Finished reactants are reused when nothing that
 * changes them was touched. */
export function RerunForm({ finder, req, geometries, scanPoint, onStarted }: { finder: string; req: FinderRequest; geometries: Geometries; scanPoint?: { xyz: string; label: string } | null; onStarted: (finder: string) => void }) {
  const qc = useQueryClient()
  const [title, setTitle] = useState(`${req.title} (re-run)`)
  const [method, setMethod] = useState<'gfn2' | 'gfn1'>(req.method)
  const [solvent, setSolvent] = useState<string | null>(req.solvent || null)
  const [charge, setCharge] = useState(req.charge)
  const [mult, setMult] = useState(req.multiplicity)
  const [steps, setSteps] = useState(req.steps ?? 20)
  const [from, setFrom] = useState<From>(scanPoint ? 'scan' : 'original')
  useEffect(() => { if (scanPoint) setFrom('scan') }, [scanPoint])
  const dihedral = req.approach === 'dihedral'
  const direct = from === 'ts' || from === 'scan' || req.approach === 'direct'
  const startXyz = from === 'rc' ? geometries.rc : from === 'ts' ? geometries.ts : from === 'scan' ? scanPoint?.xyz : req.complex_xyz
  const mol = useMemo(() => (startXyz ? parseXyzMol(startXyz) : null), [startXyz])
  const frags = useMemo(() => (mol ? fragments(mol.sym, mol.pos) : []), [mol])
  const [moves, setMoves] = useState<Move[]>([])
  const [piece, setPiece] = useState(0)
  const [mode, setMode] = useState<'move' | 'bonds'>('move')
  const [taps, setTaps] = useState<number[]>(() => (dihedral ? req.atoms.slice(0, 4) : requestPairs(req).flat()))
  const [ranges, setRanges] = useState<Record<number, { start?: number | ''; end?: number | '' }>>(() =>
    Object.fromEntries((req.pairs?.length ? req.pairs : [{ atoms: req.atoms, start: req.scan_start, end: req.scan_end }]).map((p, k) => [k, { start: p.start ?? '', end: p.end ?? '' }])))
  const [dRange, setDRange] = useState<[number | '', number | '']>([req.scan_start ?? '', req.scan_end ?? ''])
  useEffect(() => { setMoves(frags.map(() => NO_MOVE)); setPiece(0) }, [frags])
  const pos = useMemo(() => (mol ? moveFragments(mol.pos, frags, moves) : []), [mol, frags, moves])
  const edited = moves.some((m) => m && m !== NO_MOVE && Object.values(m).some((v) => v !== 0))
  const xyz = mol ? (edited ? toXyz(mol.sym, pos, `${req.title} edited`) : startXyz!) : ''
  const pairs: Pair[] = dihedral ? [] : Array.from({ length: Math.floor(taps.length / 2) }, (_, k) => [taps[2 * k], taps[2 * k + 1]] as Pair)
  const changes = mol ? pairs.map(([a, b]) => bondChange(mol.sym, pos, a, b, RADII)) : []
  const fragOf = (i: number) => frags.findIndex((f) => f.includes(i))
  const label = (i: number) => (mol ? `${mol.sym[i]}${i + 1}` : '')
  const bondsChanged = JSON.stringify(dihedral ? taps : pairs) !== JSON.stringify(dihedral ? req.atoms.slice(0, 4) : requestPairs(req))

  const onTap = (i: number) => {
    if (mode === 'move') { const f = fragOf(i); if (f >= 0) setPiece(f); return }
    if (dihedral) { setTaps(taps.length >= 4 ? [i] : taps.includes(i) ? taps : [...taps, i]); return }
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
      const s = shiftToDistance(moveFragments(mol.pos, frags, ms), a, b, d)
      return ms.map((m, k) => (k === fb ? { ...m, dx: m.dx + s[0], dy: m.dy + s[1], dz: m.dz + s[2] } : m))
    })
  }

  const levelChanged = method !== req.method || (solvent ?? '') !== req.solvent || charge !== req.charge || mult !== req.multiplicity
  const canReuse = req.reactants.length > 0 && req.reactants.every((r) => r.status === 'done') && !levelChanged
  const [reuse, setReuse] = useState(true)
  const ready = !!xyz && (dihedral ? taps.length === 4 : pairs.length > 0 && taps.length % 2 === 0)
  const run = useMutation({
    mutationFn: () => {
      const common = {
        title, complex_xyz: xyz, charge, multiplicity: mult, solvent: solvent ?? '', method,
        reactants: req.reactants.map(({ xyz: rx, charge: c, multiplicity: m, label: l, smiles }) => ({ xyz: rx, charge: c, multiplicity: m, label: l, smiles })),
        reuse_from: reuse && canReuse ? finder : null,
      }
      let body: Record<string, unknown>
      if (direct) body = { ...directBody({ ...req, atoms: dihedral ? taps : req.atoms }, xyz, title, pairs, finder), ...common }
      else if (dihedral) body = { ...common, approach: 'dihedral', atoms: taps, steps, ...(dRange[0] !== '' ? { scan_start: dRange[0] } : {}), ...(dRange[1] !== '' ? { scan_end: dRange[1] } : {}) }
      else {
        const ps = pairs.map((pr, k) => ({ atoms: pr, start: Number(ranges[k]?.start || changes[k].now), end: Number(ranges[k]?.end || changes[k].target) }))
        body = {
          ...common, approach: ps.length > 1 ? 'concerted' : 'bond', atoms: ps[0].atoms, atoms2: ps[1]?.atoms ?? [],
          pairs: ps.length > 1 ? ps : [], scan_start: ps[0].start, scan_end: ps[0].end, steps,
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
            { value: 'rc', label: 'Reaction complex found', disabled: !geometries.rc },
            { value: 'ts', label: 'TS found (refine it)', disabled: !geometries.ts },
            ...(scanPoint ? [{ value: 'scan', label: `The ${scanPoint.label}` }] : []),
          ]}
        />
        {mol && (
          <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
            <Box>
              <Viewer3D xyz={xyz} labels highlight={mode === 'move' ? frags[piece] ?? [] : taps} onPick={onTap} height={380} name={title} />
              <Text size="xs" c="dimmed" mt={4}>{mode === 'move' ? 'Tap an atom to choose the piece to move.' : dihedral ? 'Tap the four atoms of the dihedral.' : 'Tap two atoms for each bond that forms or breaks (up to four bonds).'}</Text>
            </Box>
            <Stack gap="sm">
              <SegmentedControl size="sm" value={mode} onChange={(v) => setMode(v as typeof mode)}
                data={[{ value: 'move', label: 'Move a piece' }, { value: 'bonds', label: dihedral ? 'Change the dihedral' : 'Change the bonds' }]} />
              {mode === 'bonds' && (
                <Group gap={6}>
                  {dihedral
                    ? taps.map((t, k) => <Badge key={k} size="lg" style={{ textTransform: 'none' }}>{label(t)}</Badge>)
                    : [...pairs.map((pr, k) => <Badge key={k} size="lg" color={changes[k]?.breaking ? 'orange' : 'blue'} style={{ textTransform: 'none' }}>{label(pr[0])}···{label(pr[1])} {changes[k]?.breaking ? 'breaks' : 'forms'}</Badge>),
                      ...(taps.length % 2 ? [<Badge key="open" size="lg" variant="outline" style={{ textTransform: 'none' }}>{label(taps[taps.length - 1])}···?</Badge>] : [])]}
                  <Button size="compact-sm" variant="subtle" onClick={() => setTaps([])}>Start again</Button>
                  {bondsChanged && <Button size="compact-sm" variant="subtle" color="gray" onClick={() => setTaps(dihedral ? req.atoms.slice(0, 4) : requestPairs(req).flat())}>Back to the original</Button>}
                </Group>
              )}
              {mode === 'move' && (
                <Card withBorder padding="sm">
                  <Group justify="space-between" mb={4}>
                    <Text size="sm" fw={500}>{frags.length > 1 ? `Piece ${piece + 1} of ${frags.length} (${frags[piece]?.length ?? 0} atoms)` : 'The whole structure (one piece)'}</Text>
                    <Button size="compact-xs" variant="subtle" color="gray" disabled={!edited} onClick={() => setMoves(frags.map(() => NO_MOVE))}>Undo all moves</Button>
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
        {!direct && dihedral && (
          <Group grow>
            <NumberInput label="Scan from (°)" decimalScale={1} step={5} value={dRange[0]} onChange={(v) => setDRange([v === '' ? '' : Number(v), dRange[1]])} placeholder="automatic" />
            <NumberInput label="Scan to (°)" decimalScale={1} step={5} value={dRange[1]} onChange={(v) => setDRange([dRange[0], v === '' ? '' : Number(v)])} placeholder="automatic" />
          </Group>
        )}
        {!direct && (
          <Box>
            <Text size="sm">Scan points: {steps}</Text>
            <Slider min={8} max={60} step={1} value={steps} onChange={setSteps} />
          </Box>
        )}
        {direct && <Text size="sm" c="dimmed">This structure is optimised straight away as the TS (no scan), following the first bond, then checked and followed down to both sides.</Text>}
        <Group grow>
          <Select label="Method" data={[{ value: 'gfn2', label: 'GFN2-xTB' }, { value: 'gfn1', label: 'GFN1-xTB' }]} value={method} onChange={(v) => setMethod((v as 'gfn2' | 'gfn1') ?? 'gfn2')} />
          <Select label="Solvent" placeholder="gas phase" clearable data={SOLVENTS} value={solvent} onChange={setSolvent} />
          <NumberInput label="Charge" value={charge} onChange={(v) => setCharge(Number(v) || 0)} />
          <NumberInput label="Multiplicity" min={1} value={mult} onChange={(v) => setMult(Math.max(1, Number(v) || 1))} />
        </Group>
        {req.reactants.length > 0 && (
          <Checkbox checked={reuse && canReuse} disabled={!canReuse} onChange={(e) => setReuse(e.currentTarget.checked)}
            label={canReuse ? 'Reuse the finished reactant calculations (faster)' : 'Reactants are recalculated (level, solvent, charge or spin changed)'} />
        )}
        <Group justify="space-between">
          <Text size="xs" c="dimmed">{edited ? 'Geometry edited.' : ''}{bondsChanged ? ' Bonds changed.' : ''}</Text>
          <Button loading={run.isPending} disabled={!ready} leftSection={<IconRefresh size={16} />} onClick={() => run.mutate()}>Re-run the search</Button>
        </Group>
      </Stack>
    </Card>
  )
}
