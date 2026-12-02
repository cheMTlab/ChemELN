/** Interactive 3D view of an XYZ geometry (3Dmol.js): rotate, zoom, click atoms. */
import { Box, Group, Loader, SegmentedControl, Switch, Text } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'

type Viewer = {
  clear: () => void
  addModel: (data: string, format: string) => { setClickable: (sel: object, on: boolean, cb: (atom: { serial: number; index: number }) => void) => void }
  setStyle: (sel: object, style: object) => void
  addLabel: (text: string, opts: object) => void
  removeAllLabels: () => void
  zoomTo: () => void
  render: () => void
  resize: () => void
  setBackgroundColor: (c: string, a?: number) => void
}

export type AtomColour = { index: number; colour: string; radius?: number }

export default function Viewer3D({ xyz, highlight = [], colours = [], onPick, height = 300, labels: labelsDefault = false }: {
  xyz: string
  highlight?: number[]
  colours?: AtomColour[]
  onPick?: (index: number) => void
  height?: number
  labels?: boolean
}) {
  const host = useRef<HTMLDivElement>(null)
  const viewer = useRef<Viewer | null>(null)
  const [ready, setReady] = useState(false)
  const [labels, setLabels] = useState(labelsDefault)
  const [style, setStyle] = useState('ball')
  const pick = useRef(onPick)
  pick.current = onPick

  useEffect(() => {
    let alive = true
    import('3dmol').then((mod) => {
      if (!alive || !host.current) return
      const lib = (mod as unknown as { createViewer: (el: HTMLElement, o: object) => Viewer }).createViewer
        ? (mod as unknown as { createViewer: (el: HTMLElement, o: object) => Viewer })
        : ((mod as unknown as { default: { createViewer: (el: HTMLElement, o: object) => Viewer } }).default)
      viewer.current = lib.createViewer(host.current, { backgroundColor: 'white', antialias: true })
      setReady(true)
    })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    const v = viewer.current
    if (!v || !ready || !xyz) return
    v.clear()
    v.removeAllLabels()
    const model = v.addModel(xyz, 'xyz')
    const base = style === 'stick' ? { stick: { radius: 0.14, colorscheme: 'Jmol' } } : { stick: { radius: 0.12, colorscheme: 'Jmol' }, sphere: { scale: 0.25, colorscheme: 'Jmol' } }
    v.setStyle({}, base)
    for (const i of highlight) v.setStyle({ index: i }, { stick: { radius: 0.16, color: '#ff9500' }, sphere: { scale: 0.34, color: '#ff9500' } })
    for (const c of colours) v.setStyle({ index: c.index }, { stick: { radius: 0.12, colorscheme: 'Jmol' }, sphere: { radius: c.radius ?? 0.45, color: c.colour, opacity: 0.85 } })
    if (labels) {
      const lines = xyz.trim().split('\n').slice(2)
      lines.forEach((l, i) => {
        const p = l.trim().split(/\s+/)
        if (p.length < 4) return
        v.addLabel(String(i + 1), { position: { x: +p[1], y: +p[2], z: +p[3] }, fontSize: 11, fontColor: 'black', backgroundColor: 'white', backgroundOpacity: 0.7, borderThickness: 0, inFront: true, showBackground: true })
      })
    }
    if (pick.current) model.setClickable({}, true, (atom) => pick.current?.(atom.index ?? atom.serial))
    v.zoomTo()
    v.render()
  }, [xyz, ready, labels, style, JSON.stringify(highlight), JSON.stringify(colours)]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Box>
      <Box pos="relative" h={height} style={{ border: '1px solid var(--ct-line)', borderRadius: 12, overflow: 'hidden' }}>
        {!ready && <Group justify="center" pos="absolute" inset={0}><Loader size="sm" /></Group>}
        <div ref={host} style={{ width: '100%', height: '100%', position: 'relative' }} />
      </Box>
      <Group justify="space-between" mt={4} gap="xs">
        <Text size="10px" c="dimmed">Drag to rotate · scroll to zoom{onPick ? ' · click an atom to pick it' : ''}</Text>
        <Group gap="xs">
          <SegmentedControl size="xs" value={style} onChange={setStyle} data={[{ value: 'ball', label: 'Ball & stick' }, { value: 'stick', label: 'Sticks' }]} />
          <Switch size="xs" label="Numbers" checked={labels} onChange={(e) => setLabels(e.currentTarget.checked)} />
        </Group>
      </Group>
    </Box>
  )
}
