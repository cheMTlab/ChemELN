/** Building blocks of the experiment page: reagent tables, products, data, discussion. */
import {
  ActionIcon,
  Anchor,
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
  Table,
  Text,
  Textarea,
  TextInput,
  Timeline,
  Tooltip,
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
  IconTrash,
} from '@tabler/icons-react'
import { useMutation } from '@tanstack/react-query'
import { type ReactNode, useEffect, useState } from 'react'

import { del, patch, post } from '../../api/client'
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
  if (disabled) return <Text size="sm" fw={500}>{value || '—'}</Text>
  return <TextInput size="xs" variant="unstyled" fw={500} placeholder={placeholder} value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v !== value && onSave(v)} styles={{ input: { fontWeight: 500, fontSize: 14 } }} />
}

// --- reagents ----------------------------------------------------------------------------

const GROUPS: { roles: ComponentRole[]; title: string; addRole: ComponentRole; hint: string }[] = [
  { roles: ['reactant'], title: 'Starting materials', addRole: 'reactant', hint: 'The limiting reagent sets the scale.' },
  { roles: ['reagent', 'catalyst'], title: 'Reagents & catalysts', addRole: 'reagent', hint: 'Equivalents relative to the limiting reagent.' },
  { roles: ['solvent'], title: 'Solvents', addRole: 'solvent', hint: 'Volume or concentration.' },
]

export function ReagentTables({ e, editable, onChange }: { e: Experiment; editable: boolean; onChange: () => void }) {
  const save = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Partial<Component> }) => patch(`/api/reaction-components/${id}/`, body),
    onSuccess: onChange,
    onError: notifyError,
  })
  const remove = useMutation({ mutationFn: (id: string) => del(`/api/reaction-components/${id}/`), onSuccess: onChange, onError: notifyError })
  const [adding, setAdding] = useState<ComponentRole | null>(null)
  const S = (c: Component, body: Partial<Component>) => save.mutate({ id: c.id, body })

  return (
    <Stack gap="lg">
      {GROUPS.map((g) => {
        const rows = e.components.filter((c) => g.roles.includes(c.role))
        const isSolvent = g.roles.includes('solvent')
        if (!rows.length && !editable) return null
        return (
          <Card key={g.title} padding={0}>
            <Group justify="space-between" px="lg" pt="md" pb="xs">
              <div>
                <Text fw={600}>{g.title}</Text>
                <Text size="xs" c="dimmed">{g.hint}</Text>
              </div>
              {editable && (
                <Button size="compact-sm" variant="subtle" leftSection={<IconPlus size={14} />} onClick={() => setAdding(g.addRole)}>
                  Add
                </Button>
              )}
            </Group>
            {rows.length > 0 && (
              <Table.ScrollContainer minWidth={860}>
                <Table verticalSpacing={8} highlightOnHover>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Substance</Table.Th>
                      <Table.Th ta="right">M (g/mol)</Table.Th>
                      {!isSolvent && <Table.Th ta="right">Equiv.</Table.Th>}
                      {!isSolvent && <Table.Th ta="right">n</Table.Th>}
                      {!isSolvent && <Table.Th ta="right">m</Table.Th>}
                      <Table.Th ta="right">V</Table.Th>
                      <Table.Th ta="right">{isSolvent ? 'ρ' : 'ρ / c / purity'}</Table.Th>
                      <Table.Th>Bottle</Table.Th>
                      <Table.Th w={36} />
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {rows.map((c) => (
                      <Table.Tr key={c.id}>
                        <Table.Td>
                          <Group gap="sm" wrap="nowrap">
                            {c.smiles ? (
                              <Box className="ct-structure" p={2}>
                                <SmilesImage smiles={c.smiles} width={64} height={46} />
                              </Box>
                            ) : (
                              <Box w={68} h={50} className="ct-structure" style={{ display: 'grid', placeItems: 'center' }}>
                                <IconFlask size={18} color="#aeaeb2" />
                              </Box>
                            )}
                            <div>
                              <EditableText value={c.name} disabled={!editable} onSave={(name) => S(c, { name })} placeholder="Name" />
                              <Group gap={4}>
                                {c.is_limiting && <Badge size="xs" color="apple">limiting</Badge>}
                                {c.role === 'catalyst' && <Badge size="xs" color="grape">catalyst</Badge>}
                                {!c.is_limiting && editable && c.role === 'reactant' && (
                                  <Anchor size="xs" c="dimmed" onClick={() => S(c, { is_limiting: true })}>set as limiting</Anchor>
                                )}
                              </Group>
                            </div>
                          </Group>
                        </Table.Td>
                        <Table.Td ta="right"><NumCell value={c.mw} digits={2} disabled={!editable} onSave={(mw) => S(c, { mw })} w={80} /></Table.Td>
                        {!isSolvent && (
                          <Table.Td ta="right">
                            <NumCell value={c.equivalents} digits={2} disabled={!editable || c.is_limiting} onSave={(equivalents) => S(c, { equivalents })} w={70} />
                          </Table.Td>
                        )}
                        {!isSolvent && <Table.Td ta="right"><NumCell value={c.mmol} digits={3} unit="mmol" disabled={!editable || (!c.is_limiting && c.equivalents !== null)} onSave={(mmol) => S(c, { mmol })} w={110} /></Table.Td>}
                        {!isSolvent && <Table.Td ta="right"><NumCell value={c.mass_mg} digits={1} unit="mg" disabled={!editable || (!c.is_limiting && c.equivalents !== null)} onSave={(mass_mg) => S(c, { mass_mg })} w={110} /></Table.Td>}
                        <Table.Td ta="right"><NumCell value={c.volume_ml} digits={3} unit="mL" disabled={!editable || (!isSolvent && !c.is_limiting && c.equivalents !== null)} onSave={(volume_ml) => S(c, { volume_ml })} w={100} /></Table.Td>
                        <Table.Td ta="right">
                          <Group gap={4} justify="flex-end" wrap="nowrap">
                            <Tooltip label="Density (g/mL)"><span><NumCell value={c.density} digits={3} disabled={!editable} onSave={(density) => S(c, { density })} w={64} /></span></Tooltip>
                            {!isSolvent && <Tooltip label="Concentration (mol/L), for solutions"><span><NumCell value={c.molarity} digits={2} unit="M" disabled={!editable} onSave={(molarity) => S(c, { molarity })} w={72} /></span></Tooltip>}
                            {!isSolvent && <Tooltip label="Purity (%)"><span><NumCell value={c.purity} digits={1} unit="%" disabled={!editable} onSave={(purity) => S(c, { purity })} w={66} /></span></Tooltip>}
                          </Group>
                        </Table.Td>
                        <Table.Td>
                          {c.container_barcode ? (
                            <div>
                              <Text size="xs" ff="ui-monospace, Menlo, monospace">{c.container_barcode}</Text>
                              <Text size="xs" c={c.consumed ? 'teal' : 'dimmed'}>{c.consumed ? '✓ booked out' : `${c.container_left} left`}</Text>
                            </div>
                          ) : editable ? (
                            <ContainerPicker size="xs" variant="filled" placeholder="Link bottle…" value={null} w={190} onChange={(container) => container && S(c, { container })} />
                          ) : (
                            <Text size="xs" c="dimmed">—</Text>
                          )}
                        </Table.Td>
                        <Table.Td>
                          {editable && !c.consumed && (
                            <ActionIcon variant="subtle" color="gray" size="sm" onClick={() => remove.mutate(c.id)} aria-label="Remove">
                              <IconTrash size={14} />
                            </ActionIcon>
                          )}
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            )}
            {!rows.length && <Text size="sm" c="dimmed" px="lg" pb="md">None yet.</Text>}
          </Card>
        )
      })}
      <AddComponent experimentId={e.id} role={adding} onClose={() => setAdding(null)} onDone={onChange} />
    </Stack>
  )
}

const ROLE_OPTIONS = [
  { value: 'reactant', label: 'Starting material' },
  { value: 'reagent', label: 'Reagent' },
  { value: 'catalyst', label: 'Catalyst' },
  { value: 'solvent', label: 'Solvent' },
  { value: 'product', label: 'Product' },
]

export function AddComponent({ experimentId, role, onClose, onDone }: { experimentId: string; role: ComponentRole | null; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState({ role: 'reagent' as ComponentRole, compound: null as string | null, container: null as string | null, name: '', smiles: '', equivalents: 1 as number | '' })
  useEffect(() => {
    if (role) setV((x) => ({ ...x, role, equivalents: role === 'solvent' ? '' : role === 'catalyst' ? 0.05 : 1 }))
  }, [role])
  const add = useMutation({
    mutationFn: () => post('/api/reaction-components/', { experiment: experimentId, ...v, equivalents: v.equivalents === '' ? null : v.equivalents }),
    onSuccess: () => {
      onDone()
      onClose()
      setV({ ...v, compound: null, container: null, name: '', smiles: '' })
    },
    onError: notifyError,
  })
  return (
    <Modal opened={!!role} onClose={onClose} title="Add to the reaction" size="md">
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

export function Products({ e, editable, canWrite, onChange, onRegister }: { e: Experiment; editable: boolean; canWrite: boolean; onChange: () => void; onRegister: (c: Component) => void }) {
  const products = e.components.filter((c) => c.role === 'product')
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
                <div>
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
        </Group>
      )}
      <AddComponent experimentId={e.id} role={adding ? 'product' : null} onClose={() => setAdding(false)} onDone={onChange} />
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
                  <Text size="sm" fw={500} truncate>{a.name}</Text>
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
