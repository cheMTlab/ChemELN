import { BarChart, CompositeChart, LineChart, ScatterChart } from '@mantine/charts'
import {
  Accordion,
  ActionIcon,
  Alert,
  Anchor,
  Autocomplete,
  Badge,
  Button,
  Card,
  Checkbox,
  FileButton,
  Grid,
  Group,
  List,
  NumberInput,
  ScrollArea,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Table,
  TagsInput,
  Text,
  TextInput,
  Title,
  Tooltip,
  UnstyledButton,
  Collapse,
} from '@mantine/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { IconChevronRight, IconPlus } from '@tabler/icons-react'
import { Link, useParams } from 'react-router-dom'

import { api, del, patch, post } from '../../api/client'
import PasteDialog from './PasteDialog'
import { type BulkResult, type Issue, parseGrid, rowsFromCellPaste } from './pasteResults'
import type { Campaign, ResponseAnalysis, ResponseDef, Run, Suggestion, Variable } from '../../api/modules'

// fields the screening API sends beyond the shared types
type Sug = Suggestion & { near_failure?: string[] }
type Residual = { observed: number; predicted: number; failed?: boolean }
type Checks = { issues: Issue[]; errors: number; warnings: number }
type ProgressPoint = { run: number; value: number | null; failed: boolean; best: number | null; improved: boolean }
import { canContribute, useApp } from '../../components/context'
import { fmt, notifyError, notifyOk, StatusBadge } from '../../components/pickers'
import { ReactionScheme } from '../../components/SmilesImage'
import { EQUIPMENT } from './Campaigns'
import Relationships from './Relationships'
import MaterialsPanel from './Materials'
import RobotExport from './RobotExport'
import { ExperimentPreview } from '../../components/Previews'
import { TasksAbout } from '../projects/Linked'
import { CampaignProjectFields } from './CampaignProject'

const PLATE_SHAPES: Record<number, [number, number]> = { 6: [2, 3], 12: [3, 4], 24: [4, 6], 48: [6, 8], 96: [8, 12], 384: [16, 24] }

export default function CampaignPage() {
  const { id } = useParams()
  const { me } = useApp()
  const qc = useQueryClient()
  const campaign = useQuery({ queryKey: ['campaign', id], queryFn: () => api<Campaign>(`/api/campaigns/${id}/`) })
  const runs = useQuery({
    queryKey: ['runs', id],
    queryFn: () => api<Run[]>(`/api/campaign-runs/?campaign=${id}`),
  })
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['campaign', id] })
    qc.invalidateQueries({ queryKey: ['runs', id] })
    qc.invalidateQueries({ queryKey: ['analysis', id] })
    qc.invalidateQueries({ queryKey: ['relationships', id] })
    qc.invalidateQueries({ queryKey: ['materials', id] })
    qc.invalidateQueries({ queryKey: ['checks', id] })
  }
  const [open, setOpen] = useState<string[] | null>(null)
  const c = campaign.data
  if (!c) return null
  const canWrite = canContribute(me, c.group)
  const allRuns = runs.data ?? []
  const done = allRuns.filter((r) => r.status === 'done').length
  const failed = allRuns.filter((r) => r.status === 'failed').length
  // only the section you are working on is open: setup for a new screen, the runs afterwards
  const opened = open ?? [c.variables.length ? 'runs' : 'setup']
  const toggle = (k: string) => setOpen(opened.includes(k) ? opened.filter((x) => x !== k) : [...opened, k])
  return (
    <Stack>
      <div>
        <Anchor component={Link} to="/screening" size="sm">
          Screening
        </Anchor>
        <Group justify="space-between">
          <Title order={2}>{c.title || 'Untitled screening'}</Title>
          <Group>
            <Badge variant="outline">{EQUIPMENT.find((e) => e.value === c.equipment)?.label}</Badge>
            <Select
              data={['design', 'running', 'completed', 'archived']}
              value={c.status}
              disabled={!canWrite}
              w={130}
              onChange={async (s) => {
                await patch(`/api/campaigns/${id}/`, { status: s })
                refresh()
              }}
            />
          </Group>
        </Group>
        <Text c="dimmed">{c.objective}</Text>
        {c.source_experiment && (
          <Anchor component={Link} to={`/eln/${c.source_experiment}`} size="sm">Screening of a lab-book reaction: open the source entry</Anchor>
        )}
        <CampaignProjectFields group={c.group} project={c.project} exploratory={!!c.exploratory} disabled={!canWrite}
          onChange={async (changes) => {
            try {
              await patch(`/api/campaigns/${id}/`, changes)
            } catch (err) {
              notifyError(err)
            }
            refresh()
          }} />
        {c.project && <TasksAbout campaign={c.id} />}
      </div>
      <SummaryStrip c={c} runs={allRuns} />
      {(c.reaction_display || c.reaction_smiles) && (
        <Section id="scheme" title="Reaction scheme" summary="the reaction being screened" open={opened} toggle={toggle}>
          <ReactionScheme smiles={c.reaction_display || c.reaction_smiles} />
        </Section>
      )}
      <Section id="setup" title="Variables & goals" summary={`${c.variables.length} variables · ${c.responses.length} responses${c.variables.length ? `: ${c.variables.map((v) => v.name).join(', ')}` : ''}`} open={opened} toggle={toggle}>
        <Setup c={c} canWrite={canWrite} onChange={refresh} />
      </Section>
      <Section id="design" title="Design" summary={allRuns.length ? `${allRuns.length} runs planned; add more or start over` : 'generate the runs: factorial, Latin hypercube, centre points…'} open={opened} toggle={toggle}>
        <Design c={c} canWrite={canWrite} onChange={refresh} />
      </Section>
      <Section id="runs" title="Runs" summary={`${done} of ${allRuns.length} done${failed ? ` · ${failed} failed` : ''}`} open={opened} toggle={toggle}>
        <Runs c={c} runs={allRuns} canWrite={canWrite} onChange={refresh} />
      </Section>
      {c.equipment === 'hte_plate' && (
        <Section id="plate" title="Plate map" summary="results on the plate layout" open={opened} toggle={toggle}>
          <PlateMap c={c} runs={allRuns} />
        </Section>
      )}
      <Section id="analysis" title="Analysis" summary={done >= 3 ? 'effects, interactions and models from the results' : 'needs at least 3 finished runs'} open={opened} toggle={toggle}>
        <Analysis c={c} />
      </Section>
      <Section id="next" title="What next?" summary="suggested next experiments (Bayesian optimisation)" open={opened} toggle={toggle}>
        <Next c={c} canWrite={canWrite} onChange={refresh} />
      </Section>
      {c.source_experiment && (
        <Section id="materials" title="Materials" summary="how much of each reagent the screen needs, and what is in stock" open={opened} toggle={toggle}>
          <MaterialsPanel c={c} />
        </Section>
      )}
      <Section id="robot" title="Robot export" summary="worklists for liquid handlers" open={opened} toggle={toggle}>
        <RobotExport c={c} />
      </Section>
      <Section id="links" title="Relationships" summary="linked experiments and campaigns" open={opened} toggle={toggle}>
        <Relationships c={c} />
      </Section>
    </Stack>
  )
}

// --- compact layout ----------------------------------------------------------------------

function Section({ id, title, summary, open, toggle, children }: { id: string; title: string; summary: string; open: string[]; toggle: (k: string) => void; children: ReactNode }) {
  const isOpen = open.includes(id)
  return (
    <Card withBorder padding={0}>
      <UnstyledButton onClick={() => toggle(id)} px="md" py="sm" w="100%" aria-expanded={isOpen}>
        <Group justify="space-between" wrap="nowrap" gap="sm">
          <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
            <IconChevronRight size={16} style={{ transform: isOpen ? 'rotate(90deg)' : undefined, transition: 'transform 150ms', flexShrink: 0 }} />
            <Text fw={600} style={{ flexShrink: 0 }}>{title}</Text>
            {!isOpen && <Text size="sm" c="dimmed" style={{ wordBreak: 'break-word' }}>{summary}</Text>}
          </Group>
        </Group>
      </UnstyledButton>
      {isOpen && <div style={{ padding: '0 var(--mantine-spacing-md) var(--mantine-spacing-md)' }}>{children}</div>}
    </Card>
  )
}

function SummaryStrip({ c, runs }: { c: Campaign; runs: Run[] }) {
  const done = runs.filter((r) => r.status === 'done')
  const main = c.responses[0]
  const vals = main ? done.map((r) => ({ r, v: r.results[main.id] })).filter((x) => typeof x.v === 'number') : []
  const best = vals.length ? vals.reduce((a, b) => ((main.goal === 'minimize' ? b.v < a.v : b.v > a.v) ? b : a)) : null
  const pct = runs.length ? Math.round((done.length / runs.length) * 100) : 0
  return (
    <Group gap="xs" wrap="wrap">
      <Badge size="lg" variant="light" color="gray" style={{ textTransform: 'none' }}>{done.length}/{runs.length} runs done ({pct}%)</Badge>
      {c.variables.map((v) => (
        <Badge key={v.id} size="lg" variant="outline" color="gray" style={{ textTransform: 'none', fontWeight: 500 }}>
          {v.name}: {v.kind === 'continuous' ? `${v.low}–${v.high} ${v.unit}` : `${v.levels.length} levels`}
        </Badge>
      ))}
      {best && (
        <Tooltip label={Object.entries(best.r.factors).map(([k, val]) => `${c.variables.find((x) => x.id === k)?.name ?? k}: ${val}`).join(' · ')} multiline maw={360}>
          <Badge size="lg" color="teal" variant="light" style={{ textTransform: 'none' }}>best {main.name} {fmt(best.v, 3)}{main.unit ? ` ${main.unit}` : ''} (run {best.r.index})</Badge>
        </Tooltip>
      )}
    </Group>
  )
}

// --- setup -------------------------------------------------------------------------------

function Setup({ c, canWrite, onChange }: { c: Campaign; canWrite: boolean; onChange: () => void }) {
  const [v, setV] = useState({ name: '', kind: 'continuous' as Variable['kind'], unit: '', low: '' as number | '', high: '' as number | '', levels: [] as string[] })
  const [r, setR] = useState({ name: 'Yield', unit: '%', goal: 'maximize' as ResponseDef['goal'], target: '' as number | '', weight: 1 })
  const [addingVar, setAddingVar] = useState(c.variables.length === 0)
  const [addingResp, setAddingResp] = useState(c.responses.length === 0)
  const addVar = useMutation({
    mutationFn: () =>
      post('/api/campaign-variables/', {
        campaign: c.id,
        ...v,
        low: v.low === '' ? null : v.low,
        high: v.high === '' ? null : v.high,
        levels: v.kind === 'discrete' ? v.levels.map(Number) : v.levels,
        position: c.variables.length,
      }),
    onSuccess: () => {
      setV({ ...v, name: '', unit: '', low: '', high: '', levels: [] })
      onChange()
    },
    onError: notifyError,
  })
  const addResp = useMutation({
    mutationFn: () => post('/api/campaign-responses/', { campaign: c.id, ...r, target: r.target === '' ? null : r.target, position: c.responses.length }),
    onSuccess: () => {
      setR({ ...r, name: '', unit: '' })
      onChange()
    },
    onError: notifyError,
  })
  const remove = useMutation({
    mutationFn: (path: string) => del(path),
    onSuccess: onChange,
    onError: notifyError,
  })
  return (
    <Grid>
      <Grid.Col span={{ base: 12, md: 7 }}>
        <Card withBorder>
          <Text fw={600}>Variables (what you change)</Text>
          <Text size="xs" c="dimmed" mb="xs">
            Continuous: a range (temperature, time, loading). Discrete: fixed numbers (equivalents 1, 1.5, 2).
            Categorical: choices (solvent, base, ligand, catalyst batch).
          </Text>
          <Table>
            <Table.Tbody>
              {c.variables.map((x) => (
                <Table.Tr key={x.id}>
                  <Table.Td fw={500}>{x.name}</Table.Td>
                  <Table.Td>
                    <Badge variant="light" size="sm">
                      {x.kind}
                    </Badge>
                  </Table.Td>
                  <Table.Td>
                    {x.kind === 'continuous' ? `${x.low} – ${x.high} ${x.unit}` : `${x.levels.join(', ')} ${x.unit}`}
                  </Table.Td>
                  <Table.Td>
                    {canWrite && (
                      <ActionIcon variant="subtle" color="red" onClick={() => remove.mutate(`/api/campaign-variables/${x.id}/`)}>
                        ×
                      </ActionIcon>
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          {canWrite && !addingVar && <Button mt="xs" size="xs" variant="subtle" leftSection={<IconPlus size={14} />} onClick={() => setAddingVar(true)}>Add variable</Button>}
          <Collapse in={canWrite && addingVar}>
            <Stack mt="sm" gap="xs">
              <Group grow align="end">
                <TextInput label="Name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="Temperature" />
                <Select label="Type" data={['continuous', 'discrete', 'categorical']} value={v.kind} onChange={(k) => k && setV({ ...v, kind: k as Variable['kind'] })} />
                <TextInput label="Unit" value={v.unit} onChange={(e) => setV({ ...v, unit: e.target.value })} placeholder="°C" />
              </Group>
              {v.kind === 'continuous' ? (
                <Group grow>
                  <NumberInput label="Low" value={v.low} onChange={(x) => setV({ ...v, low: x === '' ? '' : Number(x) })} />
                  <NumberInput label="High" value={v.high} onChange={(x) => setV({ ...v, high: x === '' ? '' : Number(x) })} />
                </Group>
              ) : (
                <TagsInput label="Levels (Enter after each)" value={v.levels} onChange={(levels) => setV({ ...v, levels })} placeholder={v.kind === 'discrete' ? '1, 1.5, 2' : 'THF, toluene, DMF'} />
              )}
              <Group gap="xs">
                <Button size="xs" onClick={() => addVar.mutate()} disabled={!v.name}>Add variable</Button>
                <Button size="xs" variant="subtle" color="gray" onClick={() => setAddingVar(false)}>Done</Button>
              </Group>
            </Stack>
          </Collapse>
        </Card>
      </Grid.Col>
      <Grid.Col span={{ base: 12, md: 5 }}>
        <Card withBorder>
          <Text fw={600}>Responses (what you measure)</Text>
          <Text size="xs" c="dimmed" mb="xs">
            Several goals are combined (weighted desirability): e.g. maximise yield, minimise cost or E-factor,
            hit a target ee.
          </Text>
          <Table>
            <Table.Tbody>
              {c.responses.map((x) => (
                <Table.Tr key={x.id}>
                  <Table.Td fw={500}>
                    {x.name} {x.unit && `(${x.unit})`}
                  </Table.Td>
                  <Table.Td>
                    {x.goal}
                    {x.goal === 'target' && ` ${x.target}`}
                  </Table.Td>
                  <Table.Td>×{x.weight}</Table.Td>
                  <Table.Td>
                    {canWrite && (
                      <ActionIcon variant="subtle" color="red" onClick={() => remove.mutate(`/api/campaign-responses/${x.id}/`)}>
                        ×
                      </ActionIcon>
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          {canWrite && !addingResp && <Button mt="xs" size="xs" variant="subtle" leftSection={<IconPlus size={14} />} onClick={() => setAddingResp(true)}>Add response</Button>}
          <Collapse in={canWrite && addingResp}>
            <Stack mt="sm" gap="xs">
              <Group grow>
                <TextInput label="Name" value={r.name} onChange={(e) => setR({ ...r, name: e.target.value })} />
                <TextInput label="Unit" value={r.unit} onChange={(e) => setR({ ...r, unit: e.target.value })} />
              </Group>
              <Group grow>
                <Select label="Goal" data={['maximize', 'minimize', 'target', 'monitor']} value={r.goal} onChange={(g) => g && setR({ ...r, goal: g as ResponseDef['goal'] })} />
                {r.goal === 'target' && <NumberInput label="Target" value={r.target} onChange={(x) => setR({ ...r, target: x === '' ? '' : Number(x) })} />}
                <NumberInput label="Weight" min={0.1} step={0.5} value={r.weight} onChange={(x) => setR({ ...r, weight: Number(x) || 1 })} />
              </Group>
              <Group gap="xs">
                <Button size="xs" onClick={() => addResp.mutate()} disabled={!r.name}>Add response</Button>
                <Button size="xs" variant="subtle" color="gray" onClick={() => setAddingResp(false)}>Done</Button>
              </Group>
            </Stack>
          </Collapse>
        </Card>
      </Grid.Col>
    </Grid>
  )
}

// --- design ------------------------------------------------------------------------------

const DESIGNS = [
  { value: 'full_factorial', label: 'Full factorial', help: 'Every combination. Best for 2–3 variables.' },
  { value: 'latin_hypercube', label: 'Latin hypercube', help: 'Space-filling first screen; scales to many variables.' },
  { value: 'center_points', label: 'Centre points', help: 'Replicates at the centre: measures noise and curvature.' },
  { value: 'ofat', label: 'One factor at a time', help: 'Classical scan around the centre (misses interactions).' },
  { value: 'random', label: 'Random', help: 'Random points in the space.' },
]

function Design({ c, canWrite, onChange }: { c: Campaign; canWrite: boolean; onChange: () => void }) {
  const [d, setD] = useState({ design: 'full_factorial', n: 12, levels: 3, replace: false })
  const nLevels = c.variables.reduce((acc, v) => acc * (v.kind === 'continuous' ? d.levels : v.levels.length || 1), 1)
  const gen = useMutation({
    mutationFn: () => post<Run[]>(`/api/campaigns/${c.id}/generate/`, d),
    onSuccess: (runs) => {
      notifyOk(`${runs.length} runs in the plan`)
      onChange()
    },
    onError: notifyError,
  })
  if (!c.variables.length) return <Alert>Add variables first.</Alert>
  return (
    <Card withBorder maw={700}>
      <Stack>
        <SegmentedControl fullWidth value={d.design} onChange={(x) => setD({ ...d, design: x })} data={DESIGNS.map(({ value, label }) => ({ value, label }))} />
        <Text size="sm">{DESIGNS.find((x) => x.value === d.design)?.help}</Text>
        <Group grow>
          {['full_factorial', 'ofat'].includes(d.design) ? (
            <NumberInput label="Levels per continuous variable" min={2} max={11} value={d.levels} onChange={(x) => setD({ ...d, levels: Number(x) || 3 })} />
          ) : (
            <NumberInput label="Number of runs" min={1} max={2000} value={d.n} onChange={(x) => setD({ ...d, n: Number(x) || 1 })} />
          )}
        </Group>
        {d.design === 'full_factorial' && <Text size="sm">This makes <b>{nLevels}</b> runs{c.equipment === 'hte_plate' && ` (${Math.ceil(nLevels / c.plate_format)} plate(s) of ${c.plate_format})`}.</Text>}
        <Checkbox label="Replace runs that are still planned" checked={d.replace} onChange={(e) => setD({ ...d, replace: e.currentTarget.checked })} />
        <Button disabled={!canWrite} onClick={() => gen.mutate()} loading={gen.isPending}>
          Generate runs
        </Button>
        <Text size="xs" c="dimmed">
          Run order is randomised to avoid drifts (e.g. catalyst ageing) being mistaken for effects.
        </Text>
      </Stack>
    </Card>
  )
}

// --- runs --------------------------------------------------------------------------------

function factorLabel(_v: Variable, val: string | number | undefined) {
  if (val === undefined || val === null) return ''
  return typeof val === 'number' ? `${fmt(val, 3)}` : String(val)
}

function Runs({ c, runs, canWrite, onChange }: { c: Campaign; runs: Run[]; canWrite: boolean; onChange: () => void }) {
  // results are colour-scaled per response (green = better for that goal), so the good runs stand out
  const [order, setOrder] = useState('run')
  // only finished runs count: a failed or skipped run with a stray value must not rank as best
  const done = runs.filter((x) => x.status === 'done')
  const ranges = Object.fromEntries(c.responses.map((r) => {
    const vals = done.map((x) => x.results[r.id]).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    return [r.id, vals.length ? [Math.min(...vals), Math.max(...vals)] : null]
  }))
  const score = (r: ResponseDef, v: number | undefined) => {
    const range = ranges[r.id]
    if (v === undefined || !range || range[1] === range[0]) return null
    const t = (v - range[0]) / (range[1] - range[0])
    if (r.goal === 'minimize') return 1 - t
    if (r.goal === 'target' && r.target != null) return 1 - Math.min(1, Math.abs(v - r.target) / Math.max(Math.abs(range[1] - r.target), Math.abs(range[0] - r.target), 1e-9))
    if (r.goal === 'monitor') return null
    return t
  }
  const heat = (r: ResponseDef, v: number | undefined) => {
    const t = score(r, v)
    return t === null ? undefined : { background: `rgba(52, 199, 89, ${(0.06 + 0.5 * t * t).toFixed(3)})` }
  }
  const checks = useQuery({
    queryKey: ['checks', c.id],
    queryFn: () => api<Checks>(`/api/campaigns/${c.id}/checks/`),
    enabled: c.responses.length > 0 && runs.length > 0,
  })
  const issueAt = new Map<string, Issue[]>()
  for (const i of checks.data?.issues ?? []) {
    const k = `${i.run}:${i.response}`
    issueAt.set(k, [...(issueAt.get(k) ?? []), i])
  }
  const [pasting, setPasting] = useState(false)
  const [showIssues, setShowIssues] = useState(false)
  const bulk = useMutation({
    mutationFn: (rows: ReturnType<typeof rowsFromCellPaste>['rows']) => post<BulkResult>(`/api/campaigns/${c.id}/bulk-results/`, { rows }),
    onSuccess: (r) => {
      const bad = r.issues.filter((i) => i.level === 'error').length
      notifyOk(`${r.updated} runs updated${r.errors.length ? ` · ${r.errors.length} cells not read` : ''}${bad ? ` · ${bad} impossible values (left out of the models)` : r.issues.length ? ` · ${r.issues.length} to check` : ''}`)
      onChange()
    },
    onError: notifyError,
  })
  // a block pasted into a result cell fills down the runs as shown and across the responses
  const pasteBlock = (runPos: number, respPos: number, text: string) => {
    const grid = parseGrid(text)
    if (grid.length < 2 && (grid[0]?.length ?? 0) < 2) return false // one value: normal paste
    const { rows, dropped } = rowsFromCellPaste(grid, ordered.map((r) => r.index), runPos, c.responses.map((r) => r.id), respPos)
    if (dropped) notifyError(new Error(`${dropped} pasted cells fall outside the table and were skipped.`))
    if (rows.length) bulk.mutate(rows)
    return true
  }
  const main = c.responses[0]
  const rank = (x: Run) => (x.status === 'done' && main ? score(main, x.results[main.id]) ?? -1 : -2)
  const ordered = order === 'best' && main
    ? [...runs].sort((a, b) => rank(b) - rank(a))
    : runs
  const save = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Partial<Run> }) => patch(`/api/campaign-runs/${id}/`, body),
    onSuccess: onChange,
    onError: notifyError,
  })
  const importCsv = useMutation({
    mutationFn: (file: File) => {
      const fd = new FormData()
      fd.append('file', file)
      return post<{ updated: number; errors: string[] }>(`/api/campaigns/${c.id}/import-results/`, fd)
    },
    onSuccess: (r) => {
      notifyOk(`${r.updated} runs updated${r.errors.length ? `; ${r.errors.length} problems: ${r.errors.slice(0, 3).join('; ')}` : ''}`)
      onChange()
    },
    onError: notifyError,
  })
  const toEntry = useMutation({
    mutationFn: (id: string) => post<{ id: string; code: string }>(`/api/campaign-runs/${id}/to-experiment/`),
    onSuccess: (r) => {
      notifyOk(`Lab-book entry ${r.code} created with this run's settings`)
      onChange()
    },
    onError: notifyError,
  })
  const addManual = useMutation({
    mutationFn: () => post('/api/campaign-runs/', { campaign: c.id, factors: Object.fromEntries(c.variables.map((v) => [v.id, v.kind === 'continuous' ? v.low : v.levels[0]])), source: 'manual' }),
    onSuccess: onChange,
    onError: notifyError,
  })
  return (
    <Stack>
      <Group>
        <Button component="a" href={`/api/campaigns/${c.id}/export/`} variant="default">
          Export CSV (robot / Excel)
        </Button>
        {canWrite && (
          <>
            <FileButton onChange={(f) => f && importCsv.mutate(f)} accept=".csv,text/csv">
              {(props) => (
                <Button {...props} variant="default" loading={importCsv.isPending}>
                  Import results CSV
                </Button>
              )}
            </FileButton>
            <Button variant="default" onClick={() => setPasting(true)} disabled={!c.responses.length}>
              Paste from Excel
            </Button>
            <Button variant="subtle" onClick={() => addManual.mutate()}>
              Add manual run
            </Button>
          </>
        )}
        <Text size="xs" c="dimmed">
          Tip: copy a column of results in Excel and paste it into the first result cell; it fills down. A CSV needs a <code>run</code> (or <code>well</code>) column plus one column per response.
        </Text>
        {c.responses.length > 0 && (
          <SegmentedControl size="xs" ml="auto" value={order} onChange={setOrder}
            data={[{ value: 'run', label: 'Run order' }, { value: 'best', label: `Best ${c.responses[0].name} first` }]} />
        )}
      </Group>
      {canWrite && <PasteDialog c={c} opened={pasting} onClose={() => setPasting(false)} onSaved={onChange} />}
      {!!checks.data?.issues.length && (
        <Alert
          color={checks.data.errors ? 'red' : 'yellow'}
          py={6}
          title={
            <UnstyledButton onClick={() => setShowIssues((x) => !x)} fz="sm" fw={600}>
              {checks.data.errors ? `${checks.data.errors} impossible value${checks.data.errors > 1 ? 's' : ''} (left out of the models)` : ''}
              {checks.data.errors && checks.data.warnings ? ' · ' : ''}
              {checks.data.warnings ? `${checks.data.warnings} to check` : ''}
              <Text span size="xs" c="dimmed" ml={6}>{showIssues ? 'hide' : 'show'}</Text>
            </UnstyledButton>
          }
        >
          <Collapse in={showIssues}>
            <List size="xs" spacing={2}>
              {checks.data.issues.map((i, k) => (
                <List.Item key={k}>
                  <Badge size="xs" color={i.level === 'error' ? 'red' : 'yellow'} mr={6}>{i.level === 'error' ? 'impossible' : 'check'}</Badge>
                  Run {i.run}: {i.message}
                </List.Item>
              ))}
            </List>
          </Collapse>
        </Alert>
      )}
      <ScrollArea>
        <Table striped withColumnBorders fz="sm" miw={700}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>#</Table.Th>
              {c.equipment === 'hte_plate' && <Table.Th>Well</Table.Th>}
              {c.variables.map((v) => (
                <Table.Th key={v.id}>
                  {v.name} {v.unit && <Text span size="xs" c="dimmed">({v.unit})</Text>}
                </Table.Th>
              ))}
              {c.responses.map((r) => (
                <Table.Th key={r.id} bg="var(--mantine-color-blue-light)">
                  {r.name} {r.unit && <Text span size="xs">({r.unit})</Text>}
                </Table.Th>
              ))}
              <Table.Th>Status</Table.Th>
              <Table.Th>Lots / notes</Table.Th>
              {c.source_experiment && <Table.Th>Lab book</Table.Th>}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {ordered.map((run, runPos) => (
              <Table.Tr key={run.id} opacity={run.status === 'skipped' ? 0.5 : 1}>
                <Table.Td>
                  {run.index}
                  {run.source === 'suggestion' && (
                    <Tooltip label={run.notes}>
                      <Badge size="xs" color="grape" ml={4}>
                        AI
                      </Badge>
                    </Tooltip>
                  )}
                </Table.Td>
                {c.equipment === 'hte_plate' && (
                  <Table.Td>
                    {run.plate && run.plate > 1 ? `P${run.plate}:` : ''}
                    {run.well}
                  </Table.Td>
                )}
                {c.variables.map((v) => (
                  <Table.Td key={v.id}>{factorLabel(v, run.factors[v.id])}</Table.Td>
                ))}
                {c.responses.map((r, respPos) => (
                  <Table.Td key={r.id} style={{ ...heat(r, run.results[r.id]), ...issueStyle(issueAt.get(`${run.index}:${r.id}`)) }}>
                    <ResultCell
                      value={run.results[r.id]}
                      disabled={!canWrite}
                      issues={issueAt.get(`${run.index}:${r.id}`)}
                      onPasteBlock={(text) => pasteBlock(runPos, respPos, text)}
                      onSave={(val) => {
                        const results = { ...run.results }
                        if (val === null) delete results[r.id]
                        else results[r.id] = val
                        save.mutate({ id: run.id, body: { results } })
                      }}
                    />
                  </Table.Td>
                ))}
                <Table.Td>
                  <Select
                    size="xs"
                    w={110}
                    data={['planned', 'running', 'done', 'failed', 'skipped']}
                    value={run.status}
                    disabled={!canWrite}
                    onChange={(s) => s && save.mutate({ id: run.id, body: { status: s as Run['status'] } })}
                    renderOption={({ option }) => <StatusBadge status={option.value} />}
                  />
                  {run.status === 'failed' && (
                    <FailureReason run={run} disabled={!canWrite} onSave={(failure_reason) => save.mutate({ id: run.id, body: { failure_reason } })} />
                  )}
                </Table.Td>
                <Table.Td>
                  <NotesCell run={run} disabled={!canWrite} onSave={(body) => save.mutate({ id: run.id, body })} />
                </Table.Td>
                {c.source_experiment && (
                  <Table.Td>
                    {run.experiment ? (
                      <ExperimentPreview id={run.experiment}><Anchor component={Link} to={`/eln/${run.experiment}`} size="xs" ff="ui-monospace, Menlo, monospace">{run.experiment_code}</Anchor></ExperimentPreview>
                    ) : canWrite ? (
                      <Button size="compact-xs" variant="subtle" onClick={() => toEntry.mutate(run.id)}>→ entry</Button>
                    ) : null}
                  </Table.Td>
                )}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </ScrollArea>
      {runs.length === 0 && <Text c="dimmed">No runs yet. Generate a design first.</Text>}
    </Stack>
  )
}

function issueStyle(issues: Issue[] | undefined) {
  if (!issues?.length) return undefined
  const err = issues.some((i) => i.level === 'error')
  return { boxShadow: `inset 0 0 0 2px var(--mantine-color-${err ? 'red' : 'yellow'}-6)` }
}

function ResultCell({ value, disabled, issues, onPasteBlock, onSave }: { value: number | undefined; disabled: boolean; issues?: Issue[]; onPasteBlock?: (text: string) => boolean; onSave: (v: number | null) => void }) {
  const [v, setV] = useState<string | number>(value ?? '')
  useEffect(() => setV(value ?? ''), [value])
  const cell = disabled ? <>{fmt(value)}</> : (
    <NumberInput
      onPaste={(e) => {
        if (onPasteBlock?.(e.clipboardData.getData('text'))) e.preventDefault()
      }}
      size="xs"
      w={90}
      hideControls
      value={v}
      onChange={setV}
      onBlur={() => {
        const n = Number(v)
        const next = v === '' || !Number.isFinite(n) ? null : n
        if (next !== (value ?? null)) onSave(next)
      }}
    />
  )
  if (!issues?.length) return cell
  return (
    <Tooltip label={issues.map((i) => i.message).join(' · ')} multiline w={280} withArrow>
      <div>{cell}</div>
    </Tooltip>
  )
}

// failed runs are data: the models count them as the worst result, and the reason is kept
const FAILURE_REASONS = ['No conversion', 'Decomposition', 'Insoluble / heterogeneous', 'Exotherm / unsafe', 'Side product only', 'Set-up error']

function FailureReason({ run, disabled, onSave }: { run: Run; disabled: boolean; onSave: (reason: string) => void }) {
  const [v, setV] = useState(run.failure_reason)
  useEffect(() => setV(run.failure_reason), [run.failure_reason])
  if (disabled) return run.failure_reason ? <Text size="xs" c="red">{run.failure_reason}</Text> : null
  const commit = (x: string) => x.trim() !== run.failure_reason && onSave(x.trim().slice(0, 255))
  return (
    <Autocomplete
      size="xs"
      w={110}
      mt={4}
      placeholder="Why?"
      data={FAILURE_REASONS}
      value={v}
      onChange={setV}
      onOptionSubmit={(x) => { setV(x); commit(x) }}
      onBlur={() => commit(v)}
      error={!run.failure_reason}
    />
  )
}

function NotesCell({ run, disabled, onSave }: { run: Run; disabled: boolean; onSave: (b: Partial<Run>) => void }) {
  const [lots, setLots] = useState(run.lots)
  const [notes, setNotes] = useState(run.notes)
  useEffect(() => {
    setLots(run.lots)
    setNotes(run.notes)
  }, [run])
  if (disabled) return <Text size="xs">{[...run.lots, run.notes].filter(Boolean).join(' · ')}</Text>
  return (
    <Group gap={4} wrap="nowrap">
      <TagsInput size="xs" w={150} placeholder="Lot barcodes" value={lots} onChange={(l) => { setLots(l); onSave({ lots: l }) }} />
      <TextInput size="xs" w={160} placeholder="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== run.notes && onSave({ notes })} />
    </Group>
  )
}

// --- plate map ---------------------------------------------------------------------------

function PlateMap({ c, runs }: { c: Campaign; runs: Run[] }) {
  const [resp, setResp] = useState<string | null>(c.responses[0]?.id ?? null)
  const [plate, setPlate] = useState('1')
  const plates = [...new Set(runs.map((r) => r.plate ?? 1))].sort()
  const [rows, cols] = PLATE_SHAPES[c.plate_format] ?? [8, 12]
  const byWell = new Map(runs.filter((r) => String(r.plate ?? 1) === plate).map((r) => [r.well, r]))
  const vals = runs
    .filter((r) => r.status === 'done')
    .map((r) => (resp ? r.results[resp] : undefined))
    .filter((x): x is number => typeof x === 'number' && Number.isFinite(x))
  const lo = Math.min(...vals)
  const hi = Math.max(...vals)
  return (
    <Stack>
      <Group>
        <Select label="Colour by" data={c.responses.map((r) => ({ value: r.id, label: r.name }))} value={resp} onChange={setResp} />
        {plates.length > 1 && <Select label="Plate" data={plates.map(String)} value={plate} onChange={(p) => p && setPlate(p)} w={100} />}
      </Group>
      <ScrollArea>
        <table style={{ borderCollapse: 'separate', borderSpacing: 3 }}>
          <thead>
            <tr>
              <th />
              {Array.from({ length: cols }, (_, i) => (
                <th key={i}>
                  <Text size="xs">{i + 1}</Text>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rows }, (_, r) => (
              <tr key={r}>
                <th>
                  <Text size="xs">{String.fromCharCode(65 + r)}</Text>
                </th>
                {Array.from({ length: cols }, (_, ci) => {
                  const name = `${String.fromCharCode(65 + r)}${ci + 1}`
                  const run = byWell.get(name)
                  const val = run && resp ? run.results[resp] : undefined
                  const t = val === undefined || hi === lo ? null : (val - lo) / (hi - lo)
                  return (
                    <td key={ci}>
                      <Tooltip
                        label={
                          run
                            ? `${name} · run ${run.index}: ` +
                              c.variables.map((v) => `${v.name}=${factorLabel(v, run.factors[v.id])}`).join(', ') +
                              (val !== undefined ? ` → ${fmt(val)}` : '')
                            : name
                        }
                      >
                        <div
                          style={{
                            width: 44,
                            height: 34,
                            borderRadius: 17,
                            display: 'grid',
                            placeItems: 'center',
                            fontSize: 11,
                            border: '1px solid var(--mantine-color-default-border)',
                            background: !run
                              ? 'transparent'
                              : t === null
                                ? 'var(--mantine-color-gray-light)'
                                : `hsl(${220 - 180 * t} 70% ${55 + 10 * (1 - t)}%)`,
                            color: t !== null ? 'white' : undefined,
                          }}
                        >
                          {val !== undefined ? fmt(val, 0) : run ? run.index : ''}
                        </div>
                      </Tooltip>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollArea>
    </Stack>
  )
}

// --- analysis ----------------------------------------------------------------------------

function Analysis({ c }: { c: Campaign }) {
  const a = useQuery({
    queryKey: ['analysis', c.id],
    queryFn: () => api<{ responses: ResponseAnalysis[]; counts: Record<string, number> }>(`/api/campaigns/${c.id}/analysis/`),
  })
  const [layer, setLayer] = useState('plain')
  if (!a.data) return null
  if (!c.responses.length) return <Alert>Define at least one response.</Alert>
  return (
    <Stack>
      <Group>
        <SegmentedControl
          value={layer}
          onChange={setLayer}
          data={[
            { value: 'plain', label: 'Plain language' },
            { value: 'expert', label: 'Expert details' },
          ]}
        />
        <Text size="sm" c="dimmed">
          {a.data.counts.done} done · {a.data.counts.planned} planned · {a.data.counts.failed} failed
        </Text>
      </Group>
      {a.data.responses.map((r) => (
        <ResponseCard key={r.response} r={r} c={c} layer={layer} />
      ))}
    </Stack>
  )
}

/** Every finished run in run order (bars) and the best result up to it (step line). */
function ProgressChart({ r, unit }: { r: ResponseAnalysis; unit: string }) {
  const pts = (r as ResponseAnalysis & { progress?: ProgressPoint[] }).progress ?? []
  if (pts.length < 2) return null
  // a failed run has no bar (its value is not a measurement) and is marked ✗ on the axis
  const data = pts.map((p) => ({
    run: p.failed ? `#${p.run} ✗` : `#${p.run}`,
    result: p.value !== null && !p.improved ? p.value : null,
    'new best': p.value !== null && p.improved ? p.value : null,
    'best so far': p.best,
  }))
  const failed = pts.filter((p) => p.failed).length
  return (
    <div style={{ marginBottom: 'var(--mantine-spacing-md)' }}>
      <Text size="sm" fw={600}>
        Progress: each finished run and the best {r.name} so far
      </Text>
      <CompositeChart
        h={220}
        data={data}
        dataKey="run"
        curveType="stepAfter"
        connectNulls
        withLegend
        legendProps={{ verticalAlign: 'bottom', height: 30 }}
        maxBarWidth={18}
        unit={unit ? ` ${unit}` : undefined}
        barProps={{ stackId: 'run' }}
        series={[
          { name: 'result', type: 'bar', color: 'blue.3' },
          { name: 'new best', type: 'bar', color: 'teal.6' },
          { name: 'best so far', type: 'line', color: 'teal.8' },
        ]}
        valueFormatter={(v) => fmt(v, 3)}
      />
      {failed > 0 && (
        <Text size="xs" c="dimmed">
          ✗ = failed run ({failed}): no bar, but the models count it as the worst result.
        </Text>
      )}
    </div>
  )
}

function ResponseCard({ r, c, layer }: { r: ResponseAnalysis; c: Campaign; layer: string }) {
  const unit = c.responses.find((x) => x.id === r.response)?.unit ?? ''
  const varName = (id: string) => c.variables.find((v) => v.id === id)?.name ?? id
  return (
    <Card withBorder>
      <Title order={4} mb="xs">
        {r.name}
      </Title>
      <List spacing={4} mb="md">
        {r.plain.map((p, i) => (
          <List.Item key={i}>
            <Text size="sm">{p}</Text>
          </List.Item>
        ))}
      </List>
      {r.observed && (
        <Text size="sm" mb="md">
          Best run: <b>{fmt(r.observed.best_value)} {unit}</b> at{' '}
          {Object.entries(r.observed.best_factors)
            .map(([k, v]) => `${varName(k)} = ${typeof v === 'number' ? fmt(v) : v}`)
            .join(', ')}
        </Text>
      )}
      <ProgressChart r={r} unit={unit} />
      {r.importance && (
        <SimpleGrid cols={{ base: 1, md: 2 }} mb="md">
          <div>
            <Text size="sm" fw={600}>
              What matters most (swing of {r.name} across each variable's range)
            </Text>
            <BarChart
              h={60 + 40 * r.importance.length}
              data={r.importance.map((i) => ({ variable: i.name, swing: i.swing }))}
              dataKey="variable"
              orientation="vertical"
              series={[{ name: 'swing', color: 'blue.6', label: `Δ ${unit}` }]}
              yAxisProps={{ width: 110 }}
            />
          </div>
          <div>
            <Text size="sm" fw={600}>
              Model check: predicted vs measured
            </Text>
            {r.model && (
              <ScatterChart
                h={240}
                data={[
                  { color: 'teal.6', name: 'runs', data: r.model.residuals.filter((p) => !(p as Residual).failed).map((p) => ({ measured: p.observed, predicted: p.predicted })) },
                  { color: 'red.6', name: 'failed runs (worst result)', data: r.model.residuals.filter((p) => (p as Residual).failed).map((p) => ({ measured: p.observed, predicted: p.predicted })) },
                ].filter((d) => d.data.length)}
                dataKey={{ x: 'measured', y: 'predicted' }}
                xAxisLabel="measured"
                yAxisLabel="predicted"
              />
            )}
          </div>
        </SimpleGrid>
      )}
      {r.importance && (
        <SimpleGrid cols={{ base: 1, md: 2, lg: 3 }}>
          {r.importance.map((imp) => (
            <Card key={imp.variable} withBorder padding="xs">
              <Text size="sm" fw={600}>
                {imp.name}: best at {typeof imp.best_at === 'number' ? fmt(imp.best_at) : imp.best_at}
              </Text>
              {imp.curve ? (
                <EffectLine imp={imp} effects={r.main_effects?.find((m) => m.variable === imp.variable)} unit={unit} />
              ) : (
                <BarChart
                  h={160}
                  data={Object.entries(imp.levels ?? {}).map(([level, y]) => ({ level, predicted: y, observed: r.main_effects?.find((m) => m.variable === imp.variable)?.points.find((p) => String(p.x) === level)?.mean }))}
                  dataKey="level"
                  series={[
                    { name: 'predicted', color: 'blue.6' },
                    { name: 'observed', color: 'gray.5' },
                  ]}
                />
              )}
            </Card>
          ))}
        </SimpleGrid>
      )}
      {layer === 'expert' && r.model && (
        <Accordion mt="md" defaultValue="model">
          <Accordion.Item value="model">
            <Accordion.Control>
              Model: {r.model.order} · R² {fmt(r.model.metrics.r2)} · adj. R² {fmt(r.model.metrics.r2_adj)} · Q² (LOO) {fmt(r.model.metrics.q2)} · RMSE {fmt(r.model.metrics.rmse)} · {r.model.metrics.residual_dof} residual d.o.f.
            </Accordion.Control>
            <Accordion.Panel>
              <Text size="xs" c="dimmed" mb="xs">
                Numeric variables coded to [−1, +1]; categorical levels relative to the first level. |t| ≥ 2 marked as likely real.
              </Text>
              <Table fz="sm">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Term</Table.Th>
                    <Table.Th>Coefficient</Table.Th>
                    <Table.Th>Std. error</Table.Th>
                    <Table.Th>t</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {r.model.terms.map((t) => (
                    <Table.Tr key={t.term} fw={t.significant ? 600 : undefined}>
                      <Table.Td>{t.term}</Table.Td>
                      <Table.Td>{fmt(t.coef, 4)}</Table.Td>
                      <Table.Td>{fmt(t.se, 4)}</Table.Td>
                      <Table.Td>{fmt(t.t, 2)}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Accordion.Panel>
          </Accordion.Item>
        </Accordion>
      )}
    </Card>
  )
}

function EffectLine({
  imp,
  effects,
  unit,
}: {
  imp: NonNullable<ResponseAnalysis['importance']>[number]
  effects?: NonNullable<ResponseAnalysis['main_effects']>[number]
  unit: string
}) {
  const data = useMemo(() => {
    const rows: Record<string, number | undefined>[] = (imp.curve ?? []).map((p) => ({ x: p.x, model: p.y }))
    for (const p of effects?.points ?? []) rows.push({ x: Number(p.x), observed: p.mean })
    return rows.sort((a, b) => (a.x ?? 0) - (b.x ?? 0))
  }, [imp, effects])
  return (
    <LineChart
      h={170}
      data={data}
      dataKey="x"
      connectNulls
      series={[
        { name: 'model', color: 'blue.6', label: `model (${unit})` },
        { name: 'observed', color: 'orange.6', label: 'observed mean' },
      ]}
      curveType="monotone"
      withDots={false}
      xAxisProps={{ type: 'number', domain: ['dataMin', 'dataMax'] }}
    />
  )
}

// --- what next ---------------------------------------------------------------------------

function Next({ c, canWrite, onChange }: { c: Campaign; canWrite: boolean; onChange: () => void }) {
  const [k, setK] = useState(4)
  const [explore, setExplore] = useState(true)
  const [method, setMethod] = useState('model')
  const [sug, setSug] = useState<Sug[] | null>(null)
  const [seed, setSeed] = useState(0)
  const [added, setAdded] = useState(false)
  const [factors, setFactors] = useState<Record<string, string | number>>({})
  const [resp, setResp] = useState<string | null>(c.responses[0]?.id ?? null)
  const [pred, setPred] = useState<null | { prediction: number; interval95: number[] | null; extrapolation: boolean; warnings: string[]; near_failure?: string[] }>(null)
  const suggest = useMutation({
    // "Add to runs" repeats the request with the same seed, so exactly the shown runs are added
    mutationFn: ({ add, seed }: { add: boolean; seed: number }) =>
      post<{ suggestions: Sug[] }>(`/api/campaigns/${c.id}/suggest/`, { k, explore, add, method, seed }),
    onSuccess: (r, { add }) => {
      setSug(r.suggestions)
      setAdded(add)
      if (add) {
        notifyOk('Suggestions added to the run list')
        onChange()
      }
    },
    onError: notifyError,
  })
  const predict = useMutation({
    mutationFn: () => post<typeof pred>(`/api/campaigns/${c.id}/predict/`, { response: resp, factors }),
    onSuccess: setPred,
    onError: notifyError,
  })
  return (
    <Grid>
      <Grid.Col span={{ base: 12, md: 7 }}>
        <Card withBorder>
          <Text fw={600}>Suggested next runs</Text>
          <Text size="xs" c="dimmed" mb="sm">
            Picks diverse conditions with the best predicted combined goal, plus one run in the most uncertain region
            (to learn, not to win). Anything outside what you have tested is flagged.
          </Text>
          <SegmentedControl
            mb="sm"
            value={method}
            onChange={(m) => { setMethod(m); setSug(null) }}
            data={[
              { value: 'model', label: 'Response-surface model' },
              { value: 'bayes', label: 'Bayesian optimisation (GP + EI)' },
            ]}
          />
          {method === 'bayes' && (
            <Text size="xs" c="dimmed" mb="sm">
              A Gaussian process learns the combined goal from every finished run; expected improvement balances trying the predicted best (exploit) against reducing uncertainty (explore). Best for 4+ variables or noisy data.
            </Text>
          )}
          <Group align="end" mb="sm">
            <NumberInput label="How many" min={1} max={24} value={k} onChange={(x) => setK(Number(x) || 4)} w={110} />
            {method === 'model' && <Checkbox label="Include an exploration run" checked={explore} onChange={(e) => setExplore(e.currentTarget.checked)} />}
            <Button
              onClick={() => {
                const s = Math.floor(Math.random() * 2 ** 31)
                setSeed(s)
                suggest.mutate({ add: false, seed: s })
              }}
              loading={suggest.isPending && !suggest.variables?.add}
            >
              Suggest
            </Button>
            {sug && canWrite && (
              <Button
                variant="light"
                onClick={() => suggest.mutate({ add: true, seed })}
                loading={suggest.isPending && suggest.variables?.add}
                disabled={added}
              >
                {added ? 'Added' : 'Add to runs'}
              </Button>
            )}
          </Group>
          {sug && (
            <Table fz="sm">
              <Table.Thead>
                <Table.Tr>
                  {c.variables.map((v) => (
                    <Table.Th key={v.id}>{v.name}</Table.Th>
                  ))}
                  {c.responses.filter((r) => r.goal !== 'monitor').map((r) => (
                    <Table.Th key={r.id}>pred. {r.name}</Table.Th>
                  ))}
                  {method === 'bayes' && <Table.Th>Desirability ± σ</Table.Th>}
                  <Table.Th>Why</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {sug.map((s, i) => (
                  <Table.Tr key={i}>
                    {c.variables.map((v) => (
                      <Table.Td key={v.id}>{factorLabel(v, s.factors[v.id])}</Table.Td>
                    ))}
                    {c.responses.filter((r) => r.goal !== 'monitor').map((r) => (
                      <Table.Td key={r.id}>{fmt(s.predicted[r.id], 1)}</Table.Td>
                    ))}
                    {method === 'bayes' && (
                      <Table.Td>
                        <Text size="xs" ff="ui-monospace, Menlo, monospace">{fmt(s.predicted_desirability, 2)} ± {fmt(s.uncertainty, 2)}</Text>
                        <Text size="10px" c="dimmed">EI {fmt(s.expected_improvement, 3)}</Text>
                      </Table.Td>
                    )}
                    <Table.Td>
                      <Text size="xs">{s.purpose}</Text>
                      {s.extrapolation && (
                        <Tooltip label={s.warnings.join('; ')} multiline w={280}>
                          <Badge color="orange" size="xs">
                            extrapolation
                          </Badge>
                        </Tooltip>
                      )}
                      {!!s.near_failure?.length && (
                        <Tooltip label={s.near_failure.join('; ')} multiline w={280}>
                          <Badge color="red" size="xs" variant="light">
                            near a failed run
                          </Badge>
                        </Tooltip>
                      )}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )}
        </Card>
      </Grid.Col>
      <Grid.Col span={{ base: 12, md: 5 }}>
        <Card withBorder>
          <Text fw={600} mb="xs">
            What if…? (predict any condition)
          </Text>
          <Stack gap="xs">
            {c.variables.map((v) =>
              v.kind === 'categorical' ? (
                <Select key={v.id} label={v.name} data={v.levels.map(String)} value={factors[v.id] !== undefined ? String(factors[v.id]) : null} onChange={(x) => { if (x) { setFactors({ ...factors, [v.id]: x }); setPred(null) } }} />
              ) : (
                <NumberInput key={v.id} label={`${v.name} ${v.unit ? `(${v.unit})` : ''}`} value={factors[v.id] as number | undefined} onChange={(x) => {
                  const rest = { ...factors }
                  const n = Number(x)
                  if (x === '' || !Number.isFinite(n)) delete rest[v.id]
                  else rest[v.id] = n
                  setFactors(rest)
                  setPred(null)
                }} />
              ),
            )}
            <Select label="Response" data={c.responses.map((r) => ({ value: r.id, label: r.name }))} value={resp} onChange={(x) => { setResp(x); setPred(null) }} />
            <Button onClick={() => predict.mutate()} disabled={Object.keys(factors).length < c.variables.length}>
              Predict
            </Button>
            {pred && (
              <Alert color={pred.extrapolation ? 'orange' : 'blue'} title={`≈ ${fmt(pred.prediction, 2)}`}>
                {pred.interval95 && `95 % range ${fmt(pred.interval95[0], 1)} – ${fmt(pred.interval95[1], 1)}. `}
                {pred.extrapolation ? `Extrapolation: ${pred.warnings.join('; ')}. Treat as a hypothesis to test.` : 'Inside the tested region.'}
                {!!pred.near_failure?.length && (
                  <Text size="sm" c="red" mt={4}>
                    Careful: {pred.near_failure.join('; ')}.
                  </Text>
                )}
              </Alert>
            )}
          </Stack>
        </Card>
      </Grid.Col>
    </Grid>
  )
}
