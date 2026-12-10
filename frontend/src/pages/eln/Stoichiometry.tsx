/** Reagent table of one reaction step: every amount is editable, the rest follows. */
import { ActionIcon, Anchor, Badge, Box, Button, Card, Group, HoverCard, NumberInput, Popover, SegmentedControl, Select, SimpleGrid, Stack, Table, Text, Textarea, TextInput, Tooltip } from '@mantine/core'
import { IconAdjustmentsHorizontal, IconBox, IconFlask, IconPlus, IconTrash } from '@tabler/icons-react'
import { useElementSize, useLocalStorage } from '@mantine/hooks'
import { useMutation } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { del, patch } from '../../api/client'
import type { Component, ComponentRole, Experiment } from '../../api/modules'
import { notifyError } from '../../components/pickers'
import { SmilesImage } from '../../components/SmilesImage'
import InventoryPicker from './InventoryPicker'
import { AddComponent } from './parts'

const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace'

/** 4 significant figures, no trailing zeros, no thousands separators inside inputs. */
export function sig(x: number | null | undefined, n = 4): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return ''
  if (x === 0) return '0'
  const d = Math.max(0, n - 1 - Math.floor(Math.log10(Math.abs(x))))
  return String(Number(x.toFixed(Math.min(d, 6))))
}

/** Units each amount column can be shown in: [label, size in the stored unit]. */
const UNITS: Record<string, [string, number][]> = {
  mmol: [['µmol', 1e-3], ['mmol', 1], ['mol', 1e3]],
  mg: [['µg', 1e-3], ['mg', 1], ['g', 1e3], ['kg', 1e6]],
  mL: [['µL', 1e-3], ['mL', 1], ['L', 1e3]],
}
type Shown = Record<'mmol' | 'mg' | 'mL', string>
const factor = (base: string, shown?: string) => UNITS[base]?.find(([u]) => u === shown)?.[1] ?? 1

/** Unit label; hovering it slides between units (µg · mg · g · kg …) for the whole column. */
function UnitSwitch({ base, shown, onUnit, size = '10px' }: { base: string; shown: string; onUnit?: (u: string) => void; size?: string }) {
  const label = <Text span size={size} c="dimmed" style={onUnit ? { cursor: 'pointer', borderBottom: '1px dotted var(--mantine-color-gray-5)' } : undefined}>{shown}</Text>
  if (!onUnit || !UNITS[base]) return label
  return (
    <HoverCard openDelay={120} closeDelay={250} position="top" withArrow shadow="md" withinPortal>
      <HoverCard.Target>{label}</HoverCard.Target>
      <HoverCard.Dropdown p={4}>
        <SegmentedControl size="xs" radius="xl" value={shown} onChange={onUnit} data={UNITS[base].map(([u]) => u)} />
      </HoverCard.Dropdown>
    </HoverCard>
  )
}

/** Number field that commits on Enter or when leaving the field. The value is stored in
 *  `unit` (mmol, mg, mL) and shown in `shown` (e.g. g), converted both ways. */
function Amount({ value, unit, shown = unit, onUnit, onSave, disabled, w = 96, n = 4, hint }: { value: number | null; unit: string; shown?: string; onUnit?: (u: string) => void; onSave: (v: number | null) => void; disabled?: boolean; w?: number; n?: number; hint?: string }) {
  const f = factor(unit, shown)
  const display = value === null ? null : value / f
  const [v, setV] = useState<string | number>(sig(display, n))
  useEffect(() => setV(sig(display, n)), [display, n])
  if (disabled)
    return (
      <Text size="sm" ta="right" ff={MONO}>
        {display === null ? <Text span c="dimmed">—</Text> : sig(display, n)}
        {display !== null && <> <UnitSwitch base={unit} shown={shown} onUnit={onUnit} size="xs" /></>}
      </Text>
    )
  const commit = () => {
    const next = v === '' ? null : Number(v) * f
    if (next === null && value === null) return
    if (next !== null && value !== null && Math.abs(next - value) <= Math.abs(value) * 1e-4) return
    onSave(next)
  }
  const wide = shown.length > 2
  return (
    <Stack gap={0} align="flex-end" w={w >= 999 ? '100%' : undefined}>
      <NumberInput
        size="xs"
        w={w >= 999 ? '100%' : w}
        hideControls
        value={v}
        onChange={setV}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
        rightSection={<UnitSwitch base={unit} shown={shown} onUnit={onUnit} />}
        rightSectionWidth={wide ? 38 : 28}
        rightSectionPointerEvents="all"
        allowNegative={false}
        styles={{ input: { textAlign: 'right', fontFamily: MONO, paddingRight: wide ? 40 : 30 } }}
      />
      {hint && <Text size="10px" c="dimmed" mt={2}>{hint}</Text>}
    </Stack>
  )
}

function Name({ value, disabled, onSave }: { value: string; disabled: boolean; onSave: (v: string) => void }) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  if (disabled) return <Text size="sm" fw={600} lh={1.3} style={{ wordBreak: 'break-word' }}>{value || '—'}</Text>
  return (
    <Textarea
      variant="unstyled"
      autosize
      minRows={1}
      value={v}
      placeholder="Name"
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v.trim() !== value && onSave(v.trim())}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (e.currentTarget as HTMLTextAreaElement).blur() } }}
      className="ct-inline-edit"
      styles={{ input: { fontWeight: 600, fontSize: 14, lineHeight: 1.3, padding: '2px 4px' } }}
    />
  )
}

/** What was actually used, and how far it is from the plan. */
function UsedBadge({ c }: { c: Component }) {
  const [used, plan, unit] = c.used_mass_mg ? [c.used_mass_mg, c.mass_mg, 'mg'] : [c.used_volume_ml ?? 0, c.volume_ml, 'mL']
  const dev = plan ? ((used - plan) / plan) * 100 : null
  const off = dev !== null && Math.abs(dev) > 5
  return (
    <Tooltip label={dev === null ? 'Actually used' : `${dev >= 0 ? '+' : ''}${dev.toFixed(1)} % from the plan; equivalents actually used ${c.equivalents ? sig((c.equivalents * used) / (plan || used), 3) : '—'}`}>
      <Badge size="xs" variant="light" color={off ? 'orange' : 'teal'}>used {sig(used)} {unit}{dev !== null ? ` (${dev >= 0 ? '+' : ''}${dev.toFixed(0)} %)` : ''}</Badge>
    </Tooltip>
  )
}

const ROLE_OPTIONS = [
  { value: 'reactant', label: 'Starting material' },
  { value: 'reagent', label: 'Reagent' },
  { value: 'catalyst', label: 'Catalyst' },
  { value: 'solvent', label: 'Solvent' },
  { value: 'product', label: 'Product' },
]

/** Weighing by difference: gross (vial + substance) minus tare (empty vial). */
function TareHelper({ onUse }: { onUse: (mg: number) => void }) {
  const [gross, setGross] = useState<number | ''>('')
  const [tare, setTare] = useState<number | ''>('')
  const net = gross !== '' && tare !== '' ? (Number(gross) - Number(tare)) * 1000 : null
  return (
    <Group gap={6} align="end" wrap="nowrap">
      <NumberInput size="xs" label="Gross (g)" hideControls value={gross} onChange={(x) => setGross(x === '' ? '' : Number(x))} decimalScale={5} w={90} />
      <NumberInput size="xs" label="Tare (g)" hideControls value={tare} onChange={(x) => setTare(x === '' ? '' : Number(x))} decimalScale={5} w={90} />
      <Button size="compact-xs" variant="light" disabled={net === null || net <= 0} onClick={() => net && onUse(Number(net.toFixed(2)))} mb={4}>
        {net !== null && net > 0 ? `Use ${sig(net)} mg` : 'Net'}
      </Button>
    </Group>
  )
}

function Details({ c, editable, save, remove, find }: { c: Component; editable: boolean; save: (b: Partial<Component>) => void; remove: () => void; find: () => void }) {
  return (
    <Popover position="bottom-end" shadow="lg" width={320} withinPortal>
      <Popover.Target>
        <Tooltip label="Molar mass, density, concentration, purity, bottle">
          <ActionIcon variant="subtle" color="gray" size="sm" aria-label="Details"><IconAdjustmentsHorizontal size={15} /></ActionIcon>
        </Tooltip>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="xs">
          <SimpleGrid cols={2} spacing="xs">
            <NumberInput size="xs" label="Molar mass (g/mol)" hideControls disabled={!editable} defaultValue={c.mw ?? ''} onBlur={(e) => { const v = e.currentTarget.value ? Number(e.currentTarget.value) : null; if (v !== (c.mw ?? null)) save({ mw: v }) }} />
            <NumberInput size="xs" label="Density (g/mL)" hideControls disabled={!editable} defaultValue={c.density ?? ''} onBlur={(e) => { const v = e.currentTarget.value ? Number(e.currentTarget.value) : null; if (v !== (c.density ?? null)) save({ density: v }) }} />
            <NumberInput size="xs" label="Solution (mol/L)" hideControls disabled={!editable} defaultValue={c.molarity ?? ''} onBlur={(e) => { const v = e.currentTarget.value ? Number(e.currentTarget.value) : null; if (v !== (c.molarity ?? null)) save({ molarity: v }) }} />
            <NumberInput size="xs" label="Purity (%)" hideControls disabled={!editable} defaultValue={c.purity ?? ''} onBlur={(e) => { const v = e.currentTarget.value ? Number(e.currentTarget.value) : null; if (v !== (c.purity ?? null)) save({ purity: v }) }} />
          </SimpleGrid>
          <Select size="xs" label="Role" data={ROLE_OPTIONS} value={c.role} disabled={!editable} onChange={(r) => r && save({ role: r as ComponentRole })} />
          <Text size="xs" fw={600} mt={4}>At the bench</Text>
          <SimpleGrid cols={2} spacing="xs">
            <NumberInput size="xs" label="Mass actually used (mg)" hideControls disabled={!editable} defaultValue={c.used_mass_mg ?? ''} key={`um${c.used_mass_mg}`} placeholder={c.mass_mg ? sig(c.mass_mg) : ''} onBlur={(e) => save({ used_mass_mg: e.currentTarget.value ? Number(e.currentTarget.value) : null })} />
            <NumberInput size="xs" label="Volume actually added (mL)" hideControls disabled={!editable} defaultValue={c.used_volume_ml ?? ''} key={`uv${c.used_volume_ml}`} placeholder={c.volume_ml ? sig(c.volume_ml) : ''} onBlur={(e) => save({ used_volume_ml: e.currentTarget.value ? Number(e.currentTarget.value) : null })} />
          </SimpleGrid>
          {editable && <TareHelper onUse={(mg) => save({ used_mass_mg: mg })} />}
          <TextInput size="xs" label="How it was added" placeholder="dropwise over 30 min at 0 °C, in 3 portions…" disabled={!editable} defaultValue={c.addition} key={`ad${c.addition}`} onBlur={(e) => e.currentTarget.value !== c.addition && save({ addition: e.currentTarget.value })} />
          {c.container_barcode ? (
            <Group justify="space-between">
              <Text size="xs">Bottle <Text span ff={MONO}>{c.container_barcode}</Text> · {c.consumed ? 'booked out' : `${c.container_left} left`}</Text>
              {editable && <Tooltip label={c.consumed ? 'The booked amount goes back to the bottle' : 'Keep the row, without a bottle'}><Anchor size="xs" onClick={() => save({ container: null })}>unlink</Anchor></Tooltip>}
            </Group>
          ) : (
            editable && <Button size="xs" variant="light" leftSection={<IconBox size={14} />} onClick={find}>Pick a bottle from the inventory</Button>
          )}
          {editable && (
            <Button size="xs" variant="subtle" color="red" leftSection={<IconTrash size={14} />} onClick={remove} title={c.consumed ? 'The booked amount goes back to the bottle' : undefined}>Remove from reaction</Button>
          )}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  )
}

const GROUPS: { roles: ComponentRole[]; title: string; addRole: ComponentRole }[] = [
  { roles: ['reactant'], title: 'Starting materials', addRole: 'reactant' },
  { roles: ['reagent', 'catalyst'], title: 'Reagents & catalysts', addRole: 'reagent' },
  { roles: ['solvent'], title: 'Solvents', addRole: 'solvent' },
]

export default function Stoichiometry({ e, step, editable, onChange }: { e: Experiment; step: number; editable: boolean; onChange: () => void }) {
  const save = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Partial<Component> }) => patch(`/api/reaction-components/${id}/`, body),
    onSuccess: onChange,
    onError: notifyError,
  })
  const remove = useMutation({ mutationFn: (id: string) => del(`/api/reaction-components/${id}/`), onSuccess: onChange, onError: notifyError })
  const [adding, setAdding] = useState<ComponentRole | null>(null)
  const [picking, setPicking] = useState<{ role: ComponentRole; link?: Component } | null>(null)
  const rows = e.components.filter((c) => c.step === step && c.role !== 'product')
  const limiting = rows.find((c) => c.is_limiting)
  const scale = limiting?.mmol ?? null
  const S = (c: Component, body: Partial<Component>) => save.mutate({ id: c.id, body })
  const [units, setUnits] = useLocalStorage<Shown>({ key: 'ct-stoich-units', defaultValue: { mmol: 'mmol', mg: 'mg', mL: 'mL' } })
  const U = (base: keyof Shown) => ({ unit: base, shown: units[base] ?? base, onUnit: (u: string) => setUnits((x) => ({ ...x, [base]: u })) })
  const size = useElementSize()
  const compact = size.width > 0 && size.width < 720

  const substance = (c: Component) => (
    <Group gap="sm" wrap="nowrap" align="center">
      <Box className="ct-structure" w={52} h={40} p={2} style={{ flexShrink: 0, display: 'grid', placeItems: 'center' }}>
        {c.smiles ? <SmilesImage smiles={c.smiles} width={48} height={36} /> : <IconFlask size={18} color="#aeaeb2" />}
      </Box>
      <Box style={{ minWidth: 0, flex: 1 }}>
        <Name value={c.name} disabled={!editable} onSave={(name) => S(c, { name })} />
        <Group gap={6} mt={2} wrap="wrap">
          {c.mw ? <Text size="11px" c="dimmed" ff={MONO}>{sig(c.mw, 5)} g/mol</Text> : c.role !== 'solvent' && <Text size="11px" c="orange">molar mass missing</Text>}
          {c.is_limiting && <Badge size="xs" color="apple">limiting</Badge>}
          {c.from_previous && <Badge size="xs" color="teal" variant="light">from step {step - 1}</Badge>}
          {c.role === 'catalyst' && <Badge size="xs" color="grape" variant="light">catalyst</Badge>}
          {c.molarity ? <Badge size="xs" color="gray" variant="light">{sig(c.molarity, 3)} M solution</Badge> : null}
          {c.purity && c.purity < 100 ? <Badge size="xs" color="gray" variant="light">{sig(c.purity, 3)} %</Badge> : null}
          {c.container_barcode && <Badge size="xs" color={c.consumed ? 'teal' : 'gray'} variant="dot">{c.container_barcode}</Badge>}
          {!c.container && editable && !c.from_previous && (
            <Anchor size="11px" onClick={() => setPicking({ role: c.role, link: c })}>pick a bottle</Anchor>
          )}
          {c.used_mass_mg || c.used_volume_ml ? <UsedBadge c={c} /> : null}
          {c.addition && <Text size="11px" c="dimmed" fs="italic">{c.addition}</Text>}
          {c.phys?.bp != null && (
            <Tooltip label={c.phys.bp_pressure_mbar ? `at ${c.phys.bp_pressure_mbar} mbar` : 'at atmospheric pressure'}>
              <Text size="11px" c="dimmed" ff={MONO}>bp {sig(c.phys.bp, 3)} °C</Text>
            </Tooltip>
          )}
          {c.phys?.mp_low != null && c.role !== 'solvent' && <Text size="11px" c="dimmed" ff={MONO}>mp {sig(c.phys.mp_low, 3)}{c.phys.mp_high != null && c.phys.mp_high !== c.phys.mp_low ? `–${sig(c.phys.mp_high, 3)}` : ''} °C</Text>}
          {c.phys?.flash_point != null && c.phys.flash_point < 23 && <Badge size="xs" color="orange" variant="light">fp {sig(c.phys.flash_point, 3)} °C</Badge>}
          {!c.is_limiting && editable && c.role === 'reactant' && (
            <Tooltip label="Set the scale on this starting material: the other rows follow from their equivalents"><Anchor size="11px" onClick={() => S(c, { is_limiting: true })}>make limiting</Anchor></Tooltip>
          )}
        </Group>
      </Box>
    </Group>
  )
  const dash = <Text size="sm" c="dimmed" ta="right">—</Text>
  const cells = (c: Component, w?: number) => {
    const solvent = c.role === 'solvent'
    return [
      solvent ? dash : <Amount value={c.equivalents} unit="eq" w={w ?? 78} n={3} disabled={!editable || c.is_limiting} onSave={(equivalents) => S(c, { equivalents })} />,
      solvent ? dash : <Amount value={c.mmol} {...U('mmol')} w={w} disabled={!editable} onSave={(mmol) => S(c, { mmol })} />,
      solvent ? dash : <Amount value={c.mass_mg} {...U('mg')} w={w} disabled={!editable} onSave={(mass_mg) => S(c, { mass_mg })} />,
      <Amount value={c.volume_ml} {...U('mL')} w={w} disabled={!editable} onSave={(volume_ml) => S(c, { volume_ml })} hint={solvent && scale && c.volume_ml ? `${sig(scale / c.volume_ml, 3)} M` : undefined} />,
    ]
  }
  const header = (g: (typeof GROUPS)[number]) => (
    <Group justify="space-between">
      <Text size="xs" fw={600} c="dimmed" tt="uppercase" style={{ letterSpacing: '0.04em' }}>{g.title}</Text>
      {editable && <Button size="compact-xs" variant="subtle" leftSection={<IconPlus size={12} />} onClick={() => setPicking({ role: g.addRole })}>Add</Button>}
    </Group>
  )
  const groups = GROUPS.map((g) => ({ g, list: rows.filter((c) => g.roles.includes(c.role)) })).filter((x) => x.list.length || editable)

  return (
    <Card padding={0} ref={size.ref} id={step === 1 ? 'reagents' : undefined} style={{ scrollMarginTop: 120 }}>
      {compact ? (
        <Stack gap={0}>
          {groups.map(({ g, list }) => (
            <Box key={g.title}>
              <Box px="sm" py={4} style={{ background: '#fafafa', borderBottom: '1px solid #f0f0f2' }}>{header(g)}</Box>
              {list.map((c) => (
                <Box key={c.id} px="sm" py="xs" style={{ borderBottom: '1px solid #f0f0f2' }}>
                  <Group wrap="nowrap" align="start" gap="xs">
                    <Box style={{ flex: 1, minWidth: 0 }}>{substance(c)}</Box>
                    <Details c={c} editable={editable} save={(b) => S(c, b)} remove={() => remove.mutate(c.id)} find={() => setPicking({ role: c.role, link: c })} />
                  </Group>
                  <SimpleGrid cols={{ base: 2, xs: 4 }} spacing={6} mt={6}>
                    {cells(c, 999).map((cell, k) => (
                      <Box key={k}>
                        <Text size="10px" c="dimmed" ta="right">{['Equiv.', 'Amount', 'Mass', 'Volume'][k]}</Text>
                        {cell}
                      </Box>
                    ))}
                  </SimpleGrid>
                </Box>
              ))}
              {!list.length && <Text size="xs" c="dimmed" px="sm" py={6}>None yet.</Text>}
            </Box>
          ))}
        </Stack>
      ) : (
        <Table verticalSpacing={6} horizontalSpacing="sm">
          <Table.Thead>
            <Table.Tr>
              <Table.Th style={{ minWidth: 230 }}>Substance</Table.Th>
              <Table.Th ta="right" w={84}>Equiv.</Table.Th>
              <Table.Th ta="right" w={104}>Amount</Table.Th>
              <Table.Th ta="right" w={104}>Mass</Table.Th>
              <Table.Th ta="right" w={104}>Volume</Table.Th>
              <Table.Th w={34} />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {groups.map(({ g, list }) => [
              <Table.Tr key={g.title} style={{ background: '#fafafa' }}>
                <Table.Td colSpan={6} py={4}>{header(g)}</Table.Td>
              </Table.Tr>,
              ...list.map((c) => (
                <Table.Tr key={c.id}>
                  <Table.Td>{substance(c)}</Table.Td>
                  {cells(c).map((cell, k) => <Table.Td key={k} ta="right">{cell}</Table.Td>)}
                  <Table.Td><Details c={c} editable={editable} save={(b) => S(c, b)} remove={() => remove.mutate(c.id)} find={() => setPicking({ role: c.role, link: c })} /></Table.Td>
                </Table.Tr>
              )),
              ...(list.length === 0 ? [<Table.Tr key={`${g.title}-empty`}><Table.Td colSpan={6}><Text size="xs" c="dimmed">None yet.</Text></Table.Td></Table.Tr>] : []),
            ])}
          </Table.Tbody>
        </Table>
      )}
      {editable && (
        <Text size="11px" c="dimmed" px="sm" py={6} style={{ borderTop: '1px solid #f0f0f2' }}>
          Type any amount: equivalents, mmol, mass or volume. The others are worked out (Enter or click away to apply). The limiting reagent sets the scale. Hover a unit to switch it (µg · mg · g, µL · mL · L, µmol · mmol · mol).
        </Text>
      )}
      <AddComponent experimentId={e.id} step={step} role={adding} onClose={() => setAdding(null)} onDone={onChange} />
      <InventoryPicker
        opened={!!picking}
        onClose={() => setPicking(null)}
        mode={picking?.link ? 'link' : 'add'}
        experimentId={e.id}
        step={step}
        role={picking?.role}
        smiles={picking?.link?.smiles}
        name={picking?.link?.name}
        onPick={(container) => picking?.link && S(picking.link, { container: container.id })}
        onAdded={onChange}
        onWithoutBottle={picking?.link ? undefined : () => setAdding(picking?.role ?? 'reagent')}
      />
    </Card>
  )
}
