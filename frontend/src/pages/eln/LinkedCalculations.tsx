/** Calculations linked to this experiment from the comp-chem studio. */
import { Badge, Button, Group, Table, Text } from '@mantine/core'
import { IconDownload } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'

import { api } from '../../api/client'
import type { ComputeJob } from '../../api/modules'
import type { Page } from '../../api/types'
import { SPECIES, speciesLabel, speciesOf } from '../studio/species'
import { KIND_LABEL } from '../studio/Workflows'
import { download } from '../studio/xyz'

const KCAL = 627.5095

export default function LinkedCalculations({ experiment }: { experiment: string }) {
  const q = useQuery({
    queryKey: ['compute-jobs', 'experiment', experiment],
    queryFn: () => api<Page<ComputeJob>>(`/api/compute-jobs/?experiment=${experiment}&page_size=100`),
  })
  const jobs = q.data?.results ?? []
  if (!jobs.length) {
    return <Text size="sm" c="dimmed">No calculations linked yet. In the comp-chem studio, open a calculation and press <b>Add to lab book</b>.</Text>
  }
  return (
    <>
      <Table.ScrollContainer minWidth={560}>
      <Table striped withTableBorder fz="sm">
        <Table.Thead>
          <Table.Tr><Table.Th>Calculation</Table.Th><Table.Th>What</Table.Th><Table.Th>Result</Table.Th><Table.Th>Method</Table.Th><Table.Th /></Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {jobs.map((j) => {
            const k = speciesOf(j)
            const r = j.results ?? {}
            const g = r.free_energy_eh ?? j.energy_eh
            const bits = [
              g != null ? `${r.free_energy_eh != null ? 'G' : 'E'} = ${g.toFixed(6)} Eh` : '',
              r.imaginary != null ? (r.imaginary === 0 ? 'minimum' : `${r.imaginary} imag. (${Math.round(Math.abs(r.imaginary_freqs?.[0] ?? 0))}i)`) : '',
              r.barrier_kcal != null ? `barrier ${r.barrier_kcal} kcal/mol` : '',
            ].filter(Boolean)
            const geom = j.result_xyz || j.input_xyz
            return (
              <Table.Tr key={j.id}>
                <Table.Td>{j.title || j.smiles || 'structure'}</Table.Td>
                <Table.Td>
                  <Group gap={4}>
                    {k && <Badge size="sm" variant="light" color={SPECIES[k].color} style={{ textTransform: 'none' }}>{speciesLabel(j)}</Badge>}
                    <Text size="xs">{KIND_LABEL[j.kind] ?? j.kind}</Text>
                    {j.status !== 'done' && <Badge size="xs" color={j.status === 'failed' ? 'red' : 'gray'}>{j.status}</Badge>}
                  </Group>
                </Table.Td>
                <Table.Td><Text size="xs" ff="ui-monospace, Menlo, monospace">{bits.join(' · ')}{r.zpe_eh != null ? ` · ZPE ${(r.zpe_eh * KCAL).toFixed(1)} kcal/mol` : ''}</Text></Table.Td>
                <Table.Td><Text size="xs">{String(r.method ?? '')}{j.options?.solvent ? ` / ALPB(${String(j.options.solvent)})` : ''}</Text></Table.Td>
                <Table.Td>{geom && <Button size="compact-xs" variant="subtle" leftSection={<IconDownload size={12} />} onClick={() => download(`${(j.title || j.kind).replace(/\W+/g, '_')}.xyz`, geom)}>XYZ</Button>}</Table.Td>
              </Table.Tr>
            )
          })}
        </Table.Tbody>
      </Table>
      </Table.ScrollContainer>
      <Button mt="xs" size="compact-xs" variant="light" component={Link} to="/studio">Open the comp-chem studio</Button>
    </>
  )
}
