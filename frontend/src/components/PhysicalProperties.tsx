/** Physical properties of a compound (editable), and weighing a bottle to know what is left. */
import { Alert, Button, Card, Group, NumberInput, SimpleGrid, Stack, Text, TextInput } from '@mantine/core'
import { IconScale, IconTemperature } from '@tabler/icons-react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { errorText, patch, post } from '../api/client'
import type { CompoundSummary, Container } from '../api/types'
import { notifyError, notifyOk } from './pickers'

const MONO = 'ui-monospace, Menlo, monospace'
const n = (x: number | null | undefined) => (x === null || x === undefined ? '' : String(Number(x.toPrecision(5))))

export function fmtMp(c: Pick<CompoundSummary, 'mp_low' | 'mp_high'>) {
  if (c.mp_low == null) return ''
  return c.mp_high != null && c.mp_high !== c.mp_low ? `${n(c.mp_low)}–${n(c.mp_high)} °C` : `${n(c.mp_low)} °C`
}
export function fmtBp(c: Pick<CompoundSummary, 'bp' | 'bp_pressure_mbar'>) {
  if (c.bp == null) return ''
  return `${n(c.bp)} °C${c.bp_pressure_mbar ? ` (${n(c.bp_pressure_mbar)} mbar)` : ''}`
}

type Props = Pick<CompoundSummary, 'id' | 'density' | 'mp_low' | 'mp_high' | 'bp' | 'bp_pressure_mbar' | 'refractive_index' | 'flash_point' | 'solubility' | 'properties_source'>

export function PhysicalProperties({ compound, editable, onSaved }: { compound: Props; editable: boolean; onSaved: () => void }) {
  const [editing, setEditing] = useState(false)
  const [v, setV] = useState(compound)
  const save = useMutation({
    mutationFn: () => patch(`/api/compounds/${compound.id}/`, {
      density: v.density, mp_low: v.mp_low, mp_high: v.mp_high ?? v.mp_low, bp: v.bp, bp_pressure_mbar: v.bp_pressure_mbar,
      refractive_index: v.refractive_index, flash_point: v.flash_point, solubility: v.solubility ?? '', properties_source: 'entered by hand',
    }),
    onSuccess: () => { setEditing(false); onSaved(); notifyOk('Properties saved') },
    onError: notifyError,
  })
  const num = (k: keyof Props) => (x: string | number) => setV({ ...v, [k]: x === '' ? null : Number(x) })
  const empty = [compound.mp_low, compound.bp, compound.refractive_index, compound.flash_point, compound.density].every((x) => x == null) && !compound.solubility
  return (
    <Card withBorder>
      <Group justify="space-between" mb="xs">
        <Group gap={6}><IconTemperature size={16} /><Text fw={600}>Physical properties</Text></Group>
        {editable && !editing && <Button size="compact-xs" variant="subtle" onClick={() => { setV(compound); setEditing(true) }}>{empty ? 'Add' : 'Edit'}</Button>}
      </Group>
      {editing ? (
        <Stack gap="xs">
          <SimpleGrid cols={2} spacing="xs">
            <NumberInput size="xs" label="mp from (°C)" value={v.mp_low ?? ''} onChange={num('mp_low')} />
            <NumberInput size="xs" label="mp to (°C)" value={v.mp_high ?? ''} onChange={num('mp_high')} />
            <NumberInput size="xs" label="bp (°C)" value={v.bp ?? ''} onChange={num('bp')} />
            <NumberInput size="xs" label="at (mbar, empty = 1 atm)" value={v.bp_pressure_mbar ?? ''} onChange={num('bp_pressure_mbar')} />
            <NumberInput size="xs" label="Density (g/mL)" value={v.density ?? ''} onChange={num('density')} decimalScale={4} />
            <NumberInput size="xs" label="n20/D" value={v.refractive_index ?? ''} onChange={num('refractive_index')} decimalScale={5} />
            <NumberInput size="xs" label="Flash point (°C)" value={v.flash_point ?? ''} onChange={num('flash_point')} />
          </SimpleGrid>
          <TextInput size="xs" label="Solubility" placeholder="soluble in EtOH, Et2O; 3.4 g/L in water" value={v.solubility ?? ''} onChange={(e) => setV({ ...v, solubility: e.target.value })} />
          <Group gap="xs">
            <Button size="xs" onClick={() => save.mutate()} loading={save.isPending}>Save</Button>
            <Button size="xs" variant="subtle" color="gray" onClick={() => setEditing(false)}>Cancel</Button>
          </Group>
        </Stack>
      ) : empty ? (
        <Text size="sm" c="dimmed">No data yet. Melting and boiling points feed the reaction safety check and appear next to your own measurements.</Text>
      ) : (
        <SimpleGrid cols={2} spacing={6}>
          {([
            ['Melting point', fmtMp(compound)],
            ['Boiling point', fmtBp(compound)],
            ['Density', compound.density != null ? `${n(compound.density)} g/mL` : ''],
            ['n20/D', n(compound.refractive_index)],
            ['Flash point', compound.flash_point != null ? `${n(compound.flash_point)} °C` : ''],
          ] as const).map(([l, val]) => (
            <div key={l}>
              <Text size="11px" c="dimmed" fw={600}>{l}</Text>
              <Text size="sm" ff={MONO}>{val || '—'}</Text>
            </div>
          ))}
          {compound.solubility && <Text size="xs" style={{ gridColumn: '1 / -1', wordBreak: 'break-word' }}>Solubility: {compound.solubility}</Text>}
          {compound.properties_source && <Text size="10px" c="dimmed" style={{ gridColumn: '1 / -1' }}>Source: {compound.properties_source}</Text>}
        </SimpleGrid>
      )}
    </Card>
  )
}

export function WeighBottle({ container, editable }: { container: Container; editable: boolean }) {
  const qc = useQueryClient()
  const [gross, setGross] = useState<number | ''>('')
  const [tare, setTare] = useState<number | ''>(container.tare_g ?? '')
  const [compartment, setCompartment] = useState(container.compartment ?? '')
  const refresh = (data: Container) => {
    qc.setQueryData(['container', container.id], data)
    qc.invalidateQueries({ queryKey: ['container-events', container.id] })
  }
  const weigh = useMutation({
    mutationFn: () => post<Container>(`/api/containers/${container.id}/weigh/`, { gross_g: gross, ...(tare !== '' ? { tare_g: tare } : {}) }),
    onSuccess: (d) => { setGross(''); refresh(d); notifyOk(`Now ${Number(d.amount)} ${d.unit} left`) },
  })
  const saveCompartment = useMutation({
    mutationFn: () => patch<Container>(`/api/containers/${container.id}/`, { compartment }),
    onSuccess: refresh,
    onError: notifyError,
  })
  const net = gross !== '' && tare !== '' ? Number(gross) - Number(tare) : null
  return (
    <Card withBorder>
      <Group gap={6} mb="xs"><IconScale size={16} /><Text fw={600}>Weigh the bottle</Text></Group>
      <Text size="xs" c="dimmed" mb="xs">Put the closed bottle on the balance: content = gross − empty bottle (tare). Liquids are converted with the density.</Text>
      <Group grow align="end">
        <NumberInput size="xs" label="Gross (g)" value={gross} onChange={(x) => setGross(x === '' ? '' : Number(x))} decimalScale={3} disabled={!editable} />
        <NumberInput size="xs" label="Tare (g)" value={tare} onChange={(x) => setTare(x === '' ? '' : Number(x))} decimalScale={3} disabled={!editable} />
      </Group>
      {net !== null && <Text size="xs" mt={4} ff={MONO}>net {n(net)} g</Text>}
      {weigh.isError && <Alert color="orange" p="xs" mt="xs">{errorText(weigh.error)}</Alert>}
      <Button mt="xs" size="xs" fullWidth disabled={!editable || gross === ''} loading={weigh.isPending} onClick={() => weigh.mutate()}>Update the amount</Button>
      <Group mt="sm" align="end" gap="xs" wrap="nowrap">
        <TextInput size="xs" label="Compartment" placeholder="shelf 3, box B, rack 2/7" value={compartment} onChange={(e) => setCompartment(e.target.value)} disabled={!editable} style={{ flex: 1 }} />
        <Button size="xs" variant="default" disabled={!editable || compartment === (container.compartment ?? '')} onClick={() => saveCompartment.mutate()}>Save</Button>
      </Group>
    </Card>
  )
}
