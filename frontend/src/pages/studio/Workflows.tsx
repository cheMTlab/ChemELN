/** xtb/CREST workflows: build a chain of steps, follow it, and take any geometry further. */
import { ActionIcon, Alert, Badge, Box, Button, Card, Checkbox, Code, Drawer, Group, Loader, Menu, NumberInput, Paper, ScrollArea, Select, SimpleGrid, Stack, Switch, Table, Text, TextInput, Tooltip } from '@mantine/core'
import { IconArrowDown, IconArrowRight, IconArrowUp, IconDownload, IconFileExport, IconPin, IconPinFilled, IconPlayerPlay, IconPlayerStop, IconPlus, IconRoute, IconTrash, IconX } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useEffect, useState } from 'react'

import { api, del, type Me, patch, post } from '../../api/client'
import type { ComputeJob, JobKind, ScanResult } from '../../api/modules'
import type { Page } from '../../api/types'
import { whileBusy } from './polling'
import { fmtDateTime, notifyError, notifyOk } from '../../components/pickers'
import { PhotoredoxResults } from './Photoredox'
import { BdeResults, ExcitedResults } from './Properties'
import ReactionProfile from './ReactionProfile'
import { FinderProgress } from './TsFinder'
import { byProfile, reactionColor, reactionOf, roleLabel, SPECIES, speciesLabel, speciesOf, withIrcSides } from './species'
import { scanAtoms, ScanStudy, StudyResults } from './Study'
import Viewer3D, { ModeViewer, OrbitalPanel } from './Viewer3D'
import { download, INPUTS, makeInput, trajectory } from './xyz'
import { defaultTask } from './dft'
import DftInput from './DftInput'
import LabBookLink from './LabBookLink'
import type { Locked } from './locked'
import { Refs } from './Refs'
import { STEP_REFS, xtbRefs } from './refsFor'
import { methodOptions, methodProblem, useMethods, USES_METHOD } from './methods'
import { ExcitedOptPanel } from './ExcitedOpt'

const MONO = 'ui-monospace, Menlo, monospace'
const KCAL = 627.5095

export const KIND_LABEL: Record<string, string> = {
  xtb_sp: 'Single point', xtb_opt: 'Optimisation', xtb_hess: 'Opt + frequencies', xtb_freq: 'Frequencies (TS check)', xtb_scan: 'Scan', crest: 'CREST conformers', xtb_confs: 'Conformer search',
  xtb_ts: 'TS optimisation', xtb_fukui: 'Fukui indices', xtb_ipea: 'IP / EA', uvvis: 'UV-Vis (sTDA)', gxtb_st: 'S₁/T₁ (g-xTB)', mlp: 'OMNI-P3x (ML)',
}
const KINDS: { value: JobKind; label: string; prog: 'xtb' | 'crest' | 'stda' | 'mlp' }[] = [
  { value: 'xtb_opt', label: 'Optimisation', prog: 'xtb' },
  { value: 'xtb_hess', label: 'Opt + frequencies', prog: 'xtb' },
  { value: 'xtb_freq', label: 'Frequencies at this geometry (TS check)', prog: 'xtb' },
  { value: 'xtb_sp', label: 'Single point', prog: 'xtb' },
  { value: 'xtb_scan', label: 'Relaxed scan (bond, angle or dihedral)', prog: 'xtb' },
  { value: 'xtb_ts', label: 'Transition state: P-RFO optimisation + frequencies', prog: 'xtb' },
  { value: 'xtb_fukui', label: 'Fukui indices (radical / nucleophilic / electrophilic sites)', prog: 'xtb' },
  { value: 'xtb_ipea', label: 'Vertical IP / EA (redox, electrophilicity)', prog: 'xtb' },
  { value: 'uvvis', label: 'UV-Vis spectrum (sTDA-xTB)', prog: 'stda' },
  { value: 'mlp', label: 'OMNI-P3x machine-learning potential: optimise S₀ + 10 singlet excited states (closed shell)', prog: 'mlp' },
  { value: 'xtb_confs', label: 'Conformer search: RDKit sampling + xtb optimisation', prog: 'xtb' },
  { value: 'crest', label: 'CREST conformer search', prog: 'crest' },
]
const START = [
  { value: 'best', label: 'its result (lowest / optimised)' },
  { value: 'max', label: 'its highest-energy frame (TS guess)' },
  { value: 'step:0', label: 'the result of step 1 (branch)' },
]
const SOLVENTS = ['water', 'methanol', 'ethanol', 'acetonitrile', 'dmso', 'dmf', 'thf', 'ch2cl2', 'chcl3', 'toluene', 'benzene', 'acetone', 'ether', 'ethylacetate', 'hexane', 'octanol']
const STATUS_COLOR: Record<string, string> = { done: 'teal', failed: 'red', running: 'apple', queued: 'gray', waiting: 'gray' }

type Step = { kind: JobKind; start_from: string; options: Record<string, unknown> }
const TEMPLATES: { label: string; help: string; steps: Step[]; needs?: 'crest' | 'mlp' }[] = [
  { label: 'Opt → Freq', help: 'minimum with thermochemistry', steps: [{ kind: 'xtb_hess', start_from: 'best', options: {} }] },
  { label: 'Conformer search (xtb) → Opt → Freq', help: 'global minimum, no CREST needed', steps: [{ kind: 'xtb_confs', start_from: 'best', options: { n_confs: 20, ewin: 6 } }, { kind: 'xtb_hess', start_from: 'best', options: { level: 'vtight' } }] },
  { label: 'CREST conformers → Opt → Freq', help: 'global minimum, metadynamics', needs: 'crest', steps: [{ kind: 'crest', start_from: 'best', options: { ewin: 6 } }, { kind: 'xtb_opt', start_from: 'best', options: { level: 'vtight' } }, { kind: 'xtb_freq', start_from: 'best', options: {} }] },
  { label: 'Scan → TS check', help: 'rotation barrier, then frequencies at the maximum', steps: [{ kind: 'xtb_scan', start_from: 'best', options: { dihedral: '', scan_steps: 37 } }, { kind: 'xtb_freq', start_from: 'max', options: {} }] },
  { label: 'Bond scan → TS → Freq', help: 'forming/breaking bond: scan, then a P-RFO TS from the maximum', steps: [{ kind: 'xtb_scan', start_from: 'best', options: { atoms: '', scan_type: 'distance', scan_start: 3.0, scan_end: 1.6, scan_steps: 15 } }, { kind: 'xtb_ts', start_from: 'max', options: {} }] },
  { label: 'Opt → Fukui + IP/EA', help: 'reactive sites and redox descriptors', steps: [{ kind: 'xtb_opt', start_from: 'best', options: {} }, { kind: 'xtb_fukui', start_from: 'best', options: {} }, { kind: 'xtb_ipea', start_from: 'step:0', options: {} }] },
  { label: 'OMNI-P3x: Opt → singlets (ML, DFT quality)', help: 'S₀ at ωB97M level, UV-Vis at TDA-ωB97X-D level, in seconds', needs: 'mlp', steps: [{ kind: 'mlp', start_from: 'best', options: { task: 'opt', nstates: 10 } }] },
  { label: 'Opt → Single point (GFN1)', help: 'cross-check with another method', steps: [{ kind: 'xtb_opt', start_from: 'best', options: {} }, { kind: 'xtb_sp', start_from: 'best', options: { method: 'gfn1' } }] },
]

export function WorkflowBuilder({ molfile, xyz, start, onClearStart, charge, mult, avail, locked }: {
  molfile?: string; xyz?: string; start: { xyz: string; label: string } | null; onClearStart: () => void
  charge: number; mult: number; avail: { xtb: boolean; crest: boolean; stda?: boolean; mlp?: boolean; gxtb?: boolean }; locked?: Locked | null
}) {
  const qc = useQueryClient()
  // Find conformations: start with the conformer search (no CREST needed)
  const [steps, setSteps] = useState<Step[]>(TEMPLATES[1].steps.map((s) => ({ ...s, options: { ...s.options } })))
  const [g, setG] = useState({ method: 'gfn2', solvent: '', charge, multiplicity: mult, nprocs: 4, title: '', spinpol: mult > 1 })
  // follow the structure: a radical ion or triplet set above changes charge and multiplicity here
  useEffect(() => { setG((x) => ({ ...x, charge, multiplicity: mult, spinpol: mult > 1 ? true : x.spinpol })) }, [charge, mult])
  const [picking, setPicking] = useState(false)
  // every registered method (xtb levels, g-xTB, OMNI-P3x, added ones); a step may use its own
  const { methods } = useMethods()
  const methodOf = (s: Step) => methods.find((m) => m.key === String(s.options.method ?? g.method))
  const problems = steps.map((s) => (s.options.state ? (g.multiplicity !== 1 ? 'S₁ and T₁ start from a closed-shell (singlet) molecule' : null) : USES_METHOD.includes(s.kind) ? methodProblem(methodOf(s), s.kind, { solvent: g.solvent, multiplicity: g.multiplicity }) : null))
  const custom = [...new Set(steps.map((s) => methodOf(s)).filter((m) => m && !m.builtin && m.reference))]
  const geom = start?.xyz ?? xyz ?? ''
  const scanIdx = steps.findIndex((x) => x.kind === 'xtb_scan')
  const toAtoms = (v: unknown) => String(v ?? '').split(/[-,\s]+/).filter(Boolean).map((x) => Number(x) - 1)
  // a bond scan runs in Å, an angle scan in degrees: the shown defaults are also what is sent,
  // and switching between 2 and 3 atoms drops a range meant for the other kind
  const scanRange = (o: Record<string, unknown>): [number, number] => {
    const two = toAtoms(o.atoms ?? o.dihedral).length === 2
    return [Number(o.scan_start ?? (two ? 3.0 : 100)), Number(o.scan_end ?? (two ? 1.6 : 180))]
  }
  const withAtoms = (o: Record<string, unknown>, atoms: string): Record<string, unknown> => {
    const before = toAtoms(o.atoms ?? o.dihedral).length
    const after = toAtoms(atoms).length
    const switched = before >= 2 && before <= 3 && after >= 2 && after <= 3 && before !== after
    return { ...o, atoms, dihedral: undefined, ...(switched ? { scan_start: undefined, scan_end: undefined } : {}) }
  }
  const pickAtom = (i: number) => {
    if (scanIdx < 0) return
    const cur = toAtoms(steps[scanIdx].options.atoms ?? steps[scanIdx].options.dihedral)
    const next = cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i].slice(-4)
    const kind = next.length === 2 ? 'distance' : next.length === 3 ? 'angle' : 'dihedral'
    setStep(scanIdx, { options: { ...withAtoms(steps[scanIdx].options, next.map((x) => x + 1).join('-')), scan_type: kind } })
  }
  const setStep = (i: number, s: Partial<Step>) => setSteps(steps.map((x, k) => (k === i ? { ...x, ...s } : x)))
  const setOpt = (i: number, k: string, v: unknown) => setStep(i, { options: { ...steps[i].options, [k]: v } })
  const move = (i: number, d: number) => { const n = [...steps]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); setSteps(n) }
  const run = useMutation({
    mutationFn: () => post<ComputeJob[]>('/api/chem/workflows/', {
      title: g.title || start?.label || '',
      // a geometry from a calculation, else the studio's locked 3D geometry (stereo kept), else the drawing
      ...(start ? { input_xyz: start.xyz } : locked ? { input_xyz: locked.xyz, smiles: locked.smiles } : { structure: molfile }),
      options: {
        method: g.method, solvent: g.solvent || undefined, charge: g.charge, multiplicity: g.multiplicity, nprocs: g.nprocs, spinpol: g.spinpol || undefined,
        ...(!start && locked?.keep.length ? { keep_conformations: locked.keep } : {}),
      },
      steps: steps.map((s) => {
        if (s.kind === 'xtb_scan') {
          const atoms = toAtoms(s.options.atoms ?? s.options.dihedral)
          const o: Record<string, unknown> = { atoms, scan_steps: s.options.scan_steps ?? 37 }
          if (atoms.length < 4) [o.scan_start, o.scan_end] = scanRange(s.options)
          return { kind: s.kind, start_from: s.start_from, options: o }
        }
        if (s.kind === 'xtb_ts' && s.options.ts_coordinate) return { kind: s.kind, start_from: s.start_from, options: { ts_coordinate: toAtoms(s.options.ts_coordinate) } }
        return { kind: s.kind, start_from: s.start_from, options: s.options }
      }),
    }),
    onSuccess: (jobs) => { notifyOk(`Workflow started: ${jobs.length} step${jobs.length > 1 ? 's' : ''}`); qc.invalidateQueries({ queryKey: ['compute-jobs'] }) },
    onError: notifyError,
  })
  const missing = steps.some((s) => (s.kind === 'crest' ? !avail.crest : s.kind === 'uvvis' ? !avail.stda : s.kind === 'mlp' ? !avail.mlp : !avail.xtb))
  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <Group gap={6}><IconRoute size={16} /><Text fw={600}>New workflow</Text></Group>
        <Menu shadow="md" position="bottom-end">
          <Menu.Target><Button size="compact-xs" variant="light">Templates</Button></Menu.Target>
          <Menu.Dropdown>
            {TEMPLATES.map((t) => (
              <Menu.Item key={t.label} disabled={!!t.needs && !avail[t.needs]} onClick={() => setSteps(t.steps.map((s) => ({ ...s, options: { ...s.options } })))}>
                <Text size="sm">{t.label}</Text><Text size="xs" c="dimmed">{t.help}{t.needs && !avail[t.needs] ? ` (needs ${t.needs === 'crest' ? 'CREST' : 'OMNI-P3x'})` : ''}</Text>
              </Menu.Item>
            ))}
          </Menu.Dropdown>
        </Menu>
      </Group>
      <Paper p="xs" radius="md" bg="#f5f5f7">
        <Group justify="space-between" wrap="nowrap">
          <Text size="xs" style={{ wordBreak: 'break-word' }}>Start from: <b>{start ? start.label : 'the structure above (3D from RDKit)'}</b></Text>
          {start && <ActionIcon size="sm" variant="subtle" color="gray" onClick={onClearStart} aria-label="Use the structure instead"><IconX size={14} /></ActionIcon>}
        </Group>
      </Paper>
      <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="xs">
        <Select size="xs" label="Method" data={methodOptions(methods)} value={g.method} onChange={(x) => setG({ ...g, method: x ?? 'gfn2' })} allowDeselect={false} />
        <Select size="xs" label="Solvent (ALPB)" placeholder="gas phase" clearable searchable data={SOLVENTS} value={g.solvent || null} onChange={(x) => setG({ ...g, solvent: x ?? '' })} />
        <NumberInput size="xs" label="Charge" value={g.charge} onChange={(x) => setG({ ...g, charge: Number(x) || 0 })} />
        <NumberInput size="xs" label="Multiplicity" min={1} value={g.multiplicity} onChange={(x) => setG({ ...g, multiplicity: Number(x) || 1 })} />
      </SimpleGrid>
      <Tooltip label="Spin-polarised xTB (tblite): use for radicals, triplets and other open-shell species" multiline maw={300}>
        <Switch size="xs" label={`Open shell: spin-polarised${g.multiplicity > 1 ? ' (recommended for this multiplicity)' : ''}`} checked={g.spinpol} onChange={(e) => setG({ ...g, spinpol: e.currentTarget.checked })} />
      </Tooltip>
      <Stack gap={6}>
        {steps.map((s, i) => (
          <Card key={i} withBorder padding="xs">
            <Group gap="xs" wrap="nowrap" align="end">
              <Badge variant="filled" color="dark" circle>{i + 1}</Badge>
              <Select size="xs" style={{ flex: 1 }} data={KINDS.map((k) => ({ value: k.value, label: k.label, disabled: (k.prog === 'crest' && !avail.crest) || (k.prog === 'stda' && !avail.stda) || (k.prog === 'mlp' && !avail.mlp) }))} value={s.kind} onChange={(x) => x && setStep(i, x === 'mlp' ? { kind: 'mlp', options: { task: 'opt', nstates: 10 } } : { kind: x as JobKind })} allowDeselect={false} />
              <ActionIcon size="sm" variant="subtle" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up"><IconArrowUp size={14} /></ActionIcon>
              <ActionIcon size="sm" variant="subtle" disabled={i === steps.length - 1} onClick={() => move(i, 1)} aria-label="Move down"><IconArrowDown size={14} /></ActionIcon>
              <ActionIcon size="sm" variant="subtle" color="red" disabled={steps.length === 1} onClick={() => setSteps(steps.filter((_, k) => k !== i))} aria-label="Remove step"><IconTrash size={14} /></ActionIcon>
            </Group>
            <Group gap="xs" mt={6} grow>
              {['xtb_opt', 'xtb_sp', 'xtb_hess'].includes(s.kind) && (
                <Select size="xs" label="Electronic state" allowDeselect={false} value={String(s.options.state ?? '')}
                  data={[{ value: '', label: 'ground state' }, { value: 'S1', label: 'S₁ (excited-state g-xTB, ΔSCF)', disabled: !avail.gxtb }, { value: 'T1', label: avail.gxtb ? 'T₁ (excited-state g-xTB)' : 'T₁ (GFN2-xTB triplet)' }]}
                  onChange={(x) => setOpt(i, 'state', x || undefined)} />
              )}
              {USES_METHOD.includes(s.kind) && !s.options.state && <Select size="xs" label="Method for this step" data={[{ value: '', label: 'as above' }, ...methodOptions(methods, s.kind)]} value={String(s.options.method ?? '')} onChange={(x) => setOpt(i, 'method', x || undefined)} allowDeselect={false} />}
              {i > 0 && <Select size="xs" label="Starts from the previous step's" data={START} value={s.start_from} onChange={(x) => setStep(i, { start_from: x ?? 'best' })} allowDeselect={false} />}
              {['xtb_opt', 'xtb_hess'].includes(s.kind) && <Select size="xs" label="Convergence" data={['loose', 'normal', 'tight', 'vtight', 'extreme']} value={String(s.options.level ?? 'tight')} onChange={(x) => setOpt(i, 'level', x)} />}
              {s.kind === 'xtb_scan' && <TextInput size="xs" label="Atoms: 2 = bond, 3 = angle, 4 = dihedral" placeholder="e.g. 3-9 or 2-7-8-13" value={String(s.options.atoms ?? s.options.dihedral ?? '')} onChange={(e) => setStep(i, { options: withAtoms(s.options, e.target.value) })} />}
              {s.kind === 'xtb_scan' && toAtoms(s.options.atoms ?? s.options.dihedral).length > 0 && toAtoms(s.options.atoms ?? s.options.dihedral).length < 4 && (
                <>
                  <NumberInput size="xs" label={toAtoms(s.options.atoms).length === 2 ? 'From (Å)' : 'From (°)'} decimalScale={3} value={scanRange(s.options)[0]} onChange={(x) => setOpt(i, 'scan_start', Number(x))} />
                  <NumberInput size="xs" label={toAtoms(s.options.atoms).length === 2 ? 'To (Å)' : 'To (°)'} decimalScale={3} value={scanRange(s.options)[1]} onChange={(x) => setOpt(i, 'scan_end', Number(x))} />
                </>
              )}
              {s.kind === 'xtb_scan' && <NumberInput size="xs" label="Points" min={5} max={101} value={Number(s.options.scan_steps ?? 37)} onChange={(x) => setOpt(i, 'scan_steps', Number(x) || 37)} />}
              {s.kind === 'xtb_ts' && <TextInput size="xs" label="Reaction coordinate (optional)" placeholder="atoms, e.g. 3-9" value={String(s.options.ts_coordinate ?? '')} onChange={(e) => setOpt(i, 'ts_coordinate', e.target.value)} />}
              {s.kind === 'xtb_confs' && <NumberInput size="xs" label="Candidates optimised with xtb" min={3} max={60} value={Number(s.options.n_confs ?? 20)} onChange={(x) => setOpt(i, 'n_confs', Number(x) || 20)} />}
              {(s.kind === 'crest' || s.kind === 'xtb_confs') && <NumberInput size="xs" label="Energy window (kcal/mol)" value={Number(s.options.ewin ?? 6)} onChange={(x) => setOpt(i, 'ewin', Number(x) || 6)} />}
            </Group>
            {problems[i] && <Text size="xs" c="red" mt={4}>{problems[i]}{s.options.state ? '.' : ' Choose another method for this step.'}</Text>}
          </Card>
        ))}
      </Stack>
      <Refs ids={[...new Set([...xtbRefs(g.method, g.solvent), ...steps.flatMap((s) => (s.options.method ? xtbRefs(String(s.options.method), g.solvent) : [])), ...steps.flatMap((s) => STEP_REFS[s.kind] ?? [])])]} />
      {custom.map((m) => <Text key={m!.key} size="xs" c="dimmed">{m!.name}: cite {m!.reference_url ? <a href={m!.reference_url} target="_blank" rel="noreferrer">{m!.reference}</a> : m!.reference}</Text>)}
      {scanIdx >= 0 && geom && (
        <Box>
          <Button size="compact-xs" variant="light" onClick={() => setPicking((x) => !x)}>{picking ? 'Hide 3D picker' : 'Pick the scan atoms in 3D'}</Button>
          {picking && <Box mt={6}><Viewer3D xyz={geom} labels highlight={toAtoms(steps[scanIdx].options.atoms ?? steps[scanIdx].options.dihedral)} onPick={pickAtom} height={260} /></Box>}
        </Box>
      )}
      <Group justify="space-between">
        <Button size="xs" variant="subtle" leftSection={<IconPlus size={14} />} disabled={steps.length >= 6} onClick={() => setSteps([...steps, { kind: 'xtb_freq', start_from: 'best', options: {} }])}>Add step</Button>
        <Button size="sm" leftSection={<IconPlayerPlay size={14} />} loading={run.isPending} disabled={missing || (!start && !molfile) || problems.some(Boolean)} onClick={() => run.mutate()}>Run workflow</Button>
      </Group>
      {missing && <Text size="xs" c="orange">{!avail.xtb ? 'xtb' : steps.some((s) => s.kind === 'crest') && !avail.crest ? 'CREST' : 'sTDA-xTB'} is not installed on this server.</Text>}
      {missing && avail.xtb && <Refs label="About it" ids={steps.some((s) => s.kind === 'crest') && !avail.crest ? STEP_REFS.crest : STEP_REFS.uvvis} />}
      {steps.some((s) => s.kind === 'xtb_scan') && <Text size="xs" c="dimmed">Atom numbers as in the 3D picker (hydrogens follow the heavy atoms). A bond scan from the separated to the bonded distance is the quickest TS guess for an addition, a radical attack or a migration.</Text>}
    </Stack>
  )
}

/** All jobs, grouped by workflow, with a detail drawer per step. */
export function JobsPanel({ onUseGeometry, onShowCurve }: { onUseGeometry: (xyz: string, label: string, charge?: number, mult?: number) => void; onShowCurve: (r: ScanResult) => void }) {
  const qc = useQueryClient()
  const [openId, setOpenId] = useState<string | null>(null)
  const jobs = useQuery({
    queryKey: ['compute-jobs'],
    queryFn: () => api<Page<ComputeJob>>('/api/compute-jobs/?page_size=100'),
    refetchInterval: whileBusy(5000),
  })
  // stop what still runs: a TS search as a whole, else each queued or running calculation
  // (the steps waiting for one stop with it)
  const stop = useMutation({
    mutationFn: async ({ jobs: list, finder }: { jobs: ComputeJob[]; finder?: string }) => {
      if (finder) return post(`/api/chem/ts-finder/${finder}/stop/`, {})
      for (const j of list.filter((x) => x.status === 'running' || x.status === 'queued')) {
        await post(`/api/compute-jobs/${j.id}/stop/`, {}).catch(() => null)
      }
      return null
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['compute-jobs'] }); notifyOk('Stopped') },
    onError: notifyError,
  })
  const remove = useMutation({
    mutationFn: (id: string) => del(`/api/compute-jobs/${id}/`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['compute-jobs'] }); notifyOk('Moved to the bin: it stays there 48 hours') },
    onError: notifyError,
  })
  const [showBin, setShowBin] = useState(false)
  // select mode: tick calculations (cards), then move them to the bin together
  const [selecting, setSelecting] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const toggle = (k: string) => setPicked((p) => { const n = new Set(p); if (n.has(k)) n.delete(k); else n.add(k); return n })
  const toBin = useMutation({
    mutationFn: (body: { ids: string[] } | { all: true }) => post<{ binned: number; kept_running: number; kept_pinned?: number }>('/api/compute-jobs/bin/', body),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['compute-jobs'] })
      setPicked(new Set()); setSelecting(false)
      notifyOk(`${r.binned} calculation${r.binned === 1 ? '' : 's'} moved to the bin (restorable for 48 hours)${r.kept_running ? `; ${r.kept_running} still running, left in place` : ''}${r.kept_pinned ? `; ${r.kept_pinned} pinned with Keep, left in place` : ''}`)
    },
    onError: notifyError,
  })
  const all = jobs.data?.results ?? []
  const groups = new Map<string, ComputeJob[]>()
  for (const j of all) {
    const rxn = reactionOf(j)
    const k = rxn ? `rxn:${rxn}` : (j.workflow ?? j.id)
    groups.set(k, [...(groups.get(k) ?? []), j])
  }
  const open = all.find((j) => j.id === openId) ?? null
  const [panel, setPanel] = useState<{ kind: 'study' | 'redox' | 'bde' | 'excited' | 'profile' | 'finder'; wf: string; title?: string } | null>(null)
  const keep = useMutation({
    mutationFn: ({ id, on }: { id: string; on: boolean }) => post(`/api/compute-jobs/${id}/keep/`, { keep: on }),
    onSuccess: (_r, v) => { qc.invalidateQueries({ queryKey: ['compute-jobs'] }); notifyOk(v.on ? 'Kept: the weekly clean-up leaves it alone' : 'No longer kept') },
    onError: notifyError,
  })
  const setStudyId = (wf: string | null) => setPanel(wf ? { kind: 'study', wf } : null)
  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <Text fw={600}>Your calculations</Text>
        <Group gap={4}>
          {all.length > 0 && (
            <Button size="compact-xs" variant={selecting ? 'filled' : 'subtle'} color="gray" onClick={() => { setSelecting((x) => !x); setPicked(new Set()) }}>
              {selecting ? 'Done' : 'Select'}
            </Button>
          )}
          <Button size="compact-xs" variant={showBin ? 'filled' : 'subtle'} color="gray" leftSection={<IconTrash size={12} />} onClick={() => setShowBin((x) => !x)}>
            {showBin ? 'Close the bin' : 'Bin'}
          </Button>
        </Group>
      </Group>
      {selecting && (
        <Paper withBorder p={6} radius="md">
          <Group gap="xs" wrap="wrap">
            <Checkbox size="xs" label={`Select all (${groups.size})`} checked={picked.size > 0 && picked.size === groups.size}
              indeterminate={picked.size > 0 && picked.size < groups.size}
              onChange={() => setPicked(picked.size === groups.size ? new Set() : new Set(groups.keys()))} />
            <Button size="compact-xs" color="red" variant="light" leftSection={<IconTrash size={12} />} disabled={!picked.size} loading={toBin.isPending}
              onClick={() => toBin.mutate({ ids: [...picked].flatMap((k) => (groups.get(k) ?? []).map((j) => j.id)) })}>
              Move {picked.size || ''} to the bin
            </Button>
            <Button size="compact-xs" color="red" variant="subtle" loading={toBin.isPending}
              onClick={() => { if (window.confirm('Move every calculation to the bin? Running ones and ones pinned with Keep stay. You can restore them from the bin for 48 hours.')) toBin.mutate({ all: true }) }}>
              Delete all
            </Button>
            <Text size="xs" c="dimmed">Deleted calculations go to the bin with their whole search or workflow; running ones stay.</Text>
          </Group>
        </Paper>
      )}
      {showBin && <CalculationBin />}
      {!all.length && <Text size="sm" c="dimmed">No calculations yet. Build a workflow on the left, or use a template.</Text>}
      {[...groups.entries()].map(([key, list]) => {
        if (key.startsWith('rxn:')) {
          const card = <ReactionCard key={key} id={key.slice(4)} jobs={list} onOpen={setOpenId}
            onProfile={(kind, m, t) => setPanel({ kind, wf: m, title: t })}
            onKeep={(on) => keep.mutate({ id: list[0].id, on })}
            onStop={() => stop.mutate({ jobs: list, finder: list.map((j) => j.options?.finder).find(Boolean) as string | undefined })}
            onDelete={() => list.filter((j) => j.status !== 'running').forEach((j) => remove.mutate(j.id))} />
          return selecting
            ? <Group key={key} gap={6} wrap="nowrap" align="flex-start"><Checkbox mt={10} size="xs" checked={picked.has(key)} onChange={() => toggle(key)} aria-label="Select this reaction" /><Box style={{ flex: 1, minWidth: 0 }}>{card}</Box></Group>
            : card
        }
        const sorted = [...list].sort((a, b) => a.step - b.step)
        const first = sorted[0]
        const role = String(first.options?.role ?? '')
        const isStudy = role === 'gs' || role === 'ts'
        const isRedox = ['ground', 'cation', 'anion', 'triplet'].includes(role)
        const isBde = role === 'parent' || role === 'fragment'
        const isExcited = role === 's0'
        return (
          <Card key={first.workflow ?? first.id} withBorder padding="xs">
            <Group justify="space-between" wrap="nowrap" mb={4}>
              <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
                {selecting && <Checkbox size="xs" checked={picked.has(key)} onChange={() => toggle(key)} aria-label="Select this calculation" />}
                {first.calc_no && <Badge size="sm" variant="light" color="gray" style={{ textTransform: 'none' }}>{first.calc_no}</Badge>}
                <Text size="sm" fw={600} style={{ wordBreak: 'break-word' }}>{first.title || first.smiles || 'structure'}</Text>
              </Group>
              <Group gap={4} wrap="nowrap">
                <Text size="xs" c="dimmed" className="ct-nowrap">{fmtDateTime(first.created_at)}</Text>
                <KeepButton kept={sorted.some((j) => j.options?.keep)} onChange={(on) => keep.mutate({ id: first.id, on })} />
                {sorted.some((j) => ACTIVE.includes(j.status)) && <StopButton onStop={() => stop.mutate({ jobs: sorted })} />}
                {!sorted.some((j) => j.status === 'running') && <ActionIcon size="sm" variant="subtle" color="gray" onClick={() => remove.mutate(first.id)} aria-label="Delete"><IconTrash size={13} /></ActionIcon>}
              </Group>
            </Group>
            <Group gap={4} wrap="wrap">
              {sorted.map((j, i) => (
                <Group key={j.id} gap={4} wrap="nowrap">
                  {i > 0 && <Tooltip label={j.start_from === 'max' ? 'from the highest-energy frame' : j.start_from?.startsWith('frame:') ? `from ${j.start_from}` : 'from the result'}><IconArrowRight size={12} color="#86868b" /></Tooltip>}
                  <Tooltip label={j.label ?? ''} disabled={!j.label} multiline maw={360}>
                    <Button size="compact-xs" variant="light" color={STATUS_COLOR[j.status]} onClick={() => setOpenId(j.id)}>
                      {j.code ? `${j.code} · ` : ''}{roleLabel(j) ? `${roleLabel(j)} · ` : ''}{KIND_LABEL[j.kind] ?? j.kind}{j.status !== 'done' ? ` · ${j.status}` : ''}
                    </Button>
                  </Tooltip>
                </Group>
              ))}
            </Group>
            {isStudy || isRedox || isBde || isExcited
              ? <Button mt={4} size="compact-xs" variant="filled" color={isStudy ? 'orange' : isBde ? 'teal' : isExcited ? 'yellow' : 'grape'} onClick={() => setPanel({ kind: isStudy ? 'study' : isBde ? 'bde' : isExcited ? 'excited' : 'redox', wf: first.workflow! })}>
                  {isStudy ? 'Barrier study: ΔE‡ ΔH‡ ΔG‡' : isBde ? 'Bond dissociation energies' : isExcited ? 'Excited states and emission' : 'Photocatalyst profile: potentials'}
                </Button>
              : <Text size="xs" c="dimmed" mt={4}>{summary(sorted)}</Text>}
            <Box mt={4}><LabBookLink job={sorted.find((j) => j.experiment) ?? first} compact /></Box>
          </Card>
        )
      })}
      <Drawer opened={!!open} onClose={() => setOpenId(null)} position="right" size="xl" title={open ? (open.label ?? `${speciesOf(open) ? `${SPECIES[speciesOf(open)!].label} · ` : ''}${KIND_LABEL[open.kind] ?? open.kind} · ${open.title || open.smiles}`) : ''}>
        {open && <FullJob job={open}>{(full) => <JobDetail job={full} onUseGeometry={(x, l) => { setOpenId(null); onUseGeometry(x, l, Number(open.options?.charge ?? 0), Number(open.options?.multiplicity ?? 1)) }} onShowCurve={(r) => { setOpenId(null); onShowCurve(r) }} onStudy={(wf) => { setOpenId(null); setStudyId(wf) }} />}</FullJob>}
      </Drawer>
      <Drawer opened={!!panel} onClose={() => setPanel(null)} position="right" size="xl"
        title={panel?.kind === 'finder' ? `Find the TS · ${panel.title ?? ''}` : panel?.kind === 'study' ? 'Barrier study' : panel?.kind === 'bde' ? 'Bond dissociation energies' : panel?.kind === 'excited' ? 'Excited states' : panel?.kind === 'profile' ? `Reaction profile · ${panel.title ?? ''}` : 'Photocatalyst profile'}>
        {panel?.kind === 'profile' && <ReactionProfile mechanism={panel.wf} refresh={all.filter((j) => j.status === 'done').length.toString()} name={panel.title} />}
        {panel?.kind === 'finder' && <FinderProgress key={panel.wf} finder={panel.wf} onRerun={(f) => setPanel({ ...panel, wf: f })} />}
        {panel?.kind === 'study' && <StudyResults workflow={panel.wf} />}
        {panel?.kind === 'redox' && <PhotoredoxResults workflow={panel.wf} />}
        {panel?.kind === 'bde' && <BdeResults workflow={panel.wf} />}
        {panel?.kind === 'excited' && <ExcitedResults workflow={panel.wf} />}
      </Drawer>
    </Stack>
  )
}

function KeepButton({ kept, onChange }: { kept: boolean; onChange: (on: boolean) => void }) {
  return (
    <Tooltip label={kept ? 'Kept: the weekly clean-up leaves it alone (click to stop keeping)' : 'Keep: the weekly clean-up moves calculations finished over 7 days ago to the bin, except kept ones'} multiline maw={260}>
      <ActionIcon size="sm" variant="subtle" color={kept ? 'yellow' : 'gray'} onClick={() => onChange(!kept)} aria-label={kept ? 'Stop keeping' : 'Keep'}>
        {kept ? <IconPinFilled size={13} /> : <IconPin size={13} />}
      </ActionIcon>
    </Tooltip>
  )
}

/** Deleted calculations: kept 48 hours (auto-cleaned ones a week), restorable, then removed for good. */
function CalculationBin() {
  const qc = useQueryClient()
  const bin = useQuery({ queryKey: ['compute-jobs', 'bin'], queryFn: () => api<Page<ComputeJob>>('/api/compute-jobs/?bin=1&page_size=200') })
  const restore = useMutation({
    mutationFn: (id: string) => post(`/api/compute-jobs/${id}/restore/`, {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['compute-jobs'] }); notifyOk('Restored') },
    onError: notifyError,
  })
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/api/me/') })
  const autoclean = me.data?.preferences?.compute_autoclean !== false
  const setAuto = useMutation({
    mutationFn: (on: boolean) => patch<Me>('/api/me/', { preferences: { compute_autoclean: on } }),
    onSuccess: (m) => { qc.setQueryData(['me'], m); notifyOk(m.preferences?.compute_autoclean === false ? 'Weekly clean-up off' : 'Weekly clean-up on') },
    onError: notifyError,
  })
  const items = bin.data?.results ?? []
  const leftFor = (j: ComputeJob) => {
    const d = j.deleted_at
    if (!d) return ''
    const h = (j.options?.autocleaned ? 168 : 48) - (Date.now() - new Date(d).getTime()) / 3_600_000
    return h > 48 ? `${Math.floor(h / 24)} days left` : h > 1 ? `${Math.floor(h)} h left` : 'less than an hour left'
  }
  return (
    <Card withBorder padding="xs" bg="#fafafa">
      <Alert color="gray" p="xs" mb="xs">Deleted calculations stay in the bin for 48 hours, then they are removed for good. Once a week, calculations finished over 7 days ago go to the bin by themselves and stay a week (pin a card to keep it; calculations linked to a lab book or used in a saved profile are never moved). Restore one to bring back its whole workflow.</Alert>
      <Switch size="xs" mb="xs" label="Weekly clean-up of my calculations" checked={autoclean} onChange={(e) => setAuto.mutate(e.currentTarget.checked)} />
      {!items.length && <Text size="sm" c="dimmed">The bin is empty.</Text>}
      {items.map((j) => (
        <Group key={j.id} justify="space-between" wrap="nowrap" py={2}>
          <Text size="sm" style={{ minWidth: 0 }} truncate>{j.title || j.smiles || 'structure'} · {KIND_LABEL[j.kind] ?? j.kind}</Text>
          <Group gap={6} wrap="nowrap">
            <Text size="xs" c="dimmed" className="ct-nowrap">{j.options?.autocleaned ? 'auto-cleaned · ' : ''}{leftFor(j)}</Text>
            <Button size="compact-xs" variant="light" onClick={() => restore.mutate(j.id)}>Restore</Button>
          </Group>
        </Group>
      ))}
    </Card>
  )
}

/** The list carries no logs, files or frames (megabytes); fetch them when a job is opened. */
function FullJob({ job, children }: { job: ComputeJob; children: (j: ComputeJob) => ReactNode }) {
  const q = useQuery({
    queryKey: ['compute-job', job.id, job.status],
    queryFn: () => api<ComputeJob>(`/api/compute-jobs/${job.id}/`),
  })
  if (!q.data) return <Group justify="center" p="xl"><Loader size="sm" /></Group>
  return <>{children({ ...q.data, experiment: job.experiment, experiment_code: job.experiment_code, experiment_title: job.experiment_title })}</>
}

const ACTIVE = ['running', 'queued', 'waiting']

/** Stop what still runs in a card: two taps (the first asks), so a stray tap stops nothing. */
function StopButton({ onStop, label = 'Stop' }: { onStop: () => void; label?: string }) {
  const [armed, setArmed] = useState(false)
  useEffect(() => { if (!armed) return; const t = setTimeout(() => setArmed(false), 4000); return () => clearTimeout(t) }, [armed])
  return armed
    ? <Button size="compact-xs" color="red" leftSection={<IconPlayerStop size={12} />} onClick={() => { setArmed(false); onStop() }}>{label}?</Button>
    : <Tooltip label={`${label}: the running calculation ends now and what waits for it does not start`}><ActionIcon size="sm" variant="subtle" color="red" onClick={() => setArmed(true)} aria-label={label}><IconPlayerStop size={13} /></ActionIcon></Tooltip>
}

/** Every calculation of one reaction in one card, ordered along the profile and colour-coded by
 * what it is (separated reactant → scan → reaction complex → TS → product). */
function ReactionCard({ id, jobs, onOpen, onProfile, onDelete, onKeep, onStop }: {
  id: string; jobs: ComputeJob[]; onOpen: (id: string) => void
  onProfile: (kind: 'profile' | 'finder', id: string, title: string) => void; onDelete: () => void; onKeep: (on: boolean) => void; onStop: () => void
}) {
  const sorted = withIrcSides(jobs).sort(byProfile)
  const color = reactionColor(id)
  const title = String(sorted.find((j) => j.options?.reaction_title)?.options?.reaction_title ?? '') || (sorted[0].title.split(': ')[0]) || 'Reaction'
  const mech = sorted.map((j) => j.results?.profile_mechanism).find(Boolean) as string | undefined
  const finder = sorted.map((j) => j.options?.finder).find(Boolean) as string | undefined
  const busy = sorted.some((j) => ['running', 'queued', 'waiting'].includes(j.status))
  const stages = [...new Set(sorted.map((j) => SPECIES[speciesOf(j) ?? 'scan'].order))]
  const tsOk = sorted.find((j) => speciesOf(j) === 'ts' && j.results?.imaginary === 1)
  return (
    <Card withBorder padding="xs" style={{ borderLeft: `4px solid var(--mantine-color-${color}-6)` }}>
      <Group justify="space-between" wrap="nowrap" mb={4}>
        <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
          <Badge size="sm" color={color} variant="filled" style={{ textTransform: 'none' }}>{sorted[0].calc_no ? `${sorted[0].calc_no} · Reaction` : 'Reaction'}</Badge>
          <Text size="sm" fw={600} style={{ wordBreak: 'break-word' }}>{title}</Text>
        </Group>
        <Group gap={4} wrap="nowrap">
          <Text size="xs" c="dimmed" className="ct-nowrap">{fmtDateTime(sorted[0].created_at)}</Text>
          <KeepButton kept={sorted.some((j) => j.options?.keep)} onChange={onKeep} />
          {busy && <StopButton onStop={onStop} label={finder ? 'Stop this search' : 'Stop'} />}
          {!sorted.some((j) => j.status === 'running') && <ActionIcon size="sm" variant="subtle" color="gray" onClick={onDelete} aria-label="Delete this reaction's calculations"><IconTrash size={13} /></ActionIcon>}
        </Group>
      </Group>
      <Group gap={4} wrap="wrap" align="center">
        {stages.map((order, si) => (
          <Group key={order} gap={4} wrap="nowrap">
            {si > 0 && <IconArrowRight size={12} color="#86868b" />}
            {sorted.filter((j) => SPECIES[speciesOf(j) ?? 'scan'].order === order).map((j) => {
              const k = speciesOf(j) ?? 'scan'
              const sp = SPECIES[k]
              return (
                <Tooltip key={j.id} label={`${j.label ?? sp.label} · ${KIND_LABEL[j.kind] ?? j.kind} · ${j.status}. ${sp.help}`} multiline maw={360}>
                  <Button size="compact-xs" color={j.status === 'failed' ? 'red' : sp.color} variant={j.status === 'done' ? 'light' : 'outline'}
                    style={k === 'ts_rejected' ? { textDecoration: 'line-through' } : undefined} onClick={() => onOpen(j.id)}>
                    {j.code ? `${j.code} · ${speciesLabel(j)}` : speciesLabel(j)}{j.status !== 'done' ? ` · ${j.status}` : j.results?.verified ? ' ✓' : ''}
                  </Button>
                </Tooltip>
              )
            })}
          </Group>
        ))}
      </Group>
      <Group gap="xs" mt={6}>
        {finder
          ? <Button size="compact-xs" variant="filled" color={color} onClick={() => onProfile('finder', finder, title)}>{mech ? 'Energy profile and structures' : 'Progress'}</Button>
          : mech && <Button size="compact-xs" variant="filled" color={color} onClick={() => onProfile('profile', mech, title)}>Energy profile</Button>}
        <Text size="xs" c="dimmed">
          {tsOk ? `TS ${Math.round(Math.abs(tsOk.results?.imaginary_freqs?.[0] ?? 0))}i cm⁻¹` : busy ? 'running…' : sorted.some((j) => j.status === 'failed') ? 'a step failed: open it for the reason' : ''}
          {busy && tsOk ? ' · running…' : ''}
        </Text>
        <LabBookLink job={sorted.find((j) => j.experiment) ?? sorted[0]} compact />
      </Group>
    </Card>
  )
}

function summary(steps: ComputeJob[]): string {
  const last = [...steps].reverse().find((j) => j.status === 'done')
  if (!last) return steps.some((j) => j.status === 'failed') ? `failed: ${steps.find((j) => j.error)?.error ?? ''}` : 'running…'
  const r = last.results ?? {}
  const bits = []
  if (r.barrier_kcal != null) bits.push(`barrier ${r.barrier_kcal} kcal/mol`)
  if (r.imaginary != null) bits.push(r.imaginary === 0 ? 'true minimum' : r.imaginary === 1 ? `TS: one imaginary (${Math.round(r.imaginary_freqs?.[0] ?? 0)} cm⁻¹)` : `${r.imaginary} imaginary frequencies`)
  if (r.free_energy_eh != null) bits.push(`G ${r.free_energy_eh.toFixed(6)} Eh`)
  else if (last.energy_eh != null) bits.push(`E ${last.energy_eh.toFixed(6)} Eh`)
  const checks = steps.map((j) => j.results?.stereo_check).filter(Boolean)
  if (checks.length) bits.push(checks.every((c) => c!.ok) ? 'stereo kept ✓' : 'STEREO CHANGED: open the step')
  const nConf = last.n_frames ?? last.ensemble?.length ?? 0
  if (nConf && (last.kind === 'crest' || last.kind === 'xtb_confs')) bits.push(`${nConf} conformers`)
  return bits.join(' · ')
}

function JobDetail({ job, onUseGeometry, onShowCurve, onStudy }: { job: ComputeJob; onUseGeometry: (xyz: string, label: string) => void; onShowCurve: (r: ScanResult) => void; onStudy: (workflow: string) => void }) {
  const r = job.results ?? {}
  const qc = useQueryClient()
  const quick = useMutation({
    mutationFn: ({ xyz, kind, label }: { xyz: string; kind: JobKind; label: string }) => post<ComputeJob[]>('/api/chem/workflows/', {
      title: label, input_xyz: xyz,
      options: Object.fromEntries(Object.entries(job.options ?? {}).filter(([k]) => ['charge', 'multiplicity', 'solvent', 'method', 'nprocs', 'spinpol'].includes(k))),
      steps: [{ kind, options: kind === 'xtb_ts' && job.kind === 'xtb_scan' ? { ts_coordinate: scanAtoms(job) } : {} }],
    }),
    onSuccess: (_, v) => { notifyOk(v.kind === 'xtb_ts' ? 'TS optimisation started' : 'Re-optimisation started'); qc.invalidateQueries({ queryKey: ['compute-jobs'] }) },
    onError: notifyError,
  })
  const charge = Number(job.options?.charge ?? 0)
  const mult = Number(job.options?.multiplicity ?? 1)
  const solvent = String(job.options?.solvent ?? '')
  // downloads are named by the calculation's code, with its owner's initials (NM-3-TS1)
  const name = job.code || `${job.kind}-${job.id.slice(0, 6)}`
  const frames = job.ensemble ?? []
  const emin = Math.min(...frames.map((f) => f.energy_eh ?? Infinity))
  const geom = job.result_xyz || job.input_xyz
  // S1/T1 minima from this geometry (or one conformer of it)
  const [excitedFrom, setExcitedFrom] = useState<{ xyz: string; label: string } | null>(null)
  const avail = useQuery({ queryKey: ['compute-availability'], queryFn: () => api<{ gxtb?: boolean }>('/api/chem/compute/availability/') })
  const exportMenu = (xyz: string, label: string) => (
    <Menu shadow="md" position="bottom-end">
      <Menu.Target><Button size="compact-xs" variant="subtle" leftSection={<IconFileExport size={12} />}>Use</Button></Menu.Target>
      <Menu.Dropdown>
        <Menu.Item onClick={() => quick.mutate({ xyz, kind: 'xtb_hess', label: `${label} → minimum` })}>Optimise as a minimum (opt + freq)</Menu.Item>
        <Menu.Item onClick={() => quick.mutate({ xyz, kind: 'xtb_ts', label: `${label} → TS` })}>Optimise as a transition state (P-RFO + freq)</Menu.Item>
        <Menu.Item onClick={() => onUseGeometry(xyz, label)}>Start a new workflow from here</Menu.Item>
        {mult === 1 && <Menu.Item onClick={() => setExcitedFrom({ xyz, label })}>Optimise S₁ and T₁ minima (excited states)</Menu.Item>}
        <Menu.Item onClick={() => download(`${label.replace(/\W+/g, '_')}.xyz`, xyz)}>Download XYZ</Menu.Item>
        <Menu.Divider />
        <Menu.Label>Refine elsewhere</Menu.Label>
        {INPUTS.map((x) => <Menu.Item key={x.value} onClick={() => download(`${label.replace(/\W+/g, '_')}-${x.value}.${x.ext}`, makeInput(x.value, xyz, charge, mult, label, solvent))}>{x.label}</Menu.Item>)}
      </Menu.Dropdown>
    </Menu>
  )
  return (
    <Stack gap="md">
      <Group gap="xs">
        <Badge color={STATUS_COLOR[job.status]}>{job.status}</Badge>
        {r.method && <Badge variant="light" color="gray">{r.method}</Badge>}
        {solvent && <Badge variant="light" color="gray">ALPB({solvent})</Badge>}
        <Badge variant="light" color="gray">charge {charge} · mult {mult}</Badge>
      </Group>
      {job.error && <Alert color="red">{job.error}</Alert>}
      <LabBookLink job={job} />
      {excitedFrom && <ExcitedOptPanel key={excitedFrom.xyz} xyz={excitedFrom.xyz} smiles={job.smiles} charge={charge} mult={mult} label={excitedFrom.label} gxtb={!!avail.data?.gxtb} />}
      {geom && (
        <Paper withBorder p="xs" radius="md">
          <details open={job.status === 'done'}>
            <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 14 }}>Prepare a DFT input from this geometry (ORCA / Gaussian)</summary>
            <Box mt="xs">
              <DftInput xyz={geom} charge={charge} mult={mult} title={[job.code, job.title || job.smiles || 'structure'].filter(Boolean).join(' ')} task={defaultTask(job.kind, r.imaginary)} solvent={solvent} compact />
            </Box>
          </details>
        </Paper>
      )}
      <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="xs">
        {([
          ['Energy', job.energy_eh != null ? `${job.energy_eh.toFixed(6)} Eh` : null],
          ['HOMO–LUMO gap', r.gap_ev != null ? `${r.gap_ev.toFixed(2)} eV` : null],
          ['Free energy G', r.free_energy_eh != null ? `${r.free_energy_eh.toFixed(6)} Eh` : null],
          ['Enthalpy H', r.enthalpy_eh != null ? `${r.enthalpy_eh.toFixed(6)} Eh` : null],
          ['Zero-point energy', r.zpe_eh != null ? `${(r.zpe_eh * KCAL).toFixed(2)} kcal/mol` : null],
          ['Barrier', r.barrier_kcal != null ? `${r.barrier_kcal} kcal/mol` : null],
        ] as const).filter(([, v]) => v).map(([k, v]) => (
          <Paper key={k} p={8} radius="md" bg="#f5f5f7"><Text size="10px" c="dimmed">{k}</Text><Text size="sm" fw={700} ff={MONO}>{v}</Text></Paper>
        ))}
      </SimpleGrid>

      {r.verified != null && (job.kind === 'xtb_hess' || job.kind === 'xtb_ts') && (
        <Alert color={r.verified ? 'teal' : 'orange'} p="xs">
          {r.verified
            ? (job.kind === 'xtb_ts' ? 'Verified: exactly one imaginary mode.' : 'Verified: a true minimum (no imaginary modes).')
            : 'Not verified.'}{' '}{r.verify_note}
          {r.verify_attempts && r.verify_attempts.length > 0 && ` Attempts: ${r.verify_attempts.map((x) => x.imaginary ?? '×').join(' → ')} imaginary.`}
        </Alert>
      )}
      {r.stereo_check && (
        <Alert color={r.stereo_check.ok ? 'teal' : 'red'} p="xs" title={r.stereo_check.ok ? undefined : 'Stereochemistry changed during the calculation'}>
          {r.stereo_check.ok ? 'Stereochemistry kept: every R/S centre and E/Z double bond matches the drawn structure.' : `${r.stereo_check.note}. Check the starting geometry (or an inversion/isomerisation on the way) before using these energies.`}
        </Alert>
      )}
      {r.frequencies && (
        <Box>
          <Group justify="space-between" mb={4}>
            <Text fw={600} size="sm">Frequencies</Text>
            <Badge color={r.imaginary === 0 ? 'teal' : r.imaginary === 1 ? 'orange' : 'red'} variant="light">
              {r.imaginary === 0 ? 'true minimum' : r.imaginary === 1 ? 'one imaginary mode: transition-state candidate' : `${r.imaginary} imaginary modes: higher-order saddle`}
            </Badge>
          </Group>
          {!job.files?.['normal-modes.g98.out'] && <Group gap={4}>
            {r.frequencies.slice(0, 24).map((m, i) => (
              <Badge key={i} variant={m.freq < 0 ? 'filled' : 'outline'} color={m.freq < 0 ? 'red' : 'gray'} style={{ textTransform: 'none', fontFamily: MONO }}>
                {m.freq < 0 ? `${Math.abs(m.freq).toFixed(0)}i` : m.freq.toFixed(0)}
              </Badge>
            ))}
            {r.frequencies.length > 24 && <Text size="xs" c="dimmed">+{r.frequencies.length - 24} more (cm⁻¹)</Text>}
          </Group>}
          {job.files?.['normal-modes.g98.out'] && geom && (
            <Box mt="xs"><ModeViewer xyz={geom} g98={job.files['normal-modes.g98.out']} height={280} /></Box>
          )}
          {r.imaginary === 1 && <Text size="xs" c="dimmed" mt={4}>Check that the imaginary mode moves the atoms along the reaction coordinate (it plays first), then refine the TS with DFT (ORCA OptTS or Gaussian opt=ts below) and confirm it with an IRC.</Text>}
        </Box>
      )}

      {job.kind === 'xtb_scan' && job.status === 'done' && (job.ensemble?.length ?? 0) > 2 && (
        <Box>
          {r.points && <Group justify="flex-end"><Button size="compact-xs" variant="subtle" onClick={() => onShowCurve(r as ScanResult)}>Open in Rotational barrier</Button></Group>}
          {(r as { reaction_kcal?: number }).reaction_kcal != null && <Text size="sm" mb={4}>Barrier from the start <b>{r.barrier_kcal} kcal/mol</b> at {(r as { ts_value?: number }).ts_value}{(r as { unit?: string }).unit}; energy at the end {(r as { reaction_kcal?: number }).reaction_kcal} kcal/mol.</Text>}
          <ScanStudy job={job} onStarted={onStudy} />
        </Box>
      )}
      {r.ts_converged != null && (
        <Alert color={r.ts_converged ? (r.imaginary === 1 ? 'teal' : 'orange') : 'red'} p="xs">
          P-RFO {r.ts_converged ? `converged in ${r.ts_iterations} steps` : `did not converge in ${r.ts_iterations} steps`}.{' '}
          {r.imaginary === 1 ? 'One imaginary mode: a first-order saddle point.' : r.imaginary != null ? `${r.imaginary} imaginary modes.` : ''} {r.ts_note}
        </Alert>
      )}
      {r.fukui && r.fukui.length > 0 && <FukuiView xyz={geom} rows={r.fukui} />}
      {job.status === 'done' && geom && !['crest', 'xtb_confs', 'xtb_scan', 'uvvis'].includes(job.kind) && (job.options?.method ?? 'gfn2') !== 'gfnff' && (
        <OrbitalPanel jobId={job.id} xyz={geom} multiplicity={Number(job.options?.multiplicity ?? 1)} />
      )}
      {r.ip_ev != null && (
        <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="xs">
          {([['Vertical IP', `${r.ip_ev.toFixed(2)} eV`], ['Vertical EA', `${(r.ea_ev ?? 0).toFixed(2)} eV`], ['Electronegativity χ', `${(((r.ip_ev ?? 0) + (r.ea_ev ?? 0)) / 2).toFixed(2)} eV`], ['Hardness η', `${(((r.ip_ev ?? 0) - (r.ea_ev ?? 0)) / 2).toFixed(2)} eV`], ['Electrophilicity ω', r.electrophilicity_ev != null ? `${r.electrophilicity_ev.toFixed(2)} eV` : `${((((r.ip_ev ?? 0) + (r.ea_ev ?? 0)) / 2) ** 2 / (2 * (((r.ip_ev ?? 0) - (r.ea_ev ?? 0)) / 2 || 1))).toFixed(2)} eV`]] as const).map(([k, v]) => (
            <Paper key={k} p={8} radius="md" bg="#f5f5f7"><Text size="10px" c="dimmed">{k}</Text><Text size="sm" fw={700} ff={MONO}>{v}</Text></Paper>
          ))}
        </SimpleGrid>
      )}

      {geom && job.status === 'done' && (
        <Box p="xs" style={{ border: '1px solid var(--ct-line)', borderRadius: 10 }}>
          <Group justify="space-between">
            <Text size="sm" fw={500}>{job.kind === 'xtb_sp' || job.kind === 'xtb_freq' ? 'Geometry used' : 'Final geometry'}</Text>
            {exportMenu(geom, `${job.title || 'structure'} ${KIND_LABEL[job.kind] ?? job.kind}`)}
          </Group>
          {/* every finished calculation shows its structure (an ML-potential optimisation too) */}
          {!['crest', 'xtb_confs', 'xtb_scan'].includes(job.kind) && <Box mt={6}><Viewer3D xyz={geom} labels height={260} name={job.label ?? job.title ?? 'structure'} /></Box>}
        </Box>
      )}
      {job.kind === 'mlp' && Array.isArray((r as { excitations?: unknown }).excitations) && (
        <Box>
          <Text fw={600} size="sm" mb={4}>Singlet excited states (OMNI-P3x, vertical at this geometry)</Text>
          <Stack gap={0}>
            {((r as { excitations: { state: string; ev: number; nm: number | null; f: number; spread_ev?: number }[] }).excitations).map((x) => (
              <Text key={x.state} size="xs" ff={MONO} c={(x.nm ?? 0) < 200 ? 'dimmed' : undefined}>
                {x.state}: {x.ev.toFixed(2)} eV{x.nm ? ` · ${x.nm.toFixed(0)} nm` : ''} · f {x.f.toFixed(3)}{x.spread_ev != null ? ` · ±${x.spread_ev.toFixed(2)} eV` : ''}
              </Text>
            ))}
          </Stack>
        </Box>
      )}

      {frames.length > 0 && (
        <Box>
          <Group justify="space-between" mb={4}>
            <Text fw={600} size="sm">{job.kind === 'crest' || job.kind === 'xtb_confs' ? `Conformers (${frames.length})` : `Frames (${frames.length})`}</Text>
            <Button size="compact-xs" variant="light" leftSection={<IconDownload size={12} />} onClick={() => download(`${name}-frames.xyz`, trajectory(frames))}>All frames (multi-XYZ)</Button>
          </Group>
          <ScrollArea.Autosize mah={320}>
            <Table fz="xs" verticalSpacing={2} highlightOnHover>
              <Table.Thead><Table.Tr><Table.Th>#</Table.Th>{frames[0].angle !== undefined && <Table.Th>Dihedral</Table.Th>}<Table.Th ta="right">ΔE (kcal/mol)</Table.Th>{frames[0].population !== undefined && <Table.Th ta="right">Boltzmann %</Table.Th>}<Table.Th /></Table.Tr></Table.Thead>
              <Table.Tbody>
                {frames.map((f, i) => {
                  const de = f.energy_eh != null ? (f.energy_eh - emin) * KCAL : null
                  return (
                    <Table.Tr key={i}>
                      <Table.Td>{i}</Table.Td>
                      {f.angle !== undefined && <Table.Td ff={MONO}>{f.angle}°</Table.Td>}
                      <Table.Td ta="right" ff={MONO}>{de != null ? de.toFixed(2) : '—'}</Table.Td>
                      {f.population !== undefined && <Table.Td ta="right" ff={MONO}>{f.population}</Table.Td>}
                      <Table.Td ta="right">{exportMenu(f.xyz, `${job.title || 'structure'} frame ${i}${f.angle !== undefined ? ` (${f.angle}°)` : ''}`)}</Table.Td>
                    </Table.Tr>
                  )
                })}
              </Table.Tbody>
            </Table>
          </ScrollArea.Autosize>
        </Box>
      )}

      <Box>
        <Text fw={600} size="sm" mb={4}>Files</Text>
        <Group gap="xs">
          {Object.entries(job.files ?? {}).map(([fname, text]) => (
            <Button key={fname} size="compact-xs" variant="default" leftSection={<IconDownload size={12} />} onClick={() => download(`${name}-${fname}`, text)}>{fname}</Button>
          ))}
          <Button size="compact-xs" variant="default" leftSection={<IconDownload size={12} />} onClick={() => download(`${name}-input.xyz`, job.input_xyz)} disabled={!job.input_xyz}>input.xyz</Button>
          {job.log && <Button size="compact-xs" variant="default" leftSection={<IconDownload size={12} />} onClick={() => download(`${name}.log`, job.log)}>output log</Button>}
        </Group>
      </Box>
      {job.log && (
        <details>
          <summary style={{ cursor: 'pointer', fontSize: 12, color: '#86868b' }}>Last lines of the output</summary>
          <ScrollArea h={200} mt={4} style={{ background: '#1d1d1f', borderRadius: 10 }}>
            <Code block style={{ background: 'transparent', color: '#f5f5f7', fontSize: 11 }}>{job.log.split('\n').slice(-60).join('\n')}</Code>
          </ScrollArea>
        </details>
      )}
    </Stack>
  )
}


/** Condensed Fukui functions: where a radical (f0), nucleophile (f+) or electrophile (f−) attacks. */
function FukuiView({ xyz, rows }: { xyz: string; rows: { atom: number; symbol: string; f_plus: number; f_minus: number; f_zero: number }[] }) {
  const [which, setWhich] = useState<'f_zero' | 'f_plus' | 'f_minus'>('f_zero')
  const max = Math.max(...rows.map((r) => r[which]), 1e-6)
  const heavy = rows.filter((r) => r.symbol !== 'H')
  const top = [...heavy].sort((a, b) => b[which] - a[which]).slice(0, 3)
  const colour = which === 'f_zero' ? '255, 149, 0' : which === 'f_plus' ? '0, 113, 227' : '255, 59, 48'
  return (
    <Box>
      <Group justify="space-between" mb={4}>
        <Text fw={600} size="sm">Fukui indices</Text>
        <Refs ids={['fukui', 'fukuiCondensed']} />
        <Select size="xs" w={260} allowDeselect={false} value={which} onChange={(x) => x && setWhich(x as typeof which)} data={[
          { value: 'f_zero', label: 'f⁰: radical attack' }, { value: 'f_plus', label: 'f⁺: nucleophilic attack (LUMO-like)' }, { value: 'f_minus', label: 'f⁻: electrophilic attack (HOMO-like)' }]} />
      </Group>
      <Text size="sm" mb={4}>Most reactive: {top.map((r) => `${r.symbol}${r.atom + 1} (${r[which].toFixed(3)})`).join(', ')}</Text>
      {xyz && <Viewer3D xyz={xyz} labels colours={rows.filter((r) => r[which] > 0.02).map((r) => ({ index: r.atom, colour: `rgba(${colour}, ${Math.min(1, 0.25 + r[which] / max)})`, radius: 0.25 + 0.55 * (r[which] / max) }))} height={260} />}
    </Box>
  )
}
