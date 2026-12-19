/** S₁ and T₁ minima from one geometry (a finished conformer): S₀, S₁ and T₁ optimised at one
 * level, excited-state g-xTB (S₁ by ΔSCF), so the adiabatic energies compare like with like. */
import { Alert, Badge, Button, Checkbox, Group, Paper, SegmentedControl, Select, Stack, Table, Text } from '@mantine/core'
import { IconSun } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api, post } from '../../api/client'
import { notifyError, notifyOk } from '../../components/pickers'
import RefineDft from './RefineDft'
import { Refs } from './Refs'
import { untilComplete } from './resultState'
import Viewer3D from './Viewer3D'

const SOLVENTS = ['', 'water', 'methanol', 'acetonitrile', 'dmso', 'thf', 'ch2cl2', 'chcl3', 'toluene', 'benzene', 'hexane']

type Row = { state: 'S0' | 'S1' | 'T1'; id: string; code?: string; status: string; error: string; energy_eh: number | null; xyz: string; adiabatic_ev?: number; vertical_emission_ev?: number; vertical_emission_nm?: number | null }
type Res = { complete: boolean; gxtb: boolean; gxtb_available: boolean; states: Row[]; delta_st_ev?: number }

const NAME: Record<string, string> = { S0: 'S₀ (ground state)', S1: 'S₁ (first excited singlet)', T1: 'T₁ (lowest triplet)' }

export function ExcitedOptPanel({ xyz, smiles, charge, mult, label, gxtb, onStarted }: {
  xyz: string; smiles?: string; charge: number; mult: number; label: string; gxtb: boolean; onStarted?: (wf: string) => void
}) {
  const qc = useQueryClient()
  const [s1, setS1] = useState(gxtb)
  const [t1, setT1] = useState(true)
  const [solvent, setSolvent] = useState('')
  const [wf, setWf] = useState<string | null>(null)
  const run = useMutation({
    mutationFn: () => post<{ workflow: string }>('/api/chem/excited-opt/', { input_xyz: xyz, smiles: smiles ?? '', charge, solvent, title: label, states: [s1 && 'S1', t1 && 'T1'].filter(Boolean) }),
    onSuccess: (r) => { setWf(r.workflow); onStarted?.(r.workflow); notifyOk('S₁/T₁ optimisations started'); qc.invalidateQueries({ queryKey: ['compute-jobs'] }) },
    onError: notifyError,
  })
  return (
    <Paper withBorder radius="md" p="sm">
      <Stack gap="xs">
        <Group gap={6}><IconSun size={16} /><Text fw={600}>S₁ and T₁ minima</Text></Group>
        <Text size="xs" c="dimmed">
          From <b>{label}</b>: S₀, then S₁ and T₁ each optimised from it, all at one level, for the adiabatic S₀→S₁ and S₀→T₁ energies,
          the emission from each minimum and the S₁–T₁ gap.
          {gxtb ? ' Excited-state g-xTB: S₁ by ΔSCF (HOMO→LUMO, maximum overlap), T₁ as the spin-polarised triplet.' : ''}
        </Text>
        {!gxtb && (
          <Alert color="gray" p="xs">
            S₁ needs excited-state g-xTB (xtb_ST-gxtb and its parameter file, CC BY-NC-SA: an administrator installs it, see the Studio documentation).
            Without it, T₁ is optimised with GFN2-xTB (spin-polarised triplet).
          </Alert>
        )}
        {mult !== 1 && <Alert color="orange" p="xs">S₁ and T₁ here start from a closed-shell (singlet) ground state; this structure has multiplicity {mult}.</Alert>}
        <Group gap="md" align="flex-end">
          <Checkbox size="xs" label="S₁" disabled={!gxtb} checked={s1 && gxtb} onChange={(e) => setS1(e.currentTarget.checked)} />
          <Checkbox size="xs" label="T₁" checked={t1} onChange={(e) => setT1(e.currentTarget.checked)} />
          <Select size="xs" w={150} label="Solvent" data={SOLVENTS.map((s) => ({ value: s, label: s || 'gas phase' }))} value={solvent} onChange={(v) => setSolvent(v ?? '')} allowDeselect={false} />
          <Button size="xs" loading={run.isPending} disabled={mult !== 1 || !(t1 || (s1 && gxtb))} onClick={() => run.mutate()}>Optimise {[s1 && gxtb && 'S₁', t1 && 'T₁'].filter(Boolean).join(' and ')}</Button>
        </Group>
        <Refs ids={gxtb ? ['gxtbES', 'gxtb'] : ['gfn2']} />
        {wf && <ExcitedOptResults workflow={wf} />}
      </Stack>
    </Paper>
  )
}

export function ExcitedOptResults({ workflow }: { workflow: string }) {
  const q = useQuery({ queryKey: ['excited-opt', workflow], queryFn: () => api<Res>(`/api/chem/excited-opt/${workflow}/`), refetchInterval: untilComplete(5000) })
  const [pick, setPick] = useState('S1')
  const d = q.data
  if (!d) return <Text size="xs" c="dimmed">Loading…</Text>
  const withXyz = d.states.filter((r) => r.xyz)
  const shown = withXyz.find((r) => r.state === pick) ?? withXyz[withXyz.length - 1]
  const level = d.gxtb ? 'excited-state g-xTB (ΔSCF)' : 'GFN2-xTB'
  return (
    <Stack gap="xs">
      <Table.ScrollContainer minWidth={420}>
      <Table fz="xs" verticalSpacing={2}>
        <Table.Thead><Table.Tr><Table.Th>State</Table.Th><Table.Th>Status</Table.Th><Table.Th>Adiabatic</Table.Th><Table.Th>Emission</Table.Th></Table.Tr></Table.Thead>
        <Table.Tbody>
          {d.states.map((r) => (
            <Table.Tr key={r.state}>
              <Table.Td>{NAME[r.state]}{r.code && <Text span size="xs" c="dimmed" ff="monospace"> {r.code}</Text>}</Table.Td>
              <Table.Td>{r.status === 'failed' ? <Text size="xs" c="red">{r.error || 'failed'}</Text> : <Badge size="xs" variant="light" color={r.status === 'done' ? 'teal' : 'gray'}>{r.status}</Badge>}</Table.Td>
              <Table.Td>{r.adiabatic_ev != null ? `${r.adiabatic_ev.toFixed(2)} eV` : r.state === 'S0' ? '0' : '–'}</Table.Td>
              <Table.Td>{r.vertical_emission_ev != null ? `${r.vertical_emission_ev.toFixed(2)} eV${r.vertical_emission_nm ? ` (${r.vertical_emission_nm} nm)` : ''}` : '–'}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      </Table.ScrollContainer>
      {d.delta_st_ev != null && <Text size="sm">ΔE(S₁−T₁), adiabatic: <b>{d.delta_st_ev.toFixed(2)} eV</b>{d.delta_st_ev < 0 ? ' (inverted: S₁ below T₁)' : ''}</Text>}
      <Text size="xs" c="dimmed">
        {level}. Adiabatic: from the S₀ minimum to each state's own minimum, electronic energies (no zero-point energy). Emission: vertical, back down to S₀ at that minimum. Each optimisation starts from the S₀ minimum and
        keeps its symmetry: a planar start stays planar. An S₁ that falls back to S₀ on the way (near a conical intersection) stops with that message.
      </Text>
      {withXyz.length > 0 && (
        <Stack gap={4}>
          <Group justify="space-between" wrap="wrap" gap="xs">
            <SegmentedControl size="xs" value={shown?.state ?? ''} onChange={setPick} data={withXyz.map((r) => ({ value: r.state, label: r.state === 'S0' ? 'S₀' : r.state === 'S1' ? 'S₁' : 'T₁' }))} />
            {shown?.energy_eh != null && <Text size="xs" c="dimmed">{NAME[shown.state]}: {shown.energy_eh.toFixed(6)} Eh</Text>}
          </Group>
          {shown && <Viewer3D key={shown.state} xyz={shown.xyz} height={260} name={`${shown.code ? `${shown.code}-` : ''}${shown.state}-minimum`} />}
        </Stack>
      )}
      <RefineDft workflow={workflow} ready={d.complete} />
    </Stack>
  )
}
