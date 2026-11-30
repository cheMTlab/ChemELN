/** Reagent table of one reaction step: every amount is editable, the rest follows. */
import { ActionIcon, Anchor, Badge, Box, Button, Card, Group, NumberInput, Popover, Select, SimpleGrid, Stack, Table, Text, Textarea, Tooltip } from '@mantine/core'
import { IconAdjustmentsHorizontal, IconFlask, IconPlus, IconTrash } from '@tabler/icons-react'
import { useElementSize } from '@mantine/hooks'
import { useMutation } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { del, patch } from '../../api/client'
import type { Component, ComponentRole, Experiment } from '../../api/modules'
import { ContainerPicker, notifyError } from '../../components/pickers'
import { SmilesImage } from '../../components/SmilesImage'
import { AddComponent } from './parts'

const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace'

/** 4 significant figures, no trailing zeros, no thousands separators inside inputs. */
export function sig(x: number | null | undefined, n = 4): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return ''
  if (x === 0) return '0'
  const d = Math.max(0, n - 1 - Math.floor(Math.log10(Math.abs(x))))
  return String(Number(x.toFixed(Math.min(d, 6))))
}

/** Number field that commits on Enter or when leaving the field. */
function Amount({ value, unit, onSave, disabled, w = 96, n = 4, hint }: { value: number | null; unit: string; onSave: (v: number | null) => void; disabled?: boolean; w?: number; n?: number; hint?: string }) {
  const [v, setV] = useState<string | number>(sig(value, n))
  useEffect(() => setV(sig(value, n)), [value, n])
  if (disabled)
    return (
      <Text size="sm" ta="right" ff={MONO}>
        {value === null ? <Text span c="dimmed">—</Text> : sig(value, n)}
        {value !== null && <Text span size="xs" c="dimmed"> {unit}</Text>}
      </Text>
    )
  const commit = () => {
    const next = v === '' ? null : Number(v)
    if (next === null && value === null) return
    if (next !== null && value !== null && Math.abs(next - value) <= Math.abs(value) * 1e-4) return
    onSave(next)
  }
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
        rightSection={<Text size="10px" c="dimmed">{unit}</Text>}
        rightSectionWidth={unit.length > 2 ? 38 : 28}
        allowNegative={false}
        styles={{ input: { textAlign: 'right', fontFamily: MONO, paddingRight: unit.length > 2 ? 40 : 30 } }}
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

const ROLE_OPTIONS = [
  { value: 'reactant', label: 'Starting material' },
  { value: 'reagent', label: 'Reagent' },
  { value: 'catalyst', label: 'Catalyst' },
  { value: 'solvent', label: 'Solvent' },
  { value: 'product', label: 'Product' },
]

function Details({ c, editable, save, remove }: { c: Component; editable: boolean; save: (b: Partial<Component>) => void; remove: () => void }) {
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
            <NumberInput size="xs" label="Molar mass (g/mol)" hideControls disabled={!editable} defaultValue={c.mw ?? ''} onBlur={(e) => save({ mw: e.currentTarget.value ? Number(e.currentTarget.value) : null })} />
            <NumberInput size="xs" label="Density (g/mL)" hideControls disabled={!editable} defaultValue={c.density ?? ''} onBlur={(e) => save({ density: e.currentTarget.value ? Number(e.currentTarget.value) : null })} />
            <NumberInput size="xs" label="Solution (mol/L)" hideControls disabled={!editable} defaultValue={c.molarity ?? ''} onBlur={(e) => save({ molarity: e.currentTarget.value ? Number(e.currentTarget.value) : null })} />
            <NumberInput size="xs" label="Purity (%)" hideControls disabled={!editable} defaultValue={c.purity ?? ''} onBlur={(e) => save({ purity: e.currentTarget.value ? Number(e.currentTarget.value) : null })} />
          </SimpleGrid>
          <Select size="xs" label="Role" data={ROLE_OPTIONS} value={c.role} disabled={!editable} onChange={(r) => r && save({ role: r as ComponentRole })} />
          {c.container_barcode ? (
            <Group justify="space-between">
              <Text size="xs">Bottle <Text span ff={MONO}>{c.container_barcode}</Text> · {c.consumed ? 'booked out' : `${c.container_left} left`}</Text>
              {editable && !c.consumed && <Anchor size="xs" onClick={() => save({ container: null })}>unlink</Anchor>}
            </Group>
          ) : (
            editable && <ContainerPicker size="xs" label="Bottle from the inventory" placeholder="Search barcode or name" value={null} onChange={(container) => container && save({ container })} />
          )}
          {editable && !c.consumed && (
            <Button size="xs" variant="subtle" color="red" leftSection={<IconTrash size={14} />} onClick={remove}>Remove from reaction</Button>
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
  const rows = e.components.filter((c) => c.step === step && c.role !== 'product')
  const limiting = rows.find((c) => c.is_limiting)
  const scale = limiting?.mmol ?? null
  const S = (c: Component, body: Partial<Component>) => save.mutate({ id: c.id, body })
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
          {!c.is_limiting && editable && c.role === 'reactant' && (
            <Anchor size="11px" onClick={() => S(c, { is_limiting: true })}>make limiting</Anchor>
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
      solvent ? dash : <Amount value={c.mmol} unit="mmol" w={w} disabled={!editable} onSave={(mmol) => S(c, { mmol })} />,
      solvent ? dash : <Amount value={c.mass_mg} unit="mg" w={w} disabled={!editable} onSave={(mass_mg) => S(c, { mass_mg })} />,
      <Amount value={c.volume_ml} unit="mL" w={w} disabled={!editable} onSave={(volume_ml) => S(c, { volume_ml })} hint={solvent && scale && c.volume_ml ? `${sig(scale / c.volume_ml, 3)} M` : undefined} />,
    ]
  }
  const header = (g: (typeof GROUPS)[number]) => (
    <Group justify="space-between">
      <Text size="xs" fw={600} c="dimmed" tt="uppercase" style={{ letterSpacing: '0.04em' }}>{g.title}</Text>
      {editable && <Button size="compact-xs" variant="subtle" leftSection={<IconPlus size={12} />} onClick={() => setAdding(g.addRole)}>Add</Button>}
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
                    <Details c={c} editable={editable} save={(b) => S(c, b)} remove={() => remove.mutate(c.id)} />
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
                  <Table.Td><Details c={c} editable={editable} save={(b) => S(c, b)} remove={() => remove.mutate(c.id)} /></Table.Td>
                </Table.Tr>
              )),
              ...(list.length === 0 ? [<Table.Tr key={`${g.title}-empty`}><Table.Td colSpan={6}><Text size="xs" c="dimmed">None yet.</Text></Table.Td></Table.Tr>] : []),
            ])}
          </Table.Tbody>
        </Table>
      )}
      {editable && (
        <Text size="11px" c="dimmed" px="sm" py={6} style={{ borderTop: '1px solid #f0f0f2' }}>
          Type any amount: equivalents, mmol, mass or volume. The others are worked out (Enter or click away to apply). The limiting reagent sets the scale.
        </Text>
      )}
      <AddComponent experimentId={e.id} step={step} role={adding} onClose={() => setAdding(null)} onDone={onChange} />
    </Card>
  )
}
