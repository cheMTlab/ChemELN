/** 3D viewer page: draw in the structure editor and see it in 3D as you draw, keep copies,
 * and import any structure or cube file next to it (same stage and commands as the full-page
 * viewer in the studio). */
import { Badge, Box, Button, Card, Group, Stack, Switch, Text, TextInput, Title, Tooltip } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { IconCopy, IconCube, IconMaximize, IconMinimize, IconSearch } from '@tabler/icons-react'
import { useMutation } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { post } from '../api/client'
import type { StudioResult } from '../api/modules'
import { createEditor, registerDefaultEditors, type StructureEditor } from '../chem/editor'
import { addToDrawing, attachChemPaste, PICTURE_HINT } from '../chem/paste'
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
    onSuccess: async (r) => {
      setProblem('')
      const m = r.molecules[0]
      const data = r.sdf3d || r.xyz
      if (!data) return
      setLive({ name: m?.formula || 'drawing', data, format: r.sdf3d ? 'sdf' : 'xyz' })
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
    // the pasted structure joins the drawing (never replaces it); the 3D view follows the whole
    return attachChemPaste(
      host,
      async (t) => {
        try {
          const r = await post<StudioResult>('/api/chem/studio/', { structure: t, outputs: ['ids'] })
          const ed = editor.current
          if (!ed || !r.molecules[0]) return
          const all = await addToDrawing(ed, r.molecules[0].molfile)
          last.current = all
          build.mutate({ structure: all, fromText: true })
        } catch (e) {
          notifyError(e)
        }
      },
      () => notifyError(new Error(PICTURE_HINT)),
    )
  }, [host, ready]) // eslint-disable-line react-hooks/exhaustive-deps

  const showNow = async () => {
    const mol = await editor.current?.getMolfile()
    if (mol && atomCount(mol)) { last.current = mol; build.mutate({ structure: mol }) }
  }

  // layout: editor | divider | 3D, sizes remembered; full-window mode keeps the same tree
  const wide = useMediaQuery('(min-width: 62em)') ?? true
  const row = useRef<HTMLDivElement>(null)
  const [leftW, setLeftW] = useState(() => Number(localStorage.getItem('ct-viewer-left')) || 560)
  const [edH, setEdH] = useState(() => Number(localStorage.getItem('ct-viewer-height')) || 480)
  const [full, setFull] = useState(false)
  const relayout = () => window.dispatchEvent(new Event('resize'))
  const drag = (axis: 'x' | 'y') => (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    const box = row.current?.getBoundingClientRect()
    const top = host?.getBoundingClientRect().top ?? 0
    let last = 0
    const move = (ev: PointerEvent) => {
      if (!box) return
      if (axis === 'x') setLeftW(Math.round(Math.min(box.width - 380, Math.max(300, ev.clientX - box.left))))
      else setEdH(Math.round(Math.min(1400, Math.max(260, ev.clientY - top))))
      if (ev.timeStamp - last > 120) { last = ev.timeStamp; relayout() }
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      relayout()
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
  }
  useEffect(() => { localStorage.setItem('ct-viewer-left', String(leftW)); localStorage.setItem('ct-viewer-height', String(edH)) }, [leftW, edH])
  useEffect(() => {
    const t = setTimeout(relayout, 50)
    if (!full) return () => clearTimeout(t)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !host?.contains(e.target as Node)) setFull(false) }
    window.addEventListener('keydown', esc)
    return () => { clearTimeout(t); document.body.style.overflow = prev; window.removeEventListener('keydown', esc) }
  }, [full]) // eslint-disable-line react-hooks/exhaustive-deps

  const border = { border: '1px solid var(--ct-line)', borderRadius: 12, overflow: 'hidden', position: 'relative' as const }
  const handle = (axis: 'x' | 'y') => (
    <Tooltip label={axis === 'x' ? 'Drag to resize · double-click to reset' : 'Drag to change the height'} openDelay={600}>
      <Box
        onPointerDown={drag(axis)}
        onDoubleClick={() => { if (axis === 'x') setLeftW(560); else setEdH(480); setTimeout(relayout, 0) }}
        style={{ flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', touchAction: 'none', userSelect: 'none',
          ...(axis === 'x' ? { width: 14, cursor: 'col-resize' } : { height: 14, cursor: 'row-resize' }) }}
      >
        <Box style={{ background: 'var(--mantine-color-gray-4)', borderRadius: 4, ...(axis === 'x' ? { width: 4, height: 48 } : { height: 4, width: 48 }) }} />
      </Box>
    </Tooltip>
  )

  return (
    <Stack gap="md">
      {!full && (
        <div>
          <Title order={1} fz={32}>3D viewer</Title>
          <Text c="dimmed">Draw a molecule and see it in 3D as you draw, or open structures and cube files (pdb, mmCIF, sdf, mol2, xyz, cube…). Drag the bar between the two to resize them. Type <b>help</b> in the command line for the commands.</Text>
        </div>
      )}
      <Box style={full
        ? { position: 'fixed', inset: 0, zIndex: 300, background: 'var(--mantine-color-body)', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }
        : { display: 'flex', flexDirection: 'column', gap: 8 }}>
        <Group gap="xs" wrap="wrap">
          <form style={{ flex: '1 1 260px', maxWidth: 420 }} onSubmit={(e) => { e.preventDefault(); if (text.trim()) build.mutate({ structure: text.trim(), fromText: true }) }}>
            <TextInput size="xs" leftSection={<IconSearch size={14} />} placeholder="SMILES, name or CAS, then Enter" value={text} onChange={(e) => setText(e.currentTarget.value)} />
          </form>
          <Switch size="xs" label="Update the 3D as I draw" checked={auto} onChange={(e) => setAuto(e.currentTarget.checked)} />
          {!auto && <Button size="xs" leftSection={<IconCube size={14} />} onClick={showNow} disabled={!ready}>Show in 3D</Button>}
          <Button size="xs" variant="light" leftSection={<IconCopy size={14} />} disabled={!live}
            onClick={() => live && setExtra((x) => [...x, { ...live, name: `${live.name} (copy ${x.length + 1})`, key: crypto.randomUUID() }])}>
            Keep a copy as a separate model
          </Button>
          {build.isPending && <Badge variant="light" color="blue">building 3D…</Badge>}
          {problem && <Text size="xs" c="orange" style={{ flex: '1 1 200px' }} lineClamp={1} title={problem}>{problem}</Text>}
          <Button size="xs" variant={full ? 'filled' : 'default'} ml="auto" leftSection={full ? <IconMinimize size={14} /> : <IconMaximize size={14} />} onClick={() => setFull((f) => !f)}>
            {full ? 'Exit full window (Esc)' : 'Full window'}
          </Button>
        </Group>
        <Box ref={row} style={{
          display: 'flex', flexDirection: wide ? 'row' : 'column', minHeight: 0,
          ...(full ? { flex: 1 } : wide ? { height: 'calc(100vh - 210px)', minHeight: 560 } : {}),
        }}>
          <Box style={{ width: wide ? leftW : '100%', flexShrink: 0, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <Box ref={setHost} style={{ ...border, ...(wide ? { flex: 1, minHeight: 0 } : { height: edH }) }} />
          </Box>
          {handle(wide ? 'x' : 'y')}
          <Card padding="sm" style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', ...(wide ? {} : { height: full ? undefined : 640 }) }}>
            <Stage title="3D viewer" models={[]} volumes={[]} live={live} extra={extra} />
          </Card>
        </Box>
        {!full && <Text size="xs" c="dimmed">3D from RDKit (ETKDG + MMFF), the same as the studio. The drawn structure is the <b>live</b> model; copies stay when you change the drawing, so you can compare conformers, isomers or a ligand next to its protein.</Text>}
      </Box>
    </Stack>
  )
}
