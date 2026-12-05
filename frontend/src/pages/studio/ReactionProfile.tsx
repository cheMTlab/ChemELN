/** The energy profile of one reaction (a Mechanism built by the TS finder or the A + B planner). */
import { Alert, Group, Stack, Text } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'

import { api } from '../../api/client'
import { axisLabel, EnergyChooser, energyLabel, type EnergyRow, energyTable, pickEnergy, useEnergyChoice } from './energy'
import { energeticSpan, Profile } from './Mechanism'

export type ProfileRow = { id: string; label: string; kind: string } & EnergyRow

export default function ReactionProfile({ mechanism, refresh = '', name = 'reaction profile' }: { mechanism: string; refresh?: string; name?: string }) {
  const [energy, setEnergy] = useEnergyChoice()
  const q = useQuery({
    queryKey: ['rxn-energies', mechanism, refresh],
    queryFn: () => api<{ species: ProfileRow[] }>(`/api/mechanisms/${mechanism}/energies/`),
  })
  const sp = q.data?.species ?? []
  const vals = sp.map((x) => pickEnergy(x, energy))
  return (
    <Stack gap={6}>
      <Group justify="space-between" wrap="wrap" gap="xs">
        <Text size="xs" c="dimmed">{energyLabel(energy)} relative to the first species, kcal/mol</Text>
        <EnergyChooser value={energy} onChange={setEnergy} />
      </Group>
      {!sp.length || vals.every((v) => v == null)
        ? <Alert color="gray" p="xs">Energies appear when the calculations finish.</Alert>
        : <Profile species={sp.map((x) => ({ id: x.id, label: x.label, kind: x.kind as 'int' | 'ts' }))} values={vals} span={energeticSpan(vals, sp.map((x) => x.kind), false)} axis={axisLabel(energy)} name={name} csv={() => energyTable(sp)} />}
    </Stack>
  )
}
