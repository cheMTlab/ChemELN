import { Alert, Badge, Button, Card, Code, Grid, Group, NumberInput, ScrollArea, Select, Stack, Table, Text, TextInput } from '@mantine/core'
import { IconDownload, IconRobot } from '@tabler/icons-react'
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'

import { post } from '../../api/client'
import type { Campaign } from '../../api/modules'
import { notifyError } from '../../components/pickers'

type VarSpec = { mode: string; stock_mM?: number; source?: string; volume_ul?: number; sources?: Record<string, string> }
type Plan = {
  steps: { run: number; plate: number; dest: string; source: string; volume_ul: number; component: string }[]
  warnings: string[]
  source_totals_ul: Record<string, number>
  worklist_csv: string
  opentrons: string
}

function download(name: string, text: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
  a.download = name
  a.click()
}

function defaultSpec(v: Campaign['variables'][number]): VarSpec {
  if (v.kind === 'categorical') return { mode: 'levels', volume_ul: 20, sources: {} }
  if (/temp|time|°c|\bh\b/i.test(`${v.name} ${v.unit}`)) return { mode: 'plate' }
  return { mode: 'equivalents', stock_mM: 500, source: '' }
}

export default function RobotExport({ c }: { c: Campaign }) {
  const [vol, setVol] = useState<number>(200)
  const [scale, setScale] = useState<number>(10)
  const [solvent, setSolvent] = useState('A1')
  const [edited, setSpecs] = useState<Record<string, VarSpec>>({})
  // variables can be added or removed while this panel is open: fall back to a default per variable
  const specs: Record<string, VarSpec> = Object.fromEntries(c.variables.map((v) => [v.id, edited[v.id] ?? defaultSpec(v)]))
  const [plan, setPlan] = useState<Plan | null>(null)
  const go = useMutation({
    mutationFn: () => post<Plan>(`/api/campaigns/${c.id}/robot/`, { spec: { reaction_volume_ul: vol, limiting_umol: scale, solvent_source: solvent, variables: specs } }),
    onSuccess: setPlan,
    onError: notifyError,
  })
  const set = (id: string, patch: Partial<VarSpec>) => setSpecs({ ...specs, [id]: { ...specs[id], ...patch } })
  return (
    <Stack>
      <Text size="sm" c="dimmed">
        Describe your stock solutions and where they sit in a 24-position rack; CheMTlab computes every transfer for every run and writes a worklist (any liquid handler) and an Opentrons protocol. Variables like temperature or time are set per plate, not pipetted.
      </Text>
      <Card>
        <Group grow mb="md">
          <NumberInput label="Final volume per well" rightSection={<Text size="xs" c="dimmed" pr={8}>µL</Text>} value={vol} onChange={(x) => setVol(Number(x) || 200)} />
          <NumberInput label="Scale per well (limiting reagent)" rightSection={<Text size="xs" c="dimmed" pr={8}>µmol</Text>} value={scale} onChange={(x) => setScale(Number(x) || 10)} />
          <TextInput label="Solvent position (fills to volume)" value={solvent} onChange={(e) => setSolvent(e.target.value)} />
        </Group>
        <Table>
          <Table.Thead><Table.Tr><Table.Th>Variable</Table.Th><Table.Th>How it is dispensed</Table.Th><Table.Th>Stock / positions</Table.Th></Table.Tr></Table.Thead>
          <Table.Tbody>
            {c.variables.map((v) => {
              const s = specs[v.id]
              return (
                <Table.Tr key={v.id}>
                  <Table.Td fw={500}>{v.name} <Text span size="xs" c="dimmed">{v.unit}</Text></Table.Td>
                  <Table.Td>
                    <Select size="xs" w={210} value={s.mode} onChange={(m) => m && set(v.id, { mode: m })}
                      data={v.kind === 'categorical'
                        ? [{ value: 'levels', label: 'One stock per choice' }, { value: 'plate', label: 'Set per plate' }]
                        : [{ value: 'equivalents', label: 'Equivalents (from stock)' }, { value: 'concentration', label: 'Final concentration (mM)' }, { value: 'plate', label: 'Set per plate (T, time)' }]} />
                  </Table.Td>
                  <Table.Td>
                    {s.mode === 'levels' ? (
                      <Group gap="xs">
                        <NumberInput size="xs" w={100} label="µL each" value={s.volume_ul} onChange={(x) => set(v.id, { volume_ul: Number(x) || 0 })} />
                        {v.levels.map((lv) => (
                          <TextInput key={String(lv)} size="xs" w={90} label={String(lv)} placeholder="B1" value={s.sources?.[String(lv)] ?? ''} onChange={(e) => set(v.id, { sources: { ...(s.sources ?? {}), [String(lv)]: e.target.value } })} />
                        ))}
                      </Group>
                    ) : s.mode === 'plate' ? (
                      <Text size="xs" c="dimmed">Set on the heater/shaker for each plate</Text>
                    ) : (
                      <Group gap="xs">
                        <NumberInput size="xs" w={120} label="Stock (mM)" value={s.stock_mM} onChange={(x) => set(v.id, { stock_mM: Number(x) || 0 })} />
                        <TextInput size="xs" w={90} label="Position" placeholder="B1" value={s.source ?? ''} onChange={(e) => set(v.id, { source: e.target.value })} />
                      </Group>
                    )}
                  </Table.Td>
                </Table.Tr>
              )
            })}
          </Table.Tbody>
        </Table>
        <Group justify="flex-end" mt="md">
          <Button leftSection={<IconRobot size={16} />} onClick={() => go.mutate()} loading={go.isPending}>Generate instructions</Button>
        </Group>
      </Card>
      {plan && (
        <Grid>
          <Grid.Col span={{ base: 12, md: 7 }}>
            <Card>
              <Group justify="space-between" mb="xs">
                <Text fw={600}>{plan.steps.length} transfers</Text>
                <Group gap="xs">
                  <Button size="xs" variant="default" leftSection={<IconDownload size={14} />} onClick={() => download(`${c.title}-worklist.csv`, plan.worklist_csv)}>Worklist CSV</Button>
                  <Button size="xs" leftSection={<IconDownload size={14} />} onClick={() => download(`${c.title.replace(/\W+/g, '_')}_opentrons.py`, plan.opentrons)}>Opentrons protocol</Button>
                </Group>
              </Group>
              {plan.steps.some((s) => !s.source) && (
                <Alert color="red" mb={6} p="xs">Some transfers have no rack position. Fill in every “Position” field before exporting.</Alert>
              )}
              {plan.warnings.map((w, i) => <Alert key={i} color="orange" mb={6} p="xs">{w}</Alert>)}
              <ScrollArea h={320}>
                <Table fz="xs">
                  <Table.Thead><Table.Tr><Table.Th>Run</Table.Th><Table.Th>From</Table.Th><Table.Th>To</Table.Th><Table.Th>µL</Table.Th><Table.Th>What</Table.Th></Table.Tr></Table.Thead>
                  <Table.Tbody>
                    {plan.steps.map((s, i) => (
                      <Table.Tr key={i}><Table.Td>{s.run}</Table.Td><Table.Td>{s.source}</Table.Td><Table.Td>P{s.plate}:{s.dest}</Table.Td><Table.Td>{s.volume_ul}</Table.Td><Table.Td>{s.component}</Table.Td></Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </ScrollArea>
            </Card>
          </Grid.Col>
          <Grid.Col span={{ base: 12, md: 5 }}>
            <Card>
              <Text fw={600} mb="xs">Prepare at least (incl. 10 % dead volume)</Text>
              {Object.entries(plan.source_totals_ul).map(([pos, v]) => (
                <Group key={pos} justify="space-between"><Badge variant="light" color="gray">{pos || '?'}</Badge><Text size="sm" ff="ui-monospace, Menlo, monospace">{v} µL</Text></Group>
              ))}
            </Card>
            <Card mt="md">
              <Text fw={600} mb="xs">Protocol preview</Text>
              <ScrollArea h={220}><Code block fz={11}>{plan.opentrons.slice(0, 2500)}</Code></ScrollArea>
            </Card>
          </Grid.Col>
        </Grid>
      )}
    </Stack>
  )
}
