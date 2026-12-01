import {
  Alert,
  Badge,
  Box,
  Button,
  Card,
  Code,
  CopyButton,
  Grid,
  Group,
  Loader,
  NumberInput,
  ScrollArea,
  Select,
  SimpleGrid,
  Stack,
  Table,
  Tabs,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core'
import { IconAtom, IconClipboard, IconDownload, IconPlayerPlay } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { api, del, errorText, post } from '../api/client'
import type { ComputeJob, JobKind, ScanResult, StudioResult } from '../api/modules'
import type { Page } from '../api/types'
import { createEditor, registerDefaultEditors, type StructureEditor } from '../chem/editor'
import { useApp } from '../components/context'
import { fmt, fmtDateTime, notifyError, notifyOk } from '../components/pickers'
import RotationBarrier from './studio/RotationBarrier'

const JOB_LABEL: Record<string, string> = {
  xtb_sp: 'xtb single point', xtb_opt: 'xtb opt', xtb_hess: 'xtb opt + freq', xtb_scan: 'xtb dihedral scan', crest: 'CREST',
}

function download(name: string, text: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
  a.download = name
  a.click()
  URL.revokeObjectURL(a.href)
}

function Copyable({ label, value, mono = true }: { label: string; value: string | number; mono?: boolean }) {
  return (
    <Group justify="space-between" wrap="nowrap" py={4} style={{ borderBottom: '1px solid var(--ct-line)' }}>
      <Text size="xs" c="dimmed" w={110} style={{ flexShrink: 0 }}>{label}</Text>
      <Text size="sm" ff={mono ? 'ui-monospace, Menlo, monospace' : undefined} style={{ wordBreak: 'break-all', flex: 1 }}>{value}</Text>
      <CopyButton value={String(value)}>{({ copied, copy }) => <Button size="compact-xs" variant="subtle" onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>}</CopyButton>
    </Group>
  )
}

function FileBlock({ name, text }: { name: string; text: string }) {
  return (
    <Stack gap="xs">
      <Group justify="flex-end" gap="xs">
        <CopyButton value={text}>{({ copied, copy }) => <Button size="xs" variant="light" onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>}</CopyButton>
        <Button size="xs" variant="default" leftSection={<IconDownload size={14} />} onClick={() => download(name, text)}>{name}</Button>
      </Group>
      <ScrollArea h={360} style={{ background: '#1d1d1f', borderRadius: 12 }}>
        <Code block style={{ background: 'transparent', color: '#f5f5f7', fontSize: 12 }}>{text}</Code>
      </ScrollArea>
    </Stack>
  )
}

export default function Studio() {
  const { config } = useApp()
  const qc = useQueryClient()
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  const editor = useRef<StructureEditor | null>(null)
  const [editorReady, setEditorReady] = useState(false)
  const [input, setInput] = useState('')
  const [result, setResult] = useState<StudioResult | null>(null)
  const [orca, setOrca] = useState({ method: 'r2SCAN-3c', basis: '', task: 'Opt Freq', solvent: '', nprocs: 4, maxcore: 2000 })
  const [gau, setGau] = useState({ method: 'B3LYP', basis: 'def2SVP', task: 'Opt Freq', dispersion: 'EmpiricalDispersion=GD3BJ', solvent: '', nprocs: 4, mem: '8GB' })
  const [charge, setCharge] = useState<number | ''>('')
  const [mult, setMult] = useState<number | ''>('')
  const [xtbOpts, setXtbOpts] = useState({ solvent: '', ewin: 6, nprocs: 4, level: 'tight' })
  const avail = useQuery({ queryKey: ['compute-availability'], queryFn: () => api<{ xtb: boolean; crest: boolean }>('/api/chem/compute/availability/') })
  const jobs = useQuery({
    queryKey: ['compute-jobs'],
    queryFn: () => api<Page<ComputeJob>>('/api/compute-jobs/'),
    refetchInterval: (q) => ((q.state.data as Page<ComputeJob> | undefined)?.results.some((j) => j.status === 'queued' || j.status === 'running') ? 4000 : false),
  })

  useEffect(() => {
    if (!host) return
    let cancelled = false
    registerDefaultEditors()
    const t = setTimeout(() => {
      createEditor(config.structure_editor, host)
        .then((ed) => {
          if (cancelled) return ed.destroy()
          editor.current = ed
          setEditorReady(true)
        })
        .catch(() => setEditorReady(false))
    }, 0)
    return () => {
      cancelled = true
      clearTimeout(t)
      editor.current?.destroy()
      editor.current = null
    }
  }, [host, config.structure_editor])

  const analyse = useMutation({
    mutationFn: (structure: string) =>
      post<StudioResult>('/api/chem/studio/', {
        structure,
        outputs: ['ids', 'xyz', 'orca', 'gaussian', 'xtb', 'crest'],
        options: { orca, gaussian: gau, xtb: xtbOpts, crest: xtbOpts, charge: charge === '' ? undefined : charge, multiplicity: mult === '' ? undefined : mult },
      }),
    onSuccess: async (r) => {
      setResult(r)
      if (editor.current && r.molecules[0]) {
        try {
          await editor.current.setMolfile(r.molecules[0].molfile)
        } catch {
          /* drawing stays as it was */
        }
      }
    },
    onError: notifyError,
  })

  async function fromEditor() {
    if (!editor.current) return
    const mol = await editor.current.getMolfile()
    setInput('')
    analyse.mutate(mol)
  }

  function onPaste(e: React.ClipboardEvent) {
    // ChemDraw puts CDXML and/or a molfile on the clipboard; prefer the richest format.
    const dt = e.clipboardData
    const pick = ['chemical/x-cdxml', 'text/xml', 'chemical/x-mdl-molfile', 'text/plain']
      .map((t) => dt.getData(t))
      .find((x) => x && x.trim())
    if (pick) {
      e.preventDefault()
      setInput(pick)
      analyse.mutate(pick)
    }
  }

  const [tab, setTab] = useState('rotation')
  const [scanShown, setScanShown] = useState<ScanResult | null>(null)
  const job = useMutation({
    mutationFn: (kind: JobKind) => {
      const m = result?.molecules[0]
      return post<ComputeJob>('/api/compute-jobs/', {
        kind, title: m?.formula ?? 'structure', input_xyz: result?.xyz,
        options: { ...xtbOpts, charge: result?.charge ?? 0, multiplicity: result?.multiplicity ?? 1 },
      })
    },
    onSuccess: () => {
      notifyOk('Job queued on the server')
      qc.invalidateQueries({ queryKey: ['compute-jobs'] })
    },
    onError: notifyError,
  })
  const remove = useMutation({ mutationFn: (id: string) => del(`/api/compute-jobs/${id}/`), onSuccess: () => qc.invalidateQueries({ queryKey: ['compute-jobs'] }) })
  const m = result?.molecules[0]

  return (
    <Stack gap="xl">
      <div>
        <Title order={1} fz={32}>Comp-chem studio</Title>
        <Text c="dimmed">Draw or paste (ChemDraw, SMILES, molfile, InChI); get identifiers, a 3D geometry, rotational barriers, local xtb calculations and ready-to-run ORCA, Gaussian and CREST inputs.</Text>
      </div>
      <Grid gutter="xl">
        <Grid.Col span={{ base: 12, lg: 7 }}>
          <Card padding={0} style={{ overflow: 'hidden' }}>
            <Box h={460} pos="relative">
              {!editorReady && <Group justify="center" pos="absolute" inset={0}><Loader /></Group>}
              <div ref={setHost} style={{ width: '100%', height: '100%' }} />
            </Box>
            <Group p="sm" justify="space-between" style={{ borderTop: '1px solid var(--ct-line)' }}>
              <Text size="xs" c="dimmed">Tip: in ChemDraw, select the structure and press Ctrl/Cmd+C, then paste on the right.</Text>
              <Button leftSection={<IconAtom size={16} />} onClick={fromEditor} disabled={!editorReady} loading={analyse.isPending}>Use drawing</Button>
            </Group>
          </Card>
        </Grid.Col>
        <Grid.Col span={{ base: 12, lg: 5 }}>
          <Stack>
            <Card>
              <Group gap={6} mb={6}><IconClipboard size={16} /><Text fw={600}>Paste</Text></Group>
              <Textarea
                placeholder="Paste from ChemDraw (CDXML / molfile), or type SMILES / InChI…"
                autosize minRows={4} maxRows={10} ff="ui-monospace, Menlo, monospace"
                value={input} onChange={(e) => setInput(e.target.value)} onPaste={onPaste}
              />
              <Group mt="sm" justify="space-between">
                <Group gap="xs">
                  <NumberInput size="xs" w={90} label="Charge" placeholder="auto" value={charge} onChange={(x) => setCharge(x === '' ? '' : Number(x))} />
                  <NumberInput size="xs" w={110} label="Multiplicity" placeholder="auto" min={1} value={mult} onChange={(x) => setMult(x === '' ? '' : Number(x))} />
                </Group>
                <Button mt={18} onClick={() => analyse.mutate(input)} disabled={!input.trim()} loading={analyse.isPending}>Convert</Button>
              </Group>
            </Card>
            {m && (
              <Card>
                <Group justify="space-between" mb="xs">
                  <Text fw={600}>{m.formula}</Text>
                  <Group gap={4}>
                    <Badge color="gray">M {fmt(m.mw, 3)}</Badge>
                    <Badge color="gray">charge {result!.charge}</Badge>
                    <Badge color="gray">mult. {result!.multiplicity}</Badge>
                  </Group>
                </Group>
                <Copyable label="SMILES" value={m.smiles} />
                <Copyable label="Isomeric SMILES" value={m.isomeric_smiles} />
                <Copyable label="InChI" value={m.inchi} />
                <Copyable label="InChIKey" value={m.inchikey} />
                <Copyable label="Exact mass" value={m.exact_mass} />
                <SimpleGrid cols={4} mt="sm" spacing="xs">
                  {[['logP', m.logp], ['TPSA', m.tpsa], ['HBD', m.hbd], ['HBA', m.hba], ['Rot. bonds', m.rotatable_bonds], ['Heavy atoms', m.heavy_atoms]].map(([k, v]) => (
                    <Box key={k as string} p={6} style={{ background: '#f5f5f7', borderRadius: 8 }}>
                      <Text size="10px" c="dimmed">{k}</Text>
                      <Text size="sm" fw={600}>{v}</Text>
                    </Box>
                  ))}
                </SimpleGrid>
                {result!.molecules.length > 1 && <Text size="xs" c="dimmed" mt="xs">{result!.molecules.length} molecules found; outputs use the first.</Text>}
              </Card>
            )}
          </Stack>
        </Grid.Col>
      </Grid>

      {result?.xyz && (
        <Card>
          <Group justify="space-between" mb="sm">
            <Text fw={600} fz="lg">Computational chemistry</Text>
            <Text size="xs" c="dimmed">
              Geometry: {result.geometry?.method}, lowest of {result.geometry?.conformers} conformers ({result.geometry?.atoms} atoms). A starting point: optimise before production runs.
            </Text>
          </Group>
          <Tabs value={tab} onChange={(t) => setTab(t ?? 'rotation')}>
            <Tabs.List>
              <Tabs.Tab value="rotation">Rotational barrier</Tabs.Tab>
              <Tabs.Tab value="xtb">xtb & CREST</Tabs.Tab>
              <Tabs.Tab value="orca">ORCA</Tabs.Tab>
              <Tabs.Tab value="gaussian">Gaussian</Tabs.Tab>
              <Tabs.Tab value="xyz">XYZ / SDF</Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="rotation" pt="md">
              <RotationBarrier molfile={m!.molfile} xtbAvailable={!!avail.data?.xtb} external={scanShown} />
            </Tabs.Panel>
            <Tabs.Panel value="orca" pt="md">
              <Grid>
                <Grid.Col span={{ base: 12, md: 4 }}>
                  <Stack gap="xs">
                    <Select label="Method" searchable data={['r2SCAN-3c', 'B97-3c', 'PBEh-3c', 'B3LYP D3BJ', 'PBE0 D3BJ', 'wB97X-D3', 'wB97M-V', 'TPSSh D3BJ', 'DLPNO-CCSD(T)', 'XTB2', 'HF-3c']} value={orca.method} onChange={(x) => x && setOrca({ ...orca, method: x })} />
                    <Select label="Basis set" clearable searchable data={['def2-SVP', 'def2-TZVP', 'def2-TZVPP', 'def2-QZVP', 'ma-def2-TZVP', 'cc-pVTZ', 'aug-cc-pVTZ', '6-31G(d)', '6-311+G(d,p)']} value={orca.basis || null} onChange={(x) => setOrca({ ...orca, basis: x ?? '' })} />
                    <Select label="Task" data={['SP', 'Opt', 'Opt Freq', 'Freq', 'OptTS Freq', 'NMR', 'TightOpt Freq']} value={orca.task} onChange={(x) => x && setOrca({ ...orca, task: x })} />
                    <TextInput label="Solvent (CPCM)" placeholder="water, toluene, THF…" value={orca.solvent} onChange={(e) => setOrca({ ...orca, solvent: e.target.value })} />
                    <Group grow>
                      <NumberInput label="Cores" min={1} value={orca.nprocs} onChange={(x) => setOrca({ ...orca, nprocs: Number(x) || 1 })} />
                      <NumberInput label="MaxCore (MB)" step={500} value={orca.maxcore} onChange={(x) => setOrca({ ...orca, maxcore: Number(x) || 2000 })} />
                    </Group>
                    <Button variant="light" onClick={() => analyse.mutate(m!.molfile)}>Regenerate</Button>
                  </Stack>
                </Grid.Col>
                <Grid.Col span={{ base: 12, md: 8 }}><FileBlock name={`${m!.formula}.inp`} text={result.orca ?? ''} /></Grid.Col>
              </Grid>
            </Tabs.Panel>
            <Tabs.Panel value="gaussian" pt="md">
              <Grid>
                <Grid.Col span={{ base: 12, md: 4 }}>
                  <Stack gap="xs">
                    <Select label="Method" searchable data={['B3LYP', 'M06-2X', 'wB97XD', 'PBE1PBE', 'CAM-B3LYP', 'MP2', 'HF']} value={gau.method} onChange={(x) => x && setGau({ ...gau, method: x })} />
                    <Select label="Basis set" searchable data={['6-31G(d)', '6-31+G(d,p)', '6-311+G(d,p)', 'def2SVP', 'def2TZVP', 'cc-pVTZ', 'aug-cc-pVTZ']} value={gau.basis} onChange={(x) => x && setGau({ ...gau, basis: x })} />
                    <Select label="Task" data={['SP', 'Opt', 'Opt Freq', 'Freq', 'Opt=(TS,CalcFC,NoEigenTest) Freq', 'NMR', 'TD(NStates=10)']} value={gau.task} onChange={(x) => x && setGau({ ...gau, task: x })} />
                    <Select label="Dispersion" clearable data={['EmpiricalDispersion=GD3BJ', 'EmpiricalDispersion=GD3']} value={gau.dispersion || null} onChange={(x) => setGau({ ...gau, dispersion: x ?? '' })} />
                    <TextInput label="Solvent (SMD)" placeholder="Water, Toluene…" value={gau.solvent} onChange={(e) => setGau({ ...gau, solvent: e.target.value })} />
                    <Group grow>
                      <NumberInput label="Cores" min={1} value={gau.nprocs} onChange={(x) => setGau({ ...gau, nprocs: Number(x) || 1 })} />
                      <TextInput label="Memory" value={gau.mem} onChange={(e) => setGau({ ...gau, mem: e.target.value })} />
                    </Group>
                    <Button variant="light" onClick={() => analyse.mutate(m!.molfile)}>Regenerate</Button>
                  </Stack>
                </Grid.Col>
                <Grid.Col span={{ base: 12, md: 8 }}><FileBlock name={`${m!.formula}.gjf`} text={result.gaussian ?? ''} /></Grid.Col>
              </Grid>
            </Tabs.Panel>
            <Tabs.Panel value="xyz" pt="md">
              <SimpleGrid cols={{ base: 1, md: 2 }}>
                <FileBlock name={`${m!.formula}.xyz`} text={result.xyz} />
                <FileBlock name={`${m!.formula}.sdf`} text={result.sdf3d ?? ''} />
              </SimpleGrid>
            </Tabs.Panel>
            <Tabs.Panel value="xtb" pt="md">
              <Grid>
                <Grid.Col span={{ base: 12, md: 5 }}>
                  <Stack gap="xs">
                    {!avail.data?.xtb && !avail.data?.crest && (
                      <Alert color="gray">xtb and CREST are not installed on this server. You can still copy the commands and run them on your own machine. Admins: see <Code>.env.example</Code> to enable local jobs.</Alert>
                    )}
                    <TextInput label="Implicit solvent (ALPB)" placeholder="water, toluene, thf, acetonitrile…" value={xtbOpts.solvent} onChange={(e) => setXtbOpts({ ...xtbOpts, solvent: e.target.value })} />
                    <Group grow>
                      <Select label="xtb opt level" data={['loose', 'normal', 'tight', 'vtight']} value={xtbOpts.level} onChange={(x) => x && setXtbOpts({ ...xtbOpts, level: x })} />
                      <NumberInput label="CREST window (kcal/mol)" value={xtbOpts.ewin} onChange={(x) => setXtbOpts({ ...xtbOpts, ewin: Number(x) || 6 })} />
                      <NumberInput label="Cores" min={1} value={xtbOpts.nprocs} onChange={(x) => setXtbOpts({ ...xtbOpts, nprocs: Number(x) || 1 })} />
                    </Group>
                    <Copyable label="xtb" value={result.xtb ?? ''} />
                    <Copyable label="CREST" value={result.crest ?? ''} />
                    <Group gap="xs">
                      <Button variant="default" leftSection={<IconPlayerPlay size={14} />} disabled={!avail.data?.xtb} loading={job.isPending && job.variables === 'xtb_sp'} onClick={() => job.mutate('xtb_sp')}>Single point</Button>
                      <Button leftSection={<IconPlayerPlay size={14} />} disabled={!avail.data?.xtb} loading={job.isPending && job.variables === 'xtb_opt'} onClick={() => job.mutate('xtb_opt')}>Optimise with xtb</Button>
                      <Button variant="light" leftSection={<IconPlayerPlay size={14} />} disabled={!avail.data?.xtb} loading={job.isPending && job.variables === 'xtb_hess'} onClick={() => job.mutate('xtb_hess')}>Opt + frequencies</Button>
                      <Button variant="light" leftSection={<IconPlayerPlay size={14} />} disabled={!avail.data?.crest} loading={job.isPending && job.variables === 'crest'} onClick={() => job.mutate('crest')}>Conformer search (CREST)</Button>
                    </Group>
                  </Stack>
                </Grid.Col>
                <Grid.Col span={{ base: 12, md: 7 }}>
                  <Text fw={600} mb="xs">Your jobs</Text>
                  <Table>
                    <Table.Tbody>
                      {jobs.data?.results.map((j) => (
                        <Table.Tr key={j.id}>
                          <Table.Td>
                            <Text size="sm" fw={500}>{JOB_LABEL[j.kind] ?? j.kind} · {j.title || j.smiles}</Text>
                            <Text size="xs" c="dimmed">{fmtDateTime(j.created_at)}</Text>
                          </Table.Td>
                          <Table.Td>
                            <Badge color={{ done: 'teal', failed: 'red', running: 'apple', queued: 'gray' }[j.status]}>{j.status}</Badge>
                            {j.error && <Text size="xs" c="red">{j.error}</Text>}
                          </Table.Td>
                          <Table.Td>
                            {j.energy_eh != null && j.kind !== 'xtb_scan' && <Text size="xs" ff="ui-monospace, Menlo, monospace">{j.energy_eh.toFixed(6)} Eh</Text>}
                            {j.ensemble?.length > 0 && <Text size="xs" c="dimmed">{j.ensemble.length} conformers</Text>}
                            {j.results?.gap_ev != null && <Text size="xs" c="dimmed">HOMO–LUMO gap {j.results.gap_ev.toFixed(2)} eV</Text>}
                            {j.results?.free_energy_eh != null && <Text size="xs" c="dimmed" ff="ui-monospace, Menlo, monospace">G {j.results.free_energy_eh.toFixed(6)} Eh</Text>}
                            {j.results?.imaginary != null && <Text size="xs" c={j.results.imaginary ? 'orange' : 'teal'}>{j.results.imaginary ? `${j.results.imaginary} imaginary frequency: not a minimum` : 'true minimum (no imaginary frequencies)'}</Text>}
                            {j.results?.barrier_kcal != null && <Text size="xs" fw={600}>barrier {j.results.barrier_kcal} kcal/mol</Text>}
                          </Table.Td>
                          <Table.Td>
                            <Group gap={4} wrap="nowrap">
                              {j.results?.points && <Button size="compact-xs" variant="subtle" onClick={() => { setScanShown(j.results as ScanResult); setTab('rotation') }}>curve</Button>}
                              {j.result_xyz && <Button size="compact-xs" variant="subtle" onClick={() => download(`${j.kind}-${j.id.slice(0, 6)}.xyz`, j.result_xyz)}>xyz</Button>}
                              {j.ensemble?.length > 0 && <Button size="compact-xs" variant="subtle" onClick={() => download(`crest-${j.id.slice(0, 6)}-ensemble.xyz`, j.ensemble.map((c) => c.xyz).join(''))}>ensemble</Button>}
                              {j.log && <Button size="compact-xs" variant="subtle" onClick={() => download(`${j.kind}-${j.id.slice(0, 6)}.log`, j.log)}>log</Button>}
                              {j.status !== 'running' && <Button size="compact-xs" variant="subtle" color="gray" onClick={() => remove.mutate(j.id)}>×</Button>}
                            </Group>
                          </Table.Td>
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                  {!jobs.data?.results.length && <Text size="sm" c="dimmed">No jobs yet.</Text>}
                </Grid.Col>
              </Grid>
            </Tabs.Panel>
          </Tabs>
        </Card>
      )}
      {analyse.isError && <Alert color="red">{errorText(analyse.error)}</Alert>}
    </Stack>
  )
}
