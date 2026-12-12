/** An energy scheme from finished calculations: pick up to 12 structures computed at the same
 * level (minima and TSs, in reaction order), and see the energy diagram with every geometry. */
import { ActionIcon, Alert, Badge, Button, Card, Group, Paper, Select, SimpleGrid, Stack, Text, TextInput } from '@mantine/core'
import { IconArrowDown, IconArrowUp, IconChartLine, IconTrash } from '@tabler/icons-react'
import { useMutation } from '@tanstack/react-query'
import { useMemo, useState } from 'react'

import { post } from '../../api/client'
import type { ComputeJob } from '../../api/modules'
import { notifyError } from '../../components/pickers'
import { jobLabel } from './geometryJobs'
import ReactionProfile from './ReactionProfile'
import Viewer3D from './Viewer3D'

export const MAX_SPECIES = 12
const KINDS = ['xtb_hess', 'xtb_ts', 'xtb_opt', 'xtb_sp', 'xtb_freq']

/** What makes two energies comparable: the same method, solvent and electronic state. */
export function levelOf(j: ComputeJob): string {
  const o = j.options ?? {}
  const method = String(o.method ?? 'gfn2').toUpperCase()
  const solvent = o.solvent ? `in ${String(o.solvent)}` : 'gas phase'
  const state = o.state === 'S1' ? ', S₁' : ''
  return `${method}-xTB, ${solvent}${state}`
}

export const isTs = (j: ComputeJob) => j.kind === 'xtb_ts' || j.results?.imaginary === 1
// what a TS-finder structure is, from its role in the search
const ROLE: Record<string, string> = {
  rc_opt: 'start / complex', rc_held: 'complex (held apart)', pc_opt: 'product', pc_frag: 'product molecule',
  irc_plus: 'IRC end', irc_minus: 'IRC end', reactant: 'reactant', ts: 'TS',
}
const what = (j: ComputeJob) => ROLE[String(j.options?.role ?? '')] ?? (isTs(j) ? 'TS' : j.kind.replace('xtb_', ''))
const nameOf = (j: ComputeJob) => (j.title || j.smiles || 'structure').split(': ').slice(-1)[0]
const short = (s: string, n = 46) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

export default function EnergyScheme({ jobs }: { jobs: ComputeJob[] }) {
  const usable = useMemo(() => jobs.filter((j) => j.status === 'done' && j.energy_eh != null && (j.result_xyz || j.input_xyz) && KINDS.includes(j.kind)), [jobs])
  const [picked, setPicked] = useState<string[]>([])
  const [labels, setLabels] = useState<Record<string, string>>({})
  const [title, setTitle] = useState('Energy scheme')
  const [built, setBuilt] = useState<{ id: string; ids: string[] } | null>(null)
  const byId = useMemo(() => Object.fromEntries(usable.map((j) => [j.id, j])), [usable])
  const chosen = picked.map((id) => byId[id]).filter(Boolean)
  const levels = [...new Set(chosen.map(levelOf))]
  const level = levels.length === 1 ? levels[0] : null
  const left = usable.filter((j) => !picked.includes(j.id) && (!level || levelOf(j) === level))
  const move = (k: number, d: number) => setPicked((p) => { const q = [...p]; [q[k], q[k + d]] = [q[k + d], q[k]]; return q })
  const label = (j: ComputeJob) => labels[j.id] ?? short(String(j.options?.role ?? '') in ROLE ? what(j) : nameOf(j), 28)

  const build = useMutation({
    mutationFn: () => post<{ id: string }>('/api/mechanisms/', {
      title: title || 'Energy scheme',
      data: { cycle: false, species: chosen.map((j, k) => ({ id: `s${k + 1}`, label: label(j), kind: isTs(j) ? 'ts' : 'int', terms: [{ job: j.id, coef: 1 }] })) },
    }),
    onSuccess: (m) => setBuilt({ id: m.id, ids: chosen.map((j) => j.id) }),
    onError: notifyError,
  })
  const shown = built ? built.ids.map((id) => byId[id]).filter(Boolean) : []

  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">Pick the structures in reaction order (minima and transition states, up to {MAX_SPECIES}), all computed at the same level. Energies come from each calculation: Gibbs energies where frequencies were computed, else the electronic energy (marked).</Text>
      <Group align="end" wrap="wrap">
        <TextInput label="Title" value={title} onChange={(e) => setTitle(e.currentTarget.value)} w={240} />
        <Select label={chosen.length ? `Add the next structure (${level ?? 'same level'})` : 'Add the first structure'} placeholder={picked.length >= MAX_SPECIES ? `${MAX_SPECIES} at most` : 'tap to choose'} searchable value={null} disabled={picked.length >= MAX_SPECIES} w={420}
          data={left.map((j) => ({ value: j.id, label: jobLabel(j, `${short(nameOf(j))} · ${what(j)}`) + ` · ${levelOf(j)}` }))}
          onChange={(v) => { if (v) { setPicked((p) => [...p, v]); setBuilt(null) } }} nothingFoundMessage="No finished calculation at this level" />
      </Group>
      {chosen.length > 0 && (
        <Paper withBorder radius="md" p="xs">
          <Stack gap={4}>
            {chosen.map((j, k) => (
              <Group key={j.id} gap="xs" wrap="nowrap">
                <Badge variant="light" color={isTs(j) ? 'red' : 'blue'} w={44}>{isTs(j) ? 'TS' : k + 1}</Badge>
                <TextInput size="xs" value={label(j)} onChange={(e) => { const v = e.currentTarget.value; setLabels((l) => ({ ...l, [j.id]: v })); setBuilt(null) }} w={220} aria-label="Label in the diagram" />
                <Text size="xs" c="dimmed" style={{ flex: 1 }} truncate>{nameOf(j)} · {what(j)}{j.results?.free_energy_eh == null && j.kind !== 'xtb_hess' && j.kind !== 'xtb_ts' ? ' · electronic energy only' : ''}</Text>
                <ActionIcon variant="subtle" disabled={k === 0} onClick={() => { move(k, -1); setBuilt(null) }} aria-label="Earlier"><IconArrowUp size={14} /></ActionIcon>
                <ActionIcon variant="subtle" disabled={k === chosen.length - 1} onClick={() => { move(k, 1); setBuilt(null) }} aria-label="Later"><IconArrowDown size={14} /></ActionIcon>
                <ActionIcon variant="subtle" color="red" onClick={() => { setPicked((p) => p.filter((x) => x !== j.id)); setBuilt(null) }} aria-label="Remove"><IconTrash size={14} /></ActionIcon>
              </Group>
            ))}
          </Stack>
        </Paper>
      )}
      {levels.length > 1 && <Alert color="orange" radius="lg">These calculations are at different levels ({levels.join('; ')}): their energies cannot go in one diagram. Remove the ones that differ.</Alert>}
      <Group>
        <Button leftSection={<IconChartLine size={16} />} disabled={chosen.length < 2 || !level} loading={build.isPending} onClick={() => build.mutate()}>Draw the energy scheme</Button>
        {chosen.length === 1 && <Text size="xs" c="dimmed">Pick at least two structures.</Text>}
      </Group>
      {built && (
        <Stack gap="sm">
          <Card withBorder radius="lg" p="sm">
            <ReactionProfile mechanism={built.id} name={title || 'energy scheme'} />
          </Card>
          <SimpleGrid cols={{ base: 1, sm: 2, md: 3 }} spacing="sm">
            {shown.map((j, k) => (
              <Card key={j.id} withBorder radius="lg" p="xs">
                <Group gap={6} mb={4} wrap="nowrap">
                  <Badge variant="light" color={isTs(j) ? 'red' : 'blue'}>{isTs(j) ? 'TS' : k + 1}</Badge>
                  <Text size="sm" fw={500} truncate>{label(j)}</Text>
                </Group>
                <Viewer3D xyz={j.result_xyz || j.input_xyz} height={220} name={label(j)} />
              </Card>
            ))}
          </SimpleGrid>
        </Stack>
      )}
    </Stack>
  )
}
