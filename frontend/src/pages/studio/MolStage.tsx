/** Full-page molecule viewer: a big 3D stage, a side panel to import structures and cube files
 * (pdb, mmCIF, sdf/mol, mol2, xyz, cube, pqr, gro…) and a ChimeraX-style command line with the
 * basic commands (style, color, show/hide, label, distance, surface, turn, view, save…). */
import { ActionIcon, Box, Button, Code, Divider, FileButton, Group, Menu, Modal, Paper, ScrollArea, Select, Slider, Stack, Switch, Tabs, Text, TextInput, Textarea, Tooltip, UnstyledButton } from '@mantine/core'
import { IconArrowsMove, IconAtom, IconBubble, IconCamera, IconCube, IconDots, IconDownload, IconEye, IconEyeOff, IconFileImport, IconFocusCentered, IconLayoutSidebarRight, IconList, IconPalette, IconPencil, IconRefresh, IconRotate, IconRotate360, IconTag, IconTerminal2, IconX } from '@tabler/icons-react'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'

import { type BundleModel, type BundleVolume, ACCEPT, disposeViewer, downloadChimerax, downloadDataUrl, formatOf, type GL, load3Dmol, safeName, sniff } from './molio'

export type StageModel = { name: string; data: string; format: string }
export type StageVolume = { name: string; cube: string; iso: number; signed: boolean }

type Entry = {
  id: number
  name: string
  kind: 'mol' | 'vol'
  format: string
  data: string
  visible: boolean
  model?: GL
  shapes: GL[]
  vol?: GL
  iso: number
  signed: boolean
  mesh: boolean
  colour: string
  colourNeg: string
  /** carbon colour of this model (ChimeraX-style: each structure its own) */
  carbon: string
  scheme: string | object
  /** which of the given models it came from, and (for one molecule split off it) its atoms there */
  src?: { model: number; atoms?: number[] }
}
type Rep = 'ball' | 'stick' | 'sphere' | 'line' | 'cartoon'
type AtomState = { rep: Rep; color: string | null; scheme: string | object; hidden: boolean }
type Line = { kind: 'cmd' | 'ok' | 'err'; text: string }
type Scene = { entries: Entry[]; next: number; measures: { shapes: GL[]; label: GL }[]; labels: GL[]; surfaces: { entry: number; sel: object; opacity: number; color: string }[]; bg: string; paint: number }

const WATER = ['HOH', 'WAT', 'H2O', 'DOD', 'SOL']
const ELEMENTS = new Set('H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi'.split(' '))

const HELP: [string, string][] = [
  ['open', 'pick files to import (or drop them on the stage)'],
  ['style [spec] ball|stick|sphere|line', 'how atoms are drawn'],
  ['cartoon [spec] / ~cartoon', 'ribbons for proteins'],
  ['color [spec] red|#ff9500|byelement|byhetero|rainbow|bychain', 'colour atoms'],
  ['show / hide [spec] [atoms|surfaces|models]', 'show or hide'],
  ['label [spec] / ~label', 'atom labels (element + number)'],
  ['distance @1 @5 / angle @1 @2 @3 / torsion @1 @2 @3 @4', 'measure (~distance to clear)'],
  ['surface [spec] / ~surface', 'solvent-excluded surface'],
  ['transparency [spec] 50', 'surface transparency, %'],
  ['volume [#n] level 0.03 / style mesh|surface', 'cube isosurfaces'],
  ['set bgColor black (or bg black)', 'background'],
  ['view [spec] / turn y 90 / roll / stop / zoom 1.5', 'camera'],
  ['close [#n]', 'remove models'],
  ['save name.png / save name.cxc', 'picture, or a ChimeraX bundle (zip)'],
]
const SPEC_HELP = 'Specs: #2 (model) · @5 or @3-7,9 (atom numbers, from 1) · C, N, H (element) · :12 or :ALA (residue) · /A (chain) · protein, ligand, solvent · combine: #1@5'

function rangeList(s: string): number[] {
  const out: number[] = []
  for (const part of s.split(',')) {
    const m = part.match(/^(\d+)(?:-(\d+))?$/)
    if (!m) continue
    const a = Number(m[1]), b = m[2] ? Number(m[2]) : a
    for (let k = Math.min(a, b); k <= Math.max(a, b) && out.length < 100000; k++) out.push(k)
  }
  return out
}

const isSpec = (t: string) => /^[#@:/]/.test(t) || ELEMENTS.has(t) || ['protein', 'ligand', 'solvent', 'all', 'ions'].includes(t.toLowerCase())

/** A ChimeraX-like atom spec → the models it names and a 3Dmol selection. */
function parseSpec(spec: string, entries: Entry[]): { models: Entry[]; sel: Record<string, unknown> } {
  const mols = entries.filter((e) => e.kind === 'mol')
  const sel: Record<string, unknown> = {}
  const low = spec.toLowerCase()
  if (!spec || low === 'all') return { models: mols, sel }
  if (low === 'protein') return { models: mols, sel: { hetflag: false } }
  if (low === 'ligand') return { models: mols, sel: { hetflag: true, not: { resn: WATER } } }
  if (low === 'solvent') return { models: mols, sel: { resn: WATER } }
  if (low === 'ions') return { models: mols, sel: { elem: ['Na', 'K', 'Cl', 'Mg', 'Ca', 'Zn', 'Fe', 'Mn', 'Cu', 'Co', 'Ni'] } }
  if (ELEMENTS.has(spec)) return { models: mols, sel: { elem: spec } }
  const m = spec.match(/^(?:#([\d,-]+))?(?:\/([\w,]+))?(?::([\w,-]+))?(?:@([\w,-]+))?$/)
  if (!m) throw new Error(`I don't understand the spec "${spec}". ${SPEC_HELP}`)
  let models = mols
  if (m[1]) {
    const ids = new Set(rangeList(m[1]))
    models = mols.filter((e) => ids.has(e.id))
    if (!models.length) throw new Error(`No structure #${m[1]}`)
  }
  if (m[2]) sel.chain = m[2].split(',')
  if (m[3]) {
    if (/^[\d,-]+$/.test(m[3])) sel.resi = rangeList(m[3])
    else sel.resn = m[3].toUpperCase().split(',')
  }
  if (m[4]) {
    if (/^[\d,-]+$/.test(m[4])) sel.index = rangeList(m[4]).map((n) => n - 1)
    else if (ELEMENTS.has(m[4])) sel.elem = m[4]
    else sel.atom = m[4].split(',')
  }
  return { models, sel }
}

function styleFor(c: AtomState): object {
  if (c.hidden) return {}
  const col = c.color ? { color: c.color } : { colorscheme: c.scheme }
  switch (c.rep) {
    case 'stick': return { stick: { radius: 0.15, ...col } }
    case 'sphere': return { sphere: { scale: 0.95, ...col } }
    case 'line': return { line: { linewidth: 2, ...col } }
    case 'cartoon': return { cartoon: c.color ? { color: c.color } : { color: 'spectrum' } }
    default: return { stick: { radius: 0.12, ...col }, sphere: { scale: 0.25, ...col } }
  }
}

const stateOf = (a: GL): AtomState => (a.__ct ??= { rep: 'ball', color: null, scheme: 'Jmol', hidden: false })

const CARBONS = ['#a0a0a0', '#5b9bd5', '#e69138', '#6aa84f', '#c27ba0', '#d6b656', '#45b5aa', '#8e7cc3']

type Vec = [number, number, number]
const centroid = (atoms: GL[]): Vec => {
  const n = atoms.length || 1
  return atoms.reduce((t: Vec, a) => [t[0] + a.x / n, t[1] + a.y / n, t[2] + a.z / n], [0, 0, 0])
}
const shift = (atoms: GL[], d: Vec) => { for (const a of atoms) { a.x += d[0]; a.y += d[1]; a.z += d[2] } }
/** Separate molecules in one model (connected atoms), in atom order. */
function components(atoms: GL[]): GL[][] {
  const byIndex = new Map<number, GL>(atoms.map((a) => [a.index, a]))
  const seen = new Set<number>()
  const out: GL[][] = []
  for (const a of atoms) {
    if (seen.has(a.index)) continue
    const part: GL[] = []
    const stack = [a]
    seen.add(a.index)
    while (stack.length) {
      const x = stack.pop()!
      part.push(x)
      for (const b of (x.bonds ?? []) as number[]) {
        const y = byIndex.get(b)
        if (y && !seen.has(b)) { seen.add(b); stack.push(y) }
      }
    }
    out.push(part.sort((p, q) => p.index - q.index))
  }
  return out
}
/** Hill formula of some atoms, e.g. C7H8O. */
function formulaOf(atoms: GL[]): string {
  const n = new Map<string, number>()
  for (const a of atoms) { const el = String(a.elem ?? '?'); n.set(el, (n.get(el) ?? 0) + 1) }
  const order = [...n.keys()].sort((x, y) => (n.has('C') ? ({ C: 0, H: 1 }[x] ?? 2) - ({ C: 0, H: 1 }[y] ?? 2) : 0) || x.localeCompare(y))
  return order.map((el) => `${el}${n.get(el)! > 1 ? n.get(el) : ''}`).join('')
}
/** Do two small structures sit on top of each other (any two atoms closer than 1.6 Å)? */
function clash(a: GL[], b: GL[]): boolean {
  if (a.length * b.length > 4e6) return false
  for (const p of a) for (const q of b) if ((p.x - q.x) ** 2 + (p.y - q.y) ** 2 + (p.z - q.z) ** 2 < 2.56) return true
  return false
}
const norm3 = (v: Vec): Vec => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l] }
/** Rodrigues: rotate p around the unit axis k through c by angle t. */
function rotate(p: Vec, c: Vec, k: Vec, t: number): Vec {
  const v: Vec = [p[0] - c[0], p[1] - c[1], p[2] - c[2]]
  const cos = Math.cos(t), sin = Math.sin(t)
  const dot = k[0] * v[0] + k[1] * v[1] + k[2] * v[2]
  const cr: Vec = [k[1] * v[2] - k[2] * v[1], k[2] * v[0] - k[0] * v[2], k[0] * v[1] - k[1] * v[0]]
  return [0, 1, 2].map((i) => c[i] + v[i] * cos + cr[i] * sin + k[i] * dot * (1 - cos)) as Vec
}

/** Atoms as PDB (with CONECT, bond orders as repeated records), for exports after a move. */
function atomsToPdb(atoms: GL[], name: string): string {
  const out = [`COMPND    ${name.slice(0, 60)}`]
  const serial = new Map<number, number>(atoms.map((a, i) => [a.index ?? i, i + 1]))
  atoms.forEach((a, i) => {
    const el = String(a.elem ?? 'C')
    const nm = String(a.atom ?? el).slice(0, 4)
    out.push(`${a.hetflag === false ? 'ATOM  ' : 'HETATM'}${String(i + 1).padStart(5)} ${nm.padEnd(4)} ${String(a.resn ?? 'MOL').slice(0, 3).padStart(3)} ${String(a.chain ?? 'A').slice(0, 1)}${String(a.resi ?? 1).padStart(4)}    ${a.x.toFixed(3).padStart(8)}${a.y.toFixed(3).padStart(8)}${a.z.toFixed(3).padStart(8)}  1.00  0.00          ${el.padStart(2)}`)
  })
  atoms.forEach((a, i) => {
    const bonds: number[] = a.bonds ?? []
    const orders: number[] = a.bondOrder ?? []
    const list: number[] = []
    bonds.forEach((b, k) => {
      const t = serial.get(b)
      if (t && t > i + 1) for (let n = 0; n < Math.max(1, Math.round(orders[k] ?? 1)); n++) list.push(t)
    })
    for (let k = 0; k < list.length; k += 4) out.push(`CONECT${String(i + 1).padStart(5)}${list.slice(k, k + 4).map((x) => String(x).padStart(5)).join('')}`)
  })
  out.push('END')
  return out.join('\n') + '\n'
}

/** Re-style a model's atoms after their states changed: one setStyle per distinct style. */
function restyle(e: Entry, atoms: GL[]) {
  const groups = new Map<string, number[]>()
  for (const a of atoms) {
    const k = JSON.stringify(styleFor(stateOf(a)))
    groups.set(k, [...(groups.get(k) ?? []), a.index])
  }
  for (const [k, idx] of groups) e.model.setStyle({ index: idx }, JSON.parse(k))
}

export default function MolStage({ opened, onClose, title = 'Molecule viewer', models = [], volumes = [], onEdit }: {
  opened: boolean
  onClose: () => void
  title?: string
  models?: StageModel[]
  volumes?: StageVolume[]
  /** on close: where every atom of the first model is now (moved or turned by hand) */
  onEdit?: (pos: Vec[]) => void
}) {
  const read = useRef<((k: number) => Vec[] | null) | null>(null)
  const close = () => {
    const pos = onEdit && read.current?.(0)
    if (pos) onEdit?.(pos)
    onClose()
  }
  return (
    <Modal opened={opened} onClose={close} title={title} size="calc(100vw - 48px)" centered padding="sm" radius="lg"
      styles={{ content: { height: 'calc(100vh - 48px)', display: 'flex', flexDirection: 'column' }, body: { flex: 1, minHeight: 0, display: 'flex' } }}>
      {opened && <Stage title={title} models={models} volumes={volumes} readback={read} />}
    </Modal>
  )
}

/** The stage itself, also used on its own page: `live` is replaced whenever it changes (the
 * structure being drawn), `extra` models are added once each (by key). */
export function Stage({ title, models, volumes, live = null, extra = [], readback }: {
  title: string; models: StageModel[]; volumes: StageVolume[]
  live?: StageModel | null; extra?: (StageModel & { key: string })[]
  /** filled with a function giving the atoms of models[k] where they are now, in its own order
   * (null if some were closed) */
  readback?: { current: ((k: number) => Vec[] | null) | null }
}) {
  const host = useRef<HTMLDivElement>(null)
  const v = useRef<GL>(null)
  const lib = useRef<GL>(null)
  const scene = useRef<Scene>({ entries: [], next: 1, measures: [], labels: [], surfaces: [], bg: 'soft', paint: 0 })
  const [, setTick] = useState(0)
  const refresh = () => setTick((t) => t + 1)
  const [log, setLog] = useState<Line[]>([{ kind: 'ok', text: 'Type a command (help for the list), or use the panel on the right.' }])
  const [cmd, setCmd] = useState('')
  const history = useRef<string[]>([])
  const hpos = useRef(-1)
  const fileBtn = useRef<(() => void) | null>(null)
  const [paste, setPaste] = useState('')
  const [pasteFmt, setPasteFmt] = useState<string | null>(null)
  const logEnd = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(false)
  const liveIds = useRef<number[]>([])
  const [mode, setMode] = useState<'view' | 'move' | 'turn'>('view')
  const [active, setActive] = useState<number | null>(null)
  const [tab, setTab] = useState<string | null>('models')
  const [showLog, setShowLog] = useState(false)
  const [outline, setOutline] = useState(false)
  const [spinning, setSpinning] = useState(false)
  const stageBox = useRef<HTMLDivElement>(null)
  const outer = useRef<HTMLDivElement>(null)
  const [roomy, setRoomy] = useState(true)
  const [panel, setPanel] = useState<boolean | null>(null)
  useEffect(() => {
    const el = outer.current
    if (!el) return
    const ro = new ResizeObserver(() => setRoomy(el.clientWidth >= 820))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const added = useRef<Set<string>>(new Set())
  const say = useCallback((kind: Line['kind'], text: string) => setLog((l) => [...l.slice(-200), { kind, text }]), [])

  // --- scene operations -----------------------------------------------------------------------
  const drawVolume = (e: Entry) => {
    const viewer = v.current
    for (const s of e.shapes) viewer.removeShape(s)
    e.shapes = []
    if (!e.visible) return
    const spec = { opacity: 0.85, smoothness: 1, wireframe: e.mesh }
    e.shapes.push(viewer.addIsosurface(e.vol, { ...spec, isoval: e.iso, color: e.colour }))
    if (e.signed) e.shapes.push(viewer.addIsosurface(e.vol, { ...spec, isoval: -e.iso, color: e.colourNeg }))
  }
  const drawSurfaces = () => {
    const viewer = v.current
    viewer.removeAllSurfaces()
    for (const s of scene.current.surfaces) {
      const e = scene.current.entries.find((x) => x.id === s.entry)
      if (e?.visible) viewer.addSurface('SES', { opacity: s.opacity, color: s.color }, { ...s.sel, model: e.model })
    }
  }
  const clickable = (e: Entry) => {
    e.model.setClickable({}, true, (atom: GL) => {
      setActive(e.id)
      const multi = scene.current.entries.filter((x) => x.kind === 'mol').length > 1
      const spec = `${multi ? `#${e.id}` : ''}@${atom.index + 1}`
      say('ok', `${spec}  ${atom.elem}${atom.resn ? ` ${atom.resn}${atom.resi ?? ''}` : ''}  (${atom.x.toFixed(3)}, ${atom.y.toFixed(3)}, ${atom.z.toFixed(3)})`)
      setCmd((c) => (c && !c.endsWith(' ') ? `${c} ${spec}` : `${c}${spec}`))
    })
  }

  const add = (name: string, data: string, format: string, opts: { iso?: number; signed?: boolean; quiet?: boolean; live?: boolean; at?: Vec | null; ats?: (Vec | null)[]; part?: boolean; src?: Entry['src']; keep?: boolean } = {}): void => {
    const viewer = v.current
    if (!viewer) return
    const s = scene.current
    if (format === 'cube') {
      // the atoms as a structure, the grid as a volume
      const id = s.next++
      const e: Entry = { id, name, kind: 'vol', format, data, visible: true, shapes: [], iso: opts.iso ?? 0.05, signed: opts.signed ?? true, mesh: false, colour: '#0071e3', colourNeg: '#ff3b30', carbon: '', scheme: 'Jmol' }
      e.vol = new lib.current.VolumeData(data, 'cube')
      if (opts.signed == null) {
        const d: number[] = e.vol.data ?? []
        let neg = 0
        for (let k = 0; k < d.length; k += 7) if (d[k] < -1e-4) { neg++; if (neg > 20) break }
        e.signed = neg > 20
      }
      if (!s.entries.some((x) => x.kind === 'mol')) add(name.replace(/\.(cube|cub)$/i, ''), data, 'cube-atoms')
      s.entries.push(e)
      drawVolume(e)
      viewer.render()
      refresh()
      return
    }
    // our own PDB pieces keep their hydrogens (3Dmol drops them from PDB by default)
    const model = viewer.addModel(data, format === 'cube-atoms' ? 'cube' : format, opts.part ? { keepH: true } : undefined)
    // several molecules in one drawing or file: one structure each, so each can be moved
    // (3D builders put them on top of each other)
    if (!opts.part && format !== 'cube-atoms') {
      const all: GL[] = model.selectedAtoms({})
      const parts = all.length <= 500 && !all.some((a) => a.atom === 'CA' && !a.hetflag) ? components(all) : []
      if (parts.length > 1 && parts.length <= 12 && (opts.live || opts.keep || parts.some((c, i) => parts.slice(i + 1).some((d) => clash(c, d))))) {
        viewer.removeModel(model)
        parts.forEach((c, i) => add(formulaOf(c), atomsToPdb(c, formulaOf(c)), 'pdb', { ...opts, part: true, at: opts.ats?.[i] ?? null, src: opts.src && { model: opts.src.model, atoms: c.map((a) => a.index) } }))
        if (!opts.quiet) say('ok', `${name}: ${parts.length} separate molecules, each one its own structure`)
        return
      }
    }
    const id = s.next++
    // the drawing keeps grey carbons; every other structure gets the next colour
    const k = opts.live || !s.entries.some((x) => x.kind === 'mol') ? 0 : s.paint++ % (CARBONS.length - 1) + 1
    const carbon = CARBONS[k]
    const jmol = lib.current?.elementColors?.Jmol
    const scheme = k === 0 || !jmol ? 'Jmol' : { prop: 'elem', map: { ...jmol, C: parseInt(carbon.slice(1), 16) } }
    const e: Entry = { id, name, kind: 'mol', format: format === 'cube-atoms' ? 'cube' : format, data, visible: true, model, shapes: [], iso: 0, signed: false, mesh: false, colour: '', colourNeg: '', carbon, scheme, src: opts.src }
    const atoms: GL[] = model.selectedAtoms({})
    const protein = atoms.filter((a) => !a.hetflag).length > 50 && atoms.some((a) => a.atom === 'CA')
    // small molecules made at the origin (drawings, copies, xyz) would sit inside each other:
    // keep the drawing where it was, and put a new structure next to the others
    const others = s.entries.filter((x) => x.kind === 'mol' && x.visible && x.model).map((x) => x.model.selectedAtoms({}) as GL[])
    if (!protein && !opts.keep && atoms.length <= 500 && others.length) {
      let moved = false
      if (opts.at) { const c = centroid(atoms); shift(atoms, [opts.at[0] - c[0], opts.at[1] - c[1], opts.at[2] - c[2]]); moved = true }
      const small = others.filter((o) => o.length <= 500)
      if (small.some((o) => clash(atoms, o))) {
        const all = small.flat()
        const maxX = Math.max(...all.map((a) => a.x)), minX = Math.min(...atoms.map((a) => a.x))
        const cAll = centroid(all), c = centroid(atoms)
        shift(atoms, [maxX - minX + 3, cAll[1] - c[1], cAll[2] - c[2]])
        moved = true
      }
      if (moved) { e.data = atomsToPdb(atoms, name); e.format = 'pdb'; model.molObj = null }
    }
    if (opts.live) s.entries.splice(s.entries.filter((x) => liveIds.current.includes(x.id)).length, 0, e)
    else s.entries.push(e)
    if (opts.live) liveIds.current.push(id)
    for (const a of atoms) {
      const st = stateOf(a)
      st.scheme = scheme
      if (protein && !a.hetflag) st.rep = 'cartoon'
      else if (WATER.includes(a.resn)) { st.rep = 'stick'; st.hidden = true }
      else st.rep = atoms.length > 3000 ? 'line' : 'ball'
    }
    restyle(e, atoms)
    clickable(e)
    viewer.zoomTo()
    viewer.zoom(0.85) // room for the tool rail
    viewer.render()
    if (!opts.quiet || active == null || liveIds.current.includes(active)) setActive(id)
    if (!opts.quiet) say('ok', `#${id} ${name}: ${atoms.length} atoms${protein ? ' (protein: cartoon, ligands as ball and stick, water hidden)' : ''}`)
    refresh()
  }

  const remove = (ids: number[]) => {
    const s = scene.current
    if (!v.current) return
    for (const e of s.entries.filter((x) => ids.includes(x.id))) {
      if (e.model) v.current.removeModel(e.model)
      for (const sh of e.shapes) v.current.removeShape(sh)
    }
    s.entries = s.entries.filter((x) => !ids.includes(x.id))
    if (active != null && ids.includes(active)) setActive(s.entries.filter((x) => x.kind === 'mol').pop()?.id ?? null)
    s.surfaces = s.surfaces.filter((x) => !ids.includes(x.entry))
    drawSurfaces()
    v.current.render()
    refresh()
  }

  const toggle = (e: Entry, on = !e.visible) => {
    e.visible = on
    if (e.kind === 'mol') { if (on) e.model.show(); else e.model.hide() } else drawVolume(e)
    drawSurfaces()
    v.current.render()
    refresh()
  }

  const bundle = (): [BundleModel[], BundleVolume[]] => {
    const es = scene.current.entries
    return [
      es.filter((e) => e.kind === 'mol').map((e) => ({ name: e.name, data: e.data, format: e.format })),
      es.filter((e) => e.kind === 'vol').map((e) => ({ name: e.name, cube: e.data, iso: e.iso, signed: e.signed, colour: e.colour, colourNeg: e.colourNeg, mesh: e.mesh })),
    ]
  }
  const savePng = (name = title) => downloadDataUrl(v.current.pngURI(), `${safeName(name)}.png`)
  const saveCxc = (name = title) => downloadChimerax(name, ...bundle(), scene.current.bg === 'soft' ? 'white' : scene.current.bg)

  const importFiles = async (files: File[]) => {
    for (const f of files) {
      const fmt = formatOf(f.name)
      if (!fmt) { say('err', `${f.name}: unknown format (${ACCEPT})`); continue }
      if (f.size > 60e6) { say('err', `${f.name}: larger than 60 MB`); continue }
      try { add(f.name, await f.text(), fmt) } catch (err) { say('err', `${f.name}: ${(err as Error).message}`) }
    }
  }

  // --- viewer life cycle ----------------------------------------------------------------------
  useEffect(() => {
    let alive = true
    const el = host.current
    const seen = added.current
    load3Dmol().then((L) => {
      if (!alive || !el) return
      lib.current = L
      v.current = L.createViewer(el, { backgroundColor: 'white', backgroundAlpha: 0, antialias: true })
      // a structure handed over (a reaction complex): one structure per molecule, so each can be
      // moved or turned on its own, all where they were
      models.forEach((m, k) => add(m.name, m.data, m.format, { src: { model: k }, keep: true }))
      for (const c of volumes) add(c.name, c.cube, 'cube', { iso: c.iso, signed: c.signed })
      setTimeout(() => { v.current?.resize(); v.current?.zoomTo(); v.current?.render() }, 250)
      setReady(true)
    })
    const ro = new ResizeObserver(() => { v.current?.resize(); v.current?.render() })
    if (el) ro.observe(el)
    return () => {
      alive = false; ro.disconnect(); disposeViewer(v.current, el); v.current = null
      // a remount starts from an empty scene
      scene.current = { entries: [], next: 1, measures: [], labels: [], surfaces: [], bg: 'soft', paint: 0 }
      liveIds.current = []
      seen.clear()
      setReady(false)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { logEnd.current?.scrollIntoView({ block: 'nearest' }) }, [log])

  useEffect(() => {
    if (!readback) return
    readback.current = (k) => {
      const out: (Vec | null)[] = []
      for (const e of scene.current.entries) {
        if (e.kind !== 'mol' || !e.model || e.src?.model !== k) continue
        ;(e.model.selectedAtoms({}) as GL[]).forEach((a, j) => { out[e.src?.atoms ? e.src.atoms[j] : j] = [a.x, a.y, a.z] })
      }
      return out.length && Array.from(out).every(Boolean) ? (out as Vec[]) : null
    }
    return () => { readback.current = null }
  }, [readback])

  // the structure being drawn: swap the old copy for the new one
  useEffect(() => {
    if (!ready || !v.current) return
    // each drawn molecule keeps the place it had (moved by hand or set aside)
    const old = liveIds.current.map((id) => scene.current.entries.find((x) => x.id === id))
    const ats = old.map((o) => (o?.model && o.visible ? centroid(o.model.selectedAtoms({})) : null))
    if (liveIds.current.length) remove(liveIds.current)
    liveIds.current = []
    if (!live?.data) return
    try {
      add(live.name, live.data, live.format, { quiet: true, live: true, at: ats[0] ?? null, ats })
    } catch (err) { say('err', (err as Error).message) }
  }, [ready, live?.data]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!ready) return
    for (const m of extra) {
      if (added.current.has(m.key)) continue
      added.current.add(m.key)
      try { add(m.name, m.data, m.format) } catch (err) { say('err', (err as Error).message) }
    }
  }, [ready, extra]) // eslint-disable-line react-hooks/exhaustive-deps

  // --- commands -------------------------------------------------------------------------------
  const run = (line: string) => {
    const viewer = v.current
    const s = scene.current
    if (!viewer) return
    const words = line.trim().split(/\s+/).filter(Boolean)
    if (!words.length) return
    let verb = words[0].toLowerCase()
    let rest = words.slice(1)
    if (verb.startsWith('~')) { rest = [verb.slice(1), ...rest]; verb = '~' }
    const specs = rest.filter(isSpec)
    const args = rest.filter((w) => !isSpec(w))
    const targets = () => (specs.length ? specs : ['']).map((sp) => parseSpec(sp, s.entries))
    const eachAtoms = (fn: (a: GL, st: AtomState, e: Entry) => void) => {
      let n = 0
      for (const { models, sel } of targets()) {
        for (const e of models) {
          const atoms: GL[] = e.model.selectedAtoms(sel)
          for (const a of atoms) fn(a, stateOf(a), e)
          restyle(e, atoms)
          n += atoms.length
        }
      }
      viewer.render()
      return n
    }
    const atomsOf = () => targets().flatMap(({ models, sel }) => models.flatMap((e) => e.model.selectedAtoms(sel) as GL[]))
    const measure = (count: number, what: string) => {
      const at = atomsOf()
      if (at.length !== count) throw new Error(`${what} needs exactly ${count} atoms (got ${at.length}): e.g. ${what} ${Array.from({ length: count }, (_, k) => `@${k + 1}`).join(' ')}`)
      const p = at.map((a) => [a.x, a.y, a.z])
      const sub = (a: number[], b: number[]) => a.map((x, k) => x - b[k])
      const dot = (a: number[], b: number[]) => a.reduce((t, x, k) => t + x * b[k], 0)
      const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
      const norm = (a: number[]) => Math.sqrt(dot(a, a))
      let value: string
      if (count === 2) value = `${norm(sub(p[1], p[0])).toFixed(3)} Å`
      else if (count === 3) {
        const a = sub(p[0], p[1]), b = sub(p[2], p[1])
        value = `${(Math.acos(Math.max(-1, Math.min(1, dot(a, b) / (norm(a) * norm(b))))) * 180 / Math.PI).toFixed(1)}°`
      } else {
        const b1 = sub(p[1], p[0]), b2 = sub(p[2], p[1]), b3 = sub(p[3], p[2])
        const n1 = cross(b1, b2), n2 = cross(b2, b3)
        const m1 = cross(n1, b2.map((x) => x / norm(b2)))
        value = `${(Math.atan2(dot(m1, n2), dot(n1, n2)) * 180 / Math.PI).toFixed(1)}°`
      }
      const shapes: GL[] = []
      for (let k = 0; k + 1 < at.length; k++) {
        shapes.push(viewer.addCylinder({ start: { x: p[k][0], y: p[k][1], z: p[k][2] }, end: { x: p[k + 1][0], y: p[k + 1][1], z: p[k + 1][2] }, radius: 0.035, dashed: true, color: '#ff9500', fromCap: 1, toCap: 1 }))
      }
      const mid = p.reduce((t, x) => t.map((y, k) => y + x[k] / p.length), [0, 0, 0])
      const label = viewer.addLabel(value, { position: { x: mid[0], y: mid[1], z: mid[2] }, fontSize: 13, fontColor: '#1d1d1f', backgroundColor: '#ffe8c2', backgroundOpacity: 0.9, borderThickness: 0, inFront: true })
      s.measures.push({ shapes, label })
      viewer.render()
      say('ok', `${what}: ${value}`)
    }
    const clearMeasures = () => {
      for (const m of s.measures) { m.shapes.forEach((sh) => viewer.removeShape(sh)); viewer.removeLabel(m.label) }
      s.measures = []
      viewer.render()
    }
    const clearLabels = () => { for (const l of s.labels) viewer.removeLabel(l); s.labels = []; viewer.render() }
    const vols = () => {
      const ids = specs.filter((x) => x.startsWith('#')).flatMap((x) => rangeList(x.slice(1)))
      const vs = s.entries.filter((e) => e.kind === 'vol' && (!ids.length || ids.includes(e.id)))
      if (!vs.length) throw new Error('No volumes: open a .cube file first')
      return vs
    }

    switch (verb) {
      case 'help':
      case '?':
        HELP.forEach(([c, d]) => say('ok', `${c}  — ${d}`))
        say('ok', SPEC_HELP)
        return
      case 'open':
        fileBtn.current?.()
        return
      case 'style': {
        const rep = (args[0] ?? 'ball').toLowerCase().replace(/s$/, '') as Rep
        const map: Record<string, Rep> = { ball: 'ball', stick: 'stick', sphere: 'sphere', line: 'line', wire: 'line', cartoon: 'cartoon' }
        if (!map[rep]) throw new Error('style ball | stick | sphere | line')
        const n = eachAtoms((_a, st) => { st.rep = map[rep]; st.hidden = false })
        say('ok', `${n} atoms as ${map[rep]}`)
        return
      }
      case 'cartoon': {
        if (args[0] === 'hide') { run(`~cartoon ${specs.join(' ')}`); return }
        const n = eachAtoms((a, st) => { if (!a.hetflag) { st.rep = 'cartoon'; st.hidden = false } })
        say('ok', `cartoon for ${n} atoms`)
        return
      }
      case 'color':
      case 'colour': {
        const c = (args[0] ?? '').toLowerCase()
        if (!c) throw new Error('color [spec] <colour | byelement | byhetero | rainbow | bychain>')
        if (c === 'rainbow') {
          for (const { models, sel } of targets()) for (const e of models) {
            const atoms: GL[] = e.model.selectedAtoms(sel)
            atoms.forEach((a, k) => { stateOf(a).color = `hsl(${Math.round(240 - (240 * k) / Math.max(1, atoms.length - 1))}, 80%, 50%)` })
            restyle(e, atoms)
          }
          viewer.render()
          return
        }
        if (c === 'byelement' || c === 'byatom') { eachAtoms((_a, st, e) => { st.color = null; st.scheme = e.scheme }); return }
        if (c === 'bychain') { eachAtoms((_a, st) => { st.color = null; st.scheme = 'chain' }); return }
        if (c === 'byhetero') { eachAtoms((a, st, e) => { if (a.elem !== 'C') { st.color = null; st.scheme = e.scheme } }); return }
        if (!CSS.supports('color', c)) throw new Error(`"${c}" is not a colour`)
        const n = eachAtoms((_a, st) => { st.color = c })
        say('ok', `${n} atoms coloured ${c}`)
        return
      }
      case 'show':
      case 'hide':
      case '~': {
        const on = verb === 'show'
        const what = (args[0] ?? 'atoms').toLowerCase()
        if (verb === '~') {
          const target = what.replace(/s$/, '')
          if (target === 'label') { clearLabels(); return }
          if (target === 'distance' || target === 'angle' || target === 'torsion') { clearMeasures(); return }
          if (target === 'surface') { s.surfaces = []; drawSurfaces(); viewer.render(); return }
          if (target === 'cartoon') { eachAtoms((a, st) => { if (st.rep === 'cartoon') st.rep = 'stick'; if (!a.hetflag) st.hidden = true }); return }
          if (target === 'roll' || target === 'spin') { viewer.spin(false); return }
          throw new Error(`~${what}?`)
        }
        if (what.startsWith('model')) {
          for (const { models } of targets()) for (const e of models) toggle(e, on)
          if (!specs.length) for (const e of s.entries.filter((x) => x.kind === 'vol')) toggle(e, on)
          return
        }
        if (what.startsWith('surface')) {
          if (on) run(`surface ${specs.join(' ')}`)
          else { s.surfaces = []; drawSurfaces(); viewer.render() }
          return
        }
        if (what.startsWith('cartoon')) { run(on ? `cartoon ${specs.join(' ')}` : `~cartoon ${specs.join(' ')}`); return }
        const n = eachAtoms((_a, st) => { st.hidden = !on })
        say('ok', `${n} atoms ${on ? 'shown' : 'hidden'}`)
        return
      }
      case 'label': {
        if (args[0] === 'delete') { clearLabels(); return }
        const at = atomsOf()
        if (at.length > 500) throw new Error(`${at.length} atoms: label fewer (e.g. label ligand or label @1-20)`)
        for (const a of at) s.labels.push(viewer.addLabel(`${a.elem}${a.index + 1}`, { position: { x: a.x, y: a.y, z: a.z }, fontSize: 11, fontColor: '#1d1d1f', backgroundColor: 'white', backgroundOpacity: 0.75, borderThickness: 0, inFront: true }))
        viewer.render()
        return
      }
      case 'distance':
        if (args[0] === 'delete') { clearMeasures(); return }
        measure(2, 'distance')
        return
      case 'angle':
        measure(3, 'angle')
        return
      case 'torsion':
      case 'dihedral':
        measure(4, 'torsion')
        return
      case 'surface': {
        if (args[0] === 'close' || args[0] === 'delete' || args[0] === 'hide') { s.surfaces = []; drawSurfaces(); viewer.render(); return }
        for (const { models, sel } of targets()) for (const e of models) s.surfaces.push({ entry: e.id, sel, opacity: 0.85, color: 'white' })
        drawSurfaces()
        viewer.render()
        say('ok', 'surface: solvent-excluded, probe 1.4 Å')
        return
      }
      case 'transparency': {
        const pct = Number(args.find((x) => /^\d+(\.\d+)?$/.test(x)) ?? 50)
        for (const sf of s.surfaces) sf.opacity = Math.max(0.05, 1 - pct / 100)
        drawSurfaces()
        viewer.render()
        return
      }
      case 'volume': {
        const vs = vols()
        for (let k = 0; k < args.length; k++) {
          const a = args[k].toLowerCase()
          if (a === 'level') { const x = Math.abs(Number(args[++k])); if (!x) throw new Error('volume level 0.05'); vs.forEach((e) => { e.iso = x }) }
          else if (a === 'style') { const m = args[++k]?.toLowerCase() === 'mesh'; vs.forEach((e) => { e.mesh = m }) }
          else if (a === 'hide') vs.forEach((e) => { e.visible = false })
          else if (a === 'show') vs.forEach((e) => { e.visible = true })
          else if (a === 'color') { const c = args[++k]; if (!CSS.supports('color', c)) throw new Error(`"${c}" is not a colour`); vs.forEach((e) => { e.colour = c }) }
        }
        vs.forEach(drawVolume)
        viewer.render()
        refresh()
        return
      }
      case 'set':
        if ((args[0] ?? '').toLowerCase() === 'bgcolor' && args[1]) { run(`bg ${args[1]}`); return }
        throw new Error('set bgColor <colour>')
      case 'bg':
      case 'background': {
        const c = (args[0] ?? 'soft').toLowerCase()
        if (c === 'soft' || c === 'default') { s.bg = 'soft'; viewer.setBackgroundColor('white', 0); viewer.render(); refresh(); return }
        if (!CSS.supports('color', c)) throw new Error(`"${c}" is not a colour`)
        s.bg = c
        viewer.setBackgroundColor(c, 1)
        viewer.render()
        refresh()
        return
      }
      case 'view':
        if (specs.length) { const t = targets()[0]; viewer.zoomTo({ ...t.sel, model: t.models.map((e) => e.model) }, 400) } else viewer.zoomTo({}, 400)
        return
      case 'turn': {
        const axis = (args.find((x) => /^[xyz]$/i.test(x)) ?? 'y').toLowerCase()
        const ang = Number(args.find((x) => /^-?\d+(\.\d+)?$/.test(x)) ?? 90)
        viewer.rotate(ang, axis, 400)
        return
      }
      case 'roll':
      case 'spin':
        viewer.spin((args.find((x) => /^[xyz]$/i.test(x)) ?? 'y').toLowerCase(), 0.6)
        setSpinning(true)
        return
      case 'stop':
        viewer.spin(false)
        setSpinning(false)
        return
      case 'zoom':
        viewer.zoom(Number(args[0] ?? 1.5) || 1.5, 300)
        return
      case 'close':
        remove(specs.length ? specs.flatMap((x) => (x.startsWith('#') ? rangeList(x.slice(1)) : [])) : s.entries.map((e) => e.id))
        return
      case 'save': {
        const f = args[0] ?? `${safeName(title)}.png`
        if (/\.png$/i.test(f)) savePng(f.replace(/\.png$/i, ''))
        else if (/\.(cxc|zip)$/i.test(f)) saveCxc(f.replace(/\.(cxc|zip)$/i, ''))
        else throw new Error('save name.png or save name.cxc')
        return
      }
      case 'log':
        if (args[0] === 'clear') setLog([])
        return
      default:
        throw new Error(`Unknown command "${verb}": type help`)
    }
  }

  const submit = () => {
    const line = cmd.trim()
    if (!line) return
    history.current = [line, ...history.current.filter((h) => h !== line)].slice(0, 100)
    hpos.current = -1
    setCmd('')
    say('cmd', line)
    for (const part of line.split(';')) {
      try { run(part) } catch (err) { say('err', (err as Error).message); setShowLog(true) }
    }
  }

  // --- moving one structure by hand ----------------------------------------------------------
  const modeRef = useRef(mode)
  modeRef.current = mode
  const activeRef = useRef(active)
  activeRef.current = active
  useEffect(() => {
    const el = stageBox.current
    if (!el) return
    const down = (ev: MouseEvent | TouchEvent) => {
      const m = modeRef.current
      const viewer = v.current
      if (m === 'view' || !viewer) return
      if ('button' in ev && ev.button !== 0) return
      if ((ev.target as HTMLElement).closest('[data-overlay]')) return
      const pt = (x: MouseEvent | TouchEvent) => ('touches' in x ? x.touches[0] ?? x.changedTouches[0] : x)
      let { clientX: lx, clientY: ly } = pt(ev)
      // grab the structure under the pointer (nearest atom within 60 px), else the selected one
      let e = scene.current.entries.find((x) => x.id === activeRef.current && x.kind === 'mol' && x.visible)
      let best = 3600
      for (const x of scene.current.entries) {
        if (x.kind !== 'mol' || !x.visible || !x.model) continue
        for (const a of x.model.selectedAtoms({}) as GL[]) {
          const q = viewer.modelToScreen({ x: a.x, y: a.y, z: a.z })
          const d = (q.x - window.scrollX - lx) ** 2 + (q.y - window.scrollY - ly) ** 2 // page coordinates
          if (d < best) { best = d; e = x }
        }
      }
      if (!e) return
      ev.stopPropagation()
      ev.preventDefault()
      if (e.id !== activeRef.current) { activeRef.current = e.id; setActive(e.id) }
      const atoms: GL[] = e.model.selectedAtoms({})
      const move = (mv: MouseEvent | TouchEvent) => {
        const p = pt(mv)
        const dx = p.clientX - lx, dy = p.clientY - ly
        lx = p.clientX; ly = p.clientY
        if (!dx && !dy) return
        if (m === 'move') {
          const d = viewer.screenOffsetToModel(dx, dy)
          for (const a of atoms) { a.x += d.x; a.y += d.y; a.z += d.z }
        } else {
          const r1 = viewer.screenOffsetToModel(1, 0), d1 = viewer.screenOffsetToModel(0, 1)
          const right = norm3([r1.x, r1.y, r1.z]), up = norm3([-d1.x, -d1.y, -d1.z])
          const c = atoms.reduce((t, a) => [t[0] + a.x / atoms.length, t[1] + a.y / atoms.length, t[2] + a.z / atoms.length] as Vec, [0, 0, 0] as Vec)
          for (const a of atoms) {
            let q: Vec = [a.x, a.y, a.z]
            q = rotate(q, c, up, dx * 0.01)
            q = rotate(q, c, right, dy * 0.01)
            a.x = q[0]; a.y = q[1]; a.z = q[2]
          }
        }
        e.model.molObj = null
        viewer.render()
      }
      const up = () => {
        window.removeEventListener('mousemove', move)
        window.removeEventListener('mouseup', up)
        window.removeEventListener('touchmove', move)
        window.removeEventListener('touchend', up)
        // exports follow the new position; surfaces are rebuilt there
        e.data = atomsToPdb(atoms, e.name)
        e.format = 'pdb'
        drawSurfaces()
        viewer.render()
      }
      window.addEventListener('mousemove', move)
      window.addEventListener('mouseup', up)
      window.addEventListener('touchmove', move, { passive: false })
      window.addEventListener('touchend', up)
    }
    el.addEventListener('mousedown', down, true)
    el.addEventListener('touchstart', down, { capture: true, passive: false })
    return () => { el.removeEventListener('mousedown', down, true); el.removeEventListener('touchstart', down, true) }
  }, [])

  useEffect(() => {
    if (!ready) return
    v.current?.setViewStyle(outline ? { style: 'outline', color: 'black', width: 0.03 } : { style: '' })
    v.current?.render()
  }, [outline, ready])

  const quick = (line: string) => { say('cmd', line); try { run(line) } catch (err) { say('err', (err as Error).message); setShowLog(true) } }
  const entries = scene.current.entries
  const mols = entries.filter((e) => e.kind === 'mol')
  const activeEntry = mols.find((e) => e.id === active)
  const hint = mode === 'view'
    ? 'Drag to rotate · scroll to zoom · right-drag to pan · click an atom to select it'
    : !activeEntry
      ? 'Open or draw a structure first'
      : mode === 'move' ? 'Grab a structure and drag it: only that one moves' : 'Grab a structure and drag to turn it on its own axis'
  const bg = scene.current.bg
  const lastErr = log[log.length - 1]
  const tool = (label: string, icon: ReactNode, on: boolean, click: () => void, disabled = false) => (
    <Tooltip label={label} position="right" withinPortal openDelay={250}>
      <ActionIcon size={38} radius="md" variant={on ? 'filled' : 'subtle'} color={on ? 'blue' : 'dark'} onClick={click} disabled={disabled} aria-label={label}>{icon}</ActionIcon>
    </Tooltip>
  )
  const menuIcon = (label: string, icon: ReactNode) => (
    <ActionIcon size={38} radius="md" variant="subtle" color="dark" aria-label={label} title={label}>{icon}</ActionIcon>
  )
  const glass = { background: 'rgba(255,255,255,0.94)', backdropFilter: 'blur(6px)' }
  const sidePanel = panel ?? roomy

  return (
    <Group ref={outer} align="stretch" gap="sm" wrap="nowrap" style={{ flex: 1, minHeight: 0, width: '100%', position: 'relative' }}>
      <Stack gap={6} style={{ flex: 1, minWidth: 0 }}>
        <Box
          ref={stageBox}
          style={{
            flex: 1, minHeight: 240, position: 'relative', borderRadius: 14, overflow: 'hidden',
            border: '1px solid var(--ct-line)', cursor: mode === 'view' ? 'grab' : mode === 'move' ? 'move' : 'crosshair',
            background: bg === 'soft' ? 'radial-gradient(120% 90% at 50% 35%, #ffffff 0%, #f3f5f9 55%, #e4e8f0 100%)' : bg,
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); importFiles([...e.dataTransfer.files]) }}
        >
          <div ref={host} style={{ position: 'absolute', inset: 0 }} />
          {/* tool rail on the left, file and panel buttons on the right */}
          <Paper data-overlay shadow="sm" radius="lg" p={4} withBorder style={{ position: 'absolute', top: 10, left: 10, zIndex: 2, maxHeight: 'calc(100% - 20px)', overflowY: 'auto', ...glass }}>
            <Stack gap={2}>
              {tool('Rotate the whole view', <IconRotate360 size={20} />, mode === 'view', () => setMode('view'))}
              {tool('Move one structure (grab and drag it)', <IconArrowsMove size={20} />, mode === 'move', () => setMode('move'), !mols.length)}
              {tool('Turn one structure (grab and drag it)', <IconRotate size={20} />, mode === 'turn', () => setMode('turn'), !mols.length)}
              <Divider my={2} />
              <Menu position="right-start" withinPortal offset={8}>
                <Menu.Target>{menuIcon('Style', <IconAtom size={20} />)}</Menu.Target>
                <Menu.Dropdown>
                  <Menu.Label>Style of {activeEntry && mols.length > 1 ? 'all structures' : 'the structure'}</Menu.Label>
                  {([['ball', 'Ball and stick'], ['stick', 'Sticks'], ['sphere', 'Spheres'], ['line', 'Lines'], ['cartoon', 'Cartoon (proteins)']] as const).map(([k, l]) => (
                    <Menu.Item key={k} onClick={() => quick(k === 'cartoon' ? 'cartoon' : `style ${k}`)}>{l}</Menu.Item>
                  ))}
                  <Menu.Divider />
                  <Menu.Item onClick={() => quick('color byelement')}>Colour by element</Menu.Item>
                  <Menu.Item onClick={() => quick('color rainbow')}>Rainbow</Menu.Item>
                </Menu.Dropdown>
              </Menu>
              {tool('Surface', <IconBubble size={20} />, scene.current.surfaces.length > 0, () => { quick(scene.current.surfaces.length ? '~surface' : 'surface'); refresh() }, !mols.length)}
              {tool('Atom labels', <IconTag size={20} />, scene.current.labels.length > 0, () => { quick(scene.current.labels.length ? '~label' : 'label'); refresh() }, !mols.length)}
              {tool('Outline (drawing look)', <IconPencil size={20} />, outline, () => setOutline((o) => !o))}
              <Menu position="right-start" withinPortal offset={8}>
                <Menu.Target>{menuIcon('Background', <IconPalette size={20} />)}</Menu.Target>
                <Menu.Dropdown>
                  <Menu.Label>Background</Menu.Label>
                  {([['soft', 'Soft (transparent picture)'], ['white', 'White'], ['#1e1e24', 'Dark'], ['black', 'Black']] as const).map(([c, l]) => <Menu.Item key={c} onClick={() => run(`bg ${c}`)}>{l}</Menu.Item>)}
                </Menu.Dropdown>
              </Menu>
              <Divider my={2} />
              {tool('Fit everything in view', <IconFocusCentered size={20} />, false, () => run('view'))}
              {tool(spinning ? 'Stop spinning' : 'Spin', <IconRefresh size={20} />, spinning, () => run(spinning ? 'stop' : 'roll'))}
            </Stack>
          </Paper>
          <Paper data-overlay shadow="sm" radius="lg" p={4} withBorder style={{ position: 'absolute', top: 10, right: 10, zIndex: 2, ...glass }}>
            <Group gap={2} wrap="nowrap">
              <Tooltip label="Save a picture (PNG)" withinPortal openDelay={250}><ActionIcon size={38} radius="md" variant="subtle" color="dark" onClick={() => savePng()} aria-label="Save a picture"><IconCamera size={20} /></ActionIcon></Tooltip>
              <Tooltip label="Open in ChimeraX (zip with a .cxc script)" withinPortal openDelay={250}><ActionIcon size={38} radius="md" variant="subtle" color="dark" onClick={() => saveCxc()} disabled={!entries.length} aria-label="ChimeraX"><IconDownload size={20} /></ActionIcon></Tooltip>
              <Tooltip label={sidePanel ? 'Hide the side panel' : 'Models, import and commands'} withinPortal openDelay={250}>
                <ActionIcon size={38} radius="md" variant={sidePanel ? 'light' : 'subtle'} color={sidePanel ? 'blue' : 'dark'} onClick={() => setPanel(!sidePanel)} aria-label="Side panel">
                  <IconLayoutSidebarRight size={20} />
                </ActionIcon>
              </Tooltip>
            </Group>
          </Paper>
          {!entries.length && ready && (
            <Stack data-overlay align="center" gap={6} style={{ position: 'absolute', inset: 0, justifyContent: 'center', pointerEvents: 'none' }}>
              <IconCube size={40} color="#a0a7b4" stroke={1.2} />
              <Text c="dimmed" size="sm">Draw a structure, or drop pdb, sdf, mol2, xyz or cube files here</Text>
            </Stack>
          )}
          <Text data-overlay size="11px" style={{ position: 'absolute', left: 66, bottom: 8, zIndex: 2, padding: '3px 10px', borderRadius: 999, background: 'rgba(255,255,255,0.85)', color: '#5f6470', pointerEvents: 'none', maxWidth: 'calc(100% - 78px)' }} truncate>
            {hint}
          </Text>
        </Box>
        <Box style={{ position: 'relative' }}>
          {showLog && (
            <Paper withBorder radius="md" shadow="md" style={{ position: 'absolute', bottom: '100%', left: 0, right: 0, marginBottom: 6, zIndex: 3 }}>
              <Group justify="space-between" px={10} pt={6}>
                <Text size="xs" fw={600} c="dimmed">Command log</Text>
                <Group gap={4}>
                  <Button size="compact-xs" variant="subtle" color="gray" onClick={() => setLog([])}>Clear</Button>
                  <ActionIcon size="sm" variant="subtle" color="gray" onClick={() => setShowLog(false)} aria-label="Close the log"><IconX size={14} /></ActionIcon>
                </Group>
              </Group>
              <ScrollArea h={150} type="auto" px={10} pb={6}>
                {log.map((l, i) => (
                  <Text key={i} size="xs" ff="ui-monospace, Menlo, monospace" c={l.kind === 'err' ? 'red' : l.kind === 'cmd' ? 'blue' : 'dark'} style={{ whiteSpace: 'pre-wrap' }}>
                    {l.kind === 'cmd' ? '> ' : ''}{l.text}
                  </Text>
                ))}
                <div ref={logEnd} />
              </ScrollArea>
            </Paper>
          )}
          <TextInput
            radius="md"
            leftSection={<IconTerminal2 size={16} />}
            placeholder="Command (ChimeraX style): style stick · color C gray · distance @1 @5 · surface · help"
            value={cmd}
            ff="ui-monospace, Menlo, monospace"
            onChange={(e) => setCmd(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit()
              else if (e.key === 'ArrowUp' && history.current.length) { e.preventDefault(); hpos.current = Math.min(history.current.length - 1, hpos.current + 1); setCmd(history.current[hpos.current]) }
              else if (e.key === 'ArrowDown') { e.preventDefault(); hpos.current = Math.max(-1, hpos.current - 1); setCmd(hpos.current < 0 ? '' : history.current[hpos.current]) }
            }}
            rightSectionWidth={40}
            rightSection={
              <Tooltip label={showLog ? 'Hide the log' : 'Show the log (↑ ↓ recall commands)'} withinPortal>
                <ActionIcon size="md" variant={showLog ? 'light' : 'subtle'} color={lastErr?.kind === 'err' && !showLog ? 'red' : 'gray'} onClick={() => setShowLog((x) => !x)} aria-label="Log"><IconList size={16} /></ActionIcon>
              </Tooltip>
            }
          />
        </Box>
      </Stack>
      {sidePanel && (
      <Box data-overlay w={roomy ? 290 : 280} style={roomy
        ? { flexShrink: 0, display: 'flex', flexDirection: 'column', minHeight: 0 }
        : { position: 'absolute', top: 58, right: 10, maxHeight: 'calc(100% - 110px)', zIndex: 4, display: 'flex', flexDirection: 'column', padding: 8, borderRadius: 14, border: '1px solid var(--ct-line)', boxShadow: '0 8px 28px rgba(0,0,0,0.12)', ...glass }}>
        <Tabs value={tab} onChange={setTab} variant="pills" radius="md" style={roomy ? { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 } : undefined}>
          <Tabs.List grow mb={8}>
            <Tabs.Tab value="models" px={8} fz="xs">Models{entries.length ? ` · ${entries.length}` : ''}</Tabs.Tab>
            <Tabs.Tab value="import" px={8} fz="xs">Import</Tabs.Tab>
            <Tabs.Tab value="help" px={8} fz="xs">Commands</Tabs.Tab>
          </Tabs.List>
          {(() => {
            const body = (<>
            <Tabs.Panel value="models">
              <Stack gap={6} pr={4}>
                {!entries.length && <Text size="xs" c="dimmed">Nothing open yet. Draw a structure or use Import.</Text>}
                {entries.map((e) => {
                  const on = e.id === active
                  return (
                    <Paper key={e.id} withBorder radius="md" p={8} onClick={() => e.kind === 'mol' && setActive(e.id)}
                      style={{ cursor: e.kind === 'mol' ? 'pointer' : undefined, borderColor: on ? 'var(--mantine-color-blue-5)' : undefined, background: on ? 'var(--mantine-color-blue-0)' : undefined, opacity: e.visible ? 1 : 0.55 }}>
                      <Group gap={8} wrap="nowrap">
                        <Box style={{ width: 12, height: 12, borderRadius: 999, flexShrink: 0, background: e.kind === 'vol' ? 'linear-gradient(90deg,#0071e3 50%,#ff3b30 50%)' : e.carbon, boxShadow: '0 0 0 1px rgba(0,0,0,0.15)' }} />
                        <Box style={{ flex: 1, minWidth: 0 }}>
                          <Text size="sm" fw={500} truncate title={e.name}>{e.name}</Text>
                          <Text size="10px" c="dimmed">#{e.id} · {e.kind === 'vol' ? 'volume' : `${e.model?.selectedAtoms({}).length ?? 0} atoms`}{liveIds.current.includes(e.id) ? ' · live drawing' : ''}</Text>
                        </Box>
                        <ActionIcon size="md" variant="subtle" color="gray" onClick={(ev) => { ev.stopPropagation(); toggle(e) }} aria-label={e.visible ? 'Hide' : 'Show'}>{e.visible ? <IconEye size={15} /> : <IconEyeOff size={15} />}</ActionIcon>
                        {e.kind === 'mol' && (
                          <Menu position="bottom-end" withinPortal>
                            <Menu.Target><ActionIcon size="md" variant="subtle" color="gray" onClick={(ev) => ev.stopPropagation()} aria-label="More"><IconDots size={15} /></ActionIcon></Menu.Target>
                            <Menu.Dropdown>
                              {([['ball', 'Ball and stick'], ['stick', 'Sticks'], ['sphere', 'Spheres'], ['line', 'Lines']] as const).map(([k, l]) => <Menu.Item key={k} onClick={() => quick(`style #${e.id} ${k}`)}>{l}</Menu.Item>)}
                              <Menu.Divider />
                              <Menu.Item onClick={() => run(`view #${e.id}`)}>Centre on it</Menu.Item>
                              <Menu.Item onClick={() => { setActive(e.id); setMode('move') }}>Move it</Menu.Item>
                              <Menu.Item onClick={() => { setActive(e.id); setMode('turn') }}>Turn it</Menu.Item>
                              <Menu.Divider />
                              <Menu.Item color="red" onClick={() => remove([e.id])}>Close</Menu.Item>
                            </Menu.Dropdown>
                          </Menu>
                        )}
                        {e.kind === 'vol' && <ActionIcon size="md" variant="subtle" color="gray" onClick={(ev) => { ev.stopPropagation(); remove([e.id]) }} aria-label="Close"><IconX size={15} /></ActionIcon>}
                      </Group>
                      {e.kind === 'vol' && (
                        <Stack gap={4} mt={6}>
                          <Group gap={6} wrap="nowrap">
                            <Text size="10px" c="dimmed" w={34}>level</Text>
                            <Slider style={{ flex: 1 }} size="xs" min={0.001} max={0.2} step={0.001} defaultValue={e.iso} label={(x) => x.toFixed(3)}
                              onChangeEnd={(x) => { e.iso = x; drawVolume(e); v.current.render(); refresh() }} />
                          </Group>
                          <Group gap="sm">
                            <Switch size="xs" label="mesh" checked={e.mesh} onChange={(ev) => { e.mesh = ev.currentTarget.checked; drawVolume(e); v.current.render(); refresh() }} />
                            <Switch size="xs" label="± lobes" checked={e.signed} onChange={(ev) => { e.signed = ev.currentTarget.checked; drawVolume(e); v.current.render(); refresh() }} />
                          </Group>
                        </Stack>
                      )}
                    </Paper>
                  )
                })}
                {mols.length > 1 && <Text size="10px" c="dimmed">Each structure has its own carbon colour. Use <b>Move</b> or <b>Turn</b> in the tool rail, then grab a structure and drag it.</Text>}
              </Stack>
            </Tabs.Panel>
            <Tabs.Panel value="import">
              <Stack gap="xs" pr={4}>
                <FileButton multiple accept={ACCEPT} onChange={(fs) => importFiles(fs)}>
                  {(props) => { fileBtn.current = props.onClick; return <Button {...props} fullWidth variant="light" leftSection={<IconFileImport size={16} />}>Open files…</Button> }}
                </FileButton>
                <Text size="xs" c="dimmed">pdb, mmCIF, sdf/mol, mol2, xyz, cube, pqr, gro — or drop them on the stage.</Text>
                <Textarea size="xs" autosize minRows={4} maxRows={10} placeholder="…or paste a structure here" value={paste} onChange={(e) => setPaste(e.currentTarget.value)} styles={{ input: { fontFamily: 'ui-monospace, Menlo, monospace' } }} />
                <Group gap={4}>
                  <Select size="xs" style={{ flex: 1 }} placeholder="format: guess" clearable value={pasteFmt} onChange={setPasteFmt} data={['pdb', 'cif', 'sdf', 'mol2', 'xyz', 'cube']} />
                  <Button size="xs" disabled={!paste.trim()} onClick={() => { try { add('pasted', paste, pasteFmt ?? sniff(paste)); setPaste(''); setTab('models') } catch (err) { say('err', (err as Error).message); setShowLog(true) } }}>Load</Button>
                </Group>
              </Stack>
            </Tabs.Panel>
            <Tabs.Panel value="help">
              <Stack gap={4} pr={4}>
                <Text size="xs" c="dimmed">Click one to put it in the command line.</Text>
                {HELP.map(([c, d]) => (
                  <UnstyledButton key={c} onClick={() => setCmd(c.split(' /')[0].replace(/\[.*?\]\s?/g, '').replace(/\|.*$/, '').trim() + ' ')} style={{ borderRadius: 8, padding: '4px 6px' }} className="ct-hover">
                    <Code style={{ fontSize: 10, background: 'transparent', padding: 0 }}>{c}</Code>
                    <Text size="10px" c="dimmed">{d}</Text>
                  </UnstyledButton>
                ))}
                <Text size="10px" c="dimmed" mt={4}>{SPEC_HELP}. Click an atom to add it to the command.</Text>
              </Stack>
            </Tabs.Panel>
            </>)
            return roomy
              ? <ScrollArea type="auto" style={{ flex: 1 }}>{body}</ScrollArea>
              : <ScrollArea.Autosize type="hover" mah="calc(100vh - 300px)">{body}</ScrollArea.Autosize>
          })()}
        </Tabs>
      </Box>
      )}
    </Group>
  )
}
