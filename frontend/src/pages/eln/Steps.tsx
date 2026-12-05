/** The reaction, step by step: scheme, conditions, reagent table, and an overview of the sequence. */
import { Badge, Box, Button, Card, Group, Menu, SimpleGrid, Stack, Tabs, Text, TextInput, Textarea } from '@mantine/core'
import { IconDots, IconPencil, IconPlus, IconTrash } from '@tabler/icons-react'
import { useMutation } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { post } from '../../api/client'
import type { Component, Experiment, ReactionStep } from '../../api/modules'
import { notifyError } from '../../components/pickers'
import { ReactionScheme, Scheme, type SchemeToken } from '../../components/SmilesImage'
import StructureEditorModal from '../../components/StructureEditorModal'
import Stoichiometry, { sig } from './Stoichiometry'

type Cond = Pick<ReactionStep, 'temperature' | 'duration' | 'atmosphere' | 'solvent'>

export function stepData(e: Experiment, n: number): ReactionStep {
  if (n === 1)
    return { title: '', reaction_smiles: e.reaction_smiles, reaction_rxn: e.reaction_rxn, temperature: e.temperature, duration: e.duration, atmosphere: e.atmosphere, solvent: e.solvent, procedure: e.procedure }
  return e.steps[n - 2]
}

const sides = (smiles: string) => {
  const [l = '', , r = ''] = (smiles || '').split('>')
  return { left: l.split('.').filter(Boolean), right: r.split('.').filter(Boolean) }
}

/** Bold compound numbers (1, 2, 3…) for every distinct starting material and product. */
export function compoundNumbers(e: Experiment): Record<string, number> {
  const out: Record<string, number> = {}
  let n = 0
  for (let s = 1; s <= 1 + e.steps.length; s++) {
    const { left, right } = sides(stepData(e, s).reaction_smiles)
    for (const m of [...left, ...right]) if (!(m in out)) out[m] = ++n
  }
  return out
}

const eq = (c: Component) => (c.equivalents && c.equivalents !== 1 ? ` (${sig(c.equivalents, 3)} equiv)` : '')

export function stepLabels(e: Experiment, n: number) {
  const rows = e.components.filter((c) => c.step === n)
  const d = stepData(e, n)
  const above = rows.filter((c) => c.role === 'reagent' || c.role === 'catalyst').map((c) => `${c.name}${eq(c)}`).join(', ')
  const solvent = d.solvent || rows.filter((c) => c.role === 'solvent').map((c) => c.name).join('/')
  const below = [solvent, d.temperature, d.duration, d.atmosphere].filter(Boolean).join(', ')
  const names: Record<string, string> = {}
  for (const c of rows) if (c.smiles && c.role !== 'solvent') names[c.smiles] = c.name
  const product = rows.find((c) => c.role === 'product')
  return { above, below, names, yield: product?.yield_percent ?? null }
}

/** Whole sequence on one line: SM → (step 1) → intermediate → (step 2) → product. */
function Overview({ e, numbers }: { e: Experiment; numbers: Record<string, number> }) {
  const tokens: SchemeToken[] = []
  const n = 1 + e.steps.length
  const first = sides(e.reaction_smiles)
  const labels1 = stepLabels(e, 1)
  first.left.forEach((m, i) => {
    if (i) tokens.push({ kind: 'plus' })
    tokens.push({ kind: 'mol', smiles: m, number: numbers[m], label: labels1.names[m] })
  })
  for (let s = 1; s <= n; s++) {
    const d = stepData(e, s)
    const L = stepLabels(e, s)
    const { left, right } = sides(d.reaction_smiles)
    const prevRight = s > 1 ? sides(stepData(e, s - 1).reaction_smiles).right : first.left
    const extra = left.filter((m) => !prevRight.includes(m))
    const above = [...extra.map((m) => (numbers[m] ? `${numbers[m]}` : L.names[m] || '')), L.above].filter(Boolean).join(', ')
    tokens.push({ kind: 'arrow', caption: `Step ${s}`, above, below: L.yield !== null ? `${sig(L.yield, 3)} %` : (d.title || '') })
    const main = right.slice(0, 1)
    main.forEach((m) => tokens.push({ kind: 'mol', smiles: m, number: numbers[m], label: L.names[m] }))
    if (!right.length) tokens.push({ kind: 'mol', smiles: '', label: '?' })
  }
  const yields = Array.from({ length: n }, (_, i) => stepLabels(e, i + 1).yield)
  const overall = yields.every((y) => y !== null) ? yields.reduce((a, y) => a * (y as number) / 100, 1) * 100 : null
  return (
    <Card mb="md">
      <Group justify="space-between" mb="sm">
        <Text fw={600}>Sequence overview</Text>
        <Badge variant="light" color={overall === null ? 'gray' : 'teal'} size="lg">
          Overall yield {overall === null ? '—' : `${sig(overall, 3)} %`}
        </Badge>
      </Group>
      <Scheme tokens={tokens} bond={20} />
    </Card>
  )
}

function Conditions({ value, editable, onSave }: { value: Cond; editable: boolean; onSave: (v: Partial<Cond>) => void }) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value.temperature, value.duration, value.atmosphere, value.solvent]) // eslint-disable-line react-hooks/exhaustive-deps
  const fields: { k: keyof Cond; label: string; ph: string }[] = [
    { k: 'temperature', label: 'Temperature', ph: '80 °C, reflux' },
    { k: 'duration', label: 'Time', ph: '16 h' },
    { k: 'atmosphere', label: 'Atmosphere', ph: 'N₂, Ar, air' },
    { k: 'solvent', label: 'Solvent / concentration', ph: 'THF, 0.2 M' },
  ]
  return (
    <SimpleGrid cols={{ base: 2, md: 4 }} spacing="sm">
      {fields.map((f) =>
        editable ? (
          <TextInput key={f.k} size="sm" label={f.label} placeholder={f.ph} value={v[f.k]} onChange={(ev) => setV({ ...v, [f.k]: ev.target.value })} onBlur={() => v[f.k] !== value[f.k] && onSave({ [f.k]: v[f.k] })} onKeyDown={(ev) => ev.key === 'Enter' && (ev.currentTarget as HTMLInputElement).blur()} />
        ) : (
          <div key={f.k}>
            <Text size="xs" c="dimmed">{f.label}</Text>
            <Text size="sm" fw={500} style={{ wordBreak: 'break-word' }}>{value[f.k] || '—'}</Text>
          </div>
        ),
      )}
    </SimpleGrid>
  )
}

function StepNotes({ value, editable, onSave }: { value: string; editable: boolean; onSave: (v: string) => void }) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  if (!editable) return value ? <Text size="sm" style={{ whiteSpace: 'pre-wrap', lineHeight: 1.65 }}>{value}</Text> : null
  return <Textarea label="Procedure for this step" autosize minRows={3} placeholder="Order of addition, times, temperatures, work-up…" value={v} onChange={(ev) => setV(ev.target.value)} onBlur={() => v !== value && onSave(v)} />
}

export default function ReactionSteps({
  e,
  editable,
  editorKind,
  numbers,
  onExperiment,
  onUpdate,
  refresh,
}: {
  e: Experiment
  editable: boolean
  editorKind: string
  numbers: Record<string, number>
  onExperiment: (e: Experiment) => void
  onUpdate: (b: Partial<Experiment>) => void
  refresh: () => void
}) {
  const n = 1 + e.steps.length
  const [active, setActive] = useState('1')
  const [drawing, setDrawing] = useState<number | null>(null)
  const [pasted, setPasted] = useState('')
  useEffect(() => { if (Number(active) > n) setActive(String(n)) }, [n, active])
  const step = Math.min(Number(active), n)

  const importRxn = useMutation({
    mutationFn: ({ reaction, s }: { reaction: string; s: number }) => post<Experiment>(`/api/experiments/${e.id}/import-reaction/`, { reaction, replace: true, step: s }),
    onSuccess: (x) => { setPasted(''); onExperiment(x); refresh() },
    onError: notifyError,
  })
  const addStep = useMutation({
    mutationFn: () => post<{ step: number; experiment: Experiment }>(`/api/experiments/${e.id}/add-step/`, { title: '' }),
    onSuccess: (r) => { onExperiment(r.experiment); setActive(String(r.step)) },
    onError: notifyError,
  })
  const removeStep = useMutation({
    mutationFn: (s: number) => post<Experiment>(`/api/experiments/${e.id}/remove-step/`, { step: s }),
    onSuccess: (x) => { setActive('1'); onExperiment(x); refresh() },
    onError: notifyError,
  })
  const saveStep = (s: number, patch: Partial<ReactionStep>) => {
    if (s === 1) onUpdate(patch as Partial<Experiment>)
    else onUpdate({ steps: e.steps.map((x, i) => (i === s - 2 ? { ...x, ...patch } : x)) })
  }

  const d = stepData(e, step)
  const L = stepLabels(e, step)
  const prevProduct = step > 1 ? sides(stepData(e, step - 1).reaction_smiles).right[0] : undefined

  return (
    <Box>
      {n > 1 && <Overview e={e} numbers={numbers} />}
      <Tabs value={String(step)} onChange={(v) => v && setActive(v)} variant="pills" radius="xl" mb="sm">
        <Group justify="space-between" wrap="wrap" gap="xs">
          <Tabs.List>
            {Array.from({ length: n }, (_, i) => {
              const t = i === 0 ? '' : e.steps[i - 1].title
              return <Tabs.Tab key={i} value={String(i + 1)}>Step {i + 1}{t ? ` · ${t}` : ''}</Tabs.Tab>
            })}
          </Tabs.List>
          {editable && (
            <Button size="xs" variant="subtle" leftSection={<IconPlus size={14} />} onClick={() => addStep.mutate()} loading={addStep.isPending}>
              {n === 1 ? 'Make it multi-step' : 'Add step'}
            </Button>
          )}
        </Group>
      </Tabs>

      <Card mb="md">
        <Group justify="space-between" mb="sm" wrap="nowrap" align="start">
          {step > 1 && editable ? (
            <TextInput variant="unstyled" placeholder={`Name step ${step} (e.g. Reduction)`} defaultValue={d.title} key={`t${step}-${d.title}`} onBlur={(ev) => ev.currentTarget.value !== d.title && saveStep(step, { title: ev.currentTarget.value })} styles={{ input: { fontWeight: 600, fontSize: 17 } }} style={{ flex: 1 }} />
          ) : (
            <Text fw={600} fz={17}>{step > 1 ? d.title || `Step ${step}` : n > 1 ? 'Step 1' : 'Scheme'}</Text>
          )}
          {editable && (
            <Group gap={6} wrap="nowrap">
              <Button size="xs" variant="light" leftSection={<IconPencil size={14} />} onClick={() => setDrawing(step)}>
                {d.reaction_smiles ? 'Edit drawing' : 'Draw'}
              </Button>
              {step > 1 && (
                <Menu position="bottom-end">
                  <Menu.Target><Button size="xs" variant="subtle" color="gray" px={6}><IconDots size={16} /></Button></Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Item color="red" leftSection={<IconTrash size={14} />} onClick={() => confirm(`Remove step ${step} and its reagents?`) && removeStep.mutate(step)}>Remove this step</Menu.Item>
                  </Menu.Dropdown>
                </Menu>
              )}
            </Group>
          )}
        </Group>

        <Box py="xs">
          <ReactionScheme
            smiles={d.reaction_smiles}
            names={L.names}
            numbers={numbers}
            above={L.above}
            below={L.below}
            slots={[step > 1 ? 'Product of step ' + (step - 1) : 'Starting materials', 'Product']}
          />
        </Box>
        {!d.reaction_smiles && editable && (
          <Stack align="center" pb="xs" gap="xs">
            <Text c="dimmed" size="xs">Reagents you add to the table below appear here by themselves. Or draw the reaction, or paste its SMILES.</Text>
            <Group gap="xs" justify="center">
              <Button size="xs" variant="light" onClick={() => setDrawing(step)}>Open the structure editor</Button>
              <TextInput size="xs" placeholder={prevProduct ? `${prevProduct}>>…` : 'reaction SMILES  A.B>>C'} value={pasted} onChange={(ev) => setPasted(ev.target.value)} onFocus={() => !pasted && prevProduct && setPasted(`${prevProduct}>>`)} w={260} />
              <Button size="xs" variant="default" disabled={!/>.*>?/.test(pasted) || pasted.trim().endsWith('>')} onClick={() => importRxn.mutate({ reaction: pasted, s: step })} loading={importRxn.isPending}>Import</Button>
            </Group>
          </Stack>
        )}
        <Box mt="md">
          <Conditions value={d} editable={editable} onSave={(patch) => saveStep(step, patch)} />
        </Box>
      </Card>

      <Stoichiometry e={e} step={step} editable={editable} onChange={refresh} />

      {step > 1 && (editable || d.procedure) && (
        <Card mt="md"><StepNotes value={d.procedure} editable={editable} onSave={(procedure) => saveStep(step, { procedure })} /></Card>
      )}

      <StructureEditorModal
        opened={drawing !== null}
        onClose={() => setDrawing(null)}
        editorKind={editorKind}
        initialMolfile={drawing ? stepData(e, drawing).reaction_rxn || undefined : undefined}
        mode="reaction"
        title={`Draw step ${drawing ?? ''}: reactants → products`}
        submitLabel="Use reaction"
        onSubmit={(rxn) => drawing && importRxn.mutate({ reaction: rxn, s: drawing })}
      />
    </Box>
  )
}
