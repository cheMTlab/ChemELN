/** Full-page molecule viewer: a big 3D stage, a side panel to import structures and cube files
 * (pdb, mmCIF, sdf/mol, mol2, xyz, cube, pqr, gro…) and a ChimeraX-style command line with the
 * basic commands (style, color, show/hide, label, distance, surface, turn, view, save…). */
import { ActionIcon, Badge, Box, Button, Code, FileButton, Group, Kbd, Modal, ScrollArea, Select, Slider, Stack, Switch, Text, Textarea, TextInput, Tooltip } from '@mantine/core'
import { IconCamera, IconDownload, IconEye, IconEyeOff, IconFileImport, IconTerminal2, IconX } from '@tabler/icons-react'
import { useCallback, useEffect, useRef, useState } from 'react'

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
}
type Rep = 'ball' | 'stick' | 'sphere' | 'line' | 'cartoon'
type AtomState = { rep: Rep; color: string | null; scheme: string; hidden: boolean }
type Line = { kind: 'cmd' | 'ok' | 'err'; text: string }
type Scene = { entries: Entry[]; next: number; measures: { shapes: GL[]; label: GL }[]; labels: GL[]; surfaces: { entry: number; sel: object; opacity: number; color: string }[]; bg: string }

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

/** Re-style a model's atoms after their states changed: one setStyle per distinct style. */
function restyle(e: Entry, atoms: GL[]) {
  const groups = new Map<string, number[]>()
  for (const a of atoms) {
    const k = JSON.stringify(styleFor(stateOf(a)))
    groups.set(k, [...(groups.get(k) ?? []), a.index])
  }
  for (const [k, idx] of groups) e.model.setStyle({ index: idx }, JSON.parse(k))
}

export default function MolStage({ opened, onClose, title = 'Molecule viewer', models = [], volumes = [] }: {
  opened: boolean
  onClose: () => void
  title?: string
  models?: StageModel[]
  volumes?: StageVolume[]
}) {
  return (
    <Modal opened={opened} onClose={onClose} title={title} size="calc(100vw - 48px)" centered padding="sm" radius="lg"
      styles={{ content: { height: 'calc(100vh - 48px)', display: 'flex', flexDirection: 'column' }, body: { flex: 1, minHeight: 0, display: 'flex' } }}>
      {opened && <Stage title={title} models={models} volumes={volumes} />}
    </Modal>
  )
}

/** The stage itself, also used on its own page: `live` is replaced whenever it changes (the
 * structure being drawn), `extra` models are added once each (by key). */
export function Stage({ title, models, volumes, live = null, extra = [] }: {
  title: string; models: StageModel[]; volumes: StageVolume[]
  live?: StageModel | null; extra?: (StageModel & { key: string })[]
}) {
  const host = useRef<HTMLDivElement>(null)
  const v = useRef<GL>(null)
  const lib = useRef<GL>(null)
  const scene = useRef<Scene>({ entries: [], next: 1, measures: [], labels: [], surfaces: [], bg: 'white' })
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
  const liveId = useRef<number | null>(null)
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
      const multi = scene.current.entries.filter((x) => x.kind === 'mol').length > 1
      const spec = `${multi ? `#${e.id}` : ''}@${atom.index + 1}`
      say('ok', `${spec}  ${atom.elem}${atom.resn ? ` ${atom.resn}${atom.resi ?? ''}` : ''}  (${atom.x.toFixed(3)}, ${atom.y.toFixed(3)}, ${atom.z.toFixed(3)})`)
      setCmd((c) => (c && !c.endsWith(' ') ? `${c} ${spec}` : `${c}${spec}`))
    })
  }

  const add = (name: string, data: string, format: string, opts: { iso?: number; signed?: boolean; quiet?: boolean } = {}) => {
    const viewer = v.current
    const s = scene.current
    if (format === 'cube') {
      // the atoms as a structure, the grid as a volume
      const id = s.next++
      const e: Entry = { id, name, kind: 'vol', format, data, visible: true, shapes: [], iso: opts.iso ?? 0.05, signed: opts.signed ?? true, mesh: false, colour: '#0071e3', colourNeg: '#ff3b30' }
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
    const model = viewer.addModel(data, format === 'cube-atoms' ? 'cube' : format)
    const id = s.next++
    const e: Entry = { id, name, kind: 'mol', format: format === 'cube-atoms' ? 'cube' : format, data, visible: true, model, shapes: [], iso: 0, signed: false, mesh: false, colour: '', colourNeg: '' }
    s.entries.push(e)
    const atoms: GL[] = model.selectedAtoms({})
    const protein = atoms.filter((a) => !a.hetflag).length > 50 && atoms.some((a) => a.atom === 'CA')
    for (const a of atoms) {
      const st = stateOf(a)
      if (protein && !a.hetflag) st.rep = 'cartoon'
      else if (WATER.includes(a.resn)) { st.rep = 'stick'; st.hidden = true }
      else st.rep = atoms.length > 3000 ? 'line' : 'ball'
    }
    restyle(e, atoms)
    clickable(e)
    viewer.zoomTo()
    viewer.render()
    if (!opts.quiet) say('ok', `#${id} ${name}: ${atoms.length} atoms${protein ? ' (protein: cartoon, ligands as ball and stick, water hidden)' : ''}`)
    refresh()
  }

  const remove = (ids: number[]) => {
    const s = scene.current
    for (const e of s.entries.filter((x) => ids.includes(x.id))) {
      if (e.model) v.current.removeModel(e.model)
      for (const sh of e.shapes) v.current.removeShape(sh)
    }
    s.entries = s.entries.filter((x) => !ids.includes(x.id))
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
  const saveCxc = (name = title) => downloadChimerax(name, ...bundle(), scene.current.bg)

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
    load3Dmol().then((L) => {
      if (!alive || !el) return
      lib.current = L
      v.current = L.createViewer(el, { backgroundColor: 'white', antialias: true })
      for (const m of models) add(m.name, m.data, m.format)
      for (const c of volumes) add(c.name, c.cube, 'cube', { iso: c.iso, signed: c.signed })
      setTimeout(() => { v.current?.resize(); v.current?.zoomTo(); v.current?.render() }, 250)
      setReady(true)
    })
    const ro = new ResizeObserver(() => { v.current?.resize(); v.current?.render() })
    if (el) ro.observe(el)
    return () => { alive = false; ro.disconnect(); disposeViewer(v.current, el); v.current = null }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { logEnd.current?.scrollIntoView({ block: 'nearest' }) }, [log])

  // the structure being drawn: swap the old copy for the new one
  useEffect(() => {
    if (!ready) return
    if (liveId.current != null) remove([liveId.current])
    liveId.current = null
    if (!live?.data) return
    try {
      liveId.current = scene.current.next
      add(live.name, live.data, live.format, { quiet: true })
    } catch (err) { liveId.current = null; say('err', (err as Error).message) }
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
        if (c === 'byelement' || c === 'byatom') { eachAtoms((_a, st) => { st.color = null; st.scheme = 'Jmol' }); return }
        if (c === 'bychain') { eachAtoms((_a, st) => { st.color = null; st.scheme = 'chain' }); return }
        if (c === 'byhetero') { eachAtoms((a, st) => { if (a.elem !== 'C') { st.color = null; st.scheme = 'Jmol' } }); return }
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
        const c = args[0] ?? 'white'
        if (!CSS.supports('color', c)) throw new Error(`"${c}" is not a colour`)
        s.bg = c
        viewer.setBackgroundColor(c)
        viewer.render()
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
        return
      case 'stop':
        viewer.spin(false)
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
      try { run(part) } catch (err) { say('err', (err as Error).message) }
    }
  }

  const entries = scene.current.entries
  return (
    <Group align="stretch" gap="sm" wrap="nowrap" style={{ flex: 1, minHeight: 0, width: '100%' }}>
      <Stack gap={6} style={{ flex: 1, minWidth: 0 }}>
        <Box
          style={{ flex: 1, minHeight: 200, position: 'relative', border: '1px solid var(--ct-line)', borderRadius: 12, overflow: 'hidden' }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); importFiles([...e.dataTransfer.files]) }}
        >
          <div ref={host} style={{ position: 'absolute', inset: 0 }} />
        </Box>
        <ScrollArea h={110} type="auto" style={{ border: '1px solid var(--ct-line)', borderRadius: 8, background: '#fbfbfd' }} px={8} py={4}>
          {log.map((l, i) => (
            <Text key={i} size="xs" ff="ui-monospace, Menlo, monospace" c={l.kind === 'err' ? 'red' : l.kind === 'cmd' ? 'blue' : 'dark'} style={{ whiteSpace: 'pre-wrap' }}>
              {l.kind === 'cmd' ? '> ' : ''}{l.text}
            </Text>
          ))}
          <div ref={logEnd} />
        </ScrollArea>
        <TextInput
          leftSection={<IconTerminal2 size={16} />}
          placeholder="command, e.g.  style stick ;  color C gray ;  distance @1 @5 ;  surface ;  help"
          value={cmd}
          ff="ui-monospace, Menlo, monospace"
          onChange={(e) => setCmd(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit()
            else if (e.key === 'ArrowUp' && history.current.length) { e.preventDefault(); hpos.current = Math.min(history.current.length - 1, hpos.current + 1); setCmd(history.current[hpos.current]) }
            else if (e.key === 'ArrowDown') { e.preventDefault(); hpos.current = Math.max(-1, hpos.current - 1); setCmd(hpos.current < 0 ? '' : history.current[hpos.current]) }
          }}
          rightSection={<Tooltip label="Previous commands: ↑ ↓"><Kbd size="xs">↵</Kbd></Tooltip>}
        />
      </Stack>
      <ScrollArea w={320} type="auto" style={{ flexShrink: 0 }}>
        <Stack gap="sm" pr={6}>
          <Box>
            <Text fw={600} size="sm" mb={4}>Models</Text>
            {!entries.length && <Text size="xs" c="dimmed">Nothing open yet.</Text>}
            {entries.map((e) => (
              <Box key={e.id} py={3} style={{ borderBottom: '1px solid var(--ct-line)' }}>
                <Group gap={6} wrap="nowrap">
                  <Badge size="sm" variant="light" color={e.kind === 'vol' ? 'grape' : 'blue'}>#{e.id}</Badge>
                  <Text size="xs" style={{ flex: 1, minWidth: 0 }} truncate title={e.name}>{e.name}</Text>
                  {e.id === liveId.current && <Badge size="xs" color="teal" variant="light">live</Badge>}
                  <ActionIcon size="sm" variant="subtle" color="gray" onClick={() => toggle(e)} aria-label={e.visible ? 'Hide' : 'Show'}>{e.visible ? <IconEye size={14} /> : <IconEyeOff size={14} />}</ActionIcon>
                  <ActionIcon size="sm" variant="subtle" color="gray" onClick={() => remove([e.id])} aria-label="Close"><IconX size={14} /></ActionIcon>
                </Group>
                {e.kind === 'vol' && (
                  <Stack gap={2} mt={2}>
                    <Group gap={6} wrap="nowrap">
                      <Text size="10px" c="dimmed" w={44}>level</Text>
                      <Slider style={{ flex: 1 }} size="xs" min={0.001} max={0.2} step={0.001} defaultValue={e.iso} label={(x) => x.toFixed(3)}
                        onChangeEnd={(x) => { e.iso = x; drawVolume(e); v.current.render(); refresh() }} />
                    </Group>
                    <Group gap="xs">
                      <Switch size="xs" label="mesh" checked={e.mesh} onChange={(ev) => { e.mesh = ev.currentTarget.checked; drawVolume(e); v.current.render(); refresh() }} />
                      <Switch size="xs" label="± lobes" checked={e.signed} onChange={(ev) => { e.signed = ev.currentTarget.checked; drawVolume(e); v.current.render(); refresh() }} />
                    </Group>
                  </Stack>
                )}
              </Box>
            ))}
          </Box>
          <Box>
            <Text fw={600} size="sm" mb={4}>Quick</Text>
            <Group gap={4}>
              {(['ball', 'stick', 'sphere', 'line'] as const).map((r) => <Button key={r} size="compact-xs" variant="default" onClick={() => { say('cmd', `style ${r}`); run(`style ${r}`) }}>{r}</Button>)}
            </Group>
            <Group gap={4} mt={4}>
              <Button size="compact-xs" variant="default" onClick={() => { say('cmd', 'surface'); run('surface') }}>surface</Button>
              <Button size="compact-xs" variant="default" onClick={() => { say('cmd', '~surface'); run('~surface') }}>no surface</Button>
              <Button size="compact-xs" variant="default" onClick={() => { say('cmd', 'label'); try { run('label') } catch (err) { say('err', (err as Error).message) } }}>labels</Button>
              <Button size="compact-xs" variant="default" onClick={() => { say('cmd', '~label'); run('~label') }}>no labels</Button>
            </Group>
            <Group gap={4} mt={4}>
              {['white', 'black', '#f5f5f7'].map((c) => <Button key={c} size="compact-xs" variant="default" onClick={() => run(`bg ${c}`)}>{c === '#f5f5f7' ? 'grey' : c}</Button>)}
              <Button size="compact-xs" variant="default" onClick={() => run('view')}>view all</Button>
              <Button size="compact-xs" variant="default" onClick={() => run('roll')}>roll</Button>
              <Button size="compact-xs" variant="default" onClick={() => run('stop')}>stop</Button>
            </Group>
          </Box>
          <Box>
            <Text fw={600} size="sm" mb={4}>Import</Text>
            <FileButton multiple accept={ACCEPT} onChange={(fs) => importFiles(fs)} resetRef={undefined}>
              {(props) => { fileBtn.current = props.onClick; return <Button {...props} fullWidth size="xs" variant="light" leftSection={<IconFileImport size={14} />}>Open files…</Button> }}
            </FileButton>
            <Text size="10px" c="dimmed" mt={2}>pdb, mmCIF, sdf/mol, mol2, xyz, cube, pqr, gro: or drop files on the stage.</Text>
            <Textarea mt={6} size="xs" autosize minRows={2} maxRows={6} placeholder="…or paste a structure" value={paste} onChange={(e) => setPaste(e.currentTarget.value)} styles={{ input: { fontFamily: 'ui-monospace, Menlo, monospace' } }} />
            <Group gap={4} mt={4}>
              <Select size="xs" style={{ flex: 1 }} placeholder="format: guess" clearable value={pasteFmt} onChange={setPasteFmt} data={['pdb', 'cif', 'sdf', 'mol2', 'xyz', 'cube']} />
              <Button size="xs" disabled={!paste.trim()} onClick={() => { try { add('pasted', paste, pasteFmt ?? sniff(paste)); setPaste('') } catch (err) { say('err', (err as Error).message) } }}>Load</Button>
            </Group>
          </Box>
          <Box>
            <Text fw={600} size="sm" mb={4}>Export</Text>
            <Group gap={4}>
              <Button size="xs" variant="default" leftSection={<IconCamera size={14} />} onClick={() => savePng()}>Picture</Button>
              <Button size="xs" variant="default" leftSection={<IconDownload size={14} />} onClick={() => saveCxc()} disabled={!entries.length}>ChimeraX</Button>
            </Group>
            <Text size="10px" c="dimmed" mt={2}>ChimeraX: a zip with the structures, the cube files and a .cxc script that opens them with the same isosurfaces.</Text>
          </Box>
          <Box>
            <Text fw={600} size="sm" mb={4}>Commands</Text>
            <Stack gap={2}>
              {HELP.map(([c]) => <Code key={c} style={{ fontSize: 10, cursor: 'pointer' }} onClick={() => setCmd(c.split(' /')[0].replace(/\[.*?\]\s?/g, '').replace(/\|.*$/, '').trim() + ' ')}>{c}</Code>)}
              <Text size="10px" c="dimmed">{SPEC_HELP}. Click an atom to add it to the command.</Text>
            </Stack>
          </Box>
        </Stack>
      </ScrollArea>
    </Group>
  )
}
