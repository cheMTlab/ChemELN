import { ScatterChart } from '@mantine/charts'
import {
  Alert,
  Badge,
  Box,
  Button,
  Card,
  Chip,
  CopyButton,
  Grid,
  Group,
  NavLink,
  NumberInput,
  ScrollArea,
  Select,
  SimpleGrid,
  Stack,
  Table,
  Text,
  Textarea,
  TextInput,
  Title,
  UnstyledButton,
} from '@mantine/core'
import { useDebouncedValue } from '@mantine/hooks'
import { IconCalculator, IconChartLine, IconExternalLink, IconSearch, IconSettings, IconStar, IconTable } from '@tabler/icons-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import { api, type Me, post } from '../api/client'
import { can, useApp } from '../components/context'
import { asTool, type LabTool, LabToolManager, type LinkTool } from './LabToolEditor'

import { downloadXlsx, exportChartPng, exportChartSvg } from '../components/exporting'
import { plainSub, rich } from '../components/RichText'
import { CATEGORIES, TOOLS, type Tool } from '../tools'
import { linearFit } from '../tools/fits'
import type { CalcTool, FitTool, Out, TableTool, Vals } from '../tools/types'

const fmtOut = (o: Out) => {
  if (typeof o.value === 'string') return o.value
  if (!Number.isFinite(o.value)) return '—'
  const a = Math.abs(o.value)
  if (a !== 0 && (a < 1e-3 || a >= 1e6)) return o.value.toExponential(Math.max(2, Math.min(o.digits ?? 4, 6)))
  return o.value.toLocaleString(undefined, { maximumFractionDigits: o.digits ?? 4 })
}

const ICON = { calc: <IconCalculator size={14} />, fit: <IconChartLine size={14} />, table: <IconTable size={14} />, link: <IconExternalLink size={14} /> }
type AnyTool = Tool | LinkTool

export default function Tools() {
  const [params, setParams] = useSearchParams()
  const [q, setQ] = useState('')
  const [dq] = useDebouncedValue(q, 150)
  const [cat, setCat] = useState<string | null>(null)
  const { me } = useApp()
  const qc = useQueryClient()
  const manager = can(me, 'lab_manager')
  const [managing, setManaging] = useState(false)
  const lab = useQuery({ queryKey: ['lab-tools'], queryFn: () => api<LabTool[]>('/api/lab-tools/'), staleTime: 60_000 })
  // the built-in tools minus those hidden for this lab, plus the lab's own
  const all = useMemo<AnyTool[]>(() => {
    const hidden = new Set((lab.data ?? []).filter((t) => t.kind === 'hide').map((t) => t.builtin))
    return [...TOOLS.filter((t) => !hidden.has(t.id)), ...(lab.data ?? []).map(asTool).filter((t): t is NonNullable<typeof t> => !!t)]
  }, [lab.data])
  const categories = useMemo(() => [...CATEGORIES.filter((c) => all.some((t) => t.category === c)), ...[...new Set(all.map((t) => t.category))].filter((c) => !CATEGORIES.includes(c))], [all])
  // most used first, per person
  const usage = useMemo(() => me?.preferences?.tool_usage ?? {}, [me?.preferences?.tool_usage])
  const used = (id: string) => {
    qc.setQueryData<Me>(['me'], (old) => old && { ...old, preferences: { ...old.preferences, tool_usage: { ...(old.preferences?.tool_usage ?? {}), [id]: ((old.preferences?.tool_usage ?? {})[id] ?? 0) + 1 } } })
    post('/api/me/tool-used/', { tool: id }).catch(() => undefined)
  }
  const found = all.find((t) => t.id === params.get('tool'))
  const current = found && found.kind !== 'link' ? found : null
  const top = useRef<HTMLDivElement>(null)
  const lastScroll = useRef(0)
  const scrollToTop = () => {
    const el = top.current
    if (el && el.getBoundingClientRect().top < 64) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 80, behavior: 'smooth' })
  }
  const openTool = (t: AnyTool) => {
    used(t.id)
    if (t.kind === 'link') { window.open(t.url, t.url.startsWith('/') ? '_self' : '_blank', 'noopener'); return }
    lastScroll.current = window.scrollY
    setParams({ tool: t.id })
  }
  const back = () => {
    setParams({})
    requestAnimationFrame(() => window.scrollTo({ top: lastScroll.current }))
  }
  const pickCat = (c: string | null) => {
    setCat(c)
    if (current) setParams({})
    requestAnimationFrame(scrollToTop)
  }
  // a tool opened from further down the list is shown from its top
  useEffect(() => { if (current) requestAnimationFrame(scrollToTop) }, [current?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const list = useMemo(() => {
    const s = dq.toLowerCase()
    const hits = all.filter((t) => (!cat || t.category === cat) && (!s || `${t.name} ${t.description} ${t.keywords ?? ''} ${t.category}`.toLowerCase().includes(s)))
    return hits.map((t, i) => ({ t, i })).sort((a, b) => (usage[b.t.id] ?? 0) - (usage[a.t.id] ?? 0) || a.i - b.i).map((x) => x.t)
  }, [dq, cat, all, usage])
  const favourites = useMemo(() => all.filter((t) => (usage[t.id] ?? 0) > 0).sort((a, b) => (usage[b.id] ?? 0) - (usage[a.id] ?? 0)).slice(0, 6), [all, usage])
  return (
    <Stack gap="lg">
      <Group justify="space-between" align="end">
        <div>
          <Title order={1} fz={32}>Lab tools</Title>
          <Text c="dimmed">{all.length} calculators, plots and reference tables, your most used first. Everything runs in your browser.</Text>
        </div>
        {manager && <Button variant="default" leftSection={<IconSettings size={16} />} onClick={() => setManaging(true)}>Manage lab tools</Button>}
        <TextInput leftSection={<IconSearch size={16} />} placeholder="Search: dilution, Stern–Volmer, pKa, qPCR…" value={q} onChange={(e) => { setQ(e.target.value); if (current) setParams({}) }} w={{ base: '100%', sm: 360 }} radius="xl" />
      </Group>
      <Grid gutter="lg">
        <Grid.Col span={{ base: 12, md: 3 }} visibleFrom="md">
          <Card padding="xs" style={{ position: 'sticky', top: 80 }}>
            <NavLink component="button" label="All tools" active={!cat} onClick={() => pickCat(null)} rightSection={<Badge size="sm" variant="light" color="gray">{all.length}</Badge>} />
            {categories.map((c) => (
              <NavLink component="button" key={c} label={c} active={cat === c} onClick={() => pickCat(c)} rightSection={<Badge size="sm" variant="light" color="gray">{all.filter((t) => t.category === c).length}</Badge>} />
            ))}
          </Card>
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 9 }} ref={top}>
          {/* small screens: categories as a scrollable chip row instead of a tall list above the results */}
          <ScrollArea type="never" hiddenFrom="md" mb="md">
            <Group gap={6} wrap="nowrap">
              {[null, ...categories].map((c) => (
                <Chip key={c ?? 'all'} size="sm" checked={cat === c} onChange={() => pickCat(c)} variant="light">
                  {c ?? 'All tools'}
                </Chip>
              ))}
            </Group>
          </ScrollArea>
          {!current && !dq && !cat && favourites.length > 0 && (
            <Group gap={6} mb="md">
              <Text size="xs" c="dimmed" fw={600}><IconStar size={12} style={{ verticalAlign: -1 }} /> Your most used</Text>
              {favourites.map((t) => <Button key={t.id} size="compact-sm" variant="light" radius="xl" onClick={() => openTool(t)}>{plainSub(t.name)}</Button>)}
            </Group>
          )}
          {current ? (
            <ToolPanel tool={current} onBack={back} />
          ) : (
            <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="md">
              {list.map((t) => (
                <UnstyledButton key={t.id} onClick={() => openTool(t)} style={{ display: 'block', height: '100%' }}>
                  <Card padding="md" style={{ height: '100%' }}>
                    <Group gap={6} mb={4}>
                      <Badge size="xs" variant="light" leftSection={ICON[t.kind]} color={t.kind === 'fit' ? 'grape' : t.kind === 'table' ? 'gray' : t.kind === 'link' ? 'blue' : 'apple'}>{t.kind === 'fit' ? 'plot' : t.kind}</Badge>
                      {t.id.startsWith('lab:') && <Badge size="xs" variant="outline" color="orange">our lab</Badge>}
                      <Text size="10px" c="dimmed" tt="uppercase" fw={600}>{t.category}</Text>
                    </Group>
                    <Text fw={600} size="sm">{rich(t.name)}</Text>
                    <Text size="xs" c="dimmed">{rich(t.description)}</Text>
                  </Card>
                </UnstyledButton>
              ))}
              {!list.length && <Text c="dimmed">No tool matches.</Text>}
            </SimpleGrid>
          )}
        </Grid.Col>
      </Grid>
      {manager && <LabToolManager opened={managing} onClose={() => setManaging(false)} tools={lab.data ?? []} />}
    </Stack>
  )
}

function ToolPanel({ tool, onBack }: { tool: Tool; onBack: () => void }) {
  return (
    <Stack>
      <Button variant="subtle" size="compact-sm" onClick={onBack} style={{ alignSelf: 'flex-start' }} px={4}>← All tools</Button>
      <div>
        <Text size="xs" c="dimmed" tt="uppercase" fw={600}>{tool.category}</Text>
        <Title order={2}>{rich(tool.name)}</Title>
        {tool.description && <Text c="dimmed">{rich(tool.description)}</Text>}
      </div>
      {tool.kind === 'calc' && <CalcPanel key={tool.id} tool={tool} />}
      {tool.kind === 'fit' && <FitPanel key={tool.id} tool={tool} />}
      {tool.kind === 'table' && <TablePanel tool={tool} />}
    </Stack>
  )
}

function CalcPanel({ tool }: { tool: CalcTool }) {
  const [v, setV] = useState<Vals>(() => Object.fromEntries(tool.inputs.map((i) => [i.key, i.default ?? ''])))
  let outs: Out[] = []
  let error = ''
  try {
    outs = tool.compute(v)
  } catch (e) {
    error = (e as Error).message
  }
  return (
    <Grid gutter="lg">
      <Grid.Col span={{ base: 12, md: 6 }}>
        <Card>
          <Stack gap="sm">
            {tool.inputs.map((i) =>
              i.type === 'text' ? (
                <TextInput key={i.key} label={rich(i.label)} value={String(v[i.key] ?? '')} onChange={(e) => setV({ ...v, [i.key]: e.target.value })} ff="ui-monospace, Menlo, monospace" />
              ) : i.type === 'select' ? (
                <Select key={i.key} label={rich(i.label)} data={i.options ?? []} value={String(v[i.key])} onChange={(x) => x && setV({ ...v, [i.key]: x })} />
              ) : (
                <NumberInput key={i.key} label={rich(i.label)} rightSection={i.unit ? <Text size="xs" c="dimmed" pr={8}>{rich(i.unit)}</Text> : undefined} rightSectionWidth={i.unit ? Math.max(40, i.unit.length * 8 + 16) : undefined} value={v[i.key] as number} onChange={(x) => setV({ ...v, [i.key]: x === '' ? '' : Number(x) })} decimalScale={10} />
              ),
            )}
          </Stack>
        </Card>
      </Grid.Col>
      <Grid.Col span={{ base: 12, md: 6 }}>
        <Card style={{ background: 'linear-gradient(180deg,#f5f9ff,#ffffff)' }}>
          <Text className="ct-eyebrow" mb="sm">Result</Text>
          {error ? <Alert color="orange">{error}</Alert> : (
            <Stack gap="xs">
              {outs.map((o, i) => (
                <Group key={i} justify="space-between" wrap="nowrap" style={{ borderBottom: i < outs.length - 1 ? '1px solid var(--ct-line)' : undefined, paddingBottom: 6 }}>
                  <Text size="sm" c="dimmed">{rich(o.label)}</Text>
                  <CopyButton value={fmtOut(o)}>
                    {({ copy, copied }) => (
                      <UnstyledButton onClick={copy} title="Copy">
                        <Text fw={700} fz={i === 0 ? 24 : 16} ff="ui-monospace, Menlo, monospace" c={copied ? 'teal' : undefined}>
                          {fmtOut(o)} {o.unit && <Text span size="sm" c="dimmed" fw={400}>{rich(o.unit)}</Text>}
                        </Text>
                      </UnstyledButton>
                    )}
                  </CopyButton>
                </Group>
              ))}
            </Stack>
          )}
        </Card>
      </Grid.Col>
    </Grid>
  )
}

function FitPanel({ tool }: { tool: FitTool }) {
  const [raw, setRaw] = useState(tool.example)
  const [p, setP] = useState<Vals>(() => Object.fromEntries((tool.params ?? []).map((i) => [i.key, i.default ?? 0])))
  const rows = raw.split(/\n/).map((l) => l.trim().split(/[\s,;\t]+/).map(Number)).filter((r) => r.length >= 2 && r.every(Number.isFinite)) as [number, number][]
  const params: Vals = { ...p }
  for (const k of ['i0', 'k0']) if (k in params && Number(params[k]) === 0 && rows.length) params[k] = rows[0][1]
  let pts: [number, number][] = []
  let res: ReturnType<typeof linearFit> | null = null
  let error = ''
  try {
    pts = rows.map(([x, y]) => tool.transform(x, y, params)).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y))
    if (pts.length >= 2) res = linearFit(pts)
    else error = 'Enter at least two data rows (x y).'
  } catch (e) {
    error = (e as Error).message
  }
  const xs = pts.map((q) => q[0])
  const lo = xs.length ? Math.min(...xs) : 0
  const hi = xs.length ? Math.max(...xs) : 0
  const line = res ? Array.from({ length: 30 }, (_, k) => { const x = lo + ((hi - lo) * k) / 29; return { x, y: res!.slope * x + res!.intercept } }) : []
  const chartRef = useRef<HTMLDivElement>(null)
  const fname = tool.id
  const excel = () => downloadXlsx(fname, [
    { name: 'Data', rows: [['x (as entered)', 'y (as entered)', plainSub(tool.xAxis), plainSub(tool.yAxis), 'fit'], ...rows.map(([x, y], i) => [x, y, pts[i]?.[0], pts[i]?.[1], res && pts[i] ? res.slope * pts[i][0] + res.intercept : null])] },
    { name: 'Fit', rows: [['Quantity', 'Value', 'Unit'], ['Slope', res?.slope ?? null], ['Intercept', res?.intercept ?? null], ['R²', res?.r2 ?? null],
      ...(res ? tool.results(res.slope, res.intercept, params).map((o) => [o.label, typeof o.value === 'number' ? o.value : String(o.value), o.unit ?? '']) : [])] },
  ])
  return (
    <Grid gutter="lg">
      <Grid.Col span={{ base: 12, md: 4 }}>
        <Card>
          <Text size="sm" fw={600}>Data: {rich(tool.xLabel)} and {rich(tool.yLabel)}</Text>
          <Text size="xs" c="dimmed" mb="xs">One pair per line, separated by space, tab, comma or semicolon. Paste from Excel works.</Text>
          <Textarea autosize minRows={8} ff="ui-monospace, Menlo, monospace" value={raw} onChange={(e) => setRaw(e.target.value)} />
          {(tool.params ?? []).map((i) => (
            <NumberInput key={i.key} mt="xs" label={rich(i.label)} rightSection={i.unit ? <Text size="xs" c="dimmed" pr={8}>{rich(i.unit)}</Text> : undefined} value={p[i.key] as number} onChange={(x) => setP({ ...p, [i.key]: Number(x) || 0 })} />
          ))}
        </Card>
      </Grid.Col>
      <Grid.Col span={{ base: 12, md: 8 }}>
        <Card>
          {error ? <Alert color="orange">{error}</Alert> : (
            <>
              <Group justify="flex-end" gap={6} mb={4}>
                <Button size="compact-xs" variant="light" onClick={() => exportChartPng(chartRef.current, fname)}>PNG</Button>
                <Button size="compact-xs" variant="light" onClick={() => exportChartSvg(chartRef.current, fname)}>SVG</Button>
                <Button size="compact-xs" variant="light" color="teal" onClick={excel}>Excel</Button>
              </Group>
              <div ref={chartRef}>
              <ScatterChart
                h={300}
                data={[
                  { name: 'data', color: 'apple.6', data: pts.map(([x, y]) => ({ x, y })) },
                  { name: 'fit', color: 'orange.5', data: line },
                ]}
                dataKey={{ x: 'x', y: 'y' }}
                xAxisLabel={plainSub(tool.xAxis)}
                yAxisLabel={plainSub(tool.yAxis)}
                valueFormatter={{ x: (v: number) => v.toPrecision(4), y: (v: number) => v.toPrecision(4) }}
              />
              </div>
              {res && (
                <SimpleGrid cols={{ base: 2, md: 3 }} mt="md">
                  <Res label="Slope" value={res.slope} />
                  <Res label="Intercept" value={res.intercept} />
                  <Res label="R²" value={res.r2} accent={res.r2 > 0.99 ? 'teal' : res.r2 > 0.95 ? 'orange' : 'red'} />
                  {tool.results(res.slope, res.intercept, params).map((o, i) => (
                    <Box key={i} p="sm" style={{ background: '#f5f9ff', borderRadius: 12 }}>
                      <Text size="xs" c="dimmed">{rich(o.label)}</Text>
                      <Text fw={700} ff="ui-monospace, Menlo, monospace">{fmtOut(o)} {o.unit && <Text span size="xs" c="dimmed">{rich(o.unit)}</Text>}</Text>
                    </Box>
                  ))}
                </SimpleGrid>
              )}
            </>
          )}
        </Card>
      </Grid.Col>
    </Grid>
  )
}

function Res({ label, value, accent }: { label: string; value: number; accent?: string }) {
  return (
    <Box p="sm" style={{ background: '#f5f5f7', borderRadius: 12 }}>
      <Text size="xs" c="dimmed">{label}</Text>
      <Text fw={700} c={accent} ff="ui-monospace, Menlo, monospace">{Math.abs(value) < 1e-3 || Math.abs(value) > 1e6 ? value.toExponential(4) : value.toPrecision(6)}</Text>
    </Box>
  )
}

function TablePanel({ tool }: { tool: TableTool }) {
  const [f, setF] = useState('')
  const rows = tool.rows.filter((r) => !f || r.join(' ').toLowerCase().includes(f.toLowerCase()))
  return (
    <Card padding="md">
      <Group justify="space-between" mb="sm">
        <TextInput placeholder="Filter…" value={f} onChange={(e) => setF(e.target.value)} maw={300} />
        <Button size="compact-xs" variant="light" color="teal" onClick={() => downloadXlsx(tool.id, [{ name: tool.name, rows: [tool.columns, ...rows] }])}>Excel</Button>
      </Group>
      <ScrollArea>
        <Table striped highlightOnHover>
          <Table.Thead><Table.Tr>{tool.columns.map((c) => <Table.Th key={c}>{rich(c)}</Table.Th>)}</Table.Tr></Table.Thead>
          <Table.Tbody>
            {rows.map((r, i) => <Table.Tr key={i}>{r.map((c, j) => <Table.Td key={j} fw={j === 0 ? 500 : undefined}>{rich(String(c))}</Table.Td>)}</Table.Tr>)}
          </Table.Tbody>
        </Table>
      </ScrollArea>
    </Card>
  )
}
