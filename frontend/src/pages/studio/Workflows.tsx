/** xtb/CREST workflows: build a chain of steps, follow it, and take any geometry further. */
import { ActionIcon, Alert, Badge, Box, Button, Card, Code, Drawer, Group, Menu, NumberInput, Paper, ScrollArea, Select, SimpleGrid, Stack, Table, Text, TextInput, Tooltip } from '@mantine/core'
import { IconArrowDown, IconArrowRight, IconArrowUp, IconDownload, IconFileExport, IconPlayerPlay, IconPlus, IconRoute, IconTrash, IconX } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api, del, post } from '../../api/client'
import type { ComputeJob, JobKind, ScanResult } from '../../api/modules'
import type { Page } from '../../api/types'
import { fmtDateTime, notifyError, notifyOk } from '../../components/pickers'
import { EnergyCurve } from './RotationBarrier'
import { download, INPUTS, makeInput, trajectory } from './xyz'

const MONO = 'ui-monospace, Menlo, monospace'
const KCAL = 627.5095

export const KIND_LABEL: Record<string, string> = {
  xtb_sp: 'Single point', xtb_opt: 'Optimisation', xtb_hess: 'Opt + frequencies', xtb_freq: 'Frequencies (TS check)', xtb_scan: 'Dihedral scan', crest: 'CREST conformers',
}
const KINDS: { value: JobKind; label: string; prog: 'xtb' | 'crest' }[] = [
  { value: 'xtb_opt', label: 'Optimisation', prog: 'xtb' },
  { value: 'xtb_hess', label: 'Opt + frequencies', prog: 'xtb' },
  { value: 'xtb_freq', label: 'Frequencies at this geometry (TS check)', prog: 'xtb' },
  { value: 'xtb_sp', label: 'Single point', prog: 'xtb' },
  { value: 'xtb_scan', label: 'Relaxed dihedral scan', prog: 'xtb' },
  { value: 'crest', label: 'CREST conformer search', prog: 'crest' },
]
const START = [
  { value: 'best', label: 'its result (lowest / optimised)' },
  { value: 'max', label: 'its highest-energy frame (TS guess)' },
]
const SOLVENTS = ['water', 'methanol', 'ethanol', 'acetonitrile', 'dmso', 'dmf', 'thf', 'ch2cl2', 'chcl3', 'toluene', 'benzene', 'acetone', 'ether', 'ethylacetate', 'hexane', 'octanol']
const STATUS_COLOR: Record<string, string> = { done: 'teal', failed: 'red', running: 'apple', queued: 'gray', waiting: 'gray' }

type Step = { kind: JobKind; start_from: string; options: Record<string, unknown> }
const TEMPLATES: { label: string; help: string; steps: Step[]; needs?: 'crest' }[] = [
  { label: 'Opt → Freq', help: 'minimum with thermochemistry', steps: [{ kind: 'xtb_hess', start_from: 'best', options: {} }] },
  { label: 'Conformers → Opt → Freq', help: 'global minimum', needs: 'crest', steps: [{ kind: 'crest', start_from: 'best', options: { ewin: 6 } }, { kind: 'xtb_opt', start_from: 'best', options: { level: 'vtight' } }, { kind: 'xtb_freq', start_from: 'best', options: {} }] },
  { label: 'Scan → TS check', help: 'rotation barrier, then frequencies at the maximum', steps: [{ kind: 'xtb_scan', start_from: 'best', options: { dihedral: '', scan_steps: 37 } }, { kind: 'xtb_freq', start_from: 'max', options: {} }] },
  { label: 'Opt → Single point (GFN1)', help: 'cross-check with another method', steps: [{ kind: 'xtb_opt', start_from: 'best', options: {} }, { kind: 'xtb_sp', start_from: 'best', options: { method: 'gfn1' } }] },
]

export function WorkflowBuilder({ molfile, start, onClearStart, charge, mult, avail }: {
  molfile?: string; start: { xyz: string; label: string } | null; onClearStart: () => void
  charge: number; mult: number; avail: { xtb: boolean; crest: boolean }
}) {
  const qc = useQueryClient()
  const [steps, setSteps] = useState<Step[]>(TEMPLATES[0].steps)
  const [g, setG] = useState({ method: 'gfn2', solvent: '', charge, multiplicity: mult, nprocs: 4, title: '' })
  const setStep = (i: number, s: Partial<Step>) => setSteps(steps.map((x, k) => (k === i ? { ...x, ...s } : x)))
  const setOpt = (i: number, k: string, v: unknown) => setStep(i, { options: { ...steps[i].options, [k]: v } })
  const move = (i: number, d: number) => { const n = [...steps]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); setSteps(n) }
  const run = useMutation({
    mutationFn: () => post<ComputeJob[]>('/api/chem/workflows/', {
      title: g.title || start?.label || '',
      ...(start ? { input_xyz: start.xyz } : { structure: molfile }),
      options: { method: g.method, solvent: g.solvent || undefined, charge: g.charge, multiplicity: g.multiplicity, nprocs: g.nprocs },
      steps: steps.map((s) => ({
        kind: s.kind, start_from: s.start_from,
        options: s.kind === 'xtb_scan'
          ? { ...s.options, dihedral: String(s.options.dihedral ?? '').split(/[-,\s]+/).filter(Boolean).map((x) => Number(x) - 1) }
          : s.options,
      })),
    }),
    onSuccess: (jobs) => { notifyOk(`Workflow started: ${jobs.length} step${jobs.length > 1 ? 's' : ''}`); qc.invalidateQueries({ queryKey: ['compute-jobs'] }) },
    onError: notifyError,
  })
  const missing = steps.some((s) => (s.kind === 'crest' ? !avail.crest : !avail.xtb))
  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <Group gap={6}><IconRoute size={16} /><Text fw={600}>New workflow</Text></Group>
        <Menu shadow="md" position="bottom-end">
          <Menu.Target><Button size="compact-xs" variant="light">Templates</Button></Menu.Target>
          <Menu.Dropdown>
            {TEMPLATES.map((t) => (
              <Menu.Item key={t.label} disabled={t.needs === 'crest' && !avail.crest} onClick={() => setSteps(t.steps.map((s) => ({ ...s, options: { ...s.options } })))}>
                <Text size="sm">{t.label}</Text><Text size="xs" c="dimmed">{t.help}{t.needs === 'crest' && !avail.crest ? ' (needs CREST)' : ''}</Text>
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
        <Select size="xs" label="Method" data={[{ value: 'gfn2', label: 'GFN2-xTB' }, { value: 'gfn1', label: 'GFN1-xTB' }, { value: 'gfn0', label: 'GFN0-xTB' }, { value: 'gfnff', label: 'GFN-FF' }]} value={g.method} onChange={(x) => setG({ ...g, method: x ?? 'gfn2' })} allowDeselect={false} />
        <Select size="xs" label="Solvent (ALPB)" placeholder="gas phase" clearable searchable data={SOLVENTS} value={g.solvent || null} onChange={(x) => setG({ ...g, solvent: x ?? '' })} />
        <NumberInput size="xs" label="Charge" value={g.charge} onChange={(x) => setG({ ...g, charge: Number(x) || 0 })} />
        <NumberInput size="xs" label="Multiplicity" min={1} value={g.multiplicity} onChange={(x) => setG({ ...g, multiplicity: Number(x) || 1 })} />
      </SimpleGrid>
      <Stack gap={6}>
        {steps.map((s, i) => (
          <Card key={i} withBorder padding="xs">
            <Group gap="xs" wrap="nowrap" align="end">
              <Badge variant="filled" color="dark" circle>{i + 1}</Badge>
              <Select size="xs" style={{ flex: 1 }} data={KINDS.map((k) => ({ value: k.value, label: k.label, disabled: k.prog === 'crest' && !avail.crest }))} value={s.kind} onChange={(x) => x && setStep(i, { kind: x as JobKind })} allowDeselect={false} />
              <ActionIcon size="sm" variant="subtle" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up"><IconArrowUp size={14} /></ActionIcon>
              <ActionIcon size="sm" variant="subtle" disabled={i === steps.length - 1} onClick={() => move(i, 1)} aria-label="Move down"><IconArrowDown size={14} /></ActionIcon>
              <ActionIcon size="sm" variant="subtle" color="red" disabled={steps.length === 1} onClick={() => setSteps(steps.filter((_, k) => k !== i))} aria-label="Remove step"><IconTrash size={14} /></ActionIcon>
            </Group>
            <Group gap="xs" mt={6} grow>
              {i > 0 && <Select size="xs" label="Starts from the previous step's" data={START} value={s.start_from} onChange={(x) => setStep(i, { start_from: x ?? 'best' })} allowDeselect={false} />}
              {['xtb_opt', 'xtb_hess'].includes(s.kind) && <Select size="xs" label="Convergence" data={['loose', 'normal', 'tight', 'vtight', 'extreme']} value={String(s.options.level ?? 'tight')} onChange={(x) => setOpt(i, 'level', x)} />}
              {s.kind === 'xtb_scan' && <TextInput size="xs" label="Dihedral atoms (1-based)" placeholder="2-7-8-13" value={String(s.options.dihedral ?? '')} onChange={(e) => setOpt(i, 'dihedral', e.target.value)} />}
              {s.kind === 'xtb_scan' && <NumberInput size="xs" label="Points over 360°" min={7} max={73} value={Number(s.options.scan_steps ?? 37)} onChange={(x) => setOpt(i, 'scan_steps', Number(x) || 37)} />}
              {s.kind === 'crest' && <NumberInput size="xs" label="Energy window (kcal/mol)" value={Number(s.options.ewin ?? 6)} onChange={(x) => setOpt(i, 'ewin', Number(x) || 6)} />}
            </Group>
          </Card>
        ))}
      </Stack>
      <Group justify="space-between">
        <Button size="xs" variant="subtle" leftSection={<IconPlus size={14} />} disabled={steps.length >= 6} onClick={() => setSteps([...steps, { kind: 'xtb_freq', start_from: 'best', options: {} }])}>Add step</Button>
        <Button size="sm" leftSection={<IconPlayerPlay size={14} />} loading={run.isPending} disabled={missing || (!start && !molfile)} onClick={() => run.mutate()}>Run workflow</Button>
      </Group>
      {missing && <Text size="xs" c="orange">{avail.xtb ? 'CREST' : 'xtb'} is not installed on this server.</Text>}
      {steps.some((s) => s.kind === 'xtb_scan') && <Text size="xs" c="dimmed">Atom numbers are those of the drawing in the Rotational barrier tab (hydrogens follow the heavy atoms).</Text>}
    </Stack>
  )
}

/** All jobs, grouped by workflow, with a detail drawer per step. */
export function JobsPanel({ onUseGeometry, onShowCurve }: { onUseGeometry: (xyz: string, label: string) => void; onShowCurve: (r: ScanResult) => void }) {
  const qc = useQueryClient()
  const [openId, setOpenId] = useState<string | null>(null)
  const jobs = useQuery({
    queryKey: ['compute-jobs'],
    queryFn: () => api<Page<ComputeJob>>('/api/compute-jobs/?page_size=100'),
    refetchInterval: (q) => ((q.state.data as Page<ComputeJob> | undefined)?.results.some((j) => ['queued', 'running', 'waiting'].includes(j.status)) ? 4000 : false),
  })
  const remove = useMutation({ mutationFn: (id: string) => del(`/api/compute-jobs/${id}/`), onSuccess: () => qc.invalidateQueries({ queryKey: ['compute-jobs'] }), onError: notifyError })
  const all = jobs.data?.results ?? []
  const groups = new Map<string, ComputeJob[]>()
  for (const j of all) {
    const k = j.workflow ?? j.id
    groups.set(k, [...(groups.get(k) ?? []), j])
  }
  const open = all.find((j) => j.id === openId) ?? null
  return (
    <Stack gap="xs">
      <Text fw={600}>Your calculations</Text>
      {!all.length && <Text size="sm" c="dimmed">No calculations yet. Build a workflow on the left, or use a template.</Text>}
      {[...groups.values()].map((list) => {
        const sorted = [...list].sort((a, b) => a.step - b.step)
        const first = sorted[0]
        return (
          <Card key={first.workflow ?? first.id} withBorder padding="xs">
            <Group justify="space-between" wrap="nowrap" mb={4}>
              <Text size="sm" fw={600} style={{ wordBreak: 'break-word' }}>{first.title || first.smiles || 'structure'}</Text>
              <Group gap={4} wrap="nowrap">
                <Text size="xs" c="dimmed" className="ct-nowrap">{fmtDateTime(first.created_at)}</Text>
                {!sorted.some((j) => j.status === 'running') && <ActionIcon size="sm" variant="subtle" color="gray" onClick={() => remove.mutate(first.id)} aria-label="Delete"><IconTrash size={13} /></ActionIcon>}
              </Group>
            </Group>
            <Group gap={4} wrap="wrap">
              {sorted.map((j, i) => (
                <Group key={j.id} gap={4} wrap="nowrap">
                  {i > 0 && <Tooltip label={j.start_from === 'max' ? 'from the highest-energy frame' : j.start_from?.startsWith('frame:') ? `from ${j.start_from}` : 'from the result'}><IconArrowRight size={12} color="#86868b" /></Tooltip>}
                  <Button size="compact-xs" variant="light" color={STATUS_COLOR[j.status]} onClick={() => setOpenId(j.id)}>
                    {KIND_LABEL[j.kind] ?? j.kind}{j.status !== 'done' ? ` · ${j.status}` : ''}
                  </Button>
                </Group>
              ))}
            </Group>
            <Text size="xs" c="dimmed" mt={4}>{summary(sorted)}</Text>
          </Card>
        )
      })}
      <Drawer opened={!!open} onClose={() => setOpenId(null)} position="right" size="xl" title={open ? `${KIND_LABEL[open.kind] ?? open.kind} · ${open.title || open.smiles}` : ''}>
        {open && <JobDetail job={open} onUseGeometry={(x, l) => { setOpenId(null); onUseGeometry(x, l) }} onShowCurve={(r) => { setOpenId(null); onShowCurve(r) }} />}
      </Drawer>
    </Stack>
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
  if (last.ensemble?.length && last.kind === 'crest') bits.push(`${last.ensemble.length} conformers`)
  return bits.join(' · ')
}

function JobDetail({ job, onUseGeometry, onShowCurve }: { job: ComputeJob; onUseGeometry: (xyz: string, label: string) => void; onShowCurve: (r: ScanResult) => void }) {
  const r = job.results ?? {}
  const [input, setInput] = useState(INPUTS[0].value)
  const charge = Number(job.options?.charge ?? 0)
  const mult = Number(job.options?.multiplicity ?? 1)
  const solvent = String(job.options?.solvent ?? '')
  const name = `${job.kind}-${job.id.slice(0, 6)}`
  const frames = job.ensemble ?? []
  const emin = Math.min(...frames.map((f) => f.energy_eh ?? Infinity))
  const geom = job.result_xyz || job.input_xyz
  const exportMenu = (xyz: string, label: string) => (
    <Menu shadow="md" position="bottom-end">
      <Menu.Target><Button size="compact-xs" variant="subtle" leftSection={<IconFileExport size={12} />}>Use</Button></Menu.Target>
      <Menu.Dropdown>
        <Menu.Item onClick={() => onUseGeometry(xyz, label)}>Start a new workflow from here</Menu.Item>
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

      {r.frequencies && (
        <Box>
          <Group justify="space-between" mb={4}>
            <Text fw={600} size="sm">Frequencies</Text>
            <Badge color={r.imaginary === 0 ? 'teal' : r.imaginary === 1 ? 'orange' : 'red'} variant="light">
              {r.imaginary === 0 ? 'true minimum' : r.imaginary === 1 ? 'one imaginary mode: transition-state candidate' : `${r.imaginary} imaginary modes: higher-order saddle`}
            </Badge>
          </Group>
          <Group gap={4}>
            {r.frequencies.slice(0, 24).map((m, i) => (
              <Badge key={i} variant={m.freq < 0 ? 'filled' : 'outline'} color={m.freq < 0 ? 'red' : 'gray'} style={{ textTransform: 'none', fontFamily: MONO }}>
                {m.freq < 0 ? `${Math.abs(m.freq).toFixed(0)}i` : m.freq.toFixed(0)}
              </Badge>
            ))}
            {r.frequencies.length > 24 && <Text size="xs" c="dimmed">+{r.frequencies.length - 24} more (cm⁻¹)</Text>}
          </Group>
          {r.imaginary === 1 && <Text size="xs" c="dimmed" mt={4}>Open the normal modes in GaussView, Avogadro or Chemcraft to check the imaginary mode moves along the reaction coordinate, then refine the TS (ORCA OptTS or Gaussian opt=ts below) and confirm with an IRC.</Text>}
        </Box>
      )}

      {r.points && (
        <Box>
          <Group justify="space-between"><Text fw={600} size="sm">Scan</Text><Button size="compact-xs" variant="subtle" onClick={() => onShowCurve(r as ScanResult)}>Open in Rotational barrier</Button></Group>
          <EnergyCurve points={r.points} ts={r.ts_angle} />
        </Box>
      )}

      {geom && job.status === 'done' && (
        <Group justify="space-between" p="xs" style={{ border: '1px solid var(--ct-line)', borderRadius: 10 }}>
          <Text size="sm" fw={500}>{job.kind === 'xtb_sp' || job.kind === 'xtb_freq' ? 'Geometry used' : 'Final geometry'}</Text>
          {exportMenu(geom, `${job.title || 'structure'} ${KIND_LABEL[job.kind]}`)}
        </Group>
      )}

      {frames.length > 0 && (
        <Box>
          <Group justify="space-between" mb={4}>
            <Text fw={600} size="sm">{job.kind === 'crest' ? `Conformers (${frames.length})` : `Frames (${frames.length})`}</Text>
            <Button size="compact-xs" variant="light" leftSection={<IconDownload size={12} />} onClick={() => download(`${name}-frames.xyz`, trajectory(frames))}>All frames (multi-XYZ)</Button>
          </Group>
          <ScrollArea.Autosize mah={320}>
            <Table fz="xs" verticalSpacing={2} highlightOnHover>
              <Table.Thead><Table.Tr><Table.Th>#</Table.Th>{frames[0].angle !== undefined && <Table.Th>Dihedral</Table.Th>}<Table.Th ta="right">ΔE (kcal/mol)</Table.Th><Table.Th /></Table.Tr></Table.Thead>
              <Table.Tbody>
                {frames.map((f, i) => {
                  const de = f.energy_eh != null ? (f.energy_eh - emin) * KCAL : null
                  return (
                    <Table.Tr key={i}>
                      <Table.Td>{i}</Table.Td>
                      {f.angle !== undefined && <Table.Td ff={MONO}>{f.angle}°</Table.Td>}
                      <Table.Td ta="right" ff={MONO}>{de != null ? de.toFixed(2) : '—'}</Table.Td>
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
        <Group gap="xs" mt="xs" align="end">
          <Select size="xs" label="Input file for this geometry" data={INPUTS.map((x) => ({ value: x.value, label: x.label }))} value={input} onChange={(x) => x && setInput(x as typeof input)} w={240} allowDeselect={false} />
          <Button size="xs" variant="light" disabled={!geom} onClick={() => download(`${name}-${input}.${INPUTS.find((x) => x.value === input)!.ext}`, makeInput(input, geom, charge, mult, job.title || 'structure', solvent))}>Download</Button>
        </Group>
        <Text size="10px" c="dimmed" mt={4}>{INPUTS.find((x) => x.value === input)?.help}</Text>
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
