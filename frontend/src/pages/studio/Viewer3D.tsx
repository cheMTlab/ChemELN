/** Interactive 3D view of an XYZ geometry (3Dmol.js): rotate, zoom, click atoms. */
import { ActionIcon, Badge, Box, Button, Group, Loader, Menu, Modal, ScrollArea, SegmentedControl, Slider, Switch, Text, Tooltip } from '@mantine/core'
import { IconDownload, IconMaximize } from '@tabler/icons-react'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'

import { api } from '../../api/client'
import { saveFile } from '../../components/exporting'
import { disposeViewer, downloadChimerax, downloadDataUrl, load3Dmol, safeName } from './molio'
import { type NormalMode, parseG98Modes, xyzWithMode } from './xyz'

type Model = {
  setClickable: (sel: object, on: boolean, cb: (atom: { serial: number; index: number }) => void) => void
  vibrate: (frames: number, amplitude: number, bothWays?: boolean, arrowSpec?: object) => void
}
type Viewer = {
  clear: () => void
  addModel: (data: string, format: string) => Model
  animate: (o: object) => void
  stopAnimate: () => void
  addVolumetricData: (data: string, format: string, spec: object) => unknown
  setStyle: (sel: object, style: object) => void
  addLabel: (text: string, opts: object) => void
  removeAllLabels: () => void
  zoomTo: () => void
  render: () => void
  resize: () => void
  setBackgroundColor: (c: string, a?: number) => void
  pngURI: () => string
}

const MolStage = lazy(() => import('./MolStage'))

/** The XYZ with these positions, or null when they are the same (or do not fit). */
export function movedXyz(xyz: string, pos: [number, number, number][]): string | null {
  const lines = xyz.replace(/\s+$/, '').split(/\r?\n/)
  const atoms = lines.slice(2)
  if (atoms.length !== pos.length) return null
  let moved = false
  const out = atoms.map((l, i) => {
    const p = l.trim().split(/\s+/)
    if (pos[i].some((x, k) => Math.abs(x - Number(p[k + 1])) > 1e-3)) moved = true
    return `${p[0]} ${pos[i].map((x) => x.toFixed(6)).join(' ')}`
  })
  return moved ? `${[lines[0], lines[1], ...out].join('\n')}\n` : null
}

export type AtomColour = { index: number; colour: string; radius?: number }

/** "350i cm⁻¹" or "1650 cm⁻¹". */
export const freqLabel = (f: number, digits = 0) => `${f < 0 ? `${Math.abs(f).toFixed(digits)}i` : f.toFixed(digits)} cm⁻¹`

/** The frequency of the vibrating mode, on the 3D view. */
function FreqTag({ mode, index, big }: { mode: NormalMode; index?: number; big?: boolean }) {
  return (
    <Box pos="absolute" top={big ? 10 : 6} left={big ? 10 : 6} style={{ zIndex: 2, pointerEvents: 'none' }}>
      <Badge size={big ? 'xl' : 'md'} radius="sm" variant="filled" color={mode.freq < 0 ? 'red' : 'dark'} style={{ textTransform: 'none', opacity: 0.88 }}>
        {index != null ? `Mode ${index + 1} · ` : ''}{freqLabel(mode.freq, big ? 1 : 0)}{mode.freq < 0 ? ' · imaginary' : ''}{big && mode.ir != null ? ` · IR ${mode.ir.toFixed(1)} km/mol` : ''}
      </Badge>
    </Box>
  )
}

/** Every mode as a button (imaginary ones in red). */
function ModeChips({ modes, k, onPick, max = 40 }: { modes: NormalMode[]; k: number; onPick: (i: number) => void; max?: number }) {
  return (
    <Group gap={4}>
      {modes.slice(0, max).map((x, i) => (
        <Box key={i} component="button" onClick={() => onPick(i)} title={x.ir != null ? `IR ${x.ir.toFixed(1)} km/mol` : undefined} style={{
          border: `1px solid ${x.freq < 0 ? '#ff3b30' : '#d2d2d7'}`, background: i === k ? (x.freq < 0 ? '#ff3b30' : '#1d1d1f') : 'white',
          color: i === k ? 'white' : x.freq < 0 ? '#ff3b30' : '#1d1d1f', borderRadius: 999, padding: '1px 8px', fontSize: 11,
          fontFamily: 'ui-monospace, Menlo, monospace', cursor: 'pointer',
        }}>{x.freq < 0 ? `${Math.abs(x.freq).toFixed(0)}i` : x.freq.toFixed(0)}</Box>
      ))}
      {modes.length > max && <Text size="xs" c="dimmed">+{modes.length - max}</Text>}
    </Group>
  )
}

/** Full-page vibrations: a large view of the chosen mode, every frequency to pick from. */
function VibrationStage({ opened, onClose, xyz, modes, k, onPick, name, onStage }: {
  opened: boolean; onClose: () => void; xyz: string; modes: NormalMode[]; k: number; onPick: (i: number) => void; name: string; onStage: () => void
}) {
  const m = modes[Math.min(k, modes.length - 1)]
  const h = typeof window === 'undefined' ? 600 : Math.max(320, window.innerHeight - 260)
  return (
    <Modal opened={opened} onClose={onClose} title={`${name}: vibrations`} size="calc(100vw - 48px)" centered padding="sm" radius="lg">
      <ScrollArea.Autosize mah={110} mb="xs"><ModeChips modes={modes} k={k} onPick={onPick} max={400} /></ScrollArea.Autosize>
      {m && <Viewer3D xyz={xyz} mode={m} modeIndex={k} bigTag height={h} name={`${name} mode ${k + 1}`} tools={false} />}
      <Group justify="space-between" mt={4}>
        <Text size="xs" c="dimmed">{modes.filter((x) => x.freq < 0).length} imaginary of {modes.length} modes{m?.freq < 0 ? ' · the imaginary mode is the motion along the reaction coordinate' : ''}</Text>
        <Button size="xs" variant="default" onClick={onStage}>Open in the molecule stage (commands, surfaces)</Button>
      </Group>
    </Modal>
  )
}

export default function Viewer3D({ xyz, highlight = [], colours = [], onPick, height = 300, labels: labelsDefault = false, mode, modes, modeIndex, onMode, bigTag = false, volume, name = 'molecule', tools = true, onEdit }: {
  xyz: string
  /** animate this normal mode (displacements per atom) */
  mode?: NormalMode | null
  /** all the modes: the full-page view then shows them all, to pick from */
  modes?: NormalMode[]
  modeIndex?: number
  onMode?: (i: number) => void
  bigTag?: boolean
  /** isosurfaces from a Gaussian cube: ± lobes for orbitals and spin density */
  volume?: { cube: string; iso: number; signed: boolean } | null
  highlight?: number[]
  colours?: AtomColour[]
  onPick?: (index: number) => void
  height?: number
  labels?: boolean
  /** file name for exports and the title of the full-page viewer */
  name?: string
  /** expand / export buttons */
  tools?: boolean
  /** molecules moved or turned in the full-page viewer: the new geometry (same atoms, same order) */
  onEdit?: (xyz: string) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const viewer = useRef<Viewer | null>(null)
  const [ready, setReady] = useState(false)
  const [labels, setLabels] = useState(labelsDefault)
  const [style, setStyle] = useState('ball')
  const [amp, setAmp] = useState(1)
  const [arrows, setArrows] = useState(true)
  const [stage, setStage] = useState(false)
  const [vib, setVib] = useState(false)
  const pick = useRef(onPick)
  pick.current = onPick

  useEffect(() => {
    let alive = true
    const el = host.current
    load3Dmol().then((lib) => {
      if (!alive || !el) return
      viewer.current = lib.createViewer(el, { backgroundColor: 'white', antialias: true }) as Viewer
      setReady(true)
    })
    // pause vibrations while scrolled out of sight, and give the WebGL context back on close
    const io = new IntersectionObserver(([e]) => {
      const v = viewer.current
      if (!v || !mode) return
      if (e.isIntersecting) v.animate({ loop: 'backAndForth', interval: 45 })
      else v.stopAnimate()
    })
    if (el) io.observe(el)
    return () => { alive = false; io.disconnect(); disposeViewer(viewer.current, el); viewer.current = null }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const v = viewer.current
    if (!v || !ready || !xyz) return
    v.stopAnimate()
    v.clear()
    v.removeAllLabels()
    const model = v.addModel(mode ? xyzWithMode(xyz, mode) : xyz, 'xyz')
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
    if (volume?.cube) {
      v.addVolumetricData(volume.cube, 'cube', { isoval: volume.iso, color: '#0071e3', opacity: 0.8, smoothness: 2 })
      if (volume.signed) v.addVolumetricData(volume.cube, 'cube', { isoval: -volume.iso, color: '#ff3b30', opacity: 0.8, smoothness: 2 })
    }
    if (mode) {
      model.vibrate(12, amp, true, arrows ? { color: '#ff3b30', radius: 0.06 } : undefined)
      v.animate({ loop: 'backAndForth', interval: 45 })
    }
    v.render()
  }, [xyz, ready, labels, style, amp, arrows, mode, volume?.cube, volume?.iso, JSON.stringify(highlight), JSON.stringify(colours)]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Box>
      <Box pos="relative" h={height} style={{ border: '1px solid var(--ct-line)', borderRadius: 12, overflow: 'hidden' }}>
        {!ready && <Group justify="center" pos="absolute" inset={0}><Loader size="sm" /></Group>}
        <div ref={host} style={{ width: '100%', height: '100%', position: 'relative' }} />
        {ready && mode && <FreqTag mode={mode} index={modeIndex} big={bigTag} />}
        {tools && ready && (
          <Group gap={2} pos="absolute" top={6} right={6} style={{ zIndex: 2 }}>
            <Tooltip label={modes?.length ? "Full-page view of the vibrations (every frequency)" : "Open the full-page viewer (commands, import, surfaces)"}><ActionIcon size="sm" variant="default" onClick={() => (modes?.length ? setVib(true) : setStage(true))} aria-label="Full-page viewer"><IconMaximize size={13} /></ActionIcon></Tooltip>
            <Menu position="bottom-end" withinPortal>
              <Menu.Target><ActionIcon size="sm" variant="default" aria-label="Export"><IconDownload size={13} /></ActionIcon></Menu.Target>
              <Menu.Dropdown>
                <Menu.Item onClick={() => viewer.current && downloadDataUrl(viewer.current.pngURI(), `${safeName(name)}.png`)}>Picture (PNG)</Menu.Item>
                <Menu.Item onClick={() => downloadChimerax(name, [{ name, data: xyz, format: 'xyz' }], volume?.cube ? [{ name: `${name} surface`, cube: volume.cube, iso: volume.iso, signed: volume.signed }] : [])}>ChimeraX (structure{volume?.cube ? ' + cube' : ''} + script)</Menu.Item>
                <Menu.Item onClick={() => saveFile(`${safeName(name)}.xyz`, xyz, 'chemical/x-xyz')}>Structure (.xyz)</Menu.Item>
                {volume?.cube && <Menu.Item onClick={() => saveFile(`${safeName(name)}.cube`, volume.cube, 'chemical/x-cube')}>Cube file (.cube)</Menu.Item>}
              </Menu.Dropdown>
            </Menu>
          </Group>
        )}
      </Box>
      {vib && modes && (
        <VibrationStage opened={vib} onClose={() => setVib(false)} xyz={xyz} modes={modes} k={modeIndex ?? 0} onPick={(i) => onMode?.(i)} name={name}
          onStage={() => { setVib(false); setStage(true) }} />
      )}
      {stage && (
        <Suspense fallback={null}>
          <MolStage opened={stage} onClose={() => setStage(false)} title={name} models={[{ name, data: xyz, format: 'xyz' }]}
            onEdit={onEdit && ((pos) => { const next = movedXyz(xyz, pos); if (next) onEdit(next) })}
            volumes={volume?.cube ? [{ name: `${name} surface`, cube: volume.cube, iso: volume.iso, signed: volume.signed }] : []} />
        </Suspense>
      )}
      <Group justify="space-between" mt={4} gap="xs">
        <Text size="10px" c="dimmed">Drag to rotate · scroll to zoom{onPick ? ' · click an atom to pick it' : ''}</Text>
        <Group gap="xs">
          {mode && <SegmentedControl size="xs" value={String(amp)} onChange={(x) => setAmp(Number(x))} data={[{ value: '0.5', label: 'small' }, { value: '1', label: 'normal' }, { value: '2', label: 'large' }]} />}
          {mode && <Switch size="xs" label="Arrows" checked={arrows} onChange={(e) => setArrows(e.currentTarget.checked)} />}
          <SegmentedControl size="xs" value={style} onChange={setStyle} data={[{ value: 'ball', label: 'Ball & stick' }, { value: 'stick', label: 'Sticks' }]} />
          <Switch size="xs" label="Numbers" checked={labels} onChange={(e) => setLabels(e.currentTarget.checked)} />
        </Group>
      </Group>
    </Box>
  )
}


/** Frequencies as buttons; the chosen mode vibrates in 3D (imaginary modes in red). */
export function ModeViewer({ xyz, g98, height = 300, name = 'vibration' }: { xyz: string; g98: string; height?: number; name?: string }) {
  const modes = parseG98Modes(g98)
  const first = Math.max(0, modes.findIndex((m) => m.freq < 0))
  const [k, setK] = useState(first)
  if (!modes.length) return null
  const m = modes[Math.min(k, modes.length - 1)]
  return (
    <Box>
      <Box mb={6}><ModeChips modes={modes} k={k} onPick={setK} /></Box>
      <Text size="xs" mb={4}>
        Mode {k + 1}: <b>{m.freq < 0 ? `${Math.abs(m.freq).toFixed(1)}i` : m.freq.toFixed(1)} cm⁻¹</b>
        {m.ir != null && ` · IR ${m.ir.toFixed(1)} km/mol`}
        {m.freq < 0 && ' · imaginary: the motion along the reaction coordinate'}
      </Text>
      <Viewer3D xyz={xyz} mode={m} modes={modes} modeIndex={k} onMode={setK} height={height} name={name} />
    </Box>
  )
}


type CubeResult = { cube: string; label: string; signed: boolean; nfod?: number | null; frontier?: { homo: number; lumo: number; gap_ev?: number; levels: { index: number; ev: number; occ: number }[] } }

/** HOMO/LUMO and neighbours, density, spin density and FOD of a finished job as isosurfaces. */
export function OrbitalPanel({ jobId, xyz, multiplicity }: { jobId: string; xyz: string; multiplicity: number }) {
  const [what, setWhat] = useState<string | null>(null)
  const [iso, setIso] = useState(0.05)
  const [isoLive, setIsoLive] = useState(0.05)
  const q = useQuery({
    queryKey: ['cube', jobId, what],
    queryFn: () => api<CubeResult>(`/api/compute-jobs/${jobId}/cube/?what=${encodeURIComponent(what!)}`),
    enabled: !!what,
    staleTime: Infinity,
  })
  const options = [
    { value: 'homo-1', label: 'HOMO−1' }, { value: 'homo', label: 'HOMO' }, { value: 'lumo', label: 'LUMO' }, { value: 'lumo+1', label: 'LUMO+1' },
    ...(multiplicity > 1 ? [{ value: 'spin', label: 'Spin density' }] : []),
    { value: 'fod', label: 'FOD (diradical character)' }, { value: 'density', label: 'Density' },
  ]
  const defaultIso = (w: string) => (w === 'density' ? 0.05 : w === 'fod' ? 0.005 : w === 'spin' ? 0.004 : 0.05)
  const fr = q.data?.frontier
  return (
    <Box>
      <Group justify="space-between" mb={6} wrap="wrap" gap="xs">
        <Text fw={600} size="sm">Orbitals and densities</Text>
        <Group gap={4}>
          {options.map((o) => (
            <Box key={o.value} component="button" onClick={() => { setWhat(o.value); setIso(defaultIso(o.value)); setIsoLive(defaultIso(o.value)) }} style={{
              border: '1px solid #d2d2d7', borderRadius: 999, padding: '2px 10px', fontSize: 12, cursor: 'pointer',
              background: what === o.value ? '#1d1d1f' : 'white', color: what === o.value ? 'white' : '#1d1d1f',
            }}>{o.label}</Box>
          ))}
        </Group>
      </Group>
      {!what && <Text size="xs" c="dimmed">Pick an orbital or a density: a quick xtb single point on this geometry writes the orbitals, evaluated on a grid and drawn as isosurfaces (blue +, red −).</Text>}
      {q.isFetching && <Group gap="xs"><Loader size="xs" /><Text size="xs" c="dimmed">Computing the grid…</Text></Group>}
      {q.isError && <Text size="xs" c="red">{(q.error as Error).message}</Text>}
      {q.data && (
        <>
          <Group justify="space-between" mb={4} wrap="wrap">
            <Text size="xs" fw={600}>{q.data.label}{q.data.nfod != null ? ` · N_FOD = ${q.data.nfod.toFixed(3)}` : ''}</Text>
            <Group gap={6} w={260}>
              <Text size="xs" c="dimmed">isovalue</Text>
              <Slider style={{ flex: 1 }} size="xs" min={0.001} max={0.15} step={0.001} value={isoLive} onChange={setIsoLive} onChangeEnd={setIso} label={(v) => v.toFixed(3)} />
            </Group>
          </Group>
          <Viewer3D xyz={xyz} volume={{ cube: q.data.cube, iso, signed: q.data.signed }} height={320} name={`${q.data.label}`} />
          {fr && fr.levels.length > 0 && (
            <Group gap={6} mt={6}>
              {fr.levels.map((l) => (
                <Text key={l.index} size="10px" ff="ui-monospace, Menlo, monospace" c={l.index === fr.homo ? 'blue' : l.index === fr.lumo ? 'red' : 'dimmed'}>
                  {l.index === fr.homo ? 'HOMO ' : l.index === fr.lumo ? 'LUMO ' : ''}{l.ev.toFixed(2)} eV{l.occ > 0 && l.occ < 1.99 ? ` (occ ${l.occ.toFixed(1)})` : ''}
                </Text>
              ))}
              {fr.gap_ev != null && <Text size="10px" fw={700}>gap {fr.gap_ev.toFixed(2)} eV</Text>}
            </Group>
          )}
          {what === 'fod' && <Text size="10px" c="dimmed" mt={4}>FOD from a finite-temperature calculation (Grimme): density where electrons are strongly correlated. Large N_FOD (≳ 1) flags diradical or multireference character, where single-reference results need care.</Text>}
        </>
      )}
    </Box>
  )
}
