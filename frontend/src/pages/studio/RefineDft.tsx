/** Refine with DFT: for any property (redox, BDE, pKa, S₁/T₁, barrier, energy profile) the DFT
 * inputs of the species it needs, then all the outputs dropped at once and the property
 * recomputed with the same formula, next to the original method's value. */
import { Alert, Badge, Box, Button, Checkbox, Group, NumberInput, Paper, SegmentedControl, Select, SimpleGrid, Stack, Table, Text, Tooltip } from '@mantine/core'
import { IconDownload, IconFlask, IconUpload } from '@tabler/icons-react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { type DragEvent, useRef, useState } from 'react'

import { api } from '../../api/client'
import { notifyError } from '../../components/pickers'
import { BASES, COMPOSITE, type DftOptions, METHODS, type Program } from './dft'
import { barScale, outExt, readme, type RefineInfo, refineInputs, type RefineValue, runScripts, TASK_LABEL } from './refine'
import { Refs } from './Refs'
import { dftRefs } from './refsFor'
import { download } from './xyz'
import { downloadZip } from './zip'

const ORIGINAL = '#257de0' // categorical slot 1
const DFT = '#f47230' // categorical slot 2
const SOLVENTS = ['', 'water', 'methanol', 'ethanol', 'acetonitrile', 'dmso', 'dmf', 'thf', 'dichloromethane', 'chloroform', 'toluene', 'benzene', 'acetone', 'hexane']

export default function RefineDft({ workflow, mechanism, ready = true }: { workflow?: string; mechanism?: string; ready?: boolean }) {
  const [open, setOpen] = useState(false)
  const query = workflow ? `workflow=${workflow}` : `mechanism=${mechanism}`
  const q = useQuery({
    queryKey: ['refine-dft', query, ready],
    queryFn: () => api<RefineInfo>(`/api/chem/refine/?${query}`),
    enabled: open,
    retry: false,
  })
  return (
    <Paper withBorder radius="md" p="xs" mt="sm">
      <Group justify="space-between" wrap="nowrap">
        <Group gap={6} wrap="nowrap">
          <IconFlask size={15} />
          <Text size="sm" fw={600}>Refine with DFT</Text>
          <Text size="xs" c="dimmed">ORCA or Gaussian inputs for every species, then the same property from your outputs</Text>
        </Group>
        <Button size="compact-xs" variant={open ? 'default' : 'light'} onClick={() => setOpen((o) => !o)}>{open ? 'Hide' : 'Open'}</Button>
      </Group>
      {open && q.isLoading && <Text size="xs" c="dimmed" mt="xs">Loading…</Text>}
      {open && q.error && <Alert color="gray" p="xs" mt="xs">{(q.error as Error).message}</Alert>}
      {open && q.data && <Panel info={q.data} query={query} />}
    </Paper>
  )
}

function Panel({ info, query }: { info: RefineInfo; query: string }) {
  const [o, setO] = useState<DftOptions>({ program: 'orca', method: 'r2SCAN-3c', basis: 'def2-TZVP', task: 'optfreq', solvent: '', dispersion: true, nprocs: 8, memGb: 16, nroots: 5 })
  const [same, setSame] = useState(true)
  const set = (p: Partial<DftOptions>) => setO({ ...o, ...p })
  const setProgram = (program: Program) => set({ program, method: METHODS[program][0], basis: program === 'orca' ? 'def2-TZVP' : 'def2SVP' })
  const inputs = refineInputs(info.species, o, info.title, same)
  const waiting = info.species.filter((s) => !s.done)
  const compare = useMutation({
    mutationFn: (files: File[]) => {
      const fd = new FormData()
      files.forEach((f) => fd.append('files', f, f.name))
      return api<RefineInfo>(`/api/chem/refine/?${query}`, { method: 'POST', body: fd })
    },
    onError: notifyError,
  })
  const res = compare.data
  const bundle = () => {
    const names = inputs.map((x) => x.name)
    downloadZip(`${info.property}-dft-inputs.zip`, [...inputs, ...runScripts(o, names), { name: 'README.txt', text: readme(info, o) }])
  }
  return (
    <Stack gap="xs" mt="xs">
      <Text size="xs" c="dimmed">
        {info.title}, computed with <b>{info.original}</b>. 1. Choose the DFT level. 2. Download the inputs (one per species) and run them.
        3. Drop all the outputs below: each is matched to its species, and the property is recomputed with the same formula. {info.note}
      </Text>
      <Group gap="xs" wrap="wrap" align="flex-end">
        <SegmentedControl size="xs" value={o.program} onChange={(v) => setProgram(v as Program)} data={[{ value: 'orca', label: 'ORCA' }, { value: 'gaussian', label: 'Gaussian' }]} />
        <Select size="xs" w={140} label="Method" searchable data={METHODS[o.program]} value={o.method} onChange={(v) => v && set({ method: v })} allowDeselect={false} />
        <Select size="xs" w={130} label="Basis set" disabled={o.program === 'orca' && COMPOSITE.has(o.method)} data={BASES[o.program]} value={o.basis} onChange={(v) => v && set({ basis: v })} allowDeselect={false} />
        <Select size="xs" w={140} label="Solvent" disabled={same} data={SOLVENTS.map((s) => ({ value: s, label: s || 'gas phase' }))} value={o.solvent} onChange={(v) => set({ solvent: v ?? '' })} allowDeselect={false} />
        <NumberInput size="xs" w={70} label="Cores" min={1} value={o.nprocs} onChange={(x) => set({ nprocs: Number(x) || 1 })} />
        <NumberInput size="xs" w={90} label="Memory (GB)" min={1} value={o.memGb} onChange={(x) => set({ memGb: Number(x) || 4 })} />
      </Group>
      <Checkbox size="xs" label="Same solvent as the original calculation (CPCM in ORCA, SMD in Gaussian)" checked={same} onChange={(e) => setSame(e.currentTarget.checked)} />
      <Refs ids={dftRefs(o)} />
      <Table.ScrollContainer minWidth={460}>
      <Table fz="xs" verticalSpacing={2} withTableBorder>
        <Table.Thead><Table.Tr><Table.Th>Species</Table.Th><Table.Th>Charge, mult.</Table.Th><Table.Th>DFT job</Table.Th><Table.Th>Output to drop</Table.Th><Table.Th /></Table.Tr></Table.Thead>
        <Table.Tbody>
          {info.species.map((s) => {
            const inp = inputs.find((x) => x.name.startsWith(`${s.file}.`))
            const got = res?.files?.find((f) => f.species === s.key)
            return (
              <Table.Tr key={s.key}>
                <Table.Td>{s.label}</Table.Td>
                <Table.Td>{s.charge}, {s.mult}</Table.Td>
                <Table.Td>{TASK_LABEL[s.task] ?? s.task}{s.solvent ? `, ${s.solvent}` : ''}</Table.Td>
                <Table.Td>{got ? <Badge size="xs" color="teal" variant="light" style={{ textTransform: 'none' }}>{got.file}</Badge> : <code>{s.file}.{outExt(o)}</code>}</Table.Td>
                <Table.Td>{inp ? <Button size="compact-xs" variant="subtle" leftSection={<IconDownload size={11} />} onClick={() => download(inp.name, inp.text)}>{inp.name}</Button> : <Text size="xs" c="dimmed">not finished</Text>}</Table.Td>
              </Table.Tr>
            )
          })}
        </Table.Tbody>
      </Table>
      </Table.ScrollContainer>
      {waiting.length > 0 && <Text size="xs" c="dimmed">{waiting.length} species still running: their inputs appear when they finish.</Text>}
      <Group gap="xs">
        <Button size="xs" variant="light" leftSection={<IconDownload size={13} />} disabled={!inputs.length} onClick={bundle}>All inputs, run scripts and a README (.zip)</Button>
      </Group>
      <DropZone busy={compare.isPending} onFiles={(f) => compare.mutate(f)} />
      {res && <Results res={res} />}
    </Stack>
  )
}

function DropZone({ onFiles, busy }: { onFiles: (f: File[]) => void; busy: boolean }) {
  const ref = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const drop = (e: DragEvent) => {
    e.preventDefault(); setOver(false)
    const files = Array.from(e.dataTransfer.files)
    if (files.length) onFiles(files)
  }
  return (
    <Box
      onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={drop}
      p="sm" style={{ border: `2px dashed ${over ? DFT : 'var(--mantine-color-gray-4)'}`, borderRadius: 10, textAlign: 'center' }}
    >
      <Stack gap={4} align="center">
        <IconUpload size={18} />
        <Text size="xs">Drop all the outputs here (ORCA .out, Gaussian .log), or</Text>
        <Button size="compact-xs" variant="default" loading={busy} onClick={() => ref.current?.click()}>choose files</Button>
        <input ref={ref} type="file" multiple hidden onChange={(e) => { const f = Array.from(e.currentTarget.files ?? []); if (f.length) onFiles(f); e.currentTarget.value = '' }} />
      </Stack>
    </Box>
  )
}

const fmt = (v: number | null | undefined, unit: string) => (v == null ? '–' : `${v.toFixed(unit === 'kcal/mol' || unit === '' ? 1 : 2)}${unit ? ` ${unit}` : ''}`)

function Results({ res }: { res: RefineInfo }) {
  const vals = (res.values ?? []).filter((v) => v.original != null || v.dft != null)
  return (
    <Stack gap="xs">
      <Table fz="xs" verticalSpacing={2}>
        <Table.Thead><Table.Tr><Table.Th>File</Table.Th><Table.Th>Matched to</Table.Th></Table.Tr></Table.Thead>
        <Table.Tbody>
          {(res.files ?? []).map((f) => (
            <Table.Tr key={f.file}>
              <Table.Td style={{ wordBreak: 'break-all' }}><code>{f.file}</code></Table.Td>
              <Table.Td>
                {f.error ? <Text size="xs" c="red">{f.error}</Text> : <Text size="xs">{f.label} <Text span size="xs" c="dimmed">(by {f.by})</Text></Text>}
                {f.warning && <Text size="xs" c="orange">{f.warning}</Text>}
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      {res.missing && res.missing.length > 0 && <Text size="xs" c="dimmed">Still missing: {res.missing.join(', ')}.</Text>}
      {vals.length > 0 && <Comparison values={vals} original={res.original} />}
    </Stack>
  )
}

/** Each value on its own small scale (units differ): original (blue) and DFT (orange). */
function Comparison({ values, original }: { values: RefineValue[]; original: string }) {
  return (
    <Stack gap={4}>
      <Group gap="md">
        <Group gap={4}><Box w={10} h={10} style={{ background: ORIGINAL, borderRadius: 2 }} /><Text size="xs">{original}</Text></Group>
        <Group gap={4}><Box w={10} h={10} style={{ background: DFT, borderRadius: 2 }} /><Text size="xs">DFT (your outputs)</Text></Group>
      </Group>
      <SimpleGrid cols={1} spacing={6}>
        {values.map((v) => {
          const s = barScale(v.original, v.dft)
          const signed = (v.original ?? 0) < 0 || (v.dft ?? 0) < 0
          const diff = v.original != null && v.dft != null ? v.dft - v.original : null
          return (
            <Box key={v.key}>
              <Group justify="space-between" gap={4}>
                <Text size="xs" fw={500}>{v.label}</Text>
                <Text size="xs" c="dimmed">{diff == null ? '' : `DFT − original: ${diff > 0 ? '+' : ''}${fmt(diff, v.unit)}`}</Text>
              </Group>
              {([['original', v.original, s.a, ORIGINAL, original], ['dft', v.dft, s.b, DFT, 'DFT']] as const).map(([k, val, frac, color, who]) => (
                <Group key={k} gap={6} wrap="nowrap" h={14}>
                  <Box style={{ position: 'relative', flex: 1, height: 10 }}>
                    {signed && <Box style={{ position: 'absolute', left: '50%', top: -2, bottom: -2, width: 1, background: 'var(--mantine-color-gray-4)' }} />}
                    {val != null && (
                      <Tooltip label={`${who}: ${fmt(val, v.unit)}`} withArrow>
                        <Box style={{
                          position: 'absolute', top: 0, height: 10, background: color,
                          width: `${(signed ? 50 : 100) * frac}%`,
                          left: signed ? (val < 0 ? `${50 - 50 * frac}%` : '50%') : 0,
                          borderRadius: val < 0 ? '4px 0 0 4px' : '0 4px 4px 0',
                        }} />
                      </Tooltip>
                    )}
                  </Box>
                  <Text size="xs" w={90} ta="right">{fmt(val, v.unit)}</Text>
                </Group>
              ))}
            </Box>
          )
        })}
      </SimpleGrid>
    </Stack>
  )
}
