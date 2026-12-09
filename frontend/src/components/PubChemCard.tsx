/** "Not in the inventory": the compound as PubChem knows it (name, CAS, formula, molar mass,
 * density, melting and boiling point, hazards), with the caller's actions. Only the search term
 * goes to PubChem, and only when the administrator turned external lookups on. */
import { Alert, Badge, Box, Card, Group, Loader, Stack, Text } from '@mantine/core'
import { IconWorldSearch } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import { api, ApiError } from '../api/client'
import type { PubChemResult } from '../api/types'
import { looksLikeSmiles } from '../chem/smiles'
import { useApp } from './context'
import Hazards from './Hazards'
import { SmilesImage } from './SmilesImage'


export const pubchemFacts = (d: PubChemResult) => {
  const n = (x: number) => String(Number(x.toFixed(4)))
  const mp = d.mp_low != null ? (d.mp_high != null && d.mp_high !== d.mp_low ? `${n(d.mp_low)}–${n(d.mp_high)} °C` : `${n(d.mp_low)} °C`) : ''
  return [
    ['CAS', d.cas],
    ['Formula', d.formula],
    ['M', d.mw != null ? `${n(d.mw)} g/mol` : ''],
    ['Density', d.density != null ? `${n(d.density)} g/mL` : ''],
    ['mp', mp],
    ['bp', d.bp != null ? `${n(d.bp)} °C${d.bp_pressure_mbar ? ` (${n(d.bp_pressure_mbar)} mbar)` : ''}` : ''],
    ['Flash point', d.flash_point != null ? `${n(d.flash_point)} °C` : ''],
  ].filter(([, v]) => v) as [string, string][]
}

type Props = {
  /** a name, CAS or SMILES (typed or drawn) */
  query: string
  /** force a SMILES lookup (a drawn structure) */
  smiles?: boolean
  actions?: (d: PubChemResult) => ReactNode
}

export default function PubChemCard({ query, smiles, actions }: Props) {
  const { config } = useApp()
  const q = query.trim()
  const kind = smiles || looksLikeSmiles(q) ? 'smiles' : 'auto'
  const r = useQuery({
    queryKey: ['pubchem', kind, q],
    queryFn: () => api<PubChemResult>(`/api/compounds/lookup/?q=${encodeURIComponent(q)}&kind=${kind}`),
    enabled: !!config.external_lookups && q.length > 1,
    retry: false,
    staleTime: 60 * 60 * 1000,
  })
  if (!config.external_lookups || q.length < 2) return null
  if (r.isFetching) return <Group gap="xs" justify="center" py="xs"><Loader size="xs" /><Text size="sm" c="dimmed">Looking it up in PubChem…</Text></Group>
  if (r.error) {
    const e = r.error
    const msg = e instanceof ApiError && e.status === 404 ? `“${q}” is not in PubChem either.` : e instanceof ApiError && e.status === 403 ? '' : 'PubChem could not be reached.'
    return msg ? <Text size="sm" c="dimmed" ta="center">{msg}</Text> : null
  }
  const d = r.data
  if (!d) return null
  return (
    <Card withBorder padding="sm" radius="md" bg="var(--mantine-color-blue-light)">
      <Group gap={6} mb={6}>
        <IconWorldSearch size={16} />
        <Text size="sm" fw={600}>Not in the inventory: from PubChem</Text>
        <Badge size="xs" variant="light" component="a" href={`https://pubchem.ncbi.nlm.nih.gov/compound/${d.pubchem_cid}`} target="_blank" rel="noreferrer" style={{ cursor: 'pointer' }}>CID {d.pubchem_cid}</Badge>
      </Group>
      <Group gap="sm" wrap="nowrap" align="start">
        <Box className="ct-structure" w={96} h={70} p={2} style={{ flexShrink: 0, display: 'grid', placeItems: 'center' }}>
          {d.smiles && <SmilesImage smiles={d.smiles} width={92} height={66} />}
        </Box>
        <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
          <Text fw={600} size="sm">{d.name}</Text>
          <Group gap="md" wrap="wrap">
            {pubchemFacts(d).map(([k, v]) => <Text key={k} size="xs"><Text span c="dimmed" size="xs">{k} </Text>{v}</Text>)}
          </Group>
          {d.ghs_pictograms.length > 0 && <Hazards pictograms={d.ghs_pictograms} signalWord={d.signal_word} />}
          {d.existing_id && <Alert color="teal" p={4}><Text size="xs">This compound is already registered (with no bottle that matches the search).</Text></Alert>}
          {actions && <Group gap="xs" mt={4}>{actions(d)}</Group>}
        </Stack>
      </Group>
    </Card>
  )
}
