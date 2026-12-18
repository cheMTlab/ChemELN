import {
  FileButton,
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
  Tooltip,
} from '@mantine/core'
import { IconAtom, IconClipboard, IconDownload, IconLock } from '@tabler/icons-react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import './studio/studio.css'

import { api, errorText, post } from '../api/client'
import type { ScanResult, StudioResult } from '../api/modules'
import { createEditor, registerDefaultEditors, type StructureEditor } from '../chem/editor'
import MetalPanel from '../components/MetalPanel'
import { addToDrawing, attachChemPaste, PICTURE_HINT, readClipboard } from '../chem/paste'
import { useApp } from '../components/context'
import { fmt, notifyError, notifyOk } from '../components/pickers'
import RotationBarrier from './studio/RotationBarrier'
import TsFinder from './studio/TsFinder'
import PropertiesPanel from './studio/Properties'
import DftInput from './studio/DftInput'
import type { Locked } from './studio/locked'
import StereoPanel from './studio/StereoPanel'
import Viewer3D from './studio/Viewer3D'
import { JobsPanel, WorkflowBuilder } from './studio/Workflows'
import MethodsSettings from './studio/MethodsSettings'
import { ExcitedOptPanel } from './studio/ExcitedOpt'
import ViewOutputs from './studio/ViewOutputs'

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
  // a radical ion or triplet set with the buttons belongs to that molecule, not the next one
  const [ionFromButtons, setIonFromButtons] = useState(false)
  const xtbOpts = { solvent: '', ewin: 6, nprocs: 4, level: 'tight' }
  const avail = useQuery({ queryKey: ['compute-availability'], queryFn: () => api<{ xtb: boolean; crest: boolean; stda: boolean; mlp?: boolean; gxtb?: boolean }>('/api/chem/compute/availability/') })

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

  /** A new structure (paste, Convert, Use drawing): a charge and multiplicity set with the
   * radical-ion buttons go back to the drawn state, unless the drawing is unchanged. */
  function analyseNew(text: string) {
    if (ionFromButtons && text !== result?.molecules[0]?.molfile) {
      setIonFromButtons(false)
      setCharge('')
      setMult('')
      analyse.mutate({ structure: text, charge: '', mult: '' })
    } else analyse.mutate(text)
  }

  // Ctrl/Cmd+V from ChemDraw (CDXML, molfile, SMILES, CAS…) straight into the editor
  useEffect(() => {
    if (!host || !editorReady) return
    // the pasted structure joins the drawing (never replaces it), then the whole drawing is analysed
    return attachChemPaste(
      host,
      async (text) => {
        setInput('')
        try {
          const r = await post<StudioResult>('/api/chem/studio/', { structure: text, outputs: ['ids'] })
          if (editor.current && r.molecules[0]) analyseNew(await addToDrawing(editor.current, r.molecules[0].molfile))
          else analyseNew(text)
        } catch (e) {
          notifyError(e)
        }
      },
      () => notifyError(new Error(PICTURE_HINT)),
    )
  }, [host, editorReady]) // eslint-disable-line react-hooks/exhaustive-deps

  async function fromEditor() {
    if (!editor.current) return
    const mol = await editor.current.getMolfile()
    setInput('')
    analyseNew(mol)
  }

  function onPaste(e: React.ClipboardEvent) {
    // ChemDraw puts CDXML and/or a molfile on the clipboard; prefer the richest format.
    const got = readClipboard(e.clipboardData)
    if (got?.kind === 'text') {
      e.preventDefault()
      setInput(got.text)
      analyseNew(got.text)
    } else if (got?.kind === 'picture') {
      e.preventDefault()
      notifyError(new Error(PICTURE_HINT))
    }
  }

  const [scanShown, setScanShown] = useState<ScanResult | null>(null)
  const [startGeom, setStartGeom] = useState<{ xyz: string; label: string; charge?: number; mult?: number } | null>(null)
  const [calcTab, setCalcTabRaw] = useState('conf')
  // a tab's panel is built the first time it is opened (then kept), not all five at once
  const [seen, setSeen] = useState<Set<string>>(() => new Set(['conf']))
  const setCalcTab = (t: string) => { setCalcTabRaw(t); setSeen((s) => (s.has(t) ? s : new Set([...s, t]))) }
  const m = result?.molecules[0]
  const structure = result?.xyz && m ? { molfile: m.molfile, xyz: result.xyz, charge: result.charge, mult: result.multiplicity } : null
  // ONE 3D geometry for every calculation: stereo and drawn conformations are in it, and every
  // optimised result is checked against it
  const locked: Locked | null = useMemo(() => (result?.xyz && m ? {
    xyz: result.xyz, smiles: m.isomeric_smiles || m.smiles, charge: result.charge, mult: result.multiplicity,
    keep: result.keep_conformations ?? [], label: result.resolved?.name ?? m.formula,
  } : null), [result, m])
  const availFlags = { xtb: !!avail.data?.xtb, crest: !!avail.data?.crest, stda: !!avail.data?.stda, mlp: !!avail.data?.mlp, gxtb: !!avail.data?.gxtb }
  const needStructure = (what: string) => (
    <Alert color="gray" p="sm">
      {what} needs a structure: draw it above and press <b>Use drawing</b>, or paste/type it and press <b>Convert</b>.
      {' '}You can also start from any finished calculation: <b>Your calculations</b> → open it → <b>Use</b> → <b>Start a new workflow from here</b>.
    </Alert>
  )

  return (
    <Stack gap="xl" className="ct-studio">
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
                  onElectrons={(e) => { setCharge(e.charge); setMult(e.mult); setIonFromButtons(e.charge !== '' || e.mult !== ''); analyse.mutate({ structure: m.molfile, charge: e.charge, mult: e.mult }) }} />
              </Card>
            ) : null}
            {locked && (
              <Card>
                <Group justify="space-between" mb={6}>
                  <Group gap={6}><IconLock size={16} /><Text fw={600} size="sm">3D geometry used by every calculation</Text></Group>
                  {(result?.geometry_stereo ?? []).length > 0 && (
                    (result?.geometry_stereo ?? []).every((x) => x.ok)
                      ? <Badge color="teal" variant="light">stereo kept in 3D</Badge>
                      : <Badge color="red" variant="light">check the stereo</Badge>
                  )}
                </Group>
                <Viewer3D xyz={locked.xyz} labels height={240} />
                {(result?.geometry_stereo ?? []).length > 0 ? (
                  <Group gap={4} mt={6}>
                    {result!.geometry_stereo!.map((x, i) => (
                      <Tooltip key={i} label={x.ok ? `Drawn ${x.want}, the 3D geometry has ${x.got}${x.dihedral != null ? ` (dihedral ${x.dihedral}°)` : ''}` : `Drawn ${x.want} but the 3D geometry has ${x.got}: press Use drawing again or set it in the panel above`}>
                        <Badge color={x.want === '?' ? 'orange' : x.ok ? 'teal' : 'red'} variant="light" style={{ textTransform: 'none' }}>
                          {x.what} {x.want}{x.dihedral != null ? ` ${x.dihedral}°` : ''} {x.want === '?' ? '(undefined)' : x.ok ? '✓' : `→ ${x.got}`}
                        </Badge>
                      </Tooltip>
                    ))}
                  </Group>
                ) : <Text size="xs" c="dimmed" mt={6}>No stereocentres, stereogenic double bonds or conformations to keep.</Text>}
                <Text size="xs" c="dimmed" mt={6}>
                  Built once from your drawing, then sent unchanged to Find conformations, Find a TS (Structure above), excited states, BDE, redox and DFT inputs. After each optimisation the result is checked against these labels (a red alert in the calculation if anything changed). Charge {locked.charge}, multiplicity {locked.mult}.
                </Text>
              </Card>
            )}
            {!(m && result?.stereo) && (
              <Card padding="sm"><Text size="sm" c="dimmed"><b>Stereochemistry, radicals and charges:</b> press Use drawing or Convert to set R/S, E/Z, radicals (•) and charges with one tap.</Text></Card>
            )}
          </Stack>
        </Grid.Col>
        <Grid.Col span={{ base: 12, lg: 5 }}>
          <Stack>
            <Card>
              <Group gap={6} mb={6}><IconClipboard size={16} /><Text fw={600}>Paste</Text></Group>
              <Textarea
                placeholder="Paste from ChemDraw (CDXML / molfile), an XYZ file, or type SMILES, InChI, a CAS number (e.g. 50-78-2) or a name…"
                autosize minRows={4} maxRows={10} ff="ui-monospace, Menlo, monospace"
                value={input} onChange={(e) => setInput(e.target.value)} onPaste={onPaste}
              />
              <Group mt="sm" justify="space-between">
                <Group gap="xs">
                  <NumberInput size="xs" w={90} label="Charge" placeholder="auto" value={charge} onChange={(x) => { setIonFromButtons(false); setCharge(x === '' ? '' : Number(x)) }} />
                  <NumberInput size="xs" w={110} label="Multiplicity" placeholder="auto" min={1} value={mult} onChange={(x) => { setIonFromButtons(false); setMult(x === '' ? '' : Number(x)) }} />
                </Group>
                <Group gap="xs" mt={18}>
                  <FileButton accept=".xyz,.mol,.sdf,.cdxml,text/plain" onChange={(f) => { if (f) void f.text().then((t) => { setInput(t); analyseNew(t) }) }}>
                    {(props) => <Tooltip label="An XYZ file is used as it is: its coordinates become the 3D geometry of every calculation; bonds are worked out from the distances (set the charge first for an ion)." multiline maw={320}><Button {...props} variant="default">Import file</Button></Tooltip>}
                  </FileButton>
                  <Button onClick={() => analyseNew(input)} disabled={!input.trim()} loading={analyse.isPending}>Convert</Button>
                </Group>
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
                {m.species && <Text size="sm" mb={4}>{m.species.display}{m.species.is_salt ? ' (one species)' : ''}</Text>}
                {m.species?.warning && <Alert color="orange" p="xs" mb={6}>{m.species.warning}</Alert>}
                {result?.resolved && <Text size="xs" mb={6}>From <b>{result.resolved.cas || result.resolved.name}</b>: {result.resolved.name} ({result.resolved.source})</Text>}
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
                <MetalPanel
                  molecule={m}
                  onChange={async (molfile) => {
                    try { await editor.current?.setMolfile(molfile) } catch { /* the analysis still updates */ }
                    analyseNew(molfile)
                  }}
                />
                {result?.geometry?.metal_check && result.geometry.metal_check !== 'ok' && <Alert color="orange" p="xs" mt="xs">3D check: {result.geometry.metal_check}</Alert>}
                {result!.molecules.length > 1 && <Text size="xs" c="dimmed" mt="xs">{result!.molecules.length} molecules found; outputs use the first.</Text>}
                {result?.geometry && <Text size="xs" c="dimmed" mt="xs">{result.imported_xyz ? `3D: your XYZ coordinates, as given (${result.geometry.atoms} atoms). Bonds were worked out from the distances; check the drawing.` : `3D: ${result.geometry.method}, lowest of ${result.geometry.conformers} conformers (${result.geometry.atoms} atoms). A starting point: optimise before production runs.`}</Text>}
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
            <Tabs.Tab value="excited">Find a property</Tabs.Tab>
            <Tabs.Tab value="dft">DFT inputs</Tabs.Tab>
            <Tabs.Tab value="jobs">Your calculations</Tabs.Tab>
            <Tabs.Tab value="view">View outputs</Tabs.Tab>
            <Tabs.Tab value="methods">Methods</Tabs.Tab>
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
                    locked={locked}
                  />
                  {(startGeom || locked || structure) && (avail.data?.xtb || avail.data?.gxtb) && (
                    <Box mt="md">
                      <ExcitedOptPanel
                        key={startGeom?.xyz ?? locked?.xyz ?? structure?.xyz}
                        xyz={(startGeom?.xyz ?? locked?.xyz ?? structure?.xyz)!}
                        smiles={startGeom ? undefined : locked?.smiles}
                        charge={startGeom?.charge ?? structure?.charge ?? 0}
                        mult={startGeom?.mult ?? structure?.mult ?? 1}
                        label={startGeom?.label ?? (locked ? 'the locked 3D geometry' : 'the drawn structure (RDKit/MMFF 3D): pick a conformer first for a real minimum')}
                        gxtb={!!avail.data?.gxtb}
                      />
                    </Box>
                  )}
                  {result?.xtb && (
                    <Stack gap={4} mt="md">
                      <Copyable label="xtb command" value={result.xtb} />
                      <Copyable label="CREST command" value={result.crest ?? ''} />
                    </Stack>
                  )}
                </Grid.Col>
                <Grid.Col span={{ base: 12, md: 6 }}>
                  {structure
                    ? <RotationBarrier molfile={structure.molfile} xtbAvailable={availFlags.xtb} external={scanShown} locked={locked} />
                    : <Text size="sm" c="dimmed">Rotational barriers need a drawn structure.</Text>}
                </Grid.Col>
              </Grid>
            ) : needStructure('Finding conformations')}
          </Tabs.Panel>

          <Tabs.Panel value="finder" pt="md">
            {seen.has('finder') && <TsFinder key={locked?.smiles ?? 'none'} locked={locked} />}
          </Tabs.Panel>

          <Tabs.Panel value="excited" pt="md">
            <Text size="sm" c="dimmed" mb="sm">Photocatalysis: redox potentials and triplet energy (excited-state potentials), UV-Vis and emission (sTDA), bond dissociation energies.</Text>
            {!seen.has('excited') ? null : structure ? <PropertiesPanel key={`${structure.xyz}|${structure.charge}|${structure.mult}`} molfile={structure.molfile} xyz={structure.xyz} charge={structure.charge} mult={structure.mult} locked={locked} /> : needStructure('A property')}
          </Tabs.Panel>

          <Tabs.Panel value="dft" pt="md">
            {!seen.has('dft') ? null : structure || startGeom ? (
              <Stack>
                <Text size="sm" c="dimmed">From {startGeom ? <b>{startGeom.label}</b> : 'the drawn structure (RDKit/MMFF 3D)'}. Every finished calculation has the same panel for its optimised geometry (Your calculations → open it).</Text>
                <DftInput key={`${startGeom?.xyz ?? structure!.xyz}|${startGeom?.charge ?? structure!.charge}|${startGeom?.mult ?? structure!.mult}`} xyz={startGeom?.xyz ?? structure!.xyz} charge={startGeom?.charge ?? structure!.charge} mult={startGeom?.mult ?? structure!.mult} title={startGeom?.label ?? m?.formula ?? 'structure'} />
                {structure && !startGeom && (
                  <SimpleGrid cols={{ base: 1, md: 2 }}>
                    <FileBlock name={`${m!.formula}.xyz`} text={structure.xyz} />
                    <FileBlock name={`${m!.formula}.sdf`} text={result?.sdf3d ?? ''} />
                  </SimpleGrid>
                )}
              </Stack>
            ) : needStructure('A DFT input')}
          </Tabs.Panel>

          <Tabs.Panel value="view" pt="md">
            {seen.has('view') && <ViewOutputs />}
          </Tabs.Panel>

          <Tabs.Panel value="methods" pt="md">
            {seen.has('methods') && <MethodsSettings />}
          </Tabs.Panel>

          <Tabs.Panel value="jobs" pt="md">
            {seen.has('jobs') && <JobsPanel
              onUseGeometry={(xyz, label, c, mu) => {
                setStartGeom({ xyz, label, charge: c, mult: mu })
                setCalcTab('conf')
                notifyOk('Geometry ready: build the next workflow, or prepare a DFT input')
              }}
              onShowCurve={(r) => { setScanShown(r); setCalcTab('conf') }}
            />}
          </Tabs.Panel>
        </Tabs>
      </Card>
    </Stack>
  )
}
