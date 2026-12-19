/** Antibodies, purified proteins, buffer & media recipes (scaled to any volume) and the
 * cell-culture passage log. Antibodies and proteins share one generic register. */
import {
  ActionIcon, Badge, Button, Card, Drawer, Grid, Group, NumberInput, Select, Stack, Switch, Table, Text, Textarea, TextInput,
} from '@mantine/core'
import { IconPlus, IconTrash } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api, post } from '../../api/client'
import type { Page } from '../../api/types'
import { useApp } from '../../components/context'
import { defaultGroup, fmt, fmtDate, GroupPicker, LocationPicker, notifyError, notifyOk } from '../../components/pickers'
import { rich } from '../../components/RichText'

type Row = Record<string, unknown> & { id: string }
const STORAGE = [
  { value: '-80', label: '−80 °C' }, { value: '-20', label: '−20 °C' }, { value: '4', label: '4 °C' },
  { value: 'rt', label: 'Room temperature' }, { value: 'ln2', label: 'Liquid nitrogen' },
]

type FieldSpec = { key: string; label: string; kind?: 'text' | 'number' | 'select' | 'textarea' | 'date' | 'bool' | 'location' | 'ref'; options?: { value: string; label: string }[]; url?: string; placeholder?: string; required?: boolean }

function useRefOptions(url?: string) {
  const q = useQuery({ queryKey: ['ref', url], queryFn: () => api<Page<Row>>(url!), enabled: !!url })
  return (q.data?.results ?? []).map((r) => ({ value: r.id, label: `${r.code ?? ''} ${r.name ?? ''}`.trim() }))
}

function FieldInput({ f, value, onChange }: { f: FieldSpec; value: unknown; onChange: (v: unknown) => void }) {
  const refs = useRefOptions(f.kind === 'ref' ? f.url : undefined)
  switch (f.kind) {
    case 'number': return <NumberInput label={f.label} value={(value as number) ?? ''} onChange={(x) => onChange(x === '' ? null : Number(x))} />
    case 'select': return <Select label={f.label} data={f.options ?? []} value={(value as string) ?? null} onChange={onChange} />
    case 'ref': return <Select label={f.label} clearable searchable data={refs} value={(value as string) ?? null} onChange={onChange} />
    case 'textarea': return <Textarea label={f.label} autosize minRows={2} value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value)} />
    case 'date': return <TextInput type="date" label={f.label} value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value || null)} />
    case 'bool': return <Switch mt="lg" label={f.label} checked={!!value} onChange={(e) => onChange(e.currentTarget.checked)} />
    case 'location': return <LocationPicker label={f.label} value={(value as string) ?? null} onChange={onChange} />
    default: return <TextInput label={f.label} required={f.required} placeholder={f.placeholder} value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value)} />
  }
}

function Register({ url, noun, fields, columns, defaults, search }: {
  url: string; noun: string; fields: FieldSpec[][]; defaults: Record<string, unknown>; search: string
  columns: { label: string; render: (r: Row) => React.ReactNode }[]
}) {
  const { me } = useApp()
  const qc = useQueryClient()
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<Row | 'new' | null>(null)
  const list = useQuery({ queryKey: [url, q], queryFn: () => api<Page<Row>>(`${url}?page_size=300&q=${encodeURIComponent(q)}`) })
  return (
    <>
      <Group mb="sm">
        <TextInput placeholder={search} value={q} onChange={(e) => setQ(e.target.value)} w={340} />
        <Button onClick={() => setOpen('new')}>New {noun}</Button>
      </Group>
      <Card padding={0}>
        <Table.ScrollContainer minWidth={560}>
        <Table highlightOnHover>
          <Table.Thead><Table.Tr>{columns.map((c) => <Table.Th key={c.label}>{c.label}</Table.Th>)}</Table.Tr></Table.Thead>
          <Table.Tbody>
            {list.data?.results.map((r) => (
              <Table.Tr key={r.id} onClick={() => setOpen(r)} style={{ cursor: 'pointer', opacity: r.is_available === false ? 0.5 : 1 }}>
                {columns.map((c) => <Table.Td key={c.label}>{c.render(r)}</Table.Td>)}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        </Table.ScrollContainer>
        {!list.data?.results.length && <Text c="dimmed" p="lg">Nothing here yet.</Text>}
      </Card>
      <Drawer opened={!!open} onClose={() => setOpen(null)} position="right" size="lg" title={open === 'new' ? `New ${noun}` : open ? String(open.code ?? open.name ?? noun) : ''}>
        {open && (
          <RegisterForm
            key={open === 'new' ? 'new' : open.id} url={url} fields={fields}
            row={open === 'new' ? null : open} defaults={{ group: defaultGroup(me) ?? '', ...defaults }}
            onDone={() => { setOpen(null); qc.invalidateQueries({ queryKey: [url] }) }}
          />
        )}
      </Drawer>
    </>
  )
}

function RegisterForm({ url, fields, row, defaults, onDone }: { url: string; fields: FieldSpec[][]; row: Row | null; defaults: Record<string, unknown>; onDone: () => void }) {
  const [v, setV] = useState<Record<string, unknown>>(row ?? defaults)
  const save = useMutation({
    mutationFn: () => (row ? api(`${url}${row.id}/`, { method: 'PATCH', body: JSON.stringify(v) }) : post(url, v)),
    onSuccess: () => { notifyOk('Saved'); onDone() },
    onError: notifyError,
  })
  const remove = useMutation({ mutationFn: () => api(`${url}${row!.id}/`, { method: 'DELETE' }), onSuccess: onDone, onError: notifyError })
  const required = fields.flat().filter((f) => f.required)
  return (
    <Stack gap="xs">
      {!row && <GroupPicker value={(v.group as string) ?? null} onChange={(g) => setV({ ...v, group: g ?? '' })} />}
      {fields.map((line, i) => (
        <Group grow key={i} align="flex-start">
          {line.map((f) => <FieldInput key={f.key} f={f} value={v[f.key]} onChange={(x) => setV((old) => ({ ...old, [f.key]: x }))} />)}
        </Group>
      ))}
      <Group>
        <Button onClick={() => save.mutate()} loading={save.isPending} disabled={required.some((f) => !v[f.key])}>Save</Button>
        {row && <Button variant="subtle" color="red" onClick={() => confirm('Delete this entry?') && remove.mutate()}>Delete</Button>}
      </Group>
    </Stack>
  )
}

const mono = { fontFamily: 'ui-monospace, Menlo, monospace', fontWeight: 600 }
const storageLabel = (r: Row) => (
  <><Text size="sm">{STORAGE.find((s) => s.value === r.storage_temperature)?.label}</Text>
    <Text size="xs" c="dimmed">{String(r.location_path ?? '')}{r.box_position ? ` · ${r.box_position}` : ''}</Text></>
)

export function Antibodies() {
  return (
    <Register
      url="/api/antibodies/" noun="antibody" search="Target, host, clone, conjugate, RRID, supplier"
      defaults={{ clonality: 'mono', storage_temperature: '4', is_available: true }}
      columns={[
        { label: 'Code', render: (r) => <span style={mono}>{String(r.code)}</span> },
        { label: 'Antibody', render: (r) => <><Text size="sm">anti-{String(r.target)} {r.conjugate ? <Badge size="xs" color="grape">{String(r.conjugate)}</Badge> : null}</Text>
          <Text size="xs" c="dimmed">{[r.host && `${r.host}`, r.clonality, r.clone && `clone ${r.clone}`, r.isotype].filter(Boolean).join(' · ')}</Text></> },
        { label: 'Applications', render: (r) => <Text size="sm">{String(r.applications ?? '')}</Text> },
        { label: 'Source', render: (r) => <><Text size="sm">{String(r.supplier ?? '')} {String(r.catalog_number ?? '')}</Text><Text size="xs" c="dimmed">{r.rrid ? `RRID:${String(r.rrid).replace(/^RRID:/, '')}` : ''}</Text></> },
        { label: 'Storage', render: storageLabel },
      ]}
      fields={[
        [{ key: 'target', label: 'Target (antigen)', required: true, placeholder: 'GFP, β-actin, phospho-ERK1/2' }, { key: 'host', label: 'Host', placeholder: 'mouse, rabbit, goat' }],
        [{ key: 'clonality', label: 'Clonality', kind: 'select', options: [{ value: 'mono', label: 'Monoclonal' }, { value: 'poly', label: 'Polyclonal' }, { value: 'recombinant', label: 'Recombinant' }] }, { key: 'clone', label: 'Clone' }, { key: 'isotype', label: 'Isotype' }],
        [{ key: 'conjugate', label: 'Conjugate', placeholder: 'HRP, Alexa Fluor 488' }, { key: 'reactivity', label: 'Reactivity', placeholder: 'human, mouse' }],
        [{ key: 'applications', label: 'Applications & dilutions', placeholder: 'WB 1:1000, IF 1:200' }, { key: 'concentration', label: 'Concentration' }],
        [{ key: 'supplier', label: 'Supplier' }, { key: 'catalog_number', label: 'Catalogue no.' }, { key: 'lot_number', label: 'Lot' }, { key: 'rrid', label: 'RRID' }],
        [{ key: 'storage_temperature', label: 'Storage', kind: 'select', options: STORAGE }, { key: 'location', label: 'Location', kind: 'location' }, { key: 'box_position', label: 'Box position' }],
        [{ key: 'is_available', label: 'Available', kind: 'bool' }],
        [{ key: 'notes', label: 'Notes', kind: 'textarea' }],
      ]}
    />
  )
}

export function Proteins() {
  return (
    <Register
      url="/api/proteins/" noun="protein stock" search="Name, construct, UniProt, buffer"
      defaults={{ storage_temperature: '-80' }}
      columns={[
        { label: 'Code', render: (r) => <span style={mono}>{String(r.code)}</span> },
        { label: 'Protein', render: (r) => <><Text size="sm">{String(r.name)}</Text><Text size="xs" c="dimmed">{[r.construct, r.uniprot_id && `UniProt ${r.uniprot_id}`, r.mw_kda && `${fmt(r.mw_kda as number)} kDa`].filter(Boolean).join(' · ')}</Text></> },
        { label: 'Stock', render: (r) => <><Text size="sm">{r.concentration_mg_ml != null ? `${fmt(r.concentration_mg_ml as number)} mg/mL` : ''}{r.mw_kda && r.concentration_mg_ml ? ` (${fmt(((r.concentration_mg_ml as number) / (r.mw_kda as number)) * 1000)} µM)` : ''}</Text>
          <Text size="xs" c="dimmed">{[r.volume_ul != null && `${fmt(r.volume_ul as number)} µL left`, r.aliquots != null && `${r.aliquots} aliquots`].filter(Boolean).join(' · ')}</Text></> },
        { label: 'Prepared', render: (r) => <Text size="sm">{fmtDate(r.prepared_on as string)}</Text> },
        { label: 'Storage', render: storageLabel },
      ]}
      fields={[
        [{ key: 'name', label: 'Name', required: true }, { key: 'construct', label: 'Construct', placeholder: 'His6-TEV-, K12A, residues 1–250' }],
        [{ key: 'uniprot_id', label: 'UniProt' }, { key: 'mw_kda', label: 'Molar mass (kDa)', kind: 'number' }, { key: 'extinction', label: 'ε280 (M⁻¹ cm⁻¹)', kind: 'number' }],
        [{ key: 'concentration_mg_ml', label: 'Concentration (mg/mL)', kind: 'number' }, { key: 'volume_ul', label: 'Volume left (µL)', kind: 'number' }, { key: 'aliquots', label: 'Aliquots', kind: 'number' }],
        [{ key: 'buffer', label: 'Buffer' }, { key: 'purity', label: 'Purity', placeholder: '>95 % (SDS-PAGE)' }, { key: 'prepared_on', label: 'Prepared on', kind: 'date' }],
        [{ key: 'expression_plasmid', label: 'Expression plasmid', kind: 'ref', url: '/api/plasmids/?page_size=500' }, { key: 'expression_strain', label: 'Expression host', kind: 'ref', url: '/api/strains/?page_size=500' }],
        [{ key: 'storage_temperature', label: 'Storage', kind: 'select', options: STORAGE }, { key: 'location', label: 'Location', kind: 'location' }, { key: 'box_position', label: 'Box position' }],
        [{ key: 'sequence', label: 'Sequence (one letter)', kind: 'textarea' }],
        [{ key: 'notes', label: 'Notes', kind: 'textarea' }],
      ]}
    />
  )
}

// --- recipes ---------------------------------------------------------------------------------

type Component = { name: string; amount: number | null; unit: string; note?: string }
type Recipe = Row & { name: string; kind: string; volume_ml: number; components: Component[]; ph: number | null; instructions: string; sterilise: string; storage: string; group: string }
const CONC = ['M', 'mM', 'µM', '% (w/v)', '% (v/v)', 'g/L', 'mg/mL', 'X']

/** Scale an amount from the recipe volume to `target`. Concentrations stay as they are. */
export function scaleAmount(c: Component, from: number, to: number): string {
  if (c.amount == null) return ''
  if (CONC.includes(c.unit)) return `${fmt(c.amount)} ${c.unit}`
  let x = (c.amount * to) / from
  let unit = c.unit
  const ladder: Record<string, [string, string]> = { g: ['mg', 'kg'], mL: ['µL', 'L'] }
  if (unit === 'mg' && x >= 1000) { x /= 1000; unit = 'g' } else if (unit === 'µL' && x >= 1000) { x /= 1000; unit = 'mL' }
  else if (ladder[unit] && x < 1) { x *= 1000; unit = ladder[unit][0] } else if (unit === 'g' && x >= 1000) { x /= 1000; unit = 'kg' } else if (unit === 'mL' && x >= 1000) { x /= 1000; unit = 'L' }
  return `${fmt(x, 4)} ${unit}`
}

export function Recipes() {
  const { me } = useApp()
  const qc = useQueryClient()
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<Recipe | null>(null)
  const [target, setTarget] = useState<number>(500)
  const list = useQuery({ queryKey: ['recipes', q], queryFn: () => api<Page<Recipe>>(`/api/recipes/?page_size=300&q=${encodeURIComponent(q)}`) })
  const blank = (): Recipe => ({ id: '', name: '', kind: 'buffer', volume_ml: 1000, components: [{ name: '', amount: null, unit: 'g' }], ph: null, instructions: '', sterilise: '', storage: '', group: defaultGroup(me) ?? '' })
  return (
    <Grid gutter="lg">
      <Grid.Col span={{ base: 12, md: 4 }}>
        <Group mb="sm"><TextInput placeholder="Search recipes" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1 }} /><Button onClick={() => setOpen(blank())}>New</Button></Group>
        <Card padding={0}>
          <Table.ScrollContainer minWidth={560}>
          <Table highlightOnHover>
            <Table.Tbody>
              {list.data?.results.map((r) => (
                <Table.Tr key={r.id} onClick={() => setOpen(r)} style={{ cursor: 'pointer' }} bg={open?.id === r.id ? 'var(--mantine-color-blue-light)' : undefined}>
                  <Table.Td><Text size="sm" fw={500}>{rich(r.name)}</Text><Text size="xs" c="dimmed">{r.kind}{r.ph != null ? ` · pH ${r.ph}` : ''}</Text></Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          </Table.ScrollContainer>
          {!list.data?.results.length && <Text c="dimmed" p="lg">No recipes yet.</Text>}
        </Card>
      </Grid.Col>
      <Grid.Col span={{ base: 12, md: 8 }}>
        {open ? <RecipeEditor key={open.id || 'new'} recipe={open} target={target} setTarget={setTarget} onSaved={(r) => { setOpen(r); qc.invalidateQueries({ queryKey: ['recipes'] }) }} onDeleted={() => { setOpen(null); qc.invalidateQueries({ queryKey: ['recipes'] }) }} />
          : <Text c="dimmed">Pick a recipe to scale it to any volume, or make a new one.</Text>}
      </Grid.Col>
    </Grid>
  )
}

function RecipeEditor({ recipe, target, setTarget, onSaved, onDeleted }: { recipe: Recipe; target: number; setTarget: (n: number) => void; onSaved: (r: Recipe) => void; onDeleted: () => void }) {
  const [v, setV] = useState<Recipe>(recipe)
  const comps = v.components ?? []
  const setComp = (i: number, patch: Partial<Component>) => setV({ ...v, components: comps.map((c, j) => (j === i ? { ...c, ...patch } : c)) })
  const save = useMutation({
    mutationFn: () => {
      const body = { ...v, components: comps.filter((c) => c.name.trim()) }
      return v.id ? api<Recipe>(`/api/recipes/${v.id}/`, { method: 'PATCH', body: JSON.stringify(body) }) : post<Recipe>('/api/recipes/', body)
    },
    onSuccess: (r) => { notifyOk('Saved'); onSaved(r) },
    onError: notifyError,
  })
  const remove = useMutation({ mutationFn: () => api(`/api/recipes/${v.id}/`, { method: 'DELETE' }), onSuccess: onDeleted, onError: notifyError })
  return (
    <Card>
      <Stack gap="xs">
        {!v.id && <GroupPicker value={v.group || null} onChange={(g) => setV({ ...v, group: g ?? '' })} />}
        <Group grow>
          <TextInput label="Name" required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="PBS 10X, LB medium, Laemmli 4X" />
          <Select label="Kind" data={['buffer', 'medium', 'stain', 'solution']} value={v.kind} onChange={(k) => setV({ ...v, kind: k ?? 'buffer' })} />
          <NumberInput label="Amounts are for (mL)" min={0.001} value={v.volume_ml} onChange={(x) => setV({ ...v, volume_ml: Number(x) || 1000 })} />
          <NumberInput label="pH" decimalScale={2} value={v.ph ?? ''} onChange={(x) => setV({ ...v, ph: x === '' ? null : Number(x) })} />
        </Group>
        <Group align="end">
          <NumberInput label="Make this volume (mL)" min={0.001} value={target} onChange={(x) => setTarget(Number(x) || 0)} w={200} />
          {[50, 100, 250, 500, 1000].map((n) => <Button key={n} size="xs" variant={target === n ? 'filled' : 'light'} onClick={() => setTarget(n)}>{n >= 1000 ? `${n / 1000} L` : `${n} mL`}</Button>)}
        </Group>
        <Table.ScrollContainer minWidth={560}>
        <Table>
          <Table.Thead><Table.Tr><Table.Th>Component</Table.Th><Table.Th w={110}>Amount</Table.Th><Table.Th w={110}>Unit</Table.Th><Table.Th>For {target >= 1000 ? `${target / 1000} L` : `${target} mL`}</Table.Th><Table.Th w={30} /></Table.Tr></Table.Thead>
          <Table.Tbody>
            {comps.map((c, i) => (
              <Table.Tr key={i}>
                <Table.Td><TextInput size="xs" value={c.name} onChange={(e) => setComp(i, { name: e.target.value })} placeholder="NaCl" /></Table.Td>
                <Table.Td><NumberInput size="xs" value={c.amount ?? ''} onChange={(x) => setComp(i, { amount: x === '' ? null : Number(x) })} /></Table.Td>
                <Table.Td><Select size="xs" data={['g', 'mg', 'mL', 'µL', ...CONC]} value={c.unit} onChange={(u) => setComp(i, { unit: u ?? 'g' })} /></Table.Td>
                <Table.Td><Text size="sm" fw={600}>{scaleAmount(c, v.volume_ml, target)}</Text></Table.Td>
                <Table.Td><ActionIcon variant="subtle" color="red" onClick={() => setV({ ...v, components: comps.filter((_, j) => j !== i) })}><IconTrash size={14} /></ActionIcon></Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        </Table.ScrollContainer>
        <Button variant="subtle" size="xs" leftSection={<IconPlus size={14} />} w="fit-content" onClick={() => setV({ ...v, components: [...comps, { name: '', amount: null, unit: 'g' }] })}>Add a component</Button>
        <Text size="xs" c="dimmed">Masses and volumes scale with the volume; concentrations (M, mM, %, X) stay the same. Make up to {target} mL with water.</Text>
        <Group grow>
          <TextInput label="Sterilise" placeholder="autoclave, filter 0.22 µm" value={v.sterilise} onChange={(e) => setV({ ...v, sterilise: e.target.value })} />
          <TextInput label="Storage" placeholder="RT, 4 °C, 1 month" value={v.storage} onChange={(e) => setV({ ...v, storage: e.target.value })} />
        </Group>
        <Textarea label="Instructions" autosize minRows={2} value={v.instructions} onChange={(e) => setV({ ...v, instructions: e.target.value })} />
        <Group>
          <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!v.name}>Save</Button>
          {v.id && <Button variant="subtle" color="red" onClick={() => confirm('Delete this recipe?') && remove.mutate()}>Delete</Button>}
        </Group>
      </Stack>
    </Card>
  )
}

// --- cell culture ------------------------------------------------------------------------------

type Passage = Row & { strain: string; strain_code: string; date: string; passage_number: number; split_ratio: string; confluency: number | null; medium: string; flask: string; mycoplasma: string; frozen_vials: number; notes: string; by_name: string }
type StrainRow = Row & { code: string; name: string; group: string; organism?: string }

export function CellCulture() {
  const qc = useQueryClient()
  const strains = useQuery({ queryKey: ['strains', 'all'], queryFn: () => api<Page<StrainRow>>('/api/strains/?page_size=500') })
  const [strain, setStrain] = useState<string | null>(null)
  const log = useQuery({ queryKey: ['passages', strain], queryFn: () => api<Page<Passage>>(`/api/passages/?page_size=500&strain=${strain}`), enabled: !!strain })
  const rows = log.data?.results ?? []
  const last = rows[0]
  const today = new Date().toISOString().slice(0, 10)
  const blank = { date: today, passage_number: last ? last.passage_number + 1 : 1, split_ratio: last?.split_ratio ?? '', medium: last?.medium ?? '', flask: last?.flask ?? '', confluency: null as number | null, mycoplasma: '', frozen_vials: 0, notes: '' }
  const [v, setV] = useState(blank)
  const s = strains.data?.results.find((x) => x.id === strain)
  const add = useMutation({
    mutationFn: () => post('/api/passages/', { ...v, strain, group: s?.group }),
    onSuccess: () => { notifyOk('Passage logged'); qc.invalidateQueries({ queryKey: ['passages', strain] }) },
    onError: notifyError,
  })
  const del = useMutation({ mutationFn: (id: string) => api(`/api/passages/${id}/`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['passages', strain] }) })
  const days = last ? Math.round((Date.now() - new Date(last.date).getTime()) / 86400000) : null
  return (
    <Stack>
      <Group align="end">
        <Select label="Cell line or strain" searchable w={360} data={(strains.data?.results ?? []).map((x) => ({ value: x.id, label: `${x.code} ${x.name}` }))} value={strain} onChange={(id) => { setStrain(id); setV(blank) }} />
        {last && <Badge size="lg" variant="light">Now at P{last.passage_number} · last split {days === 0 ? 'today' : `${days} d ago`}</Badge>}
        {last && last.passage_number >= 30 && <Badge size="lg" color="orange">High passage: consider thawing an earlier vial</Badge>}
      </Group>
      {strain && (
        <>
          <Card>
            <Text fw={600} mb="xs">Log a passage</Text>
            <Group grow align="end">
              <TextInput type="date" label="Date" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} />
              <NumberInput label="Passage" min={0} value={v.passage_number} onChange={(x) => setV({ ...v, passage_number: Number(x) || 0 })} />
              <TextInput label="Split" placeholder="1:5" value={v.split_ratio} onChange={(e) => setV({ ...v, split_ratio: e.target.value })} />
              <NumberInput label="Confluency %" min={0} max={100} value={v.confluency ?? ''} onChange={(x) => setV({ ...v, confluency: x === '' ? null : Number(x) })} />
            </Group>
            <Group grow align="end" mt="xs">
              <TextInput label="Medium" placeholder="DMEM + 10 % FBS" value={v.medium} onChange={(e) => setV({ ...v, medium: e.target.value })} />
              <TextInput label="Flask" placeholder="T75" value={v.flask} onChange={(e) => setV({ ...v, flask: e.target.value })} />
              <Select label="Mycoplasma" clearable data={['negative', 'positive', 'not tested']} value={v.mycoplasma || null} onChange={(m) => setV({ ...v, mycoplasma: m ?? '' })} />
              <NumberInput label="Vials frozen" min={0} value={v.frozen_vials} onChange={(x) => setV({ ...v, frozen_vials: Number(x) || 0 })} />
            </Group>
            <Group mt="xs" align="end">
              <TextInput label="Notes" style={{ flex: 1 }} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />
              <Button onClick={() => add.mutate()} loading={add.isPending}>Log</Button>
            </Group>
          </Card>
          <Card padding={0}>
            <Table.ScrollContainer minWidth={560}>
            <Table>
              <Table.Thead><Table.Tr><Table.Th>Date</Table.Th><Table.Th>P</Table.Th><Table.Th>Split</Table.Th><Table.Th>Confl.</Table.Th><Table.Th>Medium / flask</Table.Th><Table.Th>Myco.</Table.Th><Table.Th>Frozen</Table.Th><Table.Th>By</Table.Th><Table.Th /></Table.Tr></Table.Thead>
              <Table.Tbody>
                {rows.map((p) => (
                  <Table.Tr key={p.id}>
                    <Table.Td>{fmtDate(p.date)}</Table.Td><Table.Td fw={600}>P{p.passage_number}</Table.Td><Table.Td>{p.split_ratio}</Table.Td>
                    <Table.Td>{p.confluency != null ? `${p.confluency} %` : ''}</Table.Td>
                    <Table.Td><Text size="sm">{p.medium}</Text><Text size="xs" c="dimmed">{p.flask}</Text>{p.notes && <Text size="xs" c="dimmed">{p.notes}</Text>}</Table.Td>
                    <Table.Td>{p.mycoplasma && <Badge size="xs" color={p.mycoplasma === 'positive' ? 'red' : p.mycoplasma === 'negative' ? 'green' : 'gray'}>{p.mycoplasma}</Badge>}</Table.Td>
                    <Table.Td>{p.frozen_vials || ''}</Table.Td><Table.Td><Text size="xs">{p.by_name}</Text></Table.Td>
                    <Table.Td><ActionIcon variant="subtle" color="red" onClick={() => confirm('Remove this entry?') && del.mutate(p.id)}><IconTrash size={14} /></ActionIcon></Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
            </Table.ScrollContainer>
            {!rows.length && <Text c="dimmed" p="lg">No passages logged for this line yet.</Text>}
          </Card>
        </>
      )}
    </Stack>
  )
}
