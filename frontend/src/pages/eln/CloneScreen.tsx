/** Clone a reaction (as-is or with changes), variant series, and "screen this reaction". */
import {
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
import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { api, post } from '../../api/client'
import type { Experiment, ExperimentSummary, Notebook } from '../../api/modules'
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
  const [notebook, setNotebook] = useState<string | null>(e.can_write ? e.notebook : null)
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
    mutationFn: () => post<ExperimentSummary[]>(`/api/experiments/${e.id}/variant-series/`, {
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
          <Select label="Lab book" clearable placeholder="My own lab book in this group" data={(books.data?.results ?? []).filter((b) => b.can_write !== false).map((b) => ({ value: b.id, label: `${b.title} (${b.prefix})` }))} value={notebook} onChange={setNotebook} />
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
            <Table.ScrollContainer minWidth={560}>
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
            </Table.ScrollContainer>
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


export { ScreenDialog } from '../screening/ScreenBuilder'
