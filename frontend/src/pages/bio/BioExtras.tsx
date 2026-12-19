import { BarChart, DonutChart } from '@mantine/charts'
import {
  Badge,
  Box,
  Button,
  Card,
  Drawer,
  Grid,
  Group,
  NavLink,
  NumberInput,
  Select,
  SimpleGrid,
  Stack,
  Table,
  Text,
  TextInput,
  Textarea,
  ThemeIcon,
  Timeline,
  Tooltip,
} from '@mantine/core'
import { IconArrowDown, IconCheck, IconDna2, IconFlask, IconSnowflake, IconTruck } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api, post } from '../../api/client'
import type { Enzyme, Plasmid, PlasmidNode, PlasmidTracking, Strain } from '../../api/modules'
import type { Page } from '../../api/types'
import { useApp } from '../../components/context'
import { defaultGroup, fmt, fmtDate, GroupPicker, LocationPicker, notifyError, notifyOk } from '../../components/pickers'

const PALETTE = ['apple.6', 'teal.6', 'orange.6', 'grape.6', 'red.6', 'cyan.6', 'yellow.6', 'pink.6', 'indigo.6', 'lime.6']
const asDonut = (rows: { name: string; value: number }[]) => rows.map((r, i) => ({ ...r, color: PALETTE[i % PALETTE.length] }))

type Overview = {
  counts: Record<string, number>
  vector_types: { name: string; value: number }[]
  resistance: { name: string; value: number }[]
  strain_kinds: { name: string; value: number }[]
  biosafety: { name: string; value: number }[]
  sample_kinds: { name: string; value: number }[]
  enzyme_classes: { name: string; value: number }[]
  storage: { name: string; value: number }[]
  freezers: { name: string; value: number }[]
  recent_events: { plasmid: string; plasmid_id: string; label: string; note: string; date: string | null }[]
  lineage_roots: number
}

export function BioOverview() {
  const o = useQuery({ queryKey: ['bio-overview'], queryFn: () => api<Overview>('/api/bio/overview/') })
  const d = o.data
  if (!d) return null
  const tile = (label: string, n: number, sub?: string) => (
    <Card padding="md">
      <Text size="xs" c="dimmed">{label}</Text>
      <Text fz={28} fw={700}>{n}</Text>
      {sub && <Text size="xs" c="dimmed">{sub}</Text>}
    </Card>
  )
  const donut = (title: string, rows: { name: string; value: number }[]) => (
    <Card>
      <Text fw={600} mb="xs">{title}</Text>
      {rows.length ? (
        <Group wrap="nowrap" align="center">
          <DonutChart size={130} thickness={22} data={asDonut(rows)} withTooltip tooltipDataSource="segment" />
          <Stack gap={4}>
            {asDonut(rows).map((r) => (
              <Group key={r.name} gap={6} wrap="nowrap">
                <Box w={10} h={10} style={{ borderRadius: 5, background: `var(--mantine-color-${r.color.replace('.', '-')})` }} />
                <Text size="xs">{r.name} <Text span c="dimmed">({r.value})</Text></Text>
              </Group>
            ))}
          </Stack>
        </Group>
      ) : <Text size="sm" c="dimmed">No data yet.</Text>}
    </Card>
  )
  return (
    <Stack gap="lg">
      <SimpleGrid cols={{ base: 2, sm: 3, lg: 6 }}>
        {tile('Plasmids', d.counts.plasmids, `${d.counts.verified_plasmids} sequence-verified`)}
        {tile('Strains & cell lines', d.counts.strains)}
        {tile('Enzymes', d.counts.enzymes)}
        {tile('Samples', d.counts.samples, `${d.counts.samples_available} available`)}
        {tile('Oligos', d.counts.oligos)}
        {tile('Plates', d.counts.plates)}
      </SimpleGrid>
      <SimpleGrid cols={{ base: 1, md: 2, lg: 3 }}>
        {donut('Vector types', d.vector_types)}
        {donut('Antibiotic resistance', d.resistance)}
        {donut('Enzyme classes (EC)', d.enzyme_classes)}
        {donut('Strains & cell lines', d.strain_kinds)}
        {donut('Biosafety levels', d.biosafety)}
        {donut('Samples by type', d.sample_kinds)}
      </SimpleGrid>
      <Grid>
        <Grid.Col span={{ base: 12, md: 7 }}>
          <Card>
            <Text fw={600} mb="xs">Samples per storage location</Text>
            {d.freezers.length ? (
              <BarChart h={40 + 34 * d.freezers.length} data={d.freezers} dataKey="name" orientation="vertical" yAxisProps={{ width: 220 }} series={[{ name: 'value', label: 'samples', color: 'apple.6' }]} />
            ) : <Text size="sm" c="dimmed">No samples stored yet.</Text>}
          </Card>
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 5 }}>
          <Card>
            <Text fw={600} mb="xs">Recent plasmid activity</Text>
            <Timeline bulletSize={18} lineWidth={2}>
              {d.recent_events.map((e, i) => (
                <Timeline.Item key={i} title={`${e.plasmid}: ${e.label}`}>
                  <Text size="xs" c="dimmed">{fmtDate(e.date)} {e.note && `· ${e.note}`}</Text>
                </Timeline.Item>
              ))}
            </Timeline>
            {!d.recent_events.length && <Text size="sm" c="dimmed">Nothing yet.</Text>}
          </Card>
        </Grid.Col>
      </Grid>
    </Stack>
  )
}

// --- enzymes -------------------------------------------------------------------------------

type ClassTree = { tree: { class: string; name: string; count: number; subclasses: { subclass: string; name: string; count: number }[] }[]; common: Record<string, string> }
const STORAGE: Record<string, string> = { '-80': '−80 °C', '-20': '−20 °C', '4': '4 °C', rt: 'RT', ln2: 'LN₂' }

export function Enzymes() {
  const { me } = useApp()
  const qc = useQueryClient()
  const [ecClass, setEcClass] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<Enzyme | 'new' | null>(null)
  const tree = useQuery({ queryKey: ['enzyme-tree'], queryFn: () => api<ClassTree>('/api/enzymes/classification/') })
  const list = useQuery({
    queryKey: ['enzymes', ecClass, q],
    queryFn: () => api<Page<Enzyme>>(`/api/enzymes/?page_size=200${ecClass ? `&ec_class=${ecClass}` : ''}&q=${encodeURIComponent(q)}`),
  })
  return (
    <Grid gutter="lg">
      <Grid.Col span={{ base: 12, md: 3 }}>
        <Card padding="xs">
          <Text fw={600} px="xs" pt="xs">EC classification</Text>
          <NavLink label="All enzymes" active={!ecClass} onClick={() => setEcClass(null)} />
          {tree.data?.tree.map((c) => (
            <NavLink
              key={c.class}
              label={`EC ${c.class} · ${c.name}`}
              rightSection={c.count ? <Badge size="sm">{c.count}</Badge> : null}
              active={ecClass === c.class}
              onClick={() => setEcClass(c.class === '?' ? null : c.class)}
              childrenOffset={12}
              defaultOpened={false}
            >
              {c.subclasses.map((s) => (
                <NavLink key={s.subclass} label={<Text size="xs">{s.subclass} {s.name}</Text>} rightSection={<Badge size="xs" variant="outline">{s.count}</Badge>} />
              ))}
            </NavLink>
          ))}
        </Card>
      </Grid.Col>
      <Grid.Col span={{ base: 12, md: 9 }}>
        <Group mb="sm">
          <TextInput placeholder="Name, EC, organism, UniProt, variant" value={q} onChange={(e) => setQ(e.target.value)} w={320} />
          <Button onClick={() => setOpen('new')}>New enzyme</Button>
        </Group>
        <Card padding={0}>
          <Table.ScrollContainer minWidth={560}>
          <Table highlightOnHover>
            <Table.Thead>
              <Table.Tr><Table.Th>Code</Table.Th><Table.Th>Enzyme</Table.Th><Table.Th>EC</Table.Th><Table.Th>Activity</Table.Th><Table.Th>Storage</Table.Th></Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {list.data?.results.map((e) => (
                <Table.Tr key={e.id} onClick={() => setOpen(e)} style={{ cursor: 'pointer', opacity: e.is_available ? 1 : 0.5 }}>
                  <Table.Td ff="ui-monospace, Menlo, monospace" fw={600}>{e.code}</Table.Td>
                  <Table.Td>
                    {e.name} {e.variant && <Badge size="xs" color="grape">{e.variant}</Badge>}
                    <Text size="xs" c="dimmed">{[e.organism, e.uniprot_id && `UniProt ${e.uniprot_id}`, e.cofactors].filter(Boolean).join(' · ')}</Text>
                  </Table.Td>
                  <Table.Td>
                    <Tooltip label={[e.ec_info.class_name, e.ec_info.subclass_name].filter(Boolean).join(' › ') || 'unclassified'}>
                      <Badge variant="light" ff="ui-monospace, Menlo, monospace">{e.ec_number || '—'}</Badge>
                    </Tooltip>
                  </Table.Td>
                  <Table.Td><Text size="sm">{e.activity != null ? `${fmt(e.activity)} ${e.activity_unit}` : ''}</Text></Table.Td>
                  <Table.Td>
                    <Group gap={4} wrap="nowrap">
                      <IconSnowflake size={14} color="#0071e3" />
                      <Text size="sm">{STORAGE[e.storage_temperature]}</Text>
                    </Group>
                    <Text size="xs" c="dimmed">{e.location_path}{e.box_position && ` · ${e.box_position}`}</Text>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          </Table.ScrollContainer>
          {!list.data?.results.length && <Text c="dimmed" p="lg">No enzymes here.</Text>}
        </Card>
      </Grid.Col>
      <Drawer opened={!!open} onClose={() => setOpen(null)} position="right" size="lg" title={open === 'new' ? 'New enzyme' : open ? `${open.code} ${open.name}` : ''}>
        {open && <EnzymeForm key={open === 'new' ? 'new' : open.id} enzyme={open === 'new' ? null : open} common={tree.data?.common ?? {}} defaultGroupId={defaultGroup(me)} onDone={() => { setOpen(null); qc.invalidateQueries({ queryKey: ['enzymes'] }); qc.invalidateQueries({ queryKey: ['enzyme-tree'] }) }} />}
      </Drawer>
    </Grid>
  )
}

function EnzymeForm({ enzyme, common, defaultGroupId, onDone }: { enzyme: Enzyme | null; common: Record<string, string>; defaultGroupId: string | null; onDone: () => void }) {
  const plasmids = useQuery({ queryKey: ['plasmids', 'all'], queryFn: () => api<Page<Plasmid>>('/api/plasmids/?page_size=500') })
  const strains = useQuery({ queryKey: ['strains', 'all'], queryFn: () => api<Page<Strain>>('/api/strains/?page_size=500') })
  const [v, setV] = useState<Partial<Enzyme>>(enzyme ?? { group: defaultGroupId ?? '', form: 'solution', storage_temperature: '-20', concentration_unit: 'mg/mL', activity_unit: 'U/mL', amount_unit: 'µL', is_available: true })
  const ecInfo = useQuery({ queryKey: ['ec', v.ec_number], queryFn: () => api<Enzyme['ec_info']>(`/api/bio/ec/?ec=${encodeURIComponent(v.ec_number ?? '')}`), enabled: !!v.ec_number })
  const save = useMutation({
    mutationFn: () => (enzyme ? api(`/api/enzymes/${enzyme.id}/`, { method: 'PATCH', body: JSON.stringify(v) }) : post('/api/enzymes/', v)),
    onSuccess: () => { notifyOk('Saved'); onDone() },
    onError: notifyError,
  })
  const set = (k: keyof Enzyme) => (val: unknown) => setV({ ...v, [k]: val })
  return (
    <Stack gap="xs">
      {!enzyme && <GroupPicker value={v.group ?? null} onChange={(g) => setV({ ...v, group: g ?? '' })} />}
      <Select label="Quick pick (common enzymes)" searchable clearable data={Object.keys(common)} onChange={(n) => n && setV({ ...v, name: n, ec_number: common[n] })} />
      <Group grow>
        <TextInput label="Name" required value={v.name ?? ''} onChange={(e) => set('name')(e.target.value)} />
        <TextInput label="EC number" placeholder="3.1.1.3" value={v.ec_number ?? ''} onChange={(e) => set('ec_number')(e.target.value)} />
      </Group>
      {ecInfo.data?.valid && <Text size="xs" c="apple">{ecInfo.data.class_name}{ecInfo.data.subclass_name ? ` › ${ecInfo.data.subclass_name}` : ''}</Text>}
      <Group grow>
        <TextInput label="Organism" value={v.organism ?? ''} onChange={(e) => set('organism')(e.target.value)} />
        <TextInput label="UniProt" value={v.uniprot_id ?? ''} onChange={(e) => set('uniprot_id')(e.target.value)} />
        <TextInput label="Variant / mutations" value={v.variant ?? ''} onChange={(e) => set('variant')(e.target.value)} />
      </Group>
      <Group grow>
        <Select label="Form" data={[{ value: 'solution', label: 'Solution' }, { value: 'lyophilised', label: 'Lyophilised' }, { value: 'glycerol', label: 'Glycerol stock' }, { value: 'immobilised', label: 'Immobilised' }, { value: 'lysate', label: 'Lysate / CFE' }]} value={v.form} onChange={set('form')} />
        <TextInput label="Cofactors" placeholder="NADPH, PLP, Mg²⁺" value={v.cofactors ?? ''} onChange={(e) => set('cofactors')(e.target.value)} />
      </Group>
      <Group grow>
        <NumberInput label="Activity" value={v.activity ?? ''} onChange={(x) => set('activity')(x === '' ? null : Number(x))} />
        <TextInput label="unit" value={v.activity_unit ?? ''} onChange={(e) => set('activity_unit')(e.target.value)} />
        <NumberInput label="Concentration" value={v.concentration ?? ''} onChange={(x) => set('concentration')(x === '' ? null : Number(x))} />
        <TextInput label="unit" value={v.concentration_unit ?? ''} onChange={(e) => set('concentration_unit')(e.target.value)} />
      </Group>
      <Group grow>
        <NumberInput label="Optimum pH" decimalScale={1} value={v.optimum_ph ?? ''} onChange={(x) => set('optimum_ph')(x === '' ? null : Number(x))} />
        <NumberInput label="Optimum T (°C)" value={v.optimum_temperature ?? ''} onChange={(x) => set('optimum_temperature')(x === '' ? null : Number(x))} />
        <NumberInput label="Amount left" value={v.amount ?? ''} onChange={(x) => set('amount')(x === '' ? null : Number(x))} />
        <TextInput label="unit" value={v.amount_unit ?? ''} onChange={(e) => set('amount_unit')(e.target.value)} />
      </Group>
      <Group grow>
        <Select label="Storage" data={Object.entries(STORAGE).map(([value, label]) => ({ value, label }))} value={v.storage_temperature} onChange={set('storage_temperature')} />
        <LocationPicker label="Location" value={v.location ?? null} onChange={set('location')} />
        <TextInput label="Box position" placeholder="C5" value={v.box_position ?? ''} onChange={(e) => set('box_position')(e.target.value)} />
      </Group>
      <Group grow>
        <Select label="Expression plasmid" clearable searchable data={(plasmids.data?.results ?? []).map((p) => ({ value: p.id, label: `${p.code} ${p.name}` }))} value={v.expression_plasmid ?? null} onChange={set('expression_plasmid')} />
        <Select label="Expression host" clearable searchable data={(strains.data?.results ?? []).map((s) => ({ value: s.id, label: `${s.code} ${s.name}` }))} value={v.expression_strain ?? null} onChange={set('expression_strain')} />
      </Group>
      <Group grow>
        <TextInput label="Supplier" value={v.supplier ?? ''} onChange={(e) => set('supplier')(e.target.value)} />
        <TextInput label="Lot" value={v.lot_number ?? ''} onChange={(e) => set('lot_number')(e.target.value)} />
        <TextInput label="Buffer" value={v.buffer ?? ''} onChange={(e) => set('buffer')(e.target.value)} />
      </Group>
      <Textarea label="Notes" value={v.notes ?? ''} onChange={(e) => set('notes')(e.target.value)} />
      <Button onClick={() => save.mutate()} disabled={!v.name} loading={save.isPending}>Save</Button>
    </Stack>
  )
}

// --- plasmid tracking ----------------------------------------------------------------------

const EVENT_ICON: Record<string, React.ReactNode> = {
  created: <IconDna2 size={12} />, derived: <IconArrowDown size={12} />, prepped: <IconFlask size={12} />,
  sequenced: <IconCheck size={12} />, transformed: <IconDna2 size={12} />, shipped: <IconTruck size={12} />,
  received: <IconTruck size={12} />, note: <IconDna2 size={12} />,
}

function Node({ n, current, onOpen }: { n: PlasmidNode; current?: boolean; onOpen: (id: string) => void }) {
  return (
    <Box
      onClick={() => !current && onOpen(n.id)}
      style={{ cursor: current ? 'default' : 'pointer', borderRadius: 12, padding: '6px 10px', border: current ? '2px solid #0071e3' : '1px solid var(--ct-line)', background: current ? '#e6f2ff' : '#fff', display: 'inline-block' }}
    >
      <Text size="xs" ff="ui-monospace, Menlo, monospace" fw={600}>{n.code} {n.verified && '✓'}</Text>
      <Text size="xs">{n.name}</Text>
    </Box>
  )
}

function Tree({ nodes, onOpen, depth = 0 }: { nodes: PlasmidNode[]; onOpen: (id: string) => void; depth?: number }) {
  return (
    <Stack gap={6} pl={depth ? 18 : 0} style={depth ? { borderLeft: '2px solid var(--ct-line)' } : undefined}>
      {nodes.map((n) => (
        <div key={n.id}>
          <Node n={n} onOpen={onOpen} />
          {n.children && n.children.length > 0 && <Box mt={6}><Tree nodes={n.children} onOpen={onOpen} depth={depth + 1} /></Box>}
        </div>
      ))}
    </Stack>
  )
}

export function PlasmidTrackingView({ plasmidId, onOpen }: { plasmidId: string; onOpen: (id: string) => void }) {
  const qc = useQueryClient()
  const t = useQuery({ queryKey: ['plasmid-tracking', plasmidId], queryFn: () => api<PlasmidTracking>(`/api/plasmids/${plasmidId}/tracking/`) })
  const [ev, setEv] = useState({ kind: 'shipped', note: '', date: '' })
  const log = useMutation({
    mutationFn: () => post(`/api/plasmids/${plasmidId}/log-event/`, { ...ev, date: ev.date || null }),
    onSuccess: () => { setEv({ ...ev, note: '' }); qc.invalidateQueries({ queryKey: ['plasmid-tracking', plasmidId] }) },
    onError: notifyError,
  })
  const d = t.data
  if (!d) return null
  return (
    <Stack>
      <SimpleGrid cols={3}>
        <Card padding="sm"><Text size="xs" c="dimmed">Stocks available</Text><Text fw={700} fz={22}>{d.summary.stocks_available}/{d.summary.stocks_total}</Text></Card>
        <Card padding="sm"><Text size="xs" c="dimmed">Strains carrying it</Text><Text fw={700} fz={22}>{d.strains.length}</Text></Card>
        <Card padding="sm"><Text size="xs" c="dimmed">Sequence</Text><Badge mt={6} color={d.summary.verified ? 'teal' : 'orange'}>{d.summary.verified ? 'verified' : 'not verified'}</Badge></Card>
      </SimpleGrid>
      <Card>
        <Text fw={600} mb="sm">Lineage</Text>
        <Stack gap={6} align="flex-start">
          {d.ancestors.map((a) => (
            <Stack key={a.id} gap={2} align="flex-start"><Node n={a} onOpen={onOpen} /><IconArrowDown size={14} color="#aeaeb2" /></Stack>
          ))}
          <Node n={d.plasmid} current onOpen={onOpen} />
          {d.descendants.length > 0 && <Box pl={18} mt={4}><Tree nodes={d.descendants} onOpen={onOpen} depth={1} /></Box>}
          {!d.ancestors.length && !d.descendants.length && <Text size="xs" c="dimmed">No parent or derivatives recorded. Set “parent” when you clone a new construct.</Text>}
        </Stack>
      </Card>
      <Card>
        <Text fw={600} mb="sm">Stocks</Text>
        <Table.ScrollContainer minWidth={560}>
        <Table>
          <Table.Tbody>
            {d.stocks.map((s) => (
              <Table.Tr key={s.id} opacity={s.available ? 1 : 0.5}>
                <Table.Td ff="ui-monospace, Menlo, monospace">{s.barcode}</Table.Td>
                <Table.Td>{s.kind}<Text size="xs" c="dimmed">{s.name}</Text></Table.Td>
                <Table.Td><Text size="xs">{s.location}{s.box_position && ` · ${s.box_position}`}</Text></Table.Td>
                <Table.Td><Text size="xs">{s.concentration != null && `${fmt(s.concentration)} ${s.concentration_unit}`}{s.volume_ul != null && ` · ${fmt(s.volume_ul)} µL`}</Text></Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        </Table.ScrollContainer>
        {!d.stocks.length && <Text size="sm" c="dimmed">No stocks: add a DNA prep or glycerol stock in Samples.</Text>}
      </Card>
      <Card>
        <Text fw={600} mb="sm">History</Text>
        <Timeline bulletSize={22} lineWidth={2}>
          {d.events.map((e) => (
            <Timeline.Item key={e.id} bullet={<ThemeIcon size={22} radius="xl" variant="light">{EVENT_ICON[e.kind]}</ThemeIcon>} title={e.label}>
              <Text size="xs" c="dimmed">{fmtDate(e.date)} {e.user && `· ${e.user}`}</Text>
              {e.note && <Text size="sm">{e.note}</Text>}
            </Timeline.Item>
          ))}
        </Timeline>
        <Group mt="md" align="end" gap="xs">
          <Select size="xs" label="Log an event" w={150} data={[{ value: 'sequenced', label: 'Sequenced' }, { value: 'shipped', label: 'Shipped / shared' }, { value: 'received', label: 'Received' }, { value: 'note', label: 'Note' }]} value={ev.kind} onChange={(k) => k && setEv({ ...ev, kind: k })} />
          <TextInput size="xs" type="date" label="Date" value={ev.date} onChange={(e) => setEv({ ...ev, date: e.target.value })} />
          <TextInput size="xs" label="Note" w={220} value={ev.note} onChange={(e) => setEv({ ...ev, note: e.target.value })} />
          <Button size="xs" onClick={() => log.mutate()}>Add</Button>
        </Group>
      </Card>
    </Stack>
  )
}

// --- freezer box map -----------------------------------------------------------------------

type Box_ = { location: string; rows: number; cols: number; items: { type: string; id: string; position: string; label: string; code: string; kind: string; available: boolean; detail: string }[] }
const KIND_COLOR: Record<string, string> = { glycerol: '#0071e3', dna: '#34c759', cells: '#ff9500', protein: '#af52de', antibody: '#ff2d55', enzyme: '#5ac8fa', rna: '#30b0c7', serum: '#a2845e', other: '#8e8e93' }

export function BoxMap() {
  const [loc, setLoc] = useState<string | null>(null)
  const box = useQuery({ queryKey: ['box-map', loc], queryFn: () => api<Box_>(`/api/bio/box-map/?location=${loc}`), enabled: !!loc })
  const d = box.data
  const at = new Map((d?.items ?? []).filter((i) => i.position).map((i) => [i.position.toUpperCase(), i]))
  const loose = (d?.items ?? []).filter((i) => !i.position)
  return (
    <Stack>
      <LocationPicker label="Freezer box or rack" value={loc} onChange={setLoc} maw={420} />
      {d && (
        <Grid>
          <Grid.Col span={{ base: 12, md: 8 }}>
            <Card>
              <Text fw={600} mb="xs">{d.location}</Text>
              <table style={{ borderCollapse: 'separate', borderSpacing: 4 }}>
                <thead><tr><th />{Array.from({ length: d.cols }, (_, c) => <th key={c}><Text size="xs" c="dimmed">{c + 1}</Text></th>)}</tr></thead>
                <tbody>
                  {Array.from({ length: d.rows }, (_, r) => (
                    <tr key={r}>
                      <th><Text size="xs" c="dimmed">{String.fromCharCode(65 + r)}</Text></th>
                      {Array.from({ length: d.cols }, (_, c) => {
                        const pos = `${String.fromCharCode(65 + r)}${c + 1}`
                        const it = at.get(pos)
                        return (
                          <td key={c}>
                            <Tooltip label={it ? `${pos} · ${it.label} (${it.code}) ${it.detail}` : `${pos} · empty`} disabled={false}>
                              <div style={{ width: 38, height: 38, borderRadius: 19, border: '1px solid var(--ct-line)', background: it ? KIND_COLOR[it.kind] ?? '#8e8e93' : '#f5f5f7', opacity: it && !it.available ? 0.35 : 1, display: 'grid', placeItems: 'center' }}>
                                {it && <Text size="9px" c="white" fw={700}>{it.code.slice(-3)}</Text>}
                              </div>
                            </Tooltip>
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </Grid.Col>
          <Grid.Col span={{ base: 12, md: 4 }}>
            <Card>
              <Text fw={600} mb="xs">Legend</Text>
              {Object.entries(KIND_COLOR).map(([k, c]) => (
                <Group key={k} gap={6}><Box w={12} h={12} style={{ borderRadius: 6, background: c }} /><Text size="xs">{k}</Text></Group>
              ))}
              <Text size="xs" c="dimmed" mt="sm">{d.items.length} items · {d.rows * d.cols - at.size} free positions</Text>
              {loose.length > 0 && <Text size="xs" c="orange" mt="xs">{loose.length} item(s) without a box position.</Text>}
            </Card>
          </Grid.Col>
        </Grid>
      )}
    </Stack>
  )
}
