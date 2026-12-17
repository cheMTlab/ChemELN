/** Photocatalyst profile: ground- and excited-state redox potentials and the triplet energy. */
import { Alert, Badge, Box, Button, Group, NumberInput, Paper, Select, SimpleGrid, Stack, Text } from '@mantine/core'
import { IconBulb, IconPlayerPlay } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api, post } from '../../api/client'
import { notifyError, notifyOk } from '../../components/pickers'
import { type Locked, lockedBody } from './locked'
import { NoResultYet, untilComplete } from './resultState'
import { Refs } from './Refs'
import { QH_REFS, xtbRefs } from './refsFor'
import RefineDft from './RefineDft'

const MONO = 'ui-monospace, Menlo, monospace'
const SOLVENTS = ['acetonitrile', 'dmf', 'dmso', 'ch2cl2', 'methanol', 'water', 'thf', 'acetone', 'toluene', 'benzene']

type Redox = {
  states: { role: string; id: string | null; status: string; error: string; imaginary: number | null; g_eh: number | null }[]
  complete: boolean; multiplicity?: number; uncalibrated?: string; ipea_shift_ev?: number; e_ox?: number; e_red?: number; e_t?: number; e_ox_excited?: number; e_red_excited?: number
}

export function PhotoredoxStart({ molfile, charge, mult, locked, onStarted }: { molfile?: string; charge: number; mult: number; locked?: Locked | null; onStarted: (wf: string) => void }) {
  const qc = useQueryClient()
  const [v, setV] = useState({ charge, multiplicity: mult, solvent: 'acetonitrile', method: 'gfn2' })
  const run = useMutation({
    mutationFn: () => post<{ workflow: string }>('/api/chem/photoredox/', { structure: molfile, ...v, ...lockedBody(locked) }),
    onSuccess: (r) => { notifyOk('Photocatalyst profile started: 4 optimisations with frequencies'); qc.invalidateQueries({ queryKey: ['compute-jobs'] }); onStarted(r.workflow) },
    onError: notifyError,
  })
  return (
    <Stack gap="xs">
      <Group gap={6}><IconBulb size={16} /><Text fw={600}>Photocatalyst profile</Text></Group>
      <Text size="xs" c="dimmed">Optimises the ground state, then its radical cation, radical anion and lowest triplet (spin-polarised), all with frequencies in implicit solvent. From the free energies: E(PC•+/PC), E(PC/PC•−), the triplet energy E_T and the excited-state potentials E(PC•+/PC*) and E(PC*/PC•−), in V vs SCE.</Text>
      <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="xs">
        <NumberInput size="xs" label="Charge" value={v.charge} onChange={(x) => setV({ ...v, charge: Number(x) || 0 })} />
        <NumberInput size="xs" label="Multiplicity" min={1} value={v.multiplicity} onChange={(x) => setV({ ...v, multiplicity: Number(x) || 1 })} />
        <Select size="xs" label="Solvent (ALPB)" data={SOLVENTS} value={v.solvent} onChange={(x) => setV({ ...v, solvent: x ?? 'acetonitrile' })} allowDeselect={false} />
        <Select size="xs" label="Method" data={[{ value: 'gfn2', label: 'GFN2-xTB (IP/EA-calibrated)' }]} value={v.method} onChange={(x) => setV({ ...v, method: x ?? 'gfn2' })} allowDeselect={false} />
      </SimpleGrid>
      <Refs ids={[...xtbRefs(v.method, v.solvent), ...QH_REFS, 'she', 'ipea', 'rehmWeller']} />
      <Group justify="flex-end"><Button size="sm" leftSection={<IconPlayerPlay size={14} />} loading={run.isPending} disabled={!molfile} onClick={() => run.mutate()}>Run profile</Button></Group>
    </Stack>
  )
}

const ROLE: Record<string, string> = { ground: 'Ground state (S0)', cation: 'Radical cation', anion: 'Radical anion', triplet: 'Triplet (T1)' }
// a radical (odd electrons) loses or gains one: closed-shell ions; its higher spin state is a quartet
const ROLE_OPEN: Record<string, string> = { ground: 'Ground state (D0)', cation: 'Cation', anion: 'Anion', triplet: 'Quartet' }

export function PhotoredoxResults({ workflow }: { workflow: string }) {
  const q = useQuery({
    queryKey: ['photoredox', workflow],
    queryFn: () => api<Redox>(`/api/chem/photoredox/${workflow}/`),
    refetchInterval: untilComplete(5000),
  })
  const d = q.data
  if (!d) return <NoResultYet q={q} what="redox potentials" />
  const open = (d.multiplicity ?? 1) % 2 === 0  // a radical catalyst: odd electron count
  const roles = open ? ROLE_OPEN : ROLE
  const pots = [
    { k: 'E(PC•+/PC*)', v: d.e_ox_excited, help: 'the excited catalyst as a reductant (oxidative quenching)', c: '#af52de' },
    { k: 'E(PC/PC•−)', v: d.e_red, help: 'ground-state reduction', c: '#0071e3' },
    { k: 'E(PC•+/PC)', v: d.e_ox, help: 'ground-state oxidation', c: '#ff9500' },
    { k: 'E(PC*/PC•−)', v: d.e_red_excited, help: 'the excited catalyst as an oxidant (reductive quenching)', c: '#ff3b30' },
  ].filter((p) => p.v != null) as { k: string; v: number; help: string; c: string }[]
  const lo = Math.min(-3, ...pots.map((p) => p.v)), hi = Math.max(3, ...pots.map((p) => p.v))
  const Y = (v: number) => 20 + ((hi - v) / (hi - lo)) * 400
  return (
    <Stack gap="sm">
      <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="xs">
        {d.states.map((s) => (
          <Paper key={s.role} p={8} radius="md" bg="#f5f5f7">
            <Text size="10px" c="dimmed">{roles[s.role]}</Text>
            <Group gap={4}>
              <Badge size="xs" color={s.status === 'done' ? (s.imaginary ? 'orange' : 'teal') : s.status === 'failed' ? 'red' : 'gray'} variant="light">{s.status === 'done' ? (s.imaginary ? `${s.imaginary} imaginary` : 'minimum ✓') : s.status}</Badge>
            </Group>
            {s.error && <Text size="10px" c="red">{s.error}</Text>}
          </Paper>
        ))}
      </SimpleGrid>
      {!d.complete && <Alert color="gray" p="xs">Running… potentials appear as the states finish.</Alert>}
      {d.uncalibrated && <Alert color="orange" p="xs">{d.uncalibrated} Run it again (GFN2 is now the only choice); the triplet energy below is still valid.</Alert>}
      {d.e_t != null && <Text size="sm">{open ? 'Doublet–quartet gap' : 'Triplet energy E_T'} = <b>{d.e_t.toFixed(2)} eV</b> ({(d.e_t * 23.06).toFixed(1)} kcal/mol, adiabatic): enough for energy transfer to substrates with a lower E_T.</Text>}
      {pots.length > 0 && (
        <Group align="flex-start" wrap="wrap" gap="lg">
          <svg viewBox="0 0 420 440" width="100%" style={{ maxWidth: 520, flex: '1 1 360px' }} role="img" aria-label="Redox potentials vs SCE">
            <line x1={70} x2={70} y1={14} y2={426} stroke="#86868b" strokeWidth={1.5} />
            {[-3, -2, -1, 0, 1, 2, 3].filter((v) => v >= lo && v <= hi).map((v) => (
              <g key={v}><line x1={64} x2={76} y1={Y(v)} y2={Y(v)} stroke="#86868b" /><line x1={76} x2={410} y1={Y(v)} y2={Y(v)} stroke="#f0f0f3" /><text x={58} y={Y(v) + 5} fontSize="14" textAnchor="end" fill="#6e6e73">{v > 0 ? `+${v}` : v}</text></g>
            ))}
            <text x={16} y={220} fontSize="14" fill="#6e6e73" transform="rotate(-90 16 220)" textAnchor="middle">V vs SCE</text>
            {pots.map((p) => (
              <g key={p.k}>
                <line x1={78} x2={170} y1={Y(p.v)} y2={Y(p.v)} stroke={p.c} strokeWidth={5} strokeLinecap="round" />
                <text x={180} y={Y(p.v) + 5} fontSize="15" fill={p.c} fontWeight={700}>{p.k} {p.v > 0 ? '+' : ''}{p.v.toFixed(2)} V</text>
              </g>
            ))}
          </svg>
          <Box style={{ flex: '1 1 260px' }}>
            <Text size="sm" fw={600} mb={4}>Reading the ladder</Text>
            <Text size="xs" c="dimmed">
              The excited catalyst can oxidise a substrate whose E(S•+/S) is below E(PC*/PC•−), and reduce one whose E(S/S•−) is above E(PC•+/PC*).
              The ground-state potentials say whether the catalyst turns over (closes the cycle) afterwards.
            </Text>
            <Text size="xs" c="dimmed" mt="xs">
              ΔG from GFN2-xTB with ALPB solvation, quasi-harmonic, with xtb's empirical IP/EA shift for GFN2 (4.8455 eV, as in IPEA-xTB; without it potentials come out ~4.8 V too positive), referenced to SCE (absolute SHE 4.44 V + 0.241 V). Naphthalene: E(ox) +1.5 V (experiment +1.6). Expect errors of a few tenths of a volt: compare related catalysts and substrates at the same level, then confirm with DFT for the final numbers.
            </Text>
          </Box>
        </Group>
      )}
      <Text size="10px" c="dimmed" ff={MONO}>{pots.map((p) => `${p.k} = ${p.v.toFixed(2)} V`).join(' · ')}</Text>
      <RefineDft workflow={workflow} ready={d.complete} />
    </Stack>
  )
}
