/** Hover previews: glance at a screening campaign or an experiment without leaving the page. */
import { Badge, Box, Group, HoverCard, Loader, Progress, Stack, Table, Text } from '@mantine/core'
import { IconTrophy } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { type ReactElement, useState } from 'react'

import { api } from '../api/client'
import type { Campaign, Experiment, Run } from '../api/modules'
import { statusLabel } from '../eln/labels'
import { ReactionScheme } from './SmilesImage'

const MONO = 'ui-monospace, Menlo, monospace'
const fmtVal = (v: unknown) => (typeof v === 'number' ? String(Number(v.toPrecision(3))) : v === undefined || v === null || v === '' ? '—' : String(v))
const STATUS_COLOR: Record<string, string> = { done: 'teal', failed: 'red', running: 'blue', planned: 'gray', skipped: 'gray' }

function CampaignBody({ id }: { id: string }) {
  const c = useQuery({ queryKey: ['campaign', id], queryFn: () => api<Campaign>(`/api/campaigns/${id}/`), staleTime: 30_000 })
  const runs = useQuery({ queryKey: ['runs', id], queryFn: () => api<Run[]>(`/api/campaign-runs/?campaign=${id}`), staleTime: 30_000 })
  if (!c.data || !runs.data) return <Group justify="center" p="md"><Loader size="sm" /></Group>
  const camp = c.data
  const all = Array.isArray(runs.data) ? runs.data : ((runs.data as unknown as { results: Run[] }).results ?? [])
  const resp = camp.responses[0]
  const done = all.filter((r) => r.status === 'done')
  const sign = resp?.goal === 'minimize' ? 1 : -1
  const ranked = [...all].sort((a, b) => {
    const va = resp ? a.results[resp.id] : undefined
    const vb = resp ? b.results[resp.id] : undefined
    if (va === undefined && vb === undefined) return a.index - b.index
    if (va === undefined) return 1
    if (vb === undefined) return -1
    return sign * (va - vb)
  })
  const best = resp && done.length ? ranked.find((r) => r.results[resp.id] !== undefined) : undefined
  const shown = ranked.slice(0, 8)
  return (
    <Stack gap={8}>
      <Group justify="space-between" wrap="nowrap" align="start">
        <div style={{ minWidth: 0 }}>
          <Text fw={700} style={{ wordBreak: 'break-word' }}>{camp.title}</Text>
          <Text size="xs" c="dimmed">{camp.variables.length} variable(s) · {all.length} runs · {camp.owner_name}</Text>
        </div>
        <Badge variant="light">{camp.status}</Badge>
      </Group>
      <Progress.Root size="md">
        <Progress.Section value={(done.length / Math.max(1, all.length)) * 100} color="teal" />
        <Progress.Section value={(all.filter((r) => r.status === 'failed').length / Math.max(1, all.length)) * 100} color="red" />
      </Progress.Root>
      <Text size="10px" c="dimmed">{done.length} done · {all.filter((r) => r.status === 'failed').length} failed · {all.filter((r) => r.status === 'planned' || r.status === 'running').length} to do</Text>
      {best && resp && (
        <Box p={8} style={{ background: 'linear-gradient(90deg,#fff8e1,#ffffff)', borderRadius: 10 }}>
          <Group gap={6} wrap="nowrap">
            <IconTrophy size={16} color="#f59f00" />
            <Text size="sm"><b>Best so far: {fmtVal(best.results[resp.id])}{resp.unit ? ` ${resp.unit}` : ''}</b> {resp.name.toLowerCase()} (run {best.index})</Text>
          </Group>
          <Text size="xs" c="dimmed" mt={2}>{camp.variables.map((v) => `${v.name} ${fmtVal(best.factors[v.id])}${v.unit && v.kind !== 'categorical' ? ` ${v.unit}` : ''}`).join(' · ')}</Text>
        </Box>
      )}
      <Table.ScrollContainer minWidth={320}>
      <Table fz="xs" verticalSpacing={3} horizontalSpacing={6} withRowBorders={false} striped>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>#</Table.Th>
            {camp.variables.map((v) => <Table.Th key={v.id} style={{ whiteSpace: 'nowrap' }}>{v.name}</Table.Th>)}
            {camp.responses.map((r) => <Table.Th key={r.id} ta="right" style={{ whiteSpace: 'nowrap' }}>{r.name}{r.unit ? ` (${r.unit})` : ''}</Table.Th>)}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {shown.map((run) => (
            <Table.Tr key={run.id} style={best?.id === run.id ? { background: '#fff8e1' } : undefined}>
              <Table.Td><Group gap={4} wrap="nowrap"><Box w={6} h={6} style={{ borderRadius: 3, background: `var(--mantine-color-${STATUS_COLOR[run.status]}-5)` }} />{run.well || run.index}</Group></Table.Td>
              {camp.variables.map((v) => <Table.Td key={v.id} ff={MONO}>{fmtVal(run.factors[v.id])}</Table.Td>)}
              {camp.responses.map((r) => <Table.Td key={r.id} ta="right" ff={MONO} fw={best?.id === run.id ? 700 : 400}>{fmtVal(run.results[r.id])}</Table.Td>)}
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      </Table.ScrollContainer>
      {all.length > shown.length && <Text size="10px" c="dimmed">… and {all.length - shown.length} more runs (sorted by {resp?.name ?? 'run number'})</Text>}
    </Stack>
  )
}

/** Wrap anything that links to a campaign: hovering shows its runs and the best result. */
export function CampaignPreview({ id, children }: { id: string; children: ReactElement }) {
  const [open, setOpen] = useState(false)
  return (
    <HoverCard width={560} shadow="lg" openDelay={350} closeDelay={120} position="bottom" withinPortal middlewares={{ flip: true, shift: { padding: 12 } }} onOpen={() => setOpen(true)}>
      <HoverCard.Target>{children}</HoverCard.Target>
      <HoverCard.Dropdown p="md">{open && <CampaignBody id={id} />}</HoverCard.Dropdown>
    </HoverCard>
  )
}

function ExperimentBody({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['experiment', id], queryFn: () => api<Experiment>(`/api/experiments/${id}/`), staleTime: 30_000 })
  if (!q.data) return <Group justify="center" p="md"><Loader size="sm" /></Group>
  const e = q.data
  const n = 1 + (e.steps?.length ?? 0)
  const product = e.components.filter((c) => c.role === 'product' && c.step === n)[0]
  const lim = e.components.find((c) => c.is_limiting && c.step === 1)
  return (
    <Stack gap={8}>
      <Group justify="space-between" wrap="nowrap" align="start">
        <div style={{ minWidth: 0 }}>
          <Group gap={6}>
            <Badge variant="light" color="gray" ff={MONO}>{e.code}</Badge>
            {e.reaction_type && <Badge variant="light">{e.reaction_type}</Badge>}
            {n > 1 && <Badge variant="light" color="grape">{n} steps</Badge>}
          </Group>
          <Text fw={700} mt={4} style={{ wordBreak: 'break-word' }}>{e.title}</Text>
          <Text size="xs" c="dimmed">{e.owner_name} · {new Date(e.created_at).toLocaleDateString()} · {statusLabel(e.status)}</Text>
        </div>
        {product?.yield_percent != null && (
          <Box ta="right">
            <Text fz={26} fw={700} lh={1} c={product.yield_percent >= 70 ? 'teal' : product.yield_percent >= 40 ? 'orange' : 'red'}>{Math.round(product.yield_percent)}%</Text>
            <Text size="10px" c="dimmed">yield</Text>
          </Box>
        )}
      </Group>
      {e.reaction_smiles && <ReactionScheme smiles={e.reaction_smiles} />}
      <Text size="xs">
        {[lim?.mmol ? `${Number(lim.mmol.toPrecision(3))} mmol scale` : '', e.solvent, e.temperature, e.duration, e.atmosphere].filter(Boolean).join(' · ') || 'No conditions recorded'}
      </Text>
      {e.rating ? <Text size="xs" c="dimmed">Outcome {'★'.repeat(e.rating)}{'☆'.repeat(5 - e.rating)}</Text> : null}
    </Stack>
  )
}

/** Wrap anything that links to an experiment: hovering shows its scheme, yield and conditions. */
export function ExperimentPreview({ id, children }: { id: string; children: ReactElement }) {
  const [open, setOpen] = useState(false)
  return (
    <HoverCard width={480} shadow="lg" openDelay={400} closeDelay={120} position="bottom" withinPortal middlewares={{ flip: true, shift: { padding: 12 } }} onOpen={() => setOpen(true)}>
      <HoverCard.Target>{children}</HoverCard.Target>
      <HoverCard.Dropdown p="md">{open && <ExperimentBody id={id} />}</HoverCard.Dropdown>
    </HoverCard>
  )
}
