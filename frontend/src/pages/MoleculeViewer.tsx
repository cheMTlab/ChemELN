/** 3D viewer page: draw in the structure editor and see it in 3D as you draw, keep copies,
 * and import any structure or cube file next to it (same stage and commands as the full-page
 * viewer in the studio). */
import { Badge, Box, Button, Card, Grid, Group, Stack, Switch, Text, TextInput, Title } from '@mantine/core'
import { IconCopy, IconCube, IconSearch } from '@tabler/icons-react'
import { useMutation } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { post } from '../api/client'
import type { StudioResult } from '../api/modules'
import { createEditor, registerDefaultEditors, type StructureEditor } from '../chem/editor'
import { attachChemPaste, PICTURE_HINT } from '../chem/paste'
import { useApp } from '../components/context'
import { notifyError } from '../components/pickers'
import { Stage, type StageModel } from './studio/MolStage'

/** Number of atoms in a molfile (V2000 or V3000), 0 for an empty drawing. */
function atomCount(mol: string): number {
  const v3 = mol.match(/M {2}V30 COUNTS (\d+)/)
  if (v3) return Number(v3[1])
  return Number(mol.split('\n')[3]?.slice(0, 3)) || 0
}

export default function MoleculeViewer() {
  const { config } = useApp()
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  const editor = useRef<StructureEditor | null>(null)
  const [ready, setReady] = useState(false)
  const [auto, setAuto] = useState(true)
  const [live, setLive] = useState<StageModel | null>(null)
  const [extra, setExtra] = useState<(StageModel & { key: string })[]>([])
  const [text, setText] = useState('')
  const [problem, setProblem] = useState('')
  const last = useRef('')
  const busy = useRef(false)

  useEffect(() => {
    if (!host) return
    let cancelled = false
    registerDefaultEditors()
    createEditor(config.structure_editor, host)
      .then((ed) => {
        if (cancelled) return ed.destroy()
        editor.current = ed
        setReady(true)
      })
      .catch(() => setReady(false))
    return () => { cancelled = true; editor.current?.destroy(); editor.current = null }
  }, [host, config.structure_editor])

  const build = useMutation({
    mutationFn: ({ structure }: { structure: string; fromText?: boolean }) =>
      post<StudioResult>('/api/chem/studio/', { structure, outputs: ['ids', 'xyz'] }),
    onMutate: () => { busy.current = true },
    onSettled: () => { busy.current = false },
    onSuccess: async (r, v) => {
      setProblem('')
      const m = r.molecules[0]
      const data = r.sdf3d || r.xyz
      if (!data) return
      setLive({ name: m?.formula || 'drawing', data, format: r.sdf3d ? 'sdf' : 'xyz' })
      if (v.fromText && m && editor.current) {
        try {
          await editor.current.setMolfile(m.molfile)
          last.current = await editor.current.getMolfile()
        } catch { /* drawing stays */ }
      }
    },
    onError: (e, v) => { if (v.fromText) notifyError(e); else setProblem((e as Error).message) },
  })

  // follow the drawing: a new 3D structure shortly after each change
  useEffect(() => {
    if (!auto || !ready) return
    const t = setInterval(async () => {
      const ed = editor.current
      if (!ed || busy.current) return
      let mol = ''
      try { mol = await ed.getMolfile() } catch { return }
      if (mol === last.current) return
      last.current = mol
      if (!atomCount(mol)) { setLive(null); setProblem(''); return }
      build.mutate({ structure: mol })
    }, 1200)
    return () => clearInterval(t)
  }, [auto, ready]) // eslint-disable-line react-hooks/exhaustive-deps

  // ChemDraw paste straight into the editor area
  useEffect(() => {
    if (!host || !ready) return
    return attachChemPaste(host, (t) => build.mutate({ structure: t, fromText: true }), () => notifyError(new Error(PICTURE_HINT)))
  }, [host, ready]) // eslint-disable-line react-hooks/exhaustive-deps

  const showNow = async () => {
    const mol = await editor.current?.getMolfile()
    if (mol && atomCount(mol)) { last.current = mol; build.mutate({ structure: mol }) }
  }

  return (
    <Stack gap="md">
      <Group justify="space-between" align="end">
        <div>
          <Title order={1} fz={32}>3D viewer</Title>
          <Text c="dimmed">Draw a molecule and see it in 3D as you draw, or open structures and cube files (pdb, mmCIF, sdf, mol2, xyz, cube…). Type <b>help</b> in the command line for the commands.</Text>
        </div>
      </Group>
      <Grid gutter="md">
        <Grid.Col span={{ base: 12, lg: 4 }}>
          <Card padding="sm">
            <Stack gap="xs">
              <form onSubmit={(e) => { e.preventDefault(); if (text.trim()) build.mutate({ structure: text.trim(), fromText: true }) }}>
                <TextInput leftSection={<IconSearch size={16} />} placeholder="SMILES, name or CAS, then Enter" value={text} onChange={(e) => setText(e.currentTarget.value)} />
              </form>
              <Box ref={setHost} h={420} style={{ position: 'relative', border: '1px solid var(--ct-line)', borderRadius: 12, overflow: 'hidden' }} />
              <Group justify="space-between" wrap="wrap" gap="xs">
                <Switch size="sm" label="Update the 3D as I draw" checked={auto} onChange={(e) => setAuto(e.currentTarget.checked)} />
                {build.isPending && <Badge variant="light" color="blue">building 3D…</Badge>}
              </Group>
              <Group gap="xs">
                {!auto && <Button size="xs" leftSection={<IconCube size={14} />} onClick={showNow} disabled={!ready}>Show in 3D</Button>}
                <Button size="xs" variant="light" leftSection={<IconCopy size={14} />} disabled={!live}
                  onClick={() => live && setExtra((x) => [...x, { ...live, name: `${live.name} (copy ${x.length + 1})`, key: crypto.randomUUID() }])}>
                  Keep a copy as a separate model
                </Button>
              </Group>
              {problem && <Text size="xs" c="orange">{problem}</Text>}
              <Text size="xs" c="dimmed">3D from RDKit (ETKDG + MMFF), the same as the studio. The drawn structure is the <b>live</b> model; copies stay when you change the drawing, so you can compare conformers, isomers or a ligand next to its protein.</Text>
            </Stack>
          </Card>
        </Grid.Col>
        <Grid.Col span={{ base: 12, lg: 8 }}>
          <Card padding="sm" style={{ height: 'calc(100vh - 170px)', minHeight: 560, display: 'flex' }}>
            <Stage title="3D viewer" models={[]} volumes={[]} live={live} extra={extra} />
          </Card>
        </Grid.Col>
      </Grid>
    </Stack>
  )
}
