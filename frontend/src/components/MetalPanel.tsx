/** Metals of a complex: oxidation state (settable), d-electron count, coordination and geometry. */
import { Alert, Badge, Group, Select, Stack, Text } from '@mantine/core'
import { useState } from 'react'

import { errorText, post } from '../api/client'
import type { MetalInfo, StudioMolecule } from '../api/modules'

const STATES = ['-2', '-1', '0', '1', '2', '3', '4', '5', '6', '7', '8']
const ROMAN: Record<number, string> = { [-2]: '−II', [-1]: '−I', 0: '0', 1: 'I', 2: 'II', 3: 'III', 4: 'IV', 5: 'V', 6: 'VI', 7: 'VII', 8: 'VIII' }

export type MetalComplexResult = { molfile: string; smiles: string; formula: string; charge: number; metals: MetalInfo[]; notes: string[] }

/**
 * Shows each metal and lets the chemist set its oxidation state: the metal's charge (and so the
 * complex's charge and formula) follows, the ligands stay as drawn. `onChange` receives the new
 * molfile, to load into the editor and analyse again.
 */
export default function MetalPanel({ molecule, onChange }: { molecule: StudioMolecule; onChange: (molfile: string) => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  if (!molecule.metals?.length) return null
  const change = async (m: MetalInfo, value: string | null) => {
    if (value === null || Number(value) === m.oxidation_state) return
    setBusy(true)
    try {
      const r = await post<MetalComplexResult>('/api/chem/metal-complex/', { structure: molecule.molfile, oxidation_states: { [m.index]: Number(value) } })
      setError('')
      onChange(r.molfile)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Stack gap={6} mt="sm">
      {molecule.metals.map((m) => (
        <Group key={m.index} gap="xs" wrap="wrap">
          <Text size="sm" fw={600}>{m.stock}</Text>
          <Select
            size="xs"
            w={90}
            aria-label={`Oxidation state of ${m.symbol}`}
            data={STATES.map((v) => ({ value: v, label: ROMAN[Number(v)] ?? v }))}
            value={String(m.oxidation_state)}
            onChange={(v) => change(m, v)}
            disabled={busy}
            allowDeselect={false}
          />
          {m.d_electrons !== null && <Badge variant="light" color="gray">d{m.d_electrons}</Badge>}
          <Badge variant="light" color="blue">{m.coordination_number}-coordinate</Badge>
          {m.geometry && <Badge variant="light" color="teal">{m.geometry}</Badge>}
          {m.hapto.length > 0 && <Badge variant="light" color="grape">{m.hapto.map((h) => `η${h}`).join(', ')}</Badge>}
        </Group>
      ))}
      <Text size="xs" c="dimmed">Changing the oxidation state changes the metal&apos;s charge (and the complex&apos;s charge and formula); the ligands stay as drawn.</Text>
      {error && <Alert color="red" p="xs">{error}</Alert>}
    </Stack>
  )
}
