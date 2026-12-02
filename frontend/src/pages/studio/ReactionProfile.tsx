/** The energy profile of one reaction (a Mechanism built by the TS finder or the A + B planner). */
import { Alert, Group, SegmentedControl, Stack, Text } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { api } from '../../api/client'
import { energeticSpan, Profile } from './Mechanism'

type Row = { id: string; label: string; kind: string; g: number | null; h?: number | null; e: number | null }

export default function ReactionProfile({ mechanism, refresh = '' }: { mechanism: string; refresh?: string }) {
  const [which, setWhich] = useState<'g' | 'e'>('g')
  const q = useQuery({
    queryKey: ['rxn-energies', mechanism, refresh],
    queryFn: () => api<{ species: Row[] }>(`/api/mechanisms/${mechanism}/energies/`),
  })
  const sp = q.data?.species ?? []
  const vals = sp.map((x) => (which === 'g' ? x.g : x.e))
  if (!sp.length || vals.every((v) => v == null)) return <Alert color="gray" p="xs">Energies appear when the calculations finish.</Alert>
  return (
    <Stack gap={6}>
      <Group justify="space-between">
        <Text size="xs" c="dimmed">{which === 'g' ? 'ΔG (quasi-harmonic, 298 K, 1 M)' : 'ΔE (electronic)'} relative to the first species, kcal/mol</Text>
        <SegmentedControl size="xs" value={which} onChange={(v) => setWhich(v as 'g' | 'e')} data={[{ value: 'g', label: 'ΔG' }, { value: 'e', label: 'ΔE' }]} />
      </Group>
      <Profile species={sp.map((x) => ({ id: x.id, label: x.label, kind: x.kind as 'int' | 'ts', terms: [] }))} values={vals} span={energeticSpan(vals, sp.map((x) => x.kind), false)} />
    </Stack>
  )
}
