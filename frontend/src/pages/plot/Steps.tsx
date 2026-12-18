/** The processing steps of a series: listed in order, each removable, the last one undoable,
 * and a form to add one. */
import { ActionIcon, Button, Group, NumberInput, Paper, Select, Stack, Switch, Text, TextInput, Tooltip } from '@mantine/core'
import { IconArrowBackUp, IconX } from '@tabler/icons-react'
import { useState } from 'react'

import { describeStep } from './process'
import type { Series, Step } from './types'

type Field = { key: string; label: string; type: 'number' | 'text' | 'select' | 'bool'; options?: { value: string; label: string }[]; def?: number | string | boolean; when?: (p: Record<string, unknown>) => boolean }
type Op = { op: string; label: string; hint: string; fields: Field[]; kinds?: string[]; toParams?: (p: Record<string, number | string | boolean>) => Record<string, number | string | boolean> }

export const OPS: Op[] = [
  { op: 'normalise', label: 'Normalise', hint: 'To the maximum, the area, the value at one x, or 0–1.', fields: [
    { key: 'mode', label: 'How', type: 'select', def: 'max', options: [{ value: 'max', label: 'Maximum = 1' }, { value: 'area', label: 'Area = 1' }, { value: 'at', label: 'Value at x = 1' }, { value: 'minmax', label: 'Scaled 0–1' }] },
    { key: 'at', label: 'at x', type: 'number', when: (p) => p.mode === 'at' },
  ] },
  { op: 'baseline', label: 'Subtract a baseline', hint: 'The mean of a flat region, or a straight line through two regions.', fields: [
    { key: 'mode', label: 'Baseline', type: 'select', def: 'constant', options: [{ value: 'constant', label: 'Constant (one region)' }, { value: 'linear', label: 'Straight line (two regions)' }] },
    { key: 'from1', label: 'Region from', type: 'number' }, { key: 'to1', label: 'to', type: 'number' },
    { key: 'from2', label: 'Second region from', type: 'number', when: (p) => p.mode === 'linear' }, { key: 'to2', label: 'to', type: 'number', when: (p) => p.mode === 'linear' },
  ] },
  { op: 'smooth', label: 'Smooth', hint: 'Savitzky–Golay keeps peak heights; a moving average is simpler.', fields: [
    { key: 'mode', label: 'Filter', type: 'select', def: 'sg', options: [{ value: 'sg', label: 'Savitzky–Golay' }, { value: 'mean', label: 'Moving average' }] },
    { key: 'window', label: 'Window (points, odd)', type: 'number', def: 11 },
    { key: 'order', label: 'Polynomial order', type: 'number', def: 2, when: (p) => p.mode !== 'mean' },
  ] },
  { op: 'crop', label: 'Crop', hint: 'Keep only an x range.', fields: [{ key: 'min', label: 'From', type: 'number' }, { key: 'max', label: 'To', type: 'number' }] },
  { op: 'derivative', label: 'Derivative', hint: 'First or second derivative.', fields: [{ key: 'order', label: 'Order', type: 'select', def: '1', options: [{ value: '1', label: 'First' }, { value: '2', label: 'Second' }] }] },
  { op: 'scale', label: 'Scale / offset y', hint: 'y × factor + offset (dilution factors, a manual offset).', fields: [{ key: 'factor', label: 'Factor', type: 'number', def: 1 }, { key: 'offset', label: 'Offset', type: 'number', def: 0 }] },
  { op: 'shiftx', label: 'Reference x (NMR, calibration)', hint: 'Move the whole axis so a peak lands where it should (TMS at 0, CDCl₃ at 7.26).', fields: [{ key: 'from', label: 'Peak now at', type: 'number' }, { key: 'to', label: 'should be at', type: 'number', def: 0 }],
    toParams: (p) => ({ by: Number(p.to ?? 0) - Number(p.from ?? 0) }) },
  { op: 'scalex', label: 'Scale x', hint: 'Channels to time, minutes to seconds.', fields: [{ key: 'factor', label: 'Factor', type: 'number', def: 1 }, { key: 'unit', label: 'New unit', type: 'text' }] },
  { op: 'convertx', label: 'Convert x (nm, cm⁻¹, eV)', hint: 'Wavelength, wavenumber or energy; the Jacobian (× λ²) keeps band shapes right for intensities on an energy scale.', fields: [
    { key: 'to', label: 'To', type: 'select', def: 'eV', options: [{ value: 'nm', label: 'nm' }, { value: 'cm⁻¹', label: 'cm⁻¹' }, { value: 'eV', label: 'eV' }] },
    { key: 'jacobian', label: 'Jacobian correction (emission)', type: 'bool', def: false },
  ] },
  { op: 'toabsorbance', label: '%T → absorbance', hint: 'A = −log₁₀(T).', fields: [] },
  { op: 'totransmittance', label: 'Absorbance → %T', hint: 'T = 10⁻ᴬ.', fields: [] },
  { op: 'todeltaeps', label: 'CD: mdeg → Δε', hint: 'Δε = θ / (32980 · c · l).', fields: [{ key: 'conc', label: 'Concentration (M)', type: 'number', def: 1e-5 }, { key: 'path', label: 'Path length (cm)', type: 'number', def: 1 }] },
  { op: 'toepsilon', label: 'Absorbance → ε', hint: 'ε = A / (c · l).', fields: [{ key: 'conc', label: 'Concentration (M)', type: 'number', def: 1e-5 }, { key: 'path', label: 'Path length (cm)', type: 'number', def: 1 }] },
]

export function StepList({ s, onChange }: { s: Series; onChange: (steps: Step[]) => void }) {
  const [op, setOp] = useState<string | null>(null)
  const [p, setP] = useState<Record<string, number | string | boolean>>({})
  const def = OPS.find((o) => o.op === op)
  const pick = (v: string | null) => {
    setOp(v)
    const d = OPS.find((o) => o.op === v)
    setP(Object.fromEntries((d?.fields ?? []).filter((f) => f.def !== undefined).map((f) => [f.key, f.def!])))
  }
  const add = () => {
    if (!def) return
    const params = def.toParams ? def.toParams(p) : p
    onChange([...s.steps, { op: def.op, params }])
    pick(null)
  }
  return (
    <Stack gap={6}>
      <Group justify="space-between">
        <Text size="sm" fw={600}>Processing</Text>
        {s.steps.length > 0 && (
          <Tooltip label="Undo the last step"><ActionIcon variant="subtle" onClick={() => onChange(s.steps.slice(0, -1))} aria-label="Undo the last step"><IconArrowBackUp size={16} /></ActionIcon></Tooltip>
        )}
      </Group>
      {s.steps.length === 0 && <Text size="xs" c="dimmed">The data as read. Steps you add are listed here, in order.</Text>}
      {s.steps.map((st, i) => (
        <Group key={i} gap={4} wrap="nowrap">
          <Text size="xs" c="dimmed" w={16}>{i + 1}.</Text>
          <Text size="xs" style={{ flex: 1 }}>{describeStep(st)}</Text>
          <ActionIcon size="sm" variant="subtle" color="gray" aria-label="Remove this step" onClick={() => onChange(s.steps.filter((_, k) => k !== i))}><IconX size={12} /></ActionIcon>
        </Group>
      ))}
      <Select size="xs" placeholder="Add a step…" value={op} onChange={pick} data={OPS.map((o) => ({ value: o.op, label: o.label }))} clearable />
      {def && (
        <Paper withBorder p="xs">
          <Stack gap={6}>
            <Text size="xs" c="dimmed">{def.hint}</Text>
            {def.fields.filter((f) => !f.when || f.when(p)).map((f) =>
              f.type === 'select'
                ? <Select key={f.key} size="xs" label={f.label} data={f.options ?? []} value={String(p[f.key] ?? '')} onChange={(v) => setP({ ...p, [f.key]: v ?? '' })} allowDeselect={false} />
                : f.type === 'bool'
                  ? <Switch key={f.key} size="xs" label={f.label} checked={!!p[f.key]} onChange={(e) => setP({ ...p, [f.key]: e.currentTarget.checked })} />
                  : f.type === 'text'
                    ? <TextInput key={f.key} size="xs" label={f.label} value={String(p[f.key] ?? '')} onChange={(e) => setP({ ...p, [f.key]: e.currentTarget.value })} />
                    : <NumberInput key={f.key} size="xs" label={f.label} value={p[f.key] === undefined ? '' : Number(p[f.key])} onChange={(v) => setP({ ...p, [f.key]: v === '' ? '' : Number(v) })} decimalScale={8} />,
            )}
            <Group justify="flex-end"><Button size="xs" onClick={add}>Add</Button></Group>
          </Stack>
        </Paper>
      )}
    </Stack>
  )
}
