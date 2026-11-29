/** Clone a reaction (as-is or with changes), variant series, and "screen this reaction". */
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  Modal,
  NumberInput,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Table,
  TagsInput,
  Text,
  TextInput,
} from '@mantine/core'
import { IconTrash } from '@tabler/icons-react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { api, post } from '../../api/client'
import type { Experiment, ExperimentSummary, Notebook, ScreenVariable } from '../../api/modules'
import type { Page } from '../../api/types'
import { CompoundPicker, fmt, notifyError, notifyOk } from '../../components/pickers'

function useMyBooks(group: string) {
  return useQuery({
    queryKey: ['notebooks', 'writable', group],
    queryFn: () => api<Page<Notebook>>(`/api/notebooks/?group=${group}&active=1&page_size=100`),
  })
}

export function CloneDialog({ e, opened, onClose }: { e: Experiment; opened: boolean; onClose: () => void }) {
  const nav = useNavigate()
  const books = useMyBooks(e.group)
  const [mode, setMode] = useState('same')
  const [title, setTitle] = useState('')
  const [notebook, setNotebook] = useState<string | null>(e.notebook)
  const [scale, setScale] = useState<number | ''>(1)
  const [copyText, setCopyText] = useState(true)
  const [cond, setCond] = useState({ temperature: e.temperature, duration: e.duration, atmosphere: e.atmosphere, solvent: e.solvent })
  const [rows, setRows] = useState<Record<string, { equivalents?: number | ''; swap?: string | null }>>({})
  const [seriesTarget, setSeriesTarget] = useState<string | null>('temperature')
  const [seriesValues, setSeriesValues] = useState<string[]>([])
  useEffect(() => {
    if (opened) {
      setTitle(`${e.title} (repeat)`)
      setCond({ temperature: e.temperature, duration: e.duration, atmosphere: e.atmosphere, solvent: e.solvent })
      setRows({})
    }
  }, [opened, e])
  const reagents = e.components.filter((c) => c.role !== 'product' && !c.is_limiting)
  const targets = [
    { value: 'temperature', label: 'Temperature (°C)' },
    { value: 'duration', label: 'Time (h)' },
    { value: 'atmosphere', label: 'Atmosphere' },
    ...reagents.filter((c) => c.role !== 'solvent').map((c) => ({ value: `component:${c.id}:equivalents`, label: `${c.name}: equivalents` })),
    ...reagents.filter((c) => c.role === 'solvent').map((c) => ({ value: `component:${c.id}:swap`, label: `${c.name}: replace solvent` })),
  ]
  const clone = useMutation({
    mutationFn: () => {
      const changes: Record<string, unknown> = {}
      const conditions: Record<string, unknown> = {}
      if (mode === 'changes') {
        for (const k of ['temperature', 'duration', 'atmosphere', 'solvent'] as const) if (cond[k] !== e[k]) conditions[k] = cond[k]
        for (const [id, r] of Object.entries(rows)) {
          if (r.equivalents !== undefined && r.equivalents !== '') changes[`component:${id}:equivalents`] = r.equivalents
          if (r.swap) changes[`component:${id}:swap`] = r.swap
        }
      }
      return post<Experiment>(`/api/experiments/${e.id}/clone/`, {
        title, notebook, copy_text: copyText, conditions, changes,
        scale_factor: mode === 'changes' && scale && scale !== 1 ? scale : undefined,
      })
    },
    onSuccess: (c) => {
      notifyOk(`${c.code} created`)
      onClose()
      nav(`/eln/${c.id}`)
    },
    onError: notifyError,
  })
  const series = useMutation({
    mutationFn: () => post<ExperimentSummary[]>(`/api/experiments/${e.id}/variants/`, {
      target: seriesTarget, notebook,
      values: seriesValues.map((x) => (isNaN(Number(x)) ? x : Number(x))),
    }),
    onSuccess: (list) => {
      notifyOk(`${list.length} entries created: ${list.map((x) => x.code).join(', ')}`)
      onClose()
      if (list[0]) nav(`/eln/${list[0].id}`)
    },
    onError: notifyError,
  })
  return (
    <Modal opened={opened} onClose={onClose} title={`Clone ${e.code}`} size="xl">
      <Stack>
        <SegmentedControl fullWidth value={mode} onChange={setMode} data={[
          { value: 'same', label: 'Repeat exactly' },
          { value: 'changes', label: 'Repeat with changes' },
          { value: 'series', label: 'Series (vary one parameter)' },
        ]} />
        <Group grow>
          {mode !== 'series' && <TextInput label="Title" value={title} onChange={(ev) => setTitle(ev.target.value)} />}
          <Select label="Lab book" clearable data={(books.data?.results ?? []).map((b) => ({ value: b.id, label: `${b.title} (${b.prefix})` }))} value={notebook} onChange={setNotebook} />
        </Group>
        {mode === 'same' && <Text size="sm" c="dimmed">Same reagents, amounts, conditions and procedure. Results, attachments and signatures are not copied.</Text>}
        {mode === 'changes' && (
          <>
            <SimpleGrid cols={{ base: 2, md: 5 }}>
              <NumberInput label="Scale factor" min={0.01} step={0.5} decimalScale={3} value={scale} onChange={(x) => setScale(x === '' ? '' : Number(x))} />
              <TextInput label="Temperature" value={cond.temperature} onChange={(ev) => setCond({ ...cond, temperature: ev.target.value })} />
              <TextInput label="Time" value={cond.duration} onChange={(ev) => setCond({ ...cond, duration: ev.target.value })} />
              <TextInput label="Atmosphere" value={cond.atmosphere} onChange={(ev) => setCond({ ...cond, atmosphere: ev.target.value })} />
              <TextInput label="Solvent / conc." value={cond.solvent} onChange={(ev) => setCond({ ...cond, solvent: ev.target.value })} />
            </SimpleGrid>
            <Table>
              <Table.Thead>
                <Table.Tr><Table.Th>Reagent</Table.Th><Table.Th>Now</Table.Th><Table.Th>New equivalents</Table.Th><Table.Th>Replace with</Table.Th></Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {reagents.map((c) => (
                  <Table.Tr key={c.id}>
                    <Table.Td>{c.name} <Badge size="xs" variant="light" color="gray">{c.role}</Badge></Table.Td>
                    <Table.Td>{c.role === 'solvent' ? `${fmt(c.volume_ml, 2)} mL` : `${fmt(c.equivalents, 2)} eq`}</Table.Td>
                    <Table.Td>
                      {c.role !== 'solvent' && (
                        <NumberInput size="xs" w={110} placeholder={String(c.equivalents ?? '')} value={rows[c.id]?.equivalents ?? ''} onChange={(x) => setRows({ ...rows, [c.id]: { ...rows[c.id], equivalents: x === '' ? '' : Number(x) } })} />
                      )}
                    </Table.Td>
                    <Table.Td>
                      <CompoundPicker size="xs" w={240} value={rows[c.id]?.swap ?? null} onChange={(id) => setRows({ ...rows, [c.id]: { ...rows[c.id], swap: id } })} />
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </>
        )}
        {mode === 'series' && (
          <>
            <Text size="sm" c="dimmed">One new entry per value, everything else identical. For several parameters at once use <b>Screen this reaction</b>.</Text>
            <Group grow align="end">
              <Select label="Parameter" data={targets} value={seriesTarget} onChange={setSeriesTarget} />
              <TagsInput label="Values (Enter after each)" placeholder={seriesTarget === 'temperature' ? '40, 60, 80' : '1, 1.5, 2'} value={seriesValues} onChange={setSeriesValues} />
            </Group>
            {seriesTarget?.endsWith(':swap') && <Text size="xs" c="dimmed">For solvents, type names (e.g. THF, Toluene).</Text>}
          </>
        )}
        {mode !== 'series' && <Checkbox label="Copy aim, procedure and work-up text" checked={copyText} onChange={(ev) => setCopyText(ev.currentTarget.checked)} />}
        <Group justify="flex-end">
          {mode === 'series' ? (
            <Button disabled={!seriesTarget || !seriesValues.length} loading={series.isPending} onClick={() => series.mutate()}>Create {seriesValues.length || ''} entries</Button>
          ) : (
            <Button loading={clone.isPending} onClick={() => clone.mutate()}>Create clone</Button>
          )}
        </Group>
      </Stack>
    </Modal>
  )
}

const DESIGNS = [
  { value: 'full_factorial', label: 'Full factorial' },
  { value: 'latin_hypercube', label: 'Latin hypercube' },
  { value: 'random', label: 'Random' },
  { value: 'ofat', label: 'One factor at a time' },
]

export function ScreenDialog({ e, opened, onClose }: { e: Experiment; opened: boolean; onClose: () => void }) {
  const nav = useNavigate()
  const sug = useQuery({ queryKey: ['screen-suggestions', e.id], queryFn: () => api<ScreenVariable[]>(`/api/experiments/${e.id}/screen-suggestions/`), enabled: opened })
  const [vars, setVars] = useState<(ScreenVariable & { on: boolean })[]>([])
  const [responses, setResponses] = useState([{ name: 'Yield', unit: '%', goal: 'maximize' }])
  const [d, setD] = useState({ title: `Screening of ${e.code}`, design: 'full_factorial', levels: 3, n: 12, equipment: 'manual', plate_format: 96 })
  useEffect(() => {
    if (sug.data) setVars(sug.data.map((v, i) => ({ ...v, on: i < 2 })))
  }, [sug.data])
  const active = vars.filter((v) => v.on)
  const nRuns = d.design === 'full_factorial' ? active.reduce((n, v) => n * (v.kind === 'continuous' ? d.levels : (v.levels?.length || 1)), 1) : d.n
  const set = (i: number, patch: Partial<ScreenVariable & { on: boolean }>) => setVars(vars.map((v, j) => (i === j ? { ...v, ...patch } : v)))
  const go = useMutation({
    mutationFn: () => post<{ id: string; runs: number }>(`/api/experiments/${e.id}/screen/`, {
      ...d, responses,
      variables: active.map((v) => ({ name: v.name, kind: v.kind, unit: v.unit, target: v.target, low: v.low, high: v.high, levels: v.levels })),
    }),
    onSuccess: (r) => {
      notifyOk(`Campaign created with ${r.runs} runs`)
      onClose()
      nav(`/screening/${r.id}`)
    },
    onError: notifyError,
  })
  return (
    <Modal opened={opened} onClose={onClose} title={`Screen ${e.code}: ${e.title}`} size="xl">
      <Stack>
        <Text size="sm" c="dimmed">Pick the variables to screen. Ranges are pre-filled from this entry; every run can later become an entry of the lab book with its own settings.</Text>
        <Table>
          <Table.Thead>
            <Table.Tr><Table.Th /><Table.Th>Variable</Table.Th><Table.Th>Now</Table.Th><Table.Th>Range / levels</Table.Th></Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {vars.map((v, i) => (
              <Table.Tr key={v.target} opacity={v.on ? 1 : 0.55}>
                <Table.Td><Checkbox checked={v.on} onChange={(ev) => set(i, { on: ev.currentTarget.checked })} /></Table.Td>
                <Table.Td>
                  <TextInput size="xs" variant="unstyled" fw={500} value={v.name} onChange={(ev) => set(i, { name: ev.target.value })} />
                  <Text size="xs" c="dimmed">{v.kind}{v.unit ? ` · ${v.unit}` : ''}</Text>
                </Table.Td>
                <Table.Td><Text size="sm">{v.current ?? '—'}</Text></Table.Td>
                <Table.Td>
                  {v.kind === 'continuous' ? (
                    <Group gap="xs" wrap="nowrap">
                      <NumberInput size="xs" w={90} value={v.low ?? ''} onChange={(x) => set(i, { low: x === '' ? null : Number(x) })} />
                      <Text size="xs">to</Text>
                      <NumberInput size="xs" w={90} value={v.high ?? ''} onChange={(x) => set(i, { high: x === '' ? null : Number(x) })} />
                    </Group>
                  ) : (
                    <TagsInput size="xs" value={(v.levels ?? []).map(String)} onChange={(l) => set(i, { levels: l })} />
                  )}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        <Text fw={600} size="sm">What will you measure?</Text>
        {responses.map((r, i) => (
          <Group key={i} gap="xs">
            <TextInput size="xs" value={r.name} onChange={(ev) => setResponses(responses.map((x, j) => (j === i ? { ...x, name: ev.target.value } : x)))} w={160} />
            <TextInput size="xs" value={r.unit} placeholder="unit" onChange={(ev) => setResponses(responses.map((x, j) => (j === i ? { ...x, unit: ev.target.value } : x)))} w={80} />
            <Select size="xs" w={130} data={['maximize', 'minimize', 'monitor']} value={r.goal} onChange={(g) => g && setResponses(responses.map((x, j) => (j === i ? { ...x, goal: g } : x)))} />
            {responses.length > 1 && <ActionIcon variant="subtle" color="gray" onClick={() => setResponses(responses.filter((_, j) => j !== i))}><IconTrash size={14} /></ActionIcon>}
          </Group>
        ))}
        <Group gap="xs">
          {['Selectivity', 'Conversion', 'ee', 'Cost', 'E-factor'].filter((n) => !responses.some((r) => r.name === n)).map((n) => (
            <Button key={n} size="compact-xs" variant="subtle" onClick={() => setResponses([...responses, { name: n, unit: n === 'Cost' ? '€' : n === 'E-factor' ? '' : '%', goal: n === 'Cost' || n === 'E-factor' ? 'minimize' : 'maximize' }])}>+ {n}</Button>
          ))}
        </Group>
        <SimpleGrid cols={{ base: 2, md: 4 }}>
          <TextInput label="Campaign title" value={d.title} onChange={(ev) => setD({ ...d, title: ev.target.value })} />
          <Select label="Design" data={DESIGNS} value={d.design} onChange={(x) => x && setD({ ...d, design: x })} />
          {d.design === 'full_factorial' || d.design === 'ofat' ? (
            <NumberInput label="Levels per range" min={2} max={7} value={d.levels} onChange={(x) => setD({ ...d, levels: Number(x) || 3 })} />
          ) : (
            <NumberInput label="Runs" min={2} max={500} value={d.n} onChange={(x) => setD({ ...d, n: Number(x) || 12 })} />
          )}
          <Select label="Equipment" data={[{ value: 'manual', label: 'Vials / flasks' }, { value: 'hte_plate', label: 'HTE plate' }, { value: 'flow', label: 'Flow' }, { value: 'robot', label: 'Robot' }]} value={d.equipment} onChange={(x) => x && setD({ ...d, equipment: x })} />
        </SimpleGrid>
        {nRuns > 96 && <Alert color="orange">That is {nRuns} runs. Consider a Latin hypercube with fewer runs, or fewer levels.</Alert>}
        <Group justify="space-between">
          <Text size="sm">{active.length} variable(s) → <b>{nRuns}</b> runs</Text>
          <Button disabled={!active.length} loading={go.isPending} onClick={() => go.mutate()}>Create campaign</Button>
        </Group>
      </Stack>
    </Modal>
  )
}
