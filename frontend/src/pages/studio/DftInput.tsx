/** Prepare an ORCA or Gaussian input from a geometry: pick, preview, copy, download. */
import { Alert, Box, Button, Code, CopyButton, Group, NumberInput, ScrollArea, SegmentedControl, Select, SimpleGrid, Stack, Switch, Text } from '@mantine/core'
import { IconDownload } from '@tabler/icons-react'
import { useState } from 'react'

import { BASES, COMPOSITE, type DftOptions, dftInput, dftWarnings, dispersionFor, METHODS, type Program, type Task, TASKS } from './dft'
import { download } from './xyz'
import { Refs } from './Refs'
import { dftRefs } from './refsFor'

const SOLVENTS = ['', 'water', 'methanol', 'ethanol', 'acetonitrile', 'dmso', 'dmf', 'thf', 'dichloromethane', 'chloroform', 'toluene', 'benzene', 'acetone', 'hexane']
// xtb / ALPB names → the DFT programs' names
const SOLVENT_ALIAS: Record<string, string> = { ch2cl2: 'dichloromethane', chcl3: 'chloroform', h2o: 'water' }

export default function DftInput({ xyz, charge, mult, title, task = 'optfreq', solvent = '', compact = false }: {
  xyz: string; charge: number; mult: number; title: string; task?: Task; solvent?: string; compact?: boolean
}) {
  const [o, setO] = useState<DftOptions>({
    program: 'orca', method: 'r2SCAN-3c', basis: 'def2-TZVP', task, solvent: SOLVENT_ALIAS[solvent] ?? solvent,
    dispersion: true, nprocs: 8, memGb: 16, nroots: 10,
  })
  const [q, setQ] = useState(charge)
  const [m, setM] = useState(mult)
  const set = (p: Partial<DftOptions>) => setO({ ...o, ...p })
  const setProgram = (program: Program) => set({ program, method: METHODS[program][0], basis: program === 'orca' ? 'def2-TZVP' : 'def2SVP' })
  const text = dftInput(o, xyz, q, m, title)
  const warnings = dftWarnings(o, xyz, q, m)
  const ext = o.program === 'orca' ? 'inp' : 'gjf'
  const name = `${(title || 'structure').replace(/[^\w-]+/g, '_').slice(0, 48)}-${o.task}.${ext}`
  const disp = dispersionFor(o.program, o.method)
  return (
    <Stack gap="xs">
      <Group justify="space-between" wrap="wrap">
        <SegmentedControl size="xs" value={o.program} onChange={(v) => setProgram(v as Program)} data={[{ value: 'orca', label: 'ORCA' }, { value: 'gaussian', label: 'Gaussian' }]} />
        <Select size="xs" w={240} data={TASKS} value={o.task} onChange={(v) => v && set({ task: v as Task })} allowDeselect={false} />
      </Group>
      <SimpleGrid cols={{ base: 2, sm: compact ? 3 : 4 }} spacing="xs">
        <Select size="xs" label="Method" searchable data={METHODS[o.program]} value={o.method} onChange={(v) => v && set({ method: v })} allowDeselect={false} />
        <Select size="xs" label="Basis set" searchable disabled={o.program === 'orca' && COMPOSITE.has(o.method)} data={BASES[o.program]} value={o.basis} onChange={(v) => v && set({ basis: v })} allowDeselect={false} />
        <Select size="xs" label={o.program === 'orca' ? 'Solvent (CPCM)' : 'Solvent (SMD)'} data={SOLVENTS.map((s) => ({ value: s, label: s || 'gas phase' }))} value={o.solvent} onChange={(v) => set({ solvent: v ?? '' })} allowDeselect={false} />
        <NumberInput size="xs" label="Charge" value={q} onChange={(x) => setQ(Number(x) || 0)} />
        <NumberInput size="xs" label="Multiplicity" min={1} value={m} onChange={(x) => setM(Number(x) || 1)} />
        <NumberInput size="xs" label="Cores" min={1} value={o.nprocs} onChange={(x) => set({ nprocs: Number(x) || 1 })} />
        <NumberInput size="xs" label="Memory (GB)" min={1} value={o.memGb} onChange={(x) => set({ memGb: Number(x) || 4 })} />
        {o.task === 'td' && <NumberInput size="xs" label="Excited states" min={1} max={50} value={o.nroots} onChange={(x) => set({ nroots: Number(x) || 10 })} />}
      </SimpleGrid>
      <Group gap="md">
        {disp && <Switch size="xs" label={`Dispersion (${disp.replace('EmpiricalDispersion=', '')})`} checked={o.dispersion} onChange={(e) => set({ dispersion: e.currentTarget.checked })} />}
        {m > 1 && <Text size="xs" c="grape">Open shell: unrestricted ({o.program === 'orca' ? (o.method.startsWith('DLPNO') ? 'UHF' : 'UKS') : 'U' + o.method}); check ⟨S²⟩ for spin contamination.</Text>}
      </Group>
      <Refs ids={dftRefs(o)} />
      {warnings.length > 0 && (
        <Alert color="orange" radius="md" p="xs" title="Check before running">
          <Stack gap={2}>{warnings.map((w) => <Text key={w} size="xs">{w}</Text>)}</Stack>
        </Alert>
      )}
      <Box>
        <Group justify="flex-end" gap="xs" mb={4}>
          <CopyButton value={text}>{({ copied, copy }) => <Button size="compact-xs" variant="light" onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>}</CopyButton>
          <Button size="compact-xs" variant="default" leftSection={<IconDownload size={12} />} onClick={() => download(name, text)}>{name}</Button>
        </Group>
        <ScrollArea h={compact ? 200 : 300} style={{ background: '#1d1d1f', borderRadius: 10 }}>
          <Code block style={{ background: 'transparent', color: '#f5f5f7', fontSize: 11 }}>{text}</Code>
        </ScrollArea>
      </Box>
    </Stack>
  )
}
