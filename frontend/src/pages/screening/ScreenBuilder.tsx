/** Build a screening campaign from a reaction: change anything a chemist would change. */
import { ActionIcon, Alert, Badge, Box, Button, Card, Checkbox, Group, Menu, Modal, NumberInput, Select, SimpleGrid, Stack, Text, TextInput, Tooltip } from '@mantine/core'
import { IconFlask, IconPlus, IconTrash, IconX } from '@tabler/icons-react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { api, post } from '../../api/client'
import type { Experiment, LevelInfo, ScreenVariable } from '../../api/modules'
import type { Container } from '../../api/types'
import { ContainerPicker, notifyError, notifyOk } from '../../components/pickers'

type Var = ScreenVariable & { on: boolean; key: string }

const DESIGNS = [
  { value: 'full_factorial', label: 'Full factorial (every combination)' },
  { value: 'latin_hypercube', label: 'Latin hypercube (space-filling)' },
  { value: 'ofat', label: 'One factor at a time' },
  { value: 'random', label: 'Random' },
]
const ROLES = [
  { value: 'reagent', label: 'Additive / base / ligand' },
  { value: 'catalyst', label: 'Catalyst' },
  { value: 'solvent', label: 'Co-solvent' },
]
const NONE = 'none'
const isNone = (l: string | number) => String(l).toLowerCase() === NONE

/** Stock of one bottle, shown under a level. */
function Stock({ id }: { id?: string }) {
  const q = useQuery({ queryKey: ['container', id], queryFn: () => api<Container>(`/api/containers/${id}/`), enabled: !!id, staleTime: 60_000 })
  if (!id || !q.data) return null
  const c = q.data
  return <Text size="10px" c={c.status === 'available' ? 'teal' : 'orange'}>{c.barcode} · {Number(c.amount)} {c.unit}{c.location_path ? ` · ${c.location_path.split(' / ').slice(-1)[0]}` : ''}</Text>
}

/** Levels of a categorical variable: from the inventory (with stock), typed names, or none. */
function LevelPicker({ v, onChange, withEquiv }: { v: Var; onChange: (p: Partial<Var>) => void; withEquiv: boolean }) {
  const levels = (v.levels ?? []).map(String)
  const info = v.level_info ?? {}
  const [typed, setTyped] = useState('')
  const [picker, setPicker] = useState(0) // remount to clear
  const add = (label: string, li?: LevelInfo) => {
    if (!label || levels.includes(label)) return
    onChange({ levels: [...levels, label], level_info: li ? { ...info, [label]: li } : info })
  }
  const remove = (label: string) => {
    const rest = { ...info }
    delete rest[label]
    onChange({ levels: levels.filter((l) => l !== label), level_info: rest })
  }
  const setEq = (label: string, eq: number | null) => onChange({ level_info: { ...info, [label]: { ...(info[label] ?? {}), equivalents: eq ?? undefined } } })
  return (
    <Stack gap={6}>
      <Group gap={6} wrap="wrap" align="start">
        {levels.map((l) => (
          <Box key={l} px={8} py={4} style={{ border: '1px solid var(--ct-line)', borderRadius: 10, background: isNone(l) ? '#fafafa' : '#fff' }}>
            <Group gap={4} wrap="nowrap" align="center">
              {info[l]?.container && <IconFlask size={12} color="var(--mantine-color-teal-6)" />}
              <Text size="xs" fw={600} fs={isNone(l) ? 'italic' : undefined}>{l}</Text>
              <ActionIcon size={14} variant="subtle" color="gray" onClick={() => remove(l)} aria-label={`Remove ${l}`}><IconX size={10} /></ActionIcon>
            </Group>
            <Stock id={info[l]?.container} />
            {withEquiv && !isNone(l) && (
              <NumberInput size="xs" w={110} mt={2} hideControls placeholder="same equiv" value={info[l]?.equivalents ?? ''} onChange={(x) => setEq(l, x === '' ? null : Number(x))} rightSection={<Text size="9px" c="dimmed">eq</Text>} />
            )}
          </Box>
        ))}
      </Group>
      <Group gap={6} wrap="wrap">
        <ContainerPicker
          key={picker}
          size="xs"
          w={260}
          placeholder="+ from inventory (name, CAS, barcode)"
          value={null}
          onChange={(_id, c) => {
            const bottle = c as Container | null
            if (!bottle) return
            add(bottle.compound_detail.name, { container: bottle.id, compound: bottle.compound })
            setPicker((n) => n + 1)
          }}
        />
        <TextInput size="xs" w={150} placeholder="+ by name" value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { add(typed.trim()); setTyped('') } }} />
        {!levels.some(isNone) && <Button size="compact-xs" variant="subtle" color="gray" onClick={() => add(NONE)}>+ none (leave out)</Button>}
      </Group>
    </Stack>
  )
}

function VarRow({ v, set, remove }: { v: Var; set: (p: Partial<Var>) => void; remove?: () => void }) {
  const categorical = v.kind === 'categorical'
  const withEquiv = categorical && (v.target.endsWith(':swap') || v.target.startsWith('add:')) && v.role !== 'solvent'
  return (
    <Box py={8} style={{ borderTop: '1px solid #f0f0f2', opacity: v.on ? 1 : 0.6 }}>
      <Group wrap="nowrap" align="start" gap="sm">
        <Checkbox mt={4} checked={v.on} onChange={(e) => set({ on: e.currentTarget.checked })} />
        <Box style={{ flex: 1, minWidth: 0 }}>
          <Group justify="space-between" wrap="nowrap" gap="xs">
            <TextInput size="xs" variant="unstyled" value={v.name} onChange={(e) => set({ name: e.target.value })} styles={{ input: { fontWeight: 600 } }} style={{ flex: 1 }} />
            <Group gap={6} wrap="nowrap">
              {v.current !== undefined && v.current !== null && <Text size="11px" c="dimmed">now: {typeof v.current === 'number' ? Number(v.current.toPrecision(3)) : String(v.current)}{v.unit && !categorical ? ` ${v.unit}` : ''}</Text>}
              {remove && <ActionIcon size="sm" variant="subtle" color="gray" onClick={remove}><IconTrash size={13} /></ActionIcon>}
            </Group>
          </Group>
          {v.on && (
            categorical ? (
              <LevelPicker v={v} onChange={set} withEquiv={withEquiv} />
            ) : (
              <Group gap="xs" wrap="nowrap">
                <NumberInput size="xs" w={100} value={v.low ?? ''} onChange={(x) => set({ low: x === '' ? null : Number(x) })} rightSection={<Text size="9px" c="dimmed">{v.unit}</Text>} />
                <Text size="xs" c="dimmed">to</Text>
                <NumberInput size="xs" w={100} value={v.high ?? ''} onChange={(x) => set({ high: x === '' ? null : Number(x) })} rightSection={<Text size="9px" c="dimmed">{v.unit}</Text>} />
              </Group>
            )
          )}
          {v.on && v.hint && <Text size="10px" c="dimmed" mt={4}>{v.hint}</Text>}
        </Box>
      </Group>
    </Box>
  )
}

export function ScreenDialog({ e, opened, onClose }: { e: Experiment; opened: boolean; onClose: () => void }) {
  const nav = useNavigate()
  const sug = useQuery({ queryKey: ['screen-suggestions', e.id], queryFn: () => api<ScreenVariable[]>(`/api/experiments/${e.id}/screen-suggestions/`), enabled: opened })
  const [vars, setVars] = useState<Var[]>([])
  const [responses, setResponses] = useState([{ name: 'Yield', unit: '%', goal: 'maximize' }])
  const [d, setD] = useState({ title: `Screening of ${e.code}`, design: 'full_factorial', levels: 3, n: 12, equipment: 'manual', plate_format: 96 })
  const [adding, setAdding] = useState<string | null>(null)
  const [newName, setNewName] = useState('')
  useEffect(() => {
    if (sug.data) setVars(sug.data.map((v, i) => ({ ...v, key: `${v.target}-${i}`, on: v.target === 'temperature' || (v.role === 'catalyst' && v.target.endsWith(':swap')) })))
  }, [sug.data])
  const active = vars.filter((v) => v.on)
  const nRuns = d.design === 'full_factorial' ? active.reduce((n, v) => n * (v.kind === 'categorical' ? Math.max(1, v.levels?.length ?? 1) : d.levels), 1) : d.n
  const set = (key: string, patch: Partial<Var>) => setVars((vs) => vs.map((v) => (v.key === key ? { ...v, ...patch } : v)))
  const groups = useMemo(() => {
    const g = new Map<string, Var[]>()
    for (const v of vars) g.set(v.group ?? 'Other', [...(g.get(v.group ?? 'Other') ?? []), v])
    return [...g.entries()]
  }, [vars])
  const problems = active.filter((v) => (v.kind === 'categorical' ? (v.levels?.length ?? 0) < 2 : v.low == null || v.high == null || v.low === v.high))
  const go = useMutation({
    mutationFn: () => post<{ id: string; runs: number }>(`/api/experiments/${e.id}/screen/`, {
      ...d,
      responses,
      variables: active.map((v) => ({ name: v.name, kind: v.kind, unit: v.unit, target: v.target, low: v.low, high: v.high, levels: v.levels, level_info: v.level_info })),
    }),
    onSuccess: (r) => {
      notifyOk(`Campaign created with ${r.runs} runs`)
      onClose()
      nav(`/screening/${r.id}`)
    },
    onError: notifyError,
  })
  const addVar = (v: Omit<Var, 'key' | 'on'>) => setVars((vs) => [...vs, { ...v, on: true, key: `${v.target || v.name}-${Date.now()}` }])

  return (
    <Modal opened={opened} onClose={onClose} title={`Screen ${e.code}: ${e.title}`} size="xl">
      <Stack>
        <Text size="sm" c="dimmed">
          Tick what to vary. Every reagent, catalyst, ligand, base and solvent can change what it is (pick alternatives from the inventory; their stock is shown) and how much is used. Use “none” to test a run without it. The Materials tab of the campaign then tells you how much of everything the runs need.
        </Text>
        {groups.map(([g, list]) => (
          <Card key={g} padding="sm" withBorder>
            <Group justify="space-between">
              <Group gap={6}>
                <Text fw={600} size="sm">{g}</Text>
                {list[0]?.role && list[0].role !== 'reagent' && <Badge size="xs" variant="light" color={list[0].role === 'catalyst' ? 'grape' : 'gray'}>{list[0].role}</Badge>}
              </Group>
              <Text size="11px" c="dimmed">{list.filter((v) => v.on).length} of {list.length} varied</Text>
            </Group>
            {list.map((v) => (
              <VarRow key={v.key} v={v} set={(p) => set(v.key, p)} remove={v.target.startsWith('add:') || !v.target ? () => setVars((vs) => vs.filter((x) => x.key !== v.key)) : undefined} />
            ))}
          </Card>
        ))}
        <Group gap="xs">
          <Menu>
            <Menu.Target><Button size="xs" variant="light" leftSection={<IconPlus size={14} />}>Screen an extra component</Button></Menu.Target>
            <Menu.Dropdown>
              {ROLES.map((r) => <Menu.Item key={r.value} onClick={() => setAdding(r.value)}>{r.label}</Menu.Item>)}
            </Menu.Dropdown>
          </Menu>
          <Menu>
            <Menu.Target><Button size="xs" variant="subtle" leftSection={<IconPlus size={14} />}>Custom variable</Button></Menu.Target>
            <Menu.Dropdown>
              <Menu.Item onClick={() => addVar({ name: 'Stirring rate', kind: 'continuous', unit: 'rpm', target: '', low: 300, high: 1000, group: 'Custom' })}>Number (e.g. stirring rate, light power)</Menu.Item>
              <Menu.Item onClick={() => addVar({ name: 'Light source', kind: 'categorical', unit: '', target: '', levels: ['450 nm', '390 nm'], group: 'Custom' })}>Choice (e.g. light source, vessel, order of addition)</Menu.Item>
            </Menu.Dropdown>
          </Menu>
        </Group>
        {adding && (
          <Alert color="blue" p="xs" withCloseButton onClose={() => setAdding(null)}>
            <Group gap="xs">
              <Text size="sm">Name it, then pick the options (include “none” to compare with and without):</Text>
              <TextInput size="xs" w={200} placeholder={adding === 'catalyst' ? 'Co-catalyst' : adding === 'solvent' ? 'Co-solvent' : 'Additive'} value={newName} onChange={(ev) => setNewName(ev.target.value)} />
              <Button size="xs" onClick={() => {
                const name = newName.trim() || (adding === 'catalyst' ? 'Co-catalyst' : adding === 'solvent' ? 'Co-solvent' : 'Additive')
                setNewName('')
                addVar({ name, kind: 'categorical', unit: '', target: `add:${adding}`, levels: [NONE], level_info: {}, group: name, role: adding })
                setAdding(null)
              }}>Add</Button>
            </Group>
          </Alert>
        )}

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
          {['Conversion', 'Selectivity', 'ee', 'dr', 'Cost', 'E-factor'].filter((n) => !responses.some((r) => r.name === n)).map((n) => (
            <Button key={n} size="compact-xs" variant="subtle" onClick={() => setResponses([...responses, { name: n, unit: n === 'Cost' ? '€' : n === 'E-factor' || n === 'dr' ? '' : '%', goal: n === 'Cost' || n === 'E-factor' ? 'minimize' : 'maximize' }])}>+ {n}</Button>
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
        {problems.length > 0 && <Alert color="orange" p="xs">Give {problems.map((p) => `“${p.name}”`).join(', ')} at least two options or a range.</Alert>}
        {nRuns > 96 && <Alert color="orange" p="xs">That is {nRuns} runs. A Latin hypercube with fewer runs, or fewer levels, keeps it manageable.</Alert>}
        <Group justify="space-between">
          <Text size="sm">{active.length} variable(s) → <b>{nRuns}</b> runs</Text>
          <Tooltip label="Fix the highlighted variables first" disabled={!problems.length}>
            <Button disabled={!active.length || problems.length > 0} loading={go.isPending} onClick={() => go.mutate()}>Create campaign</Button>
          </Tooltip>
        </Group>
      </Stack>
    </Modal>
  )
}
