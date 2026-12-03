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
  SimpleGrid,
  Stack,
  Tabs,
  Text,
  Textarea,
  Title,
} from '@mantine/core'
import { IconAtom, IconClipboard, IconDownload } from '@tabler/icons-react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { api, errorText, post } from '../api/client'
import type { ScanResult, StudioResult } from '../api/modules'
import { createEditor, registerDefaultEditors, type StructureEditor } from '../chem/editor'
import { useApp } from '../components/context'
import { fmt, notifyError, notifyOk } from '../components/pickers'
import RotationBarrier from './studio/RotationBarrier'
import TsFinder from './studio/TsFinder'
import PropertiesPanel from './studio/Properties'
import DftInput from './studio/DftInput'
import StereoPanel from './studio/StereoPanel'
import { JobsPanel, WorkflowBuilder } from './studio/Workflows'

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
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  const editor = useRef<StructureEditor | null>(null)
  const [editorReady, setEditorReady] = useState(false)
  const [input, setInput] = useState('')
  const [result, setResult] = useState<StudioResult | null>(null)
  const [charge, setCharge] = useState<number | ''>('')
  const [mult, setMult] = useState<number | ''>('')
  const xtbOpts = { solvent: '', ewin: 6, nprocs: 4, level: 'tight' }
  const avail = useQuery({ queryKey: ['compute-availability'], queryFn: () => api<{ xtb: boolean; crest: boolean; stda: boolean }>('/api/chem/compute/availability/') })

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
    // a string uses the charge/multiplicity boxes; an object sets them explicitly (radical ions)
    mutationFn: (v: string | { structure: string; charge: number | ''; mult: number | '' }) => {
      const o = typeof v === 'string' ? { structure: v, charge, mult } : v
      return post<StudioResult>('/api/chem/studio/', {
        structure: o.structure,
        outputs: ['ids', 'xyz', 'xtb', 'crest'],
        options: { xtb: xtbOpts, crest: xtbOpts, charge: o.charge === '' ? undefined : o.charge, multiplicity: o.mult === '' ? undefined : o.mult },
      })
    },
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

  const [scanShown, setScanShown] = useState<ScanResult | null>(null)
  const [startGeom, setStartGeom] = useState<{ xyz: string; label: string; charge?: number; mult?: number } | null>(null)
  const [calcTab, setCalcTab] = useState('conf')
  const m = result?.molecules[0]
  const structure = result?.xyz && m ? { molfile: m.molfile, xyz: result.xyz, charge: result.charge, mult: result.multiplicity } : null
  const availFlags = { xtb: !!avail.data?.xtb, crest: !!avail.data?.crest, stda: !!avail.data?.stda }
  const needStructure = (what: string) => (
    <Alert color="gray" p="sm">
      {what} needs a structure: draw it above and press <b>Use drawing</b>, or paste/type it and press <b>Convert</b>.
      {' '}You can also start from any finished calculation: <b>Your calculations</b> → open it → <b>Use</b> → <b>Start a new workflow from here</b>.
    </Alert>
  )

  return (
    <Stack gap="xl">
      <div>
        <Title order={1} fz={32}>Comp-chem studio</Title>
        <Text c="dimmed">Draw or paste (ChemDraw, SMILES, molfile, InChI), then find conformations, transition states and excited-state properties with xtb, and prepare ORCA or Gaussian inputs from any geometry.</Text>
      </div>
      <Grid gutter="xl">
        <Grid.Col span={{ base: 12, lg: 7 }}>
          <Stack>
            <Card padding={0} style={{ overflow: 'hidden' }}>
              <Box h={460} pos="relative">
                {!editorReady && <Group justify="center" pos="absolute" inset={0}><Loader /></Group>}
                <div ref={setHost} style={{ width: '100%', height: '100%' }} />
              </Box>
              <Group p="sm" justify="space-between" style={{ borderTop: '1px solid var(--ct-line)' }}>
                <Text size="xs" c="dimmed">Draw, then press <b>Use drawing</b>: stereo (R/S, E/Z), radical and charge tools appear below.</Text>
                <Button leftSection={<IconAtom size={16} />} onClick={fromEditor} disabled={!editorReady} loading={analyse.isPending}>Use drawing</Button>
              </Group>
            </Card>
            {m && result?.stereo ? (
              <Card>
                <StereoPanel molfile={m.molfile} report={result.stereo} svg={result.stereo_svg} onChange={(mol) => { setInput(''); analyse.mutate(mol) }}
                  formalCharge={m.charge} electrons={{ charge, mult }}
                  onElectrons={(e) => { setCharge(e.charge); setMult(e.mult); analyse.mutate({ structure: m.molfile, charge: e.charge, mult: e.mult }) }} />
              </Card>
            ) : (
              <Card padding="sm"><Text size="sm" c="dimmed"><b>Stereochemistry, radicals and charges:</b> press Use drawing or Convert to set R/S, E/Z, radicals (•) and charges with one tap.</Text></Card>
            )}
          </Stack>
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
            {analyse.isError && <Alert color="red">{errorText(analyse.error)}</Alert>}
            {m && (
              <Card>
                <Group justify="space-between" mb="xs">
                  <Text fw={600}>{m.formula}</Text>
                  <Group gap={4}>
                    <Badge color="gray">M {fmt(m.mw, 3)}</Badge>
                    <Badge color="gray">charge {result!.charge}</Badge>
                    <Badge color={result!.multiplicity > 1 ? 'grape' : 'gray'}>mult. {result!.multiplicity}</Badge>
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
                {result?.geometry && <Text size="xs" c="dimmed" mt="xs">3D: {result.geometry.method}, lowest of {result.geometry.conformers} conformers ({result.geometry.atoms} atoms). A starting point: optimise before production runs.</Text>}
              </Card>
            )}
          </Stack>
        </Grid.Col>
      </Grid>

      <Card>
        <Group justify="space-between" mb="sm">
          <Text fw={600} fz="lg">Calculations</Text>
          {startGeom && <Badge variant="light" color="blue" style={{ textTransform: 'none' }}>Starting geometry: {startGeom.label}</Badge>}
        </Group>
        {!avail.data?.xtb && avail.data && <Alert color="gray" mb="sm">xtb is not installed on this server: local calculations are off, DFT inputs still work. Admins: see <Code>.env.example</Code>.</Alert>}
        <Tabs value={calcTab} onChange={(t) => setCalcTab(t ?? 'conf')}>
          <Tabs.List>
            <Tabs.Tab value="conf">Find conformations</Tabs.Tab>
            <Tabs.Tab value="finder">Find a TS</Tabs.Tab>
            <Tabs.Tab value="excited">Find an excited-state property</Tabs.Tab>
            <Tabs.Tab value="dft">DFT inputs</Tabs.Tab>
            <Tabs.Tab value="jobs">Your calculations</Tabs.Tab>
          </Tabs.List>

          <Tabs.Panel value="conf" pt="md">
            <Text size="sm" c="dimmed" mb="sm">Conformer search (CREST), optimisation, frequencies, single points and scans with xtb, chained as you like (Templates). Rotational barriers on the right.</Text>
            {structure || startGeom ? (
              <Grid gutter="xl">
                <Grid.Col span={{ base: 12, md: 6 }}>
                  <WorkflowBuilder
                    molfile={structure?.molfile}
                    xyz={structure?.xyz}
                    start={startGeom}
                    onClearStart={() => setStartGeom(null)}
                    charge={startGeom?.charge ?? structure?.charge ?? 0}
                    mult={startGeom?.mult ?? structure?.mult ?? 1}
                    avail={availFlags}
                  />
                  {result?.xtb && (
                    <Stack gap={4} mt="md">
                      <Copyable label="xtb command" value={result.xtb} />
                      <Copyable label="CREST command" value={result.crest ?? ''} />
                    </Stack>
                  )}
                </Grid.Col>
                <Grid.Col span={{ base: 12, md: 6 }}>
                  {structure
                    ? <RotationBarrier molfile={structure.molfile} xtbAvailable={availFlags.xtb} external={scanShown} />
                    : <Text size="sm" c="dimmed">Rotational barriers need a drawn structure.</Text>}
                </Grid.Col>
              </Grid>
            ) : needStructure('Finding conformations')}
          </Tabs.Panel>

          <Tabs.Panel value="finder" pt="md">
            <TsFinder />
          </Tabs.Panel>

          <Tabs.Panel value="excited" pt="md">
            <Text size="sm" c="dimmed" mb="sm">Photocatalysis: redox potentials and triplet energy (excited-state potentials), UV-Vis and emission (sTDA), bond dissociation energies.</Text>
            {structure ? <PropertiesPanel molfile={structure.molfile} xyz={structure.xyz} charge={structure.charge} mult={structure.mult} /> : needStructure('An excited-state property')}
          </Tabs.Panel>

          <Tabs.Panel value="dft" pt="md">
            {structure || startGeom ? (
              <Stack>
                <Text size="sm" c="dimmed">From {startGeom ? <b>{startGeom.label}</b> : 'the drawn structure (RDKit/MMFF 3D)'}. Every finished calculation has the same panel for its optimised geometry (Your calculations → open it).</Text>
                <DftInput key={startGeom?.xyz ?? structure!.xyz} xyz={startGeom?.xyz ?? structure!.xyz} charge={startGeom?.charge ?? structure!.charge} mult={startGeom?.mult ?? structure!.mult} title={startGeom?.label ?? m?.formula ?? 'structure'} />
                {structure && !startGeom && (
                  <SimpleGrid cols={{ base: 1, md: 2 }}>
                    <FileBlock name={`${m!.formula}.xyz`} text={structure.xyz} />
                    <FileBlock name={`${m!.formula}.sdf`} text={result?.sdf3d ?? ''} />
                  </SimpleGrid>
                )}
              </Stack>
            ) : needStructure('A DFT input')}
          </Tabs.Panel>

          <Tabs.Panel value="jobs" pt="md">
            <JobsPanel
              onUseGeometry={(xyz, label, c, mu) => {
                setStartGeom({ xyz, label, charge: c, mult: mu })
                setCalcTab('conf')
                notifyOk('Geometry ready: build the next workflow, or prepare a DFT input')
              }}
              onShowCurve={(r) => { setScanShown(r); setCalcTab('conf') }}
            />
          </Tabs.Panel>
        </Tabs>
      </Card>
    </Stack>
  )
}
