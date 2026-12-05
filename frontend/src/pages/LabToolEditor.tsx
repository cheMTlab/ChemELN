/** Lab tools added by lab managers: formula calculators, reference tables and links, plus
 * built-in tools hidden for this lab. */
import { ActionIcon, Alert, Badge, Button, Card, Divider, Group, Modal, NumberInput, ScrollArea, SegmentedControl, Select, Stack, Table, Text, Textarea, TextInput } from '@mantine/core'
import { IconEye, IconPencil, IconPlus, IconTrash } from '@tabler/icons-react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { del, patch, post } from '../api/client'
import { notifyError, notifyOk } from '../components/pickers'
import { TOOLS } from '../tools'
import { evaluate } from '../tools/expr'
import type { CalcTool, Out, TableTool, Vals } from '../tools/types'

type Input = { key: string; label: string; unit?: string; default?: number | string }
type Output = { key?: string; label: string; expr: string; unit?: string; digits?: number }
export type LabTool = {
  id: string
  kind: 'calc' | 'table' | 'link' | 'hide'
  name: string
  category: string
  description: string
  keywords: string
  builtin: string
  spec: { inputs?: Input[]; outputs?: Output[]; columns?: string[]; rows?: (string | number)[][]; url?: string }
  created_by_name?: string
}
export type LinkTool = { kind: 'link'; id: string; category: string; name: string; description: string; url: string; keywords?: string }

/** Run a lab calculator: inputs, then each result in order (results may use earlier ones). */
export function computeLab(spec: LabTool['spec'], v: Vals): Out[] {
  const vars: Record<string, number> = {}
  for (const i of spec.inputs ?? []) {
    const x = Number(v[i.key])
    if (v[i.key] === '' || !Number.isFinite(x)) throw new Error(`Enter ${i.label || i.key}`)
    vars[i.key] = x
  }
  return (spec.outputs ?? []).map((o) => {
    const value = evaluate(o.expr, vars)
    if (o.key) vars[o.key] = value
    return { label: o.label, value, unit: o.unit, digits: o.digits ?? 4 }
  })
}

export function asTool(t: LabTool): CalcTool | TableTool | LinkTool | null {
  const base = { id: `lab:${t.id}`, category: t.category || 'Our lab', name: t.name, description: t.description, keywords: `${t.keywords} lab` }
  if (t.kind === 'calc') {
    return { ...base, kind: 'calc', inputs: (t.spec.inputs ?? []).map((i) => ({ key: i.key, label: i.label || i.key, unit: i.unit, default: i.default ?? '' })), compute: (v) => computeLab(t.spec, v) }
  }
  if (t.kind === 'table') return { ...base, kind: 'table', columns: t.spec.columns ?? [], rows: t.spec.rows ?? [] }
  if (t.kind === 'link') return { ...base, kind: 'link', url: t.spec.url ?? '' }
  return null
}

const EMPTY: Omit<LabTool, 'id'> = {
  kind: 'calc', name: '', category: 'Our lab', description: '', keywords: '', builtin: '',
  spec: { inputs: [{ key: 'c', label: 'Concentration', unit: 'mM', default: 10 }, { key: 'V', label: 'Volume', unit: 'mL', default: 50 }], outputs: [{ key: 'n', label: 'Amount', expr: 'c * V / 1000', unit: 'mmol' }] },
}

export function LabToolManager({ opened, onClose, tools }: { opened: boolean; onClose: () => void; tools: LabTool[] }) {
  const qc = useQueryClient()
  const [edit, setEdit] = useState<(Omit<LabTool, 'id'> & { id?: string }) | null>(null)
  const [hide, setHide] = useState<string | null>(null)
  const done = (msg: string) => { qc.invalidateQueries({ queryKey: ['lab-tools'] }); notifyOk(msg) }
  const save = useMutation({
    mutationFn: (t: Omit<LabTool, 'id'> & { id?: string }) => (t.id ? patch(`/api/lab-tools/${t.id}/`, t) : post('/api/lab-tools/', t)),
    onSuccess: () => { setEdit(null); done('Saved: everyone sees it in Lab tools') },
    onError: notifyError,
  })
  const remove = useMutation({ mutationFn: (id: string) => del(`/api/lab-tools/${id}/`), onSuccess: () => done('Removed'), onError: notifyError })
  const own = tools.filter((t) => t.kind !== 'hide')
  const hidden = tools.filter((t) => t.kind === 'hide')
  return (
    <Modal opened={opened} onClose={onClose} title="Manage lab tools" size="xl">
      {edit ? <ToolForm value={edit} onChange={setEdit} onCancel={() => setEdit(null)} onSave={() => save.mutate(edit)} saving={save.isPending} /> : (
        <Stack gap="sm">
          <Text size="sm" c="dimmed">Add your lab's own calculators (with formulas), reference tables and links (SOPs, booking pages), or hide built-in tools nobody here needs. Changes are visible to everyone on this instance.</Text>
          <Group>
            <Button leftSection={<IconPlus size={14} />} onClick={() => setEdit({ ...EMPTY })}>New tool</Button>
          </Group>
          {own.map((t) => (
            <Card key={t.id} withBorder padding="xs">
              <Group justify="space-between" wrap="nowrap">
                <div style={{ minWidth: 0 }}>
                  <Group gap={6}><Badge size="xs" variant="light">{t.kind}</Badge><Text fw={600} size="sm">{t.name}</Text><Text size="xs" c="dimmed">{t.category}</Text></Group>
                  {t.description && <Text size="xs" c="dimmed" truncate>{t.description}</Text>}
                </div>
                <Group gap={4} wrap="nowrap">
                  <ActionIcon variant="subtle" onClick={() => setEdit(t)} aria-label="Edit"><IconPencil size={14} /></ActionIcon>
                  <ActionIcon variant="subtle" color="red" onClick={() => { if (confirm(`Remove "${t.name}" for everyone?`)) remove.mutate(t.id) }} aria-label="Remove"><IconTrash size={14} /></ActionIcon>
                </Group>
              </Group>
            </Card>
          ))}
          <Divider label="Hidden built-in tools" labelPosition="left" />
          <Group align="end">
            <Select style={{ flex: 1 }} searchable placeholder="Pick a built-in tool to hide" value={hide} onChange={setHide}
              data={TOOLS.filter((t) => !hidden.some((h) => h.builtin === t.id)).map((t) => ({ value: t.id, label: `${t.name.replace(/[_^{}]/g, '')} · ${t.category}` }))} />
            <Button variant="default" disabled={!hide} onClick={() => { save.mutate({ ...EMPTY, kind: 'hide', builtin: hide!, name: '', spec: {} }); setHide(null) }}>Hide</Button>
          </Group>
          {hidden.map((h) => (
            <Group key={h.id} justify="space-between">
              <Text size="sm">{TOOLS.find((t) => t.id === h.builtin)?.name.replace(/[_^{}]/g, '') ?? h.builtin}</Text>
              <Button size="compact-xs" variant="subtle" leftSection={<IconEye size={12} />} onClick={() => remove.mutate(h.id)}>Show again</Button>
            </Group>
          ))}
        </Stack>
      )}
    </Modal>
  )
}

function ToolForm({ value: t, onChange, onCancel, onSave, saving }: {
  value: Omit<LabTool, 'id'> & { id?: string }; onChange: (t: Omit<LabTool, 'id'> & { id?: string }) => void
  onCancel: () => void; onSave: () => void; saving: boolean
}) {
  const set = (p: Partial<LabTool>) => onChange({ ...t, ...p })
  const spec = (p: Partial<LabTool['spec']>) => set({ spec: { ...t.spec, ...p } })
  const inputs = t.spec.inputs ?? []
  const outputs = t.spec.outputs ?? []
  const [tsv, setTsv] = useState(() => (t.kind === 'table' ? [t.spec.columns ?? [], ...(t.spec.rows ?? [])].map((r) => r.join('\t')).join('\n') : ''))
  let preview: Out[] = []
  let error = ''
  if (t.kind === 'calc') {
    try { preview = computeLab(t.spec, Object.fromEntries(inputs.map((i) => [i.key, i.default ?? '']))) } catch (e) { error = (e as Error).message }
  }
  return (
    <Stack gap="sm">
      <SegmentedControl value={t.kind} onChange={(k) => set({ kind: k as LabTool['kind'] })} data={[{ value: 'calc', label: 'Calculator' }, { value: 'table', label: 'Table' }, { value: 'link', label: 'Link' }]} />
      <Group grow>
        <TextInput label="Name" required value={t.name} onChange={(e) => set({ name: e.currentTarget.value })} />
        <TextInput label="Category" value={t.category} onChange={(e) => set({ category: e.currentTarget.value })} />
      </Group>
      <TextInput label="Description" value={t.description} onChange={(e) => set({ description: e.currentTarget.value })} />
      <TextInput label="Search words" placeholder="e.g. buffer, PBS" value={t.keywords} onChange={(e) => set({ keywords: e.currentTarget.value })} />
      {t.kind === 'calc' && (
        <>
          <Text fw={600} size="sm">Inputs</Text>
          <ScrollArea>
            <Table>
              <Table.Thead><Table.Tr><Table.Th>Name in formulas</Table.Th><Table.Th>Label</Table.Th><Table.Th>Unit</Table.Th><Table.Th>Default</Table.Th><Table.Th /></Table.Tr></Table.Thead>
              <Table.Tbody>
                {inputs.map((i, k) => (
                  <Table.Tr key={k}>
                    <Table.Td><TextInput size="xs" ff="monospace" value={i.key} onChange={(e) => spec({ inputs: inputs.map((x, j) => (j === k ? { ...x, key: e.currentTarget.value.replace(/[^\w]/g, '') } : x)) })} /></Table.Td>
                    <Table.Td><TextInput size="xs" value={i.label} onChange={(e) => spec({ inputs: inputs.map((x, j) => (j === k ? { ...x, label: e.currentTarget.value } : x)) })} /></Table.Td>
                    <Table.Td><TextInput size="xs" w={80} value={i.unit ?? ''} onChange={(e) => spec({ inputs: inputs.map((x, j) => (j === k ? { ...x, unit: e.currentTarget.value } : x)) })} /></Table.Td>
                    <Table.Td><NumberInput size="xs" w={100} value={i.default ?? ''} onChange={(v) => spec({ inputs: inputs.map((x, j) => (j === k ? { ...x, default: v } : x)) })} /></Table.Td>
                    <Table.Td><ActionIcon size="sm" variant="subtle" color="red" onClick={() => spec({ inputs: inputs.filter((_, j) => j !== k) })}><IconTrash size={12} /></ActionIcon></Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </ScrollArea>
          <Button size="compact-xs" variant="subtle" w="fit-content" leftSection={<IconPlus size={12} />} onClick={() => spec({ inputs: [...inputs, { key: `x${inputs.length + 1}`, label: '', default: 1 }] })}>add an input</Button>
          <Text fw={600} size="sm">Results</Text>
          <Text size="xs" c="dimmed">Formulas use the input names (and earlier results' names), + − * / ^, ln, log10, exp, sqrt, sin, cos, tan, abs, min, max, round(x, digits), and the constants pi, e, R, NA, F, h, c, kB, T0.</Text>
          {outputs.map((o, k) => (
            <Group key={k} gap="xs" wrap="nowrap" align="end">
              <TextInput size="xs" w={90} label={k === 0 ? 'Name' : undefined} ff="monospace" value={o.key ?? ''} onChange={(e) => spec({ outputs: outputs.map((x, j) => (j === k ? { ...x, key: e.currentTarget.value.replace(/[^\w]/g, '') } : x)) })} />
              <TextInput size="xs" style={{ flex: 1 }} label={k === 0 ? 'Label' : undefined} value={o.label} onChange={(e) => spec({ outputs: outputs.map((x, j) => (j === k ? { ...x, label: e.currentTarget.value } : x)) })} />
              <TextInput size="xs" style={{ flex: 2 }} label={k === 0 ? 'Formula' : undefined} ff="monospace" value={o.expr} onChange={(e) => spec({ outputs: outputs.map((x, j) => (j === k ? { ...x, expr: e.currentTarget.value } : x)) })} />
              <TextInput size="xs" w={70} label={k === 0 ? 'Unit' : undefined} value={o.unit ?? ''} onChange={(e) => spec({ outputs: outputs.map((x, j) => (j === k ? { ...x, unit: e.currentTarget.value } : x)) })} />
              <ActionIcon size="sm" variant="subtle" color="red" onClick={() => spec({ outputs: outputs.filter((_, j) => j !== k) })}><IconTrash size={12} /></ActionIcon>
            </Group>
          ))}
          <Button size="compact-xs" variant="subtle" w="fit-content" leftSection={<IconPlus size={12} />} onClick={() => spec({ outputs: [...outputs, { key: `r${outputs.length + 1}`, label: '', expr: '' }] })}>add a result</Button>
          {error ? <Alert color="orange" p="xs">{error}</Alert> : (
            <Alert color="teal" p="xs">With the defaults: {preview.map((o) => `${o.label} = ${typeof o.value === 'number' ? Number(o.value.toPrecision(5)) : o.value} ${o.unit ?? ''}`).join(' · ')}</Alert>
          )}
        </>
      )}
      {t.kind === 'table' && (
        <Textarea label="Table: paste from Excel (first row = column names)" autosize minRows={6} maxRows={16} ff="monospace" value={tsv}
          onChange={(e) => {
            const text = e.currentTarget.value
            setTsv(text)
            const rows = text.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split('\t'))
            spec({ columns: rows[0] ?? [], rows: rows.slice(1) })
          }} />
      )}
      {t.kind === 'link' && <TextInput label="Link" placeholder="https://… or /inventory" value={t.spec.url ?? ''} onChange={(e) => spec({ url: e.currentTarget.value })} />}
      <Group justify="flex-end">
        <Button variant="default" onClick={onCancel}>Cancel</Button>
        <Button loading={saving} disabled={!t.name || (t.kind === 'calc' && !!error)} onClick={onSave}>Save</Button>
      </Group>
    </Stack>
  )
}
