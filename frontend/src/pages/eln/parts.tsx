/** Building blocks of the experiment page: reagent tables, products, data, discussion. */
import {
  ActionIcon,
  Badge,
  Box,
  Button,
  Card,
  Code,
  Divider,
  FileButton,
  Grid,
  Group,
  Menu,
  Modal,
  NumberInput,
  Select,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
  TextInput,
  Timeline,
} from '@mantine/core'
import {
  IconChartLine,
  IconDots,
  IconDownload,
  IconFile,
  IconFlask,
  IconPaperclip,
  IconPlus,
  IconSignature,
} from '@tabler/icons-react'
import { useMutation } from '@tanstack/react-query'
import { type ReactNode, useEffect, useState } from 'react'

import { patch, post } from '../../api/client'
import type { CharKey, Component, ComponentRole, Experiment } from '../../api/modules'
import { CompoundPicker, ContainerPicker, fmt, fmtDateTime, LocationPicker, notifyError, notifyOk } from '../../components/pickers'
import { SmilesImage } from '../../components/SmilesImage'
import SpectrumViewer, { isSpectrumFile } from '../../components/SpectrumViewer'

// --- shared --------------------------------------------------------------------------------

export function Section({ id, title, subtitle, action, children }: { id: string; title: string; subtitle?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Box id={id} mb={40} style={{ scrollMarginTop: 80 }}>
      <Group justify="space-between" align="end" mb="sm">
        <div>
          <Text fz={22} fw={600} lh={1.2}>
            {title}
          </Text>
          {subtitle && (
            <Text size="sm" c="dimmed" mt={2}>
              {subtitle}
            </Text>
          )}
        </div>
        {action}
      </Group>
      {children}
    </Box>
  )
}

export function NumCell({ value, digits, disabled, unit, onSave, w = 92 }: { value: number | null; digits: number; disabled?: boolean; unit?: string; onSave: (v: number | null) => void; w?: number }) {
  const [v, setV] = useState<string | number>(value ?? '')
  useEffect(() => setV(value === null ? '' : Number(value.toFixed(digits))), [value, digits])
  if (disabled)
    return (
      <Text size="sm" ta="right" ff="ui-monospace, SFMono-Regular, Menlo, monospace">
        {value === null ? '—' : fmt(value, digits)}
        {value !== null && unit ? <Text span c="dimmed" size="xs"> {unit}</Text> : null}
      </Text>
    )
  return (
    <NumberInput
      size="xs"
      w={w}
      hideControls
      value={v}
      rightSection={unit ? <Text size="10px" c="dimmed" pr={4}>{unit}</Text> : undefined}
      rightSectionWidth={unit ? 34 : undefined}
      decimalScale={digits + 2}
      styles={{ input: { textAlign: 'right', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' } }}
      onChange={setV}
      onBlur={() => {
        const next = v === '' ? null : Number(v)
        if (next !== value && !(next !== null && value !== null && Math.abs(next - value) < 10 ** -digits)) onSave(next)
      }}
    />
  )
}

function EditableText({ value, disabled, onSave, placeholder }: { value: string; disabled?: boolean; onSave: (v: string) => void; placeholder?: string }) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  if (disabled) return <Text size="md" fw={600} style={{ wordBreak: 'break-word' }}>{value || '—'}</Text>
  return (
    <Textarea
      variant="unstyled"
      autosize
      minRows={1}
      className="ct-inline-edit"
      placeholder={placeholder}
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== value && onSave(v)}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (e.currentTarget as HTMLTextAreaElement).blur() } }}
      styles={{ input: { fontWeight: 600, fontSize: 16, padding: '2px 4px' } }}
    />
  )
}

// --- adding rows ------------------------------------------------------------------------

const ROLE_OPTIONS = [
  { value: 'reactant', label: 'Starting material' },
  { value: 'reagent', label: 'Reagent' },
  { value: 'catalyst', label: 'Catalyst' },
  { value: 'solvent', label: 'Solvent' },
  { value: 'product', label: 'Product' },
]

export function AddComponent({ experimentId, step = 1, role, onClose, onDone }: { experimentId: string; step?: number; role: ComponentRole | null; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState({ role: 'reagent' as ComponentRole, compound: null as string | null, container: null as string | null, name: '', smiles: '', equivalents: 1 as number | '' })
  useEffect(() => {
    if (role) setV((x) => ({ ...x, role, equivalents: role === 'solvent' ? '' : role === 'catalyst' ? 0.05 : 1 }))
  }, [role])
  const add = useMutation({
    mutationFn: () => post('/api/reaction-components/', { experiment: experimentId, step, ...v, equivalents: v.equivalents === '' ? null : v.equivalents }),
    onSuccess: () => {
      onDone()
      onClose()
      setV({ ...v, compound: null, container: null, name: '', smiles: '' })
    },
    onError: notifyError,
  })
  return (
    <Modal opened={!!role} onClose={onClose} title={`Add to step ${step}`} size="md">
      <Stack>
        <Select label="Role" data={ROLE_OPTIONS} value={v.role} onChange={(r) => r && setV({ ...v, role: r as ComponentRole })} />
        {v.role !== 'product' && (
          <ContainerPicker label="Bottle from the inventory" description="Recommended: fills name, structure, density, purity and lets you book the amount out" value={v.container} onChange={(c) => setV({ ...v, container: c })} />
        )}
        <Divider label="or" labelPosition="center" />
        <CompoundPicker label="Compound" value={v.compound} onChange={(c) => setV({ ...v, compound: c })} />
        <Group grow>
          <TextInput label="Name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
          <TextInput label="SMILES" value={v.smiles} onChange={(e) => setV({ ...v, smiles: e.target.value })} />
        </Group>
        {v.role !== 'solvent' && <NumberInput label="Equivalents" value={v.equivalents} onChange={(x) => setV({ ...v, equivalents: x === '' ? '' : Number(x) })} />}
        <Button onClick={() => add.mutate()} disabled={!v.container && !v.compound && !v.name && !v.smiles} loading={add.isPending}>
          Add
        </Button>
      </Stack>
    </Modal>
  )
}

// --- products ----------------------------------------------------------------------------

const CHAR_FIELDS: { key: CharKey; label: string; placeholder: string; long?: boolean }[] = [
  { key: 'appearance', label: 'Appearance', placeholder: 'colourless oil' },
  { key: 'mp', label: 'Melting point', placeholder: '121–122 °C' },
  { key: 'rf', label: 'Rf', placeholder: '0.45 (hexane/EtOAc 4:1)' },
  { key: 'hrms', label: 'HRMS', placeholder: 'calcd for C9H11O2 [M+H]+ 151.0754, found 151.0756' },
  { key: 'nmr_1h', label: '¹H NMR', placeholder: '(400 MHz, CDCl3) δ 8.05 (d, J = 7.6 Hz, 2H), …', long: true },
  { key: 'nmr_13c', label: '¹³C NMR', placeholder: '(101 MHz, CDCl3) δ 166.6, 132.8, …', long: true },
  { key: 'ir', label: 'IR', placeholder: 'ν 1718, 1270 cm⁻¹' },
  { key: 'other', label: 'Other', placeholder: '[α]D, ee (HPLC), X-ray…' },
]

export function Products({ e, editable, canWrite, onChange, onRegister, numbers = {} }: { e: Experiment; editable: boolean; canWrite: boolean; onChange: () => void; onRegister: (c: Component) => void; numbers?: Record<string, number> }) {
  const products = e.components.filter((c) => c.role === 'product')
  const nSteps = 1 + (e.steps?.length ?? 0)
  const [addStep, setAddStep] = useState(nSteps)
  const save = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Partial<Component> }) => patch(`/api/reaction-components/${id}/`, body),
    onSuccess: onChange,
    onError: notifyError,
  })
  const [adding, setAdding] = useState(false)
  return (
    <Stack>
      {products.map((p) => (
        <Card key={p.id}>
          <Grid gutter="lg">
            <Grid.Col span={{ base: 12, md: 3 }}>
              <Box className="ct-structure" p={6} style={{ display: 'grid', placeItems: 'center' }}>
                {p.smiles ? <SmilesImage smiles={p.smiles} width={190} height={140} /> : <IconFlask size={48} color="#aeaeb2" />}
              </Box>
            </Grid.Col>
            <Grid.Col span={{ base: 12, md: 9 }}>
              <Group justify="space-between" align="start">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <Group gap={6}>
                    {nSteps > 1 && <Badge size="sm" variant="light" color={p.step === nSteps ? 'apple' : 'gray'}>Step {p.step}{p.step < nSteps ? ' · intermediate' : ' · final'}</Badge>}
                    {p.smiles && numbers[p.smiles] !== undefined && <Badge size="sm" variant="outline" color="dark">{numbers[p.smiles]}</Badge>}
                  </Group>
                  <EditableText value={p.name} disabled={!editable} onSave={(name) => save.mutate({ id: p.id, body: { name } })} placeholder="Product name" />
                  <Text size="xs" c="dimmed">
                    M = {fmt(p.mw, 2)} g/mol · theoretical {fmt(p.mmol, 3)} mmol = {fmt(p.mass_mg, 1)} mg
                  </Text>
                </div>
                <Box ta="right">
                  <Text fz={34} fw={700} lh={1} c={p.yield_percent === null ? 'dimmed' : p.yield_percent >= 70 ? 'teal' : p.yield_percent >= 40 ? 'orange' : 'red'}>
                    {p.yield_percent === null ? '—' : `${fmt(p.yield_percent, 1)}%`}
                  </Text>
                  <Text size="xs" c="dimmed">yield</Text>
                </Box>
              </Group>
              <Group mt="md" gap="lg" align="end">
                <div>
                  <Text size="xs" c="dimmed" mb={2}>Isolated mass</Text>
                  <NumCell value={p.actual_mass_mg} digits={1} unit="mg" disabled={!editable} onSave={(actual_mass_mg) => save.mutate({ id: p.id, body: { actual_mass_mg } })} w={130} />
                </div>
                <div>
                  <Text size="xs" c="dimmed" mb={2}>Purity</Text>
                  <NumCell value={p.product_purity} digits={1} unit="%" disabled={!editable} onSave={(product_purity) => save.mutate({ id: p.id, body: { product_purity } })} w={90} />
                </div>
                <div style={{ flex: 1 }} />
                {p.registered_barcode ? (
                  <Badge size="lg" color="teal" leftSection={<IconFlask size={12} />}>In inventory · {p.registered_barcode}</Badge>
                ) : (
                  canWrite && p.actual_mass_mg ? (
                    <Button variant="light" leftSection={<IconFlask size={16} />} onClick={() => onRegister(p)}>
                      Add to inventory
                    </Button>
                  ) : null
                )}
              </Group>
              <Divider my="md" label="Characterisation" labelPosition="left" />
              <Characterization p={p} editable={editable} onSave={(characterization) => save.mutate({ id: p.id, body: { characterization } })} />
            </Grid.Col>
          </Grid>
        </Card>
      ))}
      {!products.length && <Text c="dimmed" size="sm">No product yet: draw the reaction or add one.</Text>}
      {editable && (
        <Group>
          <Button variant="subtle" leftSection={<IconPlus size={14} />} onClick={() => setAdding(true)}>
            Add product
          </Button>
          {nSteps > 1 && (
            <Select size="xs" w={110} value={String(addStep)} onChange={(v) => v && setAddStep(Number(v))} data={Array.from({ length: nSteps }, (_, i) => ({ value: String(i + 1), label: `to step ${i + 1}` }))} />
          )}
        </Group>
      )}
      <AddComponent experimentId={e.id} step={addStep} role={adding ? 'product' : null} onClose={() => setAdding(false)} onDone={onChange} />
    </Stack>
  )
}

function Characterization({ p, editable, onSave }: { p: Component; editable: boolean; onSave: (c: Component['characterization']) => void }) {
  const [v, setV] = useState(p.characterization ?? {})
  useEffect(() => setV(p.characterization ?? {}), [p.characterization])
  const dirty = JSON.stringify(v) !== JSON.stringify(p.characterization ?? {})
  if (!editable) {
    const filled = CHAR_FIELDS.filter((f) => p.characterization?.[f.key])
    if (!filled.length) return <Text size="sm" c="dimmed">No characterisation data recorded.</Text>
    return (
      <Stack gap={6}>
        {filled.map((f) => (
          <Text key={f.key} size="sm">
            <Text span fw={600}>{f.label}: </Text>
            {p.characterization[f.key]}
          </Text>
        ))}
      </Stack>
    )
  }
  return (
    <Stack gap="xs">
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
        {CHAR_FIELDS.filter((f) => !f.long).map((f) => (
          <TextInput key={f.key} size="xs" label={f.label} placeholder={f.placeholder} value={v[f.key] ?? ''} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} />
        ))}
      </SimpleGrid>
      {CHAR_FIELDS.filter((f) => f.long).map((f) => (
        <Textarea key={f.key} size="xs" label={f.label} placeholder={f.placeholder} autosize minRows={1} value={v[f.key] ?? ''} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} />
      ))}
      {dirty && (
        <Group>
          <Button size="xs" onClick={() => onSave(v)}>Save characterisation</Button>
          <Button size="xs" variant="subtle" color="gray" onClick={() => setV(p.characterization ?? {})}>Discard</Button>
        </Group>
      )}
    </Stack>
  )
}

export function RegisterProduct({ component, onClose, onDone }: { component: Component | null; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('')
  const [location, setLocation] = useState<string | null>(null)
  const reg = useMutation({
    mutationFn: () => post<{ barcode: string }>(`/api/reaction-components/${component!.id}/register/`, { name, location }),
    onSuccess: (c) => {
      notifyOk(`Product stored as ${c.barcode}`)
      onDone()
      onClose()
    },
    onError: notifyError,
  })
  return (
    <Modal opened={!!component} onClose={onClose} title="Add the product to the inventory">
      {component && (
        <Stack>
          {component.smiles && <Box className="ct-structure" style={{ display: 'grid', placeItems: 'center' }}><SmilesImage smiles={component.smiles} width={220} height={150} /></Box>}
          <Text size="sm">
            {fmt(component.actual_mass_mg, 1)} mg{component.yield_percent !== null && ` (${fmt(component.yield_percent, 1)} % yield)`} becomes a new
            barcoded container whose lot number is this experiment's code.
          </Text>
          {!component.compound && <TextInput label="Compound name" placeholder={component.name} value={name} onChange={(e) => setName(e.target.value)} />}
          <LocationPicker label="Store in" value={location} onChange={setLocation} />
          <Button onClick={() => reg.mutate()} loading={reg.isPending}>Create container</Button>
        </Stack>
      )}
    </Modal>
  )
}

// --- narrative ---------------------------------------------------------------------------

export function TextBlock({ label, value, editable, placeholder, minRows = 3, onSave }: { label: string; value: string; editable: boolean; placeholder: string; minRows?: number; onSave: (v: string) => void }) {
  const [editing, setEditing] = useState(false)
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  return (
    <Card mb="md">
      <Group justify="space-between" mb={6}>
        <Text fw={600}>{label}</Text>
        {editable && !editing && <Button size="compact-xs" variant="subtle" onClick={() => setEditing(true)}>{value ? 'Edit' : 'Write'}</Button>}
      </Group>
      {editing ? (
        <Stack gap="xs">
          <Textarea autosize minRows={minRows} value={v} onChange={(e) => setV(e.target.value)} placeholder={placeholder} autoFocus />
          <Group gap="xs">
            <Button size="xs" onClick={() => { onSave(v); setEditing(false) }}>Save</Button>
            <Button size="xs" variant="subtle" color="gray" onClick={() => { setV(value); setEditing(false) }}>Cancel</Button>
          </Group>
        </Stack>
      ) : value ? (
        <Text size="sm" style={{ whiteSpace: 'pre-wrap', lineHeight: 1.65 }}>{value}</Text>
      ) : (
        <Text size="sm" c="dimmed" fs="italic">{placeholder}</Text>
      )}
    </Card>
  )
}

// --- data --------------------------------------------------------------------------------

export function DataFiles({ e, editable, onChange }: { e: Experiment; editable: boolean; onChange: () => void }) {
  const [kind, setKind] = useState<string | null>('NMR')
  const [view, setView] = useState<string | null>(null)
  const upload = useMutation({
    mutationFn: (file: File) => {
      const fd = new FormData()
      fd.append('experiment', e.id)
      fd.append('file', file)
      fd.append('kind', kind ?? '')
      return post('/api/attachments/', fd)
    },
    onSuccess: onChange,
    onError: notifyError,
  })
  const viewing = e.attachments.find((a) => a.id === view)
  return (
    <Stack>
      {editable && (
        <Group>
          <Select size="sm" data={['NMR', 'MS', 'IR', 'UV-Vis', 'HPLC', 'GC', 'X-ray', 'Photo', 'Other']} value={kind} onChange={setKind} w={130} />
          <FileButton onChange={(f) => f && upload.mutate(f)}>
            {(props) => <Button {...props} variant="light" leftSection={<IconPaperclip size={16} />} loading={upload.isPending}>Upload file</Button>}
          </FileButton>
          <Text size="xs" c="dimmed">Files from instruments named with {e.code} arrive here automatically.</Text>
        </Group>
      )}
      <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }}>
        {e.attachments.map((a) => (
          <Card key={a.id} padding="md">
            <Group justify="space-between" wrap="nowrap" align="start">
              <Group gap="sm" wrap="nowrap">
                <Box w={36} h={36} style={{ borderRadius: 10, background: '#f5f5f7', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                  {isSpectrumFile(a.name) ? <IconChartLine size={18} color="#0071e3" /> : <IconFile size={18} color="#6e6e73" />}
                </Box>
                <div style={{ minWidth: 0 }}>
                  <Text size="sm" fw={500} lineClamp={2} title={a.name} style={{ wordBreak: 'break-all' }}>{a.name}</Text>
                  <Text size="xs" c="dimmed">{a.kind} · {(a.size / 1024).toFixed(1)} kB · {fmtDateTime(a.created_at)}</Text>
                </div>
              </Group>
              <Menu position="bottom-end">
                <Menu.Target><ActionIcon variant="subtle" color="gray"><IconDots size={16} /></ActionIcon></Menu.Target>
                <Menu.Dropdown>
                  {isSpectrumFile(a.name) && <Menu.Item leftSection={<IconChartLine size={14} />} onClick={() => setView(a.id)}>View spectrum</Menu.Item>}
                  <Menu.Item leftSection={<IconDownload size={14} />} component="a" href={a.file} target="_blank">Download</Menu.Item>
                  <Menu.Label>SHA-256 {a.sha256.slice(0, 16)}…</Menu.Label>
                </Menu.Dropdown>
              </Menu>
            </Group>
            {isSpectrumFile(a.name) && (
              <Button mt="sm" size="compact-xs" variant="subtle" onClick={() => setView(a.id)}>View spectrum</Button>
            )}
          </Card>
        ))}
      </SimpleGrid>
      {!e.attachments.length && <Text size="sm" c="dimmed">No data files yet.</Text>}
      <Modal opened={!!viewing} onClose={() => setView(null)} size="xl" title={viewing?.name}>
        {viewing && <SpectrumViewer attachmentId={viewing.id} />}
      </Modal>
    </Stack>
  )
}

// --- discussion & signatures -------------------------------------------------------------

export function Discussion({ e, onChange }: { e: Experiment; onChange: () => void }) {
  const [text, setText] = useState('')
  const add = useMutation({
    mutationFn: () => post('/api/comments/', { experiment: e.id, text }),
    onSuccess: () => {
      setText('')
      onChange()
    },
    onError: notifyError,
  })
  return (
    <Grid>
      <Grid.Col span={{ base: 12, md: 7 }}>
        <Card>
          <Text fw={600} mb="sm">Discussion {e.is_locked && '& addenda'}</Text>
          <Stack gap="sm">
            {e.comments.map((c) => (
              <Box key={c.id} p="sm" style={{ background: '#f5f5f7', borderRadius: 12 }}>
                <Group gap="xs">
                  <Text size="sm" fw={600}>{c.author_name}</Text>
                  <Text size="xs" c="dimmed">{fmtDateTime(c.created_at)}</Text>
                  {c.is_addendum && <Badge size="xs" color="orange">addendum</Badge>}
                </Group>
                <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{c.text}</Text>
              </Box>
            ))}
            <Textarea placeholder={e.is_locked ? 'Add an addendum (correction, extra observation)…' : 'Write a comment…'} value={text} onChange={(ev) => setText(ev.target.value)} autosize minRows={2} />
            <Group><Button size="xs" onClick={() => add.mutate()} disabled={!text.trim()}>Post</Button></Group>
          </Stack>
        </Card>
      </Grid.Col>
      <Grid.Col span={{ base: 12, md: 5 }}>
        <Card>
          <Text fw={600} mb="sm">Signatures</Text>
          {e.signatures.length === 0 ? (
            <Text size="sm" c="dimmed">Not signed yet. Sign when the record is complete; a colleague from the group then witnesses it.</Text>
          ) : (
            <Timeline bulletSize={22} lineWidth={2}>
              {e.signatures.map((s) => (
                <Timeline.Item key={s.id} bullet={<IconSignature size={12} />} title={`${s.kind === 'sign' ? 'Signed' : 'Witnessed'} by ${s.user_name}`}>
                  <Text size="xs" c="dimmed">{fmtDateTime(s.created_at)} · ledger #{s.seq}</Text>
                  <Text size="sm" fs="italic">“{s.meaning}”</Text>
                  <Code fz={10}>{s.hash.slice(0, 32)}…</Code>
                </Timeline.Item>
              ))}
            </Timeline>
          )}
        </Card>
      </Grid.Col>
    </Grid>
  )
}
