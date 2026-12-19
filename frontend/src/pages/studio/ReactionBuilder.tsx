/** Two-reactant studies: draw or pick A and B, choose what to compute for each and for the
 * pair (descriptors, FMO / conceptual-DFT analysis, excited states, redox, complex, full
 * reaction profile), then place B against A in 3D and run the profile. */
import { Alert, Badge, Box, Button, Card, Checkbox, Group, NumberInput, SegmentedControl, Select, SimpleGrid, Slider, Stack, Switch, Table, Text, TextInput, Tooltip } from '@mantine/core'
import { IconArrowsJoin, IconBulb, IconPencil, IconPlayerPlay, IconSparkles } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'

import { api, post } from '../../api/client'
import type { ComputeJob, StereoReport, StudioResult } from '../../api/modules'
import type { Page } from '../../api/types'
import { jobLabel, useGeometryJobs } from './geometryJobs'
import XyzImport, { guessMultiplicity, parseXyz } from './XyzImport'
import { whileBusy } from './polling'
import { useApp } from '../../components/context'
import { notifyError, notifyOk } from '../../components/pickers'
import StructureEditorModal from '../../components/StructureEditorModal'
import type { Locked } from './locked'
import StereoPanel from './StereoPanel'
import { energeticSpan, Profile } from './Mechanism'
import { ExcitedResults } from './Properties'
import { PhotoredoxResults } from './Photoredox'
import { type Descriptors, pairAnalysis } from './reactivity'
import { type Mol, parseXyzMol, placeComplex, placeConcerted, RADII, toXyz, type Vec } from './rxngeom'
import { byProfile, SPECIES, speciesLabel, speciesOf } from './species'
import Viewer3D from './Viewer3D'
import { Refs } from './Refs'

export { bestTheta, parseXyzMol, placeComplex, placeConcerted, toXyz } from './rxngeom'

const SOLVENTS = ['acetonitrile', 'water', 'methanol', 'dmso', 'dmf', 'ch2cl2', 'chcl3', 'thf', 'toluene', 'benzene', 'hexane']
const MONO = 'ui-monospace, Menlo, monospace'
const PRESETS: { label: string; a: string; b: string; concerted?: boolean; hint: string }[] = [
  { label: 'SN2', a: 'CBr', b: '[Cl-]', hint: 'Cl⁻ attacks C, backside to Br' },
  { label: 'Diels–Alder', a: 'C=CC=C', b: 'C=CC=O', concerted: true, hint: 'butadiene + acrolein: normal electron demand' },
  { label: 'Michael addition', a: 'C=CC(=O)C', b: '[O-]C', hint: 'methoxide adds to the β-carbon of MVK' },
  { label: 'Radical addition', a: '[CH3]', b: 'C=CC#N', hint: 'methyl radical + acrylonitrile (Giese)' },
  { label: 'HAT', a: '[O]C(C)(C)C', b: 'C1CCOC1', hint: 't-BuO• abstracts H from THF (α to O)' },
  { label: 'Aldol (enolate)', a: 'C=C([O-])C', b: 'CC=O', hint: 'acetone enolate + acetaldehyde' },
]

// 'studio': the studio's locked 3D geometry; 'smiles': typed (SMILES, CAS, name) or drawn
// (molfile kept, so drawn s-cis/s-trans survive); 'job': a finished calculation
// source 'xyz': a structure imported as XYZ (pasted or a .xyz file), used as it is
export type Reactant = { source: 'smiles' | 'job' | 'studio' | 'xyz'; smiles: string; jobId: string | null; charge: number | null; mult: number | null; molfile?: string; xyz?: string }
type Plan = { conformers: boolean; opt: boolean; descriptors: boolean; excited: boolean; redox: boolean; analysis: boolean; complex: boolean; profile: boolean }

export function useGeometry(r: Reactant, jobs: ComputeJob[], locked?: Locked | null) {
  const geometries = useGeometryJobs(r.source === 'job')
  const structure = r.molfile || r.smiles
  const q = useQuery({
    queryKey: ['rxn-mol', structure],
    queryFn: () => post<StudioResult>('/api/chem/studio/', { structure, outputs: ['ids', 'xyz'] }),
    enabled: r.source === 'smiles' && structure.trim().length > 0,
    staleTime: Infinity,
    retry: false,
  })
  const none = { xyz: '', charge: 0, mult: 1, label: '', smiles: '', error: false, molfile: '', keep: [] as Locked['keep'], stereo: null as StereoReport | null, stereoSvg: '', formalCharge: 0 }
  if (r.source === 'studio') {
    if (!locked) return none
    return { ...none, xyz: locked.xyz, charge: r.charge ?? locked.charge, mult: r.mult ?? locked.mult, label: locked.label, smiles: locked.smiles, keep: locked.keep }
  }
  if (r.source === 'xyz') {
    if (!r.xyz) return none
    try {
      const p = parseXyz(r.xyz)
      const charge = r.charge ?? 0
      return { ...none, xyz: p.xyz, charge, mult: r.mult ?? guessMultiplicity(p.electrons, charge), label: p.name }
    } catch {
      return { ...none, error: true }
    }
  }
  if (r.source === 'job') {
    const j = geometries.find((x) => x.id === r.jobId) ?? jobs.find((x) => x.id === r.jobId)
    if (!j) return none
    return { ...none, xyz: j.result_xyz || j.input_xyz, charge: r.charge ?? Number(j.options?.charge ?? 0), mult: r.mult ?? Number(j.options?.multiplicity ?? 1), label: j.title || j.smiles, smiles: j.smiles }
  }
  const m = q.data?.molecules[0]
  return {
    xyz: q.data?.xyz ?? '', charge: r.charge ?? q.data?.charge ?? 0, mult: r.mult ?? q.data?.multiplicity ?? 1,
    label: q.data?.resolved?.name ?? (r.molfile ? (m?.smiles ?? 'drawing') : r.smiles), smiles: m?.isomeric_smiles ?? m?.smiles ?? r.smiles,
    error: q.isError, molfile: m?.molfile ?? '', keep: (q.data?.keep_conformations ?? []) as Locked['keep'],
    stereo: q.data?.stereo ?? null, stereoSvg: q.data?.stereo_svg ?? '', formalCharge: m?.charge ?? 0,
  }
}

export function ReactantCard({ name, r, set, geom, jobs, editorKind, locked, onRemove }: {
  name: string; r: Reactant; set: (r: Reactant) => void; geom: ReturnType<typeof useGeometry>; jobs: ComputeJob[]; editorKind: string; locked?: Locked | null
  onRemove?: () => void
}) {
  const [drawing, setDrawing] = useState(false)
  const [stereoOpen, setStereoOpen] = useState(false)
  const all = useGeometryJobs(r.source === 'job')
  const done = all.length ? all : jobs.filter((j) => j.status === 'done' && (j.result_xyz || j.input_xyz) && j.kind !== 'xtb_scan')
  const sources = [
    ...(locked ? [{ value: 'studio', label: 'Structure above' }] : []),
    { value: 'smiles', label: 'Draw / SMILES / CAS' },
    { value: 'job', label: 'From a calculation' },
    { value: 'xyz', label: 'Import XYZ' },
  ]
  return (
    <Card withBorder padding="xs">
      <Group justify="space-between" mb={4}>
        <Group gap={6}>
          <Text fw={700}>Reactant {name}</Text>
          {onRemove && <Button size="compact-xs" variant="subtle" color="gray" onClick={onRemove}>Remove</Button>}
        </Group>
      </Group>
      {/* the choices get their own row: four of them never fit beside the title in a half-width card */}
      <SegmentedControl size="xs" fullWidth mb={6} value={r.source} onChange={(v) => set({ ...r, source: v as Reactant['source'], charge: null, mult: null })} data={sources} />
      {r.source === 'studio' ? (
        <Text size="xs">The studio's 3D geometry of <b>{locked?.label}</b>, used as is: R/S, E/Z and drawn conformations kept.</Text>
      ) : r.source === 'smiles' ? (
        <Group gap="xs" align="end" wrap="nowrap">
          <TextInput size="xs" style={{ flex: 1 }} label={r.molfile ? 'Drawn (conformations kept): edit to type instead' : 'SMILES, CAS number or name'} value={r.molfile ? geom.smiles : r.smiles}
            onChange={(e) => set({ ...r, smiles: e.target.value, molfile: undefined, charge: null, mult: null })} error={geom.error ? 'not a structure' : undefined} />
          <Button size="xs" variant="light" leftSection={<IconPencil size={14} />} onClick={() => setDrawing(true)}>Draw</Button>
        </Group>
      ) : r.source === 'xyz' ? (
        <XyzImport value={r.xyz ?? ''} onChange={(p) => set({ ...r, xyz: p.xyz, charge: null, mult: null })} />
      ) : (
        <Select size="xs" label="Optimised geometry from your calculations" searchable placeholder="pick a finished calculation" value={r.jobId} onChange={(v) => set({ ...r, jobId: v, charge: null, mult: null })}
          data={done.map((j) => ({ value: j.id, label: jobLabel(j, `${j.title || j.smiles || 'structure'} · ${j.kind.replace('xtb_', '')}${j.results?.verified ? ' ✓' : ''} · q${j.options?.charge ?? 0} m${j.options?.multiplicity ?? 1}`) }))} />
      )}
      <Group gap="xs" mt={6}>
        <NumberInput size="xs" w={90} label="Charge" value={geom.charge} onChange={(x) => set({ ...r, charge: Number(x) || 0 })} />
        <NumberInput size="xs" w={110} label="Multiplicity" min={1} value={geom.mult} onChange={(x) => set({ ...r, mult: Number(x) || 1 })} />
        {geom.mult > 1 && <Badge mt={18} color="grape" variant="light">open shell</Badge>}
        {r.source === 'smiles' && geom.stereo && (
          <Button mt={18} size="xs" variant={stereoOpen ? 'filled' : 'light'} color="grape" onClick={() => setStereoOpen((x) => !x)}>
            Stereo, radicals, charges{geom.stereo.undefined ? ` (${geom.stereo.undefined} undefined)` : ''}
          </Button>
        )}
      </Group>
      {stereoOpen && r.source === 'smiles' && geom.stereo && geom.molfile && (
        <Card withBorder padding="xs" mt={6}>
          <StereoPanel molfile={geom.molfile} report={geom.stereo} svg={geom.stereoSvg}
            onChange={(mol) => set({ ...r, source: 'smiles', molfile: mol })}
            formalCharge={geom.formalCharge} electrons={{ charge: r.charge ?? '', mult: r.mult ?? '' }}
            onElectrons={(e) => set({ ...r, charge: e.charge === '' ? null : Number(e.charge), mult: e.mult === '' ? null : Number(e.mult) })} />
        </Card>
      )}
      <StructureEditorModal opened={drawing} onClose={() => setDrawing(false)} editorKind={editorKind} initialMolfile={geom.molfile || undefined} title={`Draw reactant ${name}`}
        onSubmit={async (mol) => {
          try {
            // keep the drawing itself: a SMILES would lose a drawn s-cis/s-trans
            const res = await post<{ smiles: string }>('/api/chem/analyse/', { structure: mol })
            set({ ...r, source: 'smiles', smiles: res.smiles, molfile: mol, charge: null, mult: null })
          } catch (e) { notifyError(e) }
        }} />
    </Card>
  )
}

/** Descriptor results of a reactant's workflow (IP/EA job and Fukui job). */
function descriptorsOf(jobs: ComputeJob[], wf: string | null, radical: boolean): Descriptors | null {
  if (!wf) return null
  const mine = jobs.filter((j) => j.workflow === wf)
  const ip = mine.find((j) => j.kind === 'xtb_ipea' && j.status === 'done')
  const fk = mine.find((j) => j.kind === 'xtb_fukui' && j.status === 'done')
  if (!ip?.results?.ip_ev || ip.results.ea_ev == null) return null
  return { ip: ip.results.ip_ev, ea: ip.results.ea_ev, fukui: fk?.results?.fukui, radical }
}

export default function ReactionBuilder() {
  const { config } = useApp()
  const qc = useQueryClient()
  const jobsQ = useQuery({ queryKey: ['compute-jobs'], queryFn: () => api<Page<ComputeJob>>('/api/compute-jobs/?page_size=100'), refetchInterval: whileBusy(5000) })
  const jobs = jobsQ.data?.results ?? []
  const avail = useQuery({ queryKey: ['compute-availability'], queryFn: () => api<{ xtb: boolean; crest: boolean; stda: boolean }>('/api/chem/compute/availability/') })
  const [ra, setRa] = useState<Reactant>({ source: 'smiles', smiles: 'CBr', jobId: null, charge: null, mult: null })
  const [rb, setRb] = useState<Reactant>({ source: 'smiles', smiles: '[Cl-]', jobId: null, charge: null, mult: null })
  const ga = useGeometry(ra, jobs)
  const gb = useGeometry(rb, jobs)
  const A = useMemo<Mol | null>(() => (ga.xyz ? parseXyzMol(ga.xyz, ga.charge, ga.mult, ga.label) : null), [ga.xyz, ga.charge, ga.mult, ga.label])
  const B = useMemo<Mol | null>(() => (gb.xyz ? parseXyzMol(gb.xyz, gb.charge, gb.mult, gb.label) : null), [gb.xyz, gb.charge, gb.mult, gb.label])
  const [plan, setPlan] = useState<Plan>({ conformers: false, opt: true, descriptors: true, excited: false, redox: false, analysis: true, complex: false, profile: true })
  const [solvent, setSolvent] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [runs, setRuns] = useState<{ a?: string; b?: string; exA?: string; exB?: string; rdA?: string; rdB?: string; profile?: string }>(() => {
    try { return JSON.parse(localStorage.getItem('ct-rxn-runs') || '{}') } catch { return {} }
  })
  useEffect(() => { localStorage.setItem('ct-rxn-runs', JSON.stringify(runs)) }, [runs])
  // placement
  const [pick, setPick] = useState<number[]>([])
  const [concerted, setConcerted] = useState(false)
  const [d, setD] = useState<number | ''>(3.2)
  const [deg, setDeg] = useState(0)
  const [dEnd, setDEnd] = useState<number | ''>('')
  const [steps, setSteps] = useState<number | ''>(18)
  const nA = A?.sym.length ?? 0
  useEffect(() => { setPick([]) }, [ga.xyz, gb.xyz])

  const pairs = useMemo(() => {
    const p: [number, number][] = []
    for (let i = 0; i + 1 < pick.length; i += 2) p.push([pick[i], pick[i + 1] - nA])
    return p
  }, [pick, nA])
  const placed = useMemo(() => {
    if (!A || !B) return null
    if (!pairs.length) {
      const wA = Math.max(...A.pos.map((p) => p[0])) - Math.min(...B.pos.map((p) => p[0])) + 4
      return B.pos.map((p) => [p[0] + wA, p[1], p[2]] as Vec)
    }
    const [a, b] = pairs[0]
    if (concerted && pairs[1]) return placeConcerted(A, B, a, b, pairs[1][0], pairs[1][1], Number(d || 3.2), (deg * Math.PI) / 180)
    return placeComplex(A, B, a, b, Number(d || 3.2), (deg * Math.PI) / 180)
  }, [A, B, pairs, d, deg, concerted])
  const complexXyz = A && B && placed ? toXyz([...A.sym, ...B.sym], [...A.pos, ...placed], 'reactant complex') : ''
  const onPick = (i: number) => {
    const want = pick.length % 2 === 0 ? 'A' : 'B'
    if ((want === 'A' && i >= nA) || (want === 'B' && i < nA)) { notifyError(new Error(`Pick an atom of ${want === 'A' ? 'A (left)' : 'B'} next`)); return }
    const max = concerted ? 4 : 2
    setPick(pick.length >= max ? [i] : [...pick, i])
    if (pick.length + 1 === 4) setDeg(0)
  }
  const productLen = pairs.length && A && B ? +(1.05 * ((RADII[A.sym[pairs[0][0]]] ?? 0.8) + (RADII[B.sym[pairs[0][1]]] ?? 0.8))).toFixed(2) : 1.6

  // reactivity analysis from the descriptor jobs
  const dA = descriptorsOf(jobs, runs.a ?? null, ga.mult > 1)
  const dB = descriptorsOf(jobs, runs.b ?? null, gb.mult > 1)
  const analysis = dA && dB ? pairAnalysis(dA, dB, concerted) : null
  const useSuggested = () => {
    if (!analysis?.pairs.length) return
    setPick(analysis.pairs.slice(0, concerted ? 2 : 1).flatMap(([x, y]) => [x, y + nA]))
    setDeg(0)
    notifyOk('Suggested reacting atoms placed: adjust distance or rotation if needed')
  }

  const reactantSteps = () => {
    const s: { kind: string; start_from?: string; options?: Record<string, unknown> }[] = []
    if (plan.conformers && avail.data?.crest) s.push({ kind: 'crest', options: { ewin: 6 } })
    if (plan.opt) s.push({ kind: 'xtb_hess', start_from: 'best' })
    const base = Math.max(0, s.length - 1)
    if (plan.descriptors) {
      s.push({ kind: 'xtb_ipea', start_from: s.length ? `step:${base}` : 'best' })
      s.push({ kind: 'xtb_fukui', start_from: `step:${base}` })
    }
    return s
  }
  const startReactant = (name: 'A' | 'B') => {
    const g = name === 'A' ? ga : gb
    const r = name === 'A' ? ra : rb
    const st = reactantSteps()
    if (!st.length) return Promise.resolve(null)
    const body = r.source === 'job' || !g.molfile ? { input_xyz: g.xyz } : { structure: g.molfile }
    return post<ComputeJob[]>('/api/chem/workflows/', {
      title: `${title || 'reaction'} · ${name}: ${g.label}`, ...body,
      options: { charge: g.charge, multiplicity: g.mult, solvent: solvent || undefined, spinpol: g.mult > 1 || undefined },
      steps: st,
    }).then((j) => j[0]?.workflow ?? null)
  }
  const run = useMutation({
    mutationFn: async () => {
      const out: typeof runs = { ...runs }
      out.a = (await startReactant('A')) ?? undefined
      out.b = (await startReactant('B')) ?? undefined
      for (const [name, g] of [['A', ga], ['B', gb]] as const) {
        if (!g.molfile) continue
        if (plan.excited) out[name === 'A' ? 'exA' : 'exB'] = (await post<{ workflow: string }>('/api/chem/excited/', { structure: g.molfile, charge: g.charge, solvent: solvent ?? '' })).workflow
        if (plan.redox) out[name === 'A' ? 'rdA' : 'rdB'] = (await post<{ workflow: string }>('/api/chem/photoredox/', { structure: g.molfile, charge: g.charge, multiplicity: g.mult, solvent: solvent || 'acetonitrile' })).workflow
      }
      if (plan.complex && pairs.length) {
        await post('/api/chem/workflows/', { title: `${title || 'reaction'} · complex`, input_xyz: complexXyz, options: { charge: ga.charge + gb.charge, multiplicity: ga.mult + gb.mult - 1, solvent: solvent || undefined }, steps: [{ kind: 'xtb_hess' }] })
      }
      if (plan.profile && pairs.length && (!concerted || pairs.length > 1)) out.profile = (await startProfile()).workflow
      return out
    },
    onSuccess: (o) => { setRuns(o); notifyOk('Calculations queued: they run two at a time'); qc.invalidateQueries({ queryKey: ['compute-jobs'] }) },
    onError: notifyError,
  })
  const startProfile = () => post<{ workflow: string }>('/api/chem/reaction-profile/', {
    title: title || `${ga.label} + ${gb.label}`, a_xyz: ga.xyz, b_xyz: gb.xyz, complex_xyz: complexXyz,
    a_charge: ga.charge, b_charge: gb.charge, a_multiplicity: ga.mult, b_multiplicity: gb.mult,
    bond: [pairs[0][0], pairs[0][1] + nA], bond2: pairs[1] ? [pairs[1][0], pairs[1][1] + nA] : [],
    d_start: Number(d || 3.2), d_end: Number(dEnd || productLen), steps: Number(steps || 18), solvent: solvent ?? '',
    spinpol: ga.mult > 1 || gb.mult > 1,
  })
  const runProfile = useMutation({
    mutationFn: startProfile,
    onSuccess: (r) => { setRuns((x) => ({ ...x, profile: r.workflow })); notifyOk('Reaction profile started'); qc.invalidateQueries({ queryKey: ['compute-jobs'] }) },
    onError: notifyError,
  })
  const label = (a: number, b: number) => (A && B ? `${A.sym[a]}${a + 1}(A) ··· ${B.sym[b]}${b + 1}(B)` : '')
  const P = (k: keyof Plan, text: string, help: string, disabled = false) => (
    <Tooltip label={help} multiline maw={300} withArrow><Checkbox size="xs" label={text} checked={plan[k] && !disabled} disabled={disabled} onChange={(e) => setPlan({ ...plan, [k]: e.currentTarget.checked })} /></Tooltip>
  )

  return (
    <Stack gap="sm">
      <Group gap={6}><IconArrowsJoin size={16} /><Text fw={600}>Two-reactant study: A + B</Text></Group>
      <Group gap={6}>
        {PRESETS.map((p) => (
          <Tooltip key={p.label} label={p.hint}>
            <Button size="compact-xs" variant="light" onClick={() => {
              setRa({ source: 'smiles', smiles: p.a, jobId: null, charge: null, mult: null })
              setRb({ source: 'smiles', smiles: p.b, jobId: null, charge: null, mult: null })
              setConcerted(!!p.concerted); setRuns({}); setTitle(p.label)
            }}>{p.label}</Button>
          </Tooltip>
        ))}
      </Group>
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="xs">
        <ReactantCard name="A" r={ra} set={setRa} geom={ga} jobs={jobs} editorKind={config.structure_editor} />
        <ReactantCard name="B" r={rb} set={setRb} geom={gb} jobs={jobs} editorKind={config.structure_editor} />
      </SimpleGrid>

      <Card withBorder padding="sm">
        <Text fw={600} size="sm" mb={6}>What to compute</Text>
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
          <Stack gap={6}>
            <Text size="xs" c="dimmed" fw={600}>For each reactant</Text>
            {P('conformers', 'Conformer search first (CREST)', 'Find the lowest conformer before anything else; flexible molecules need it.', !avail.data?.crest)}
            {P('opt', 'Optimise + frequencies (verified minimum)', 'GFN2-xTB opt + freq; imaginary modes are removed automatically.')}
            {P('descriptors', 'Reactivity descriptors: IP, EA, Fukui', 'Vertical IP/EA and condensed Fukui indices: who is the nucleophile, where it attacks.')}
            {P('excited', `Excited states: E_T, phosphorescence${avail.data?.stda ? ', UV-Vis (sTDA)' : ''}`, 'S0 and T1 with frequencies; sTDA-xTB spectrum when installed.')}
            {P('redox', 'Redox potentials (photocatalysis)', 'Radical cation, radical anion, triplet: E_ox, E_red, excited-state potentials vs SCE.')}
            <Refs ids={['xtb', 'gfn2', 'crest', 'crest2020', 'ipea', 'fukui', 'stda', 'stdaXtb', 'she', 'rehmWeller']} />
          </Stack>
          <Stack gap={6}>
            <Text size="xs" c="dimmed" fw={600}>For the pair</Text>
            {P('analysis', 'FMO / conceptual-DFT analysis', 'Electron flow (ΔN), electrophile (ω), polar character (Δω), normal vs inverse demand, suggested bonding atoms. Needs the descriptors.', !plan.descriptors)}
            {P('complex', 'Optimise the reactant complex', 'The pre-reaction complex as placed below, opt + freq.')}
            {P('profile', 'Reaction profile: scan → TS → RC/PC (needs the bonding atoms)', 'Relaxed scan of the forming bond(s), then RC, TS (P-RFO) and PC, verified, and the energy profile.')}
            <Group grow gap="xs">
              <Select size="xs" label="Solvent (ALPB)" placeholder="gas phase" clearable data={SOLVENTS} value={solvent} onChange={setSolvent} />
              <TextInput size="xs" label="Title" placeholder={`${ga.label} + ${gb.label}`} value={title} onChange={(e) => setTitle(e.target.value)} />
            </Group>
          </Stack>
        </SimpleGrid>
        <Group mt="sm" justify="space-between">
          <Text size="xs" c="dimmed">
            Total charge {ga.charge + gb.charge}, multiplicity {ga.mult + gb.mult - 1}{plan.profile && !pairs.length ? ' · the profile starts once you pick the bonding atoms (or use the suggested ones after the analysis)' : ''}
          </Text>
          <Button leftSection={<IconPlayerPlay size={14} />} loading={run.isPending} disabled={!A || !B} onClick={() => run.mutate()}>Run selected</Button>
        </Group>
      </Card>

      {(runs.a || runs.b) && plan.descriptors && (
        <Card withBorder padding="sm">
          <Group gap={6} mb={6}><IconBulb size={16} /><Text fw={600} size="sm">Reactivity analysis</Text></Group>
          {!analysis ? <Alert color="gray" p="xs">Waiting for the optimisations and descriptors of A and B…</Alert> : (
            <Stack gap="xs">
              <Table.ScrollContainer minWidth={420}>
              <Table fz="xs" verticalSpacing={3} withColumnBorders>
                <Table.Thead><Table.Tr><Table.Th /><Table.Th ta="right">IP (eV)</Table.Th><Table.Th ta="right">EA (eV)</Table.Th><Table.Th ta="right">μ</Table.Th><Table.Th ta="right">η</Table.Th><Table.Th ta="right">ω</Table.Th><Table.Th>Most reactive (f⁻ / f⁺ / f⁰)</Table.Th></Table.Tr></Table.Thead>
                <Table.Tbody>
                  {([['A', dA!, analysis.a, A!], ['B', dB!, analysis.b, B!]] as const).map(([n, dd, c, M]) => {
                    const best = (k: 'f_minus' | 'f_plus' | 'f_zero') => { const f = [...(dd.fukui ?? [])].filter((x) => x.symbol !== 'H').sort((x, y) => y[k] - x[k])[0]; return f ? `${M.sym[f.atom] ?? f.symbol}${f.atom + 1}` : '—' }
                    return (
                      <Table.Tr key={n}>
                        <Table.Td fw={700}>{n}{analysis.electrophile === n ? ' (electrophile)' : ' (nucleophile)'}</Table.Td>
                        <Table.Td ta="right" ff={MONO}>{dd.ip.toFixed(2)}</Table.Td><Table.Td ta="right" ff={MONO}>{dd.ea.toFixed(2)}</Table.Td>
                        <Table.Td ta="right" ff={MONO}>{c.mu.toFixed(2)}</Table.Td><Table.Td ta="right" ff={MONO}>{c.eta.toFixed(2)}</Table.Td><Table.Td ta="right" ff={MONO} fw={700}>{c.omega.toFixed(2)}</Table.Td>
                        <Table.Td ff={MONO}>{best('f_minus')} / {best('f_plus')} / {best('f_zero')}</Table.Td>
                      </Table.Tr>
                    )
                  })}
                </Table.Tbody>
              </Table>
              </Table.ScrollContainer>
              <Text size="sm">
                Electrons flow from <b>{analysis.donor}</b> to <b>{analysis.donor === 'A' ? 'B' : 'A'}</b> (ΔN = {Math.abs(analysis.dN).toFixed(3)} e); Δω = {analysis.dOmega.toFixed(2)} eV: a <b>{analysis.polar}</b> reaction.
                Dominant interaction <b>{analysis.dominant}</b> (gaps {analysis.gapAB.toFixed(2)} vs {analysis.gapBA.toFixed(2)} eV){concerted ? (analysis.dominant.startsWith('HOMO(A)') ? ': normal electron demand if A is the diene.' : ': inverse electron demand if A is the diene.') : '.'}
              </Text>
              {analysis.pairs.length > 0 && (
                <Group gap="xs">
                  <Text size="sm">Suggested bond{analysis.pairs.length > 1 ? 's' : ''}: {analysis.pairs.map(([x, y]) => label(x, y)).join(' and ')} <Text span size="xs" c="dimmed">({analysis.rationale})</Text></Text>
                  <Button size="compact-xs" leftSection={<IconSparkles size={12} />} onClick={useSuggested}>Use the suggested atoms</Button>
                </Group>
              )}
              <Text size="10px" c="dimmed">Vertical IP/EA (GFN2-xTB, IPEA parametrisation) and condensed Fukui functions. μ = −(IP+EA)/2, η = IP−EA, ω = μ²/2η. A guide to polarity and regioselectivity, not a substitute for the TS energies.</Text>
              <Refs ids={['ipea', 'fukui', 'fukuiCondensed', 'electrophilicity']} />
            </Stack>
          )}
        </Card>
      )}

      <Card withBorder padding="sm">
        <Text fw={600} size="sm" mb={4}>Reacting atoms and the reactant complex</Text>
        <Text size="xs" c="dimmed" mb={6}>Click an atom of A, then the atom of B that bonds to it{concerted ? ' (twice for a concerted reaction: B is stacked face to face over A)' : ' (B approaches along A\'s outward direction: backside attack for SN2)'}.</Text>
        <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm">
          <Box>{complexXyz ? <Viewer3D xyz={complexXyz} labels highlight={pick} onPick={onPick} height={340} /> : <Text size="sm" c="dimmed">Enter both reactants.</Text>}</Box>
          <Stack gap="xs">
            <Switch size="xs" label="Concerted: a second bond forms at the same time (cycloaddition)" checked={concerted} onChange={(e) => { setConcerted(e.currentTarget.checked); setPick(pick.slice(0, 2)) }} />
            <Group gap={4}>
              {pairs.map(([a, b], k) => <Badge key={k} variant="light" style={{ textTransform: 'none' }}>{k === 0 ? 'bond' : 'second bond'}: {label(a, b)}</Badge>)}
              {!pairs.length && <Text size="xs" c="orange">No bonding atoms yet.</Text>}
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
            <Button size="xs" leftSection={<IconPlayerPlay size={14} />} disabled={!pairs.length || (concerted && pairs.length < 2)} loading={runProfile.isPending} onClick={() => runProfile.mutate()}>Run the reaction profile now</Button>
          </Stack>
        </SimpleGrid>
      </Card>

      {runs.profile && <ProfileProgress workflow={runs.profile} />}
      {(runs.exA || runs.exB) && (
        <SimpleGrid cols={{ base: 1, md: 2 }} spacing="xs">
          {runs.exA && <Card withBorder padding="xs"><Text fw={600} size="sm" mb={4}>A: excited states</Text><ExcitedResults workflow={runs.exA} /></Card>}
          {runs.exB && <Card withBorder padding="xs"><Text fw={600} size="sm" mb={4}>B: excited states</Text><ExcitedResults workflow={runs.exB} /></Card>}
        </SimpleGrid>
      )}
      {(runs.rdA || runs.rdB) && (
        <SimpleGrid cols={{ base: 1, md: 2 }} spacing="xs">
          {runs.rdA && <Card withBorder padding="xs"><Text fw={600} size="sm" mb={4}>A: redox</Text><PhotoredoxResults workflow={runs.rdA} /></Card>}
          {runs.rdB && <Card withBorder padding="xs"><Text fw={600} size="sm" mb={4}>B: redox</Text><PhotoredoxResults workflow={runs.rdB} /></Card>}
        </SimpleGrid>
      )}
    </Stack>
  )
}

function ProfileProgress({ workflow }: { workflow: string }) {
  const jobs = useQuery({ queryKey: ['rxn-jobs', workflow], queryFn: () => api<Page<ComputeJob>>('/api/compute-jobs/?page_size=100'), refetchInterval: whileBusy(5000) })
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
      <Text fw={600} size="sm" mb={4}>Reaction profile</Text>
      <Group gap={4} mb={6}>
        {[...mine, ...study].sort(byProfile).map((j) => {
          const k = speciesOf(j)
          return (
            <Badge key={j.id} size="sm" variant={j.status === 'done' ? 'light' : 'outline'} color={j.status === 'failed' ? 'red' : k ? SPECIES[k].color : 'gray'} style={{ textTransform: 'none' }}>
              {speciesLabel(j) || j.kind} · {j.status}{j.results?.verified ? ' ✓' : ''}
            </Badge>
          )
        })}
      </Group>
      {sp.some((x) => x.g != null) ? (
        <>
          <Profile species={sp.map((x) => ({ id: x.id, label: x.label, kind: x.kind as 'int' | 'ts', terms: [] }))} values={sp.map((x) => x.g)} span={energeticSpan(sp.map((x) => x.g), sp.map((x) => x.kind), false)} />
          <Text size="xs" c="dimmed">ΔG (quasi-harmonic, 298 K, 1 M) relative to the separated reactants; ΔE: {sp.map((x) => `${x.label} ${x.e ?? '…'}`).join(' · ')}. Saved in Mechanisms.</Text>
        </>
      ) : <Alert color="gray" p="xs">Running: reactants, then the scan; RC, TS and PC start automatically when the scan is done.</Alert>}
    </Card>
  )
}
