/** What is stored in a cabinet or room on the map, and the legend for the colour modes. */
import { Alert, Anchor, Badge, Group, Progress, Stack, Table, Text, Tooltip } from '@mantine/core'
import { IconAlertTriangle } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'

import { api } from '../../api/client'
import type { Container, Page } from '../../api/types'
import { formatAmount } from '../../components/context'
import { alertsOf, CLASS_INFO, fillColor, type ColorMode, type Stats } from './iso'

const today = () => new Date().toISOString().slice(0, 10)

export function StockSummary({ stats, capacity, storage, q }: { stats: Stats; capacity: number; storage: string | null; q: string }) {
  const alerts = alertsOf(stats)
  const fill = capacity > 0 ? stats.bottles / capacity : null
  const classes = Object.entries(stats.classes).sort((a, b) => b[1] - a[1])
  return (
    <Stack gap={6}>
      <Group justify="space-between">
        <Text size="sm" fw={600}>{stats.bottles} bottle{stats.bottles === 1 ? '' : 's'}</Text>
        {fill != null && <Text size="xs" c="dimmed">{Math.round(fill * 100)} % of {capacity}</Text>}
      </Group>
      {fill != null && <Progress value={Math.min(100, fill * 100)} color={fillColor(fill)} size="sm" aria-label="How full" />}
      {!!classes.length && (
        <Group gap={4}>
          {classes.map(([k, n]) => (
            <Badge key={k} size="sm" variant="light" leftSection={<span className="ct-dot" style={{ background: CLASS_INFO[k]?.color }} />} color="gray">
              {CLASS_INFO[k]?.label ?? k} {n}
            </Badge>
          ))}
        </Group>
      )}
      {stats.clashes.length > 0 && (
        <Alert color="red" p={6} icon={<IconAlertTriangle size={16} />} title="Keep these apart">
          <Text size="xs">{stats.clashes.map((p) => p.map((c) => CLASS_INFO[c]?.label ?? c).join(' + ')).join('; ')} share this storage. Move one class to its own cabinet.</Text>
        </Alert>
      )}
      {alerts.filter((a) => a.key !== 'clash').map((a) => (
        <Group key={a.key} gap={6}><Badge size="sm" color={a.color} variant="filled" circle>{a.n}</Badge><Text size="xs">{a.label}</Text></Group>
      ))}
      {q && stats.hits > 0 && <Text size="xs" c="cyan.8" fw={600}>{stats.hits} bottle{stats.hits === 1 ? '' : 's'} matching “{q}”</Text>}
      {storage && <Contents storage={storage} q={q} />}
    </Stack>
  )
}

/** The bottles in one storage place, expired and matching ones first. */
function Contents({ storage, q }: { storage: string; q: string }) {
  const res = useQuery({
    queryKey: ['lab-map-contents', storage, q],
    queryFn: () => api<Page<Container>>(`/api/containers/?location=${storage}&page_size=200`),
  })
  const rows = res.data?.results ?? []
  const t = today()
  const ql = q.trim().toLowerCase()
  const match = (c: Container) => !!ql && (c.compound_detail?.name ?? '').toLowerCase().includes(ql)
  const sorted = [...rows].sort((a, b) => Number(match(b)) - Number(match(a)) || Number(!!b.expiry_date && b.expiry_date < t) - Number(!!a.expiry_date && a.expiry_date < t))
  if (!rows.length) return res.isLoading ? null : <Text size="xs" c="dimmed">Nothing stored here.</Text>
  return (
    <div style={{ maxHeight: 260, overflow: 'auto' }}>
      <Table.ScrollContainer minWidth={320}>
      <Table fz="xs" verticalSpacing={2}>
        <Table.Tbody>
          {sorted.slice(0, 60).map((c) => {
            const expired = !!c.expiry_date && c.expiry_date < t
            return (
              <Table.Tr key={c.id} style={match(c) ? { background: 'var(--mantine-color-cyan-0)' } : undefined}>
                <Table.Td><Anchor component={Link} to={`/containers/${c.id}`} size="xs">{c.compound_detail?.name ?? c.barcode}</Anchor></Table.Td>
                <Table.Td ta="right" style={{ whiteSpace: 'nowrap' }}>{formatAmount(c.amount, c.unit)}</Table.Td>
                <Table.Td ta="right">{expired && <Tooltip label={`Expired ${c.expiry_date}`}><Badge size="xs" color="red">exp</Badge></Tooltip>}</Table.Td>
              </Table.Tr>
            )
          })}
        </Table.Tbody>
      </Table>
      </Table.ScrollContainer>
      {rows.length > 60 && <Text size="xs" c="dimmed">…and {rows.length - 60} more</Text>}
    </div>
  )
}

const swatch = (color: string, label: string) => (
  <Group key={label} gap={4} wrap="nowrap"><span className="ct-dot" style={{ background: color }} /><Text size="xs">{label}</Text></Group>
)

export function Legend({ mode }: { mode: ColorMode }) {
  if (mode === 'look') {
    return <Group gap="md">{[['#facc15', 'Flammables cabinet'], ['#60a5fa', 'Acids / bases'], ['#e8f1f8', 'Fridge / freezer'], ['#7dd3fc', 'Fume hood'], ['#5eead4', 'Instrument'], ['#f87171', 'Safety']].map(([c, l]) => swatch(c, l))}<Text size="xs" c="dimmed">Pins: things to check</Text></Group>
  }
  if (mode === 'hazard') {
    return <Group gap="md">{Object.values(CLASS_INFO).map((c) => swatch(c.color, c.label))}{swatch('#dc2626', 'Clashing classes together')}</Group>
  }
  if (mode === 'fill') {
    return <Group gap="md">{swatch('#22c55e', 'Room to spare')}{swatch('#f59e0b', 'Over 60 %')}{swatch('#ef4444', 'Over 85 %')}{swatch('#b91c1c', 'Overfull')}<Text size="xs" c="dimmed">Without a set size, compared with the fullest one here</Text></Group>
  }
  return <Group gap="md">{swatch('#ef4444', 'Expired, clash or peroxide test due')}{swatch('#fb923c', 'Wrong storage')}{swatch('#facc15', 'Expiring or running low')}{swatch('#86efac', 'All fine')}</Group>
}
