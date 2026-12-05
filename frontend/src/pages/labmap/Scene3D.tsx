/** The 3D lab map: a building as stacked glass floors (exploded axonometric), or one floor or lab
 * with its rooms, benches, hoods and storage standing up as blocks. Plain SVG in isometric
 * projection: fast, crisp at any zoom, keyboard reachable, no WebGL needed. */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

import { initialsOf } from '../../components/pickers'
import {
  alertsOf, boxFaces, bounds, depth, describe, HEIGHTS, iso, itemColor, poly, rotate, rotatedSize, S, shade,
  type ColorMode, type Pt, type Rect, type Stats,
} from './iso'

export type SceneItem = {
  id: string; map: string; kind: string; label: string; x: number; y: number; w: number; h: number; capacity: number
  storage: string | null; storage_path: string; storage_kind?: string; link_map: string | null; link_map_name: string
  status: 'ok' | 'low' | 'attention' | 'out'; people: { id: string; name: string }[]
}
export type SceneMap = { id: string; name: string; kind: string; width: number; height: number; level: number; items: SceneItem[] }
export type Scene = SceneMap & { floors: SceneMap[]; stats: Record<string, Stats>; q: string }

type Props = {
  scene: Scene
  mode: ColorMode
  turns: number
  selected: string | null
  /** items to light up as the way somewhere (where-is-it) */
  trail?: Set<string>
  onSelect: (id: string | null) => void
  onOpen: (mapId: string, itemId?: string) => void
}

const KIND_LABEL: Record<string, string> = {
  fume_hood: 'Fume hood', bench: 'Bench', desk: 'Desk', glovebox: 'Glovebox', instrument: 'Instrument',
  storage: 'Storage', consumables: 'Consumables', waste: 'Waste', safety: 'Safety', gas: 'Gas', door: 'Door', room: 'Room', other: 'Other',
}
const STATUS_COLOR: Record<string, string> = { low: '#f59e0b', attention: '#f97316', out: '#dc2626' }
const nameOf = (it: SceneItem) => it.label || it.link_map_name || KIND_LABEL[it.kind] || 'Item'

function useReducedMotion() {
  const [r, setR] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const m = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!m) return
    const on = () => setR(m.matches)
    m.addEventListener?.('change', on)
    return () => m.removeEventListener?.('change', on)
  }, [])
  return r
}

type VB = { x: number; y: number; w: number; h: number }

/** viewBox that glides to its target (instant when the user prefers less motion). */
function useAnimatedBox(target: VB, reduced: boolean): VB {
  const [vb, setVb] = useState(target)
  const cur = useRef(target)
  useEffect(() => {
    if (reduced) { cur.current = target; setVb(target); return }
    const from = cur.current
    const t0 = performance.now()
    let raf = 0
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / 550)
      const e = 1 - Math.pow(1 - k, 3)
      const v = { x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e, w: from.w + (target.w - from.w) * e, h: from.h + (target.h - from.h) * e }
      cur.current = v
      setVb(v)
      if (k < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [target.x, target.y, target.w, target.h, reduced]) // eslint-disable-line react-hooks/exhaustive-deps
  return vb
}

function activate(e: KeyboardEvent, fn: () => void) {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn() }
}

/** Upright label with a white halo, readable over anything. */
function Label({ at, size, children, weight = 600, fill = '#0f172a' }: { at: Pt; size: number; children: ReactNode; weight?: number; fill?: string }) {
  return (
    <text x={at[0]} y={at[1]} fontSize={size} fontWeight={weight} textAnchor="middle" fill={fill}
      stroke="rgba(255,255,255,0.9)" strokeWidth={size / 4} paintOrder="stroke" style={{ pointerEvents: 'none' }}>
      {children}
    </text>
  )
}

/** A floating pin above a thing: number of problems, coloured by the worst. */
function Pin({ at, n, color, size }: { at: Pt; n: number | string; color: string; size: number }) {
  const r = size * 0.85
  return (
    <g style={{ pointerEvents: 'none' }} className="ct-iso-pin">
      <line x1={at[0]} y1={at[1]} x2={at[0]} y2={at[1] - size * 1.6} stroke={color} strokeWidth={size / 7} />
      <circle cx={at[0]} cy={at[1] - size * 1.6 - r} r={r} fill={color} stroke="#fff" strokeWidth={size / 6} />
      <text x={at[0]} y={at[1] - size * 1.6 - r + size * 0.33} fontSize={size * 0.95} fontWeight={700} textAnchor="middle" fill="#fff">{n}</text>
    </g>
  )
}

/** Search hit / way-there marker: a soft beam of light rising from the thing. */
function Beacon({ r, z, size, color = '#06b6d4' }: { r: Rect; z: number; size: number; color?: string }) {
  const cx = r.x + r.w / 2
  const cy = r.y + r.h / 2
  const base = iso(cx, cy, z)
  const top = iso(cx, cy, z + 5)
  const rad = Math.max(0.5, Math.min(r.w, r.h) / 2 + 0.3) * S
  return (
    <g style={{ pointerEvents: 'none' }}>
      <ellipse className="ct-iso-pulse" cx={base[0]} cy={base[1]} rx={rad} ry={rad / 2} fill="none" stroke={color} strokeWidth={size / 4} />
      <polygon points={poly([[base[0] - size * 0.5, base[1]], [base[0] + size * 0.5, base[1]], [top[0] + size * 1.2, top[1]], [top[0] - size * 1.2, top[1]]])}
        fill={color} opacity={0.22} />
    </g>
  )
}

type Box = { it: SceneItem; r: Rect; color: string; height: number; stats?: Stats }

/** One thing on a plan, as a block with the right details for its kind. */
function ItemBlock({ b, z0, fs, selected, faded, lit, trail, onSelect, onOpen }: {
  b: Box; z0: number; fs: number; selected: boolean; faded: boolean; lit: boolean; trail: boolean
  onSelect: (id: string) => void; onOpen: (mapId: string, itemId?: string) => void
}) {
  const { it, r, color, height, stats } = b
  const f = boxFaces(r, z0, height)
  const glass = it.kind === 'room'
  const outline = selected ? '#2563eb' : trail ? '#06b6d4' : 'rgba(15,23,42,0.35)'
  const sw = selected || trail ? 2.2 : 0.7
  const op = faded ? 0.28 : 1
  const name = nameOf(it)
  const alerts = alertsOf(stats)
  const topCentre = iso(r.x + r.w / 2, r.y + r.h / 2, z0 + height)
  const open = () => (it.link_map ? onOpen(it.link_map) : onSelect(it.id))
  const front = it.kind === 'fume_hood' || it.kind === 'storage' || it.kind === 'glovebox'
  const showLabel = selected || lit || trail || (!!it.label && r.w * r.h >= 0.9) || glass
  return (
    <g role="button" tabIndex={0} aria-label={describe(name, stats)} aria-pressed={selected}
      className="ct-iso-item" style={{ opacity: op, cursor: 'pointer' }}
      onClick={(e) => { e.stopPropagation(); onSelect(it.id) }}
      onDoubleClick={(e) => { e.stopPropagation(); if (it.link_map) onOpen(it.link_map) }}
      onKeyDown={(e) => activate(e, open)}>
      <title>{describe(name, stats)}{it.link_map ? ' · double-click to go inside' : ''}</title>
      {/* contact shadow */}
      <polygon points={poly([iso(r.x + 0.15, r.y + 0.15, z0), iso(r.x + r.w + 0.35, r.y + 0.15, z0), iso(r.x + r.w + 0.35, r.y + r.h + 0.35, z0), iso(r.x + 0.15, r.y + r.h + 0.35, z0)])}
        fill="rgba(15,23,42,0.10)" />
      <polygon points={poly(f.left)} fill={glass ? color : shade(color, -0.12)} fillOpacity={glass ? 0.35 : 1} stroke={outline} strokeWidth={sw} strokeLinejoin="round" />
      <polygon points={poly(f.right)} fill={glass ? color : shade(color, -0.25)} fillOpacity={glass ? 0.45 : 1} stroke={outline} strokeWidth={sw} strokeLinejoin="round" />
      <polygon points={poly(f.top)} fill={glass ? shade(color, 0.35) : shade(color, 0.18)} fillOpacity={glass ? 0.55 : 1} stroke={outline} strokeWidth={sw} strokeLinejoin="round" />
      {front && (() => {
        // sash / doors on the front face (the y side)
        const inset = 0.12
        const zb = z0 + (it.kind === 'fume_hood' ? 0.95 : 0.15)
        const zt = z0 + height - 0.18
        const pane = [iso(r.x + inset, r.y + r.h, zb), iso(r.x + r.w - inset, r.y + r.h, zb), iso(r.x + r.w - inset, r.y + r.h, zt), iso(r.x + inset, r.y + r.h, zt)]
        const mid = [iso(r.x + r.w / 2, r.y + r.h, zb), iso(r.x + r.w / 2, r.y + r.h, zt)]
        return (
          <g style={{ pointerEvents: 'none' }}>
            <polygon points={poly(pane)} fill={it.kind === 'fume_hood' || it.kind === 'glovebox' ? 'rgba(224,242,254,0.75)' : 'rgba(255,255,255,0.18)'} stroke="rgba(15,23,42,0.35)" strokeWidth={0.7} />
            {it.kind === 'storage' && <line x1={mid[0][0]} y1={mid[0][1]} x2={mid[1][0]} y2={mid[1][1]} stroke="rgba(15,23,42,0.45)" strokeWidth={0.9} />}
          </g>
        )
      })()}
      {it.people.slice(0, 4).map((p, i) => {
        const n = Math.min(4, it.people.length)
        const c = iso(r.x + (r.w * (i + 1)) / (n + 1), r.y + r.h / 2, z0 + height)
        return (
          <g key={p.id} style={{ pointerEvents: 'none' }}>
            <circle cx={c[0]} cy={c[1] - fs * 0.8} r={fs * 0.75} fill="#2563eb" stroke="#fff" strokeWidth={fs / 8} />
            <text x={c[0]} y={c[1] - fs * 0.55} fontSize={fs * 0.7} textAnchor="middle" fill="#fff" fontWeight={700}>{initialsOf(p.name)}</text>
          </g>
        )
      })}
      {lit && <Beacon r={r} z={z0 + height} size={fs} />}
      {trail && !lit && <Beacon r={r} z={z0 + height} size={fs} color="#2563eb" />}
      {showLabel && <Label at={[topCentre[0], topCentre[1] + (glass ? fs * 0.35 : it.people.length ? -fs * 2 : -fs * 0.5)]} size={glass ? fs * 1.15 : fs * 0.9}>{name}</Label>}
      {alerts.length > 0 && !faded && (
        <Pin at={[topCentre[0] + fs * 1.2, topCentre[1] - fs * 0.3]} n={alerts.reduce((a, x) => a + x.n, 0)}
          color={({ red: '#dc2626', grape: '#a21caf', orange: '#ea580c', gray: '#6b7280', yellow: '#d97706' } as Record<string, string>)[alerts[0].color]} size={fs} />
      )}
      {it.status !== 'ok' && alerts.length === 0 && !faded && <Pin at={[topCentre[0] + fs * 1.2, topCentre[1] - fs * 0.3]} n="!" color={STATUS_COLOR[it.status]} size={fs} />}
      {lit && stats && (
        <Label at={[topCentre[0], topCentre[1] - fs * (alerts.length || it.status !== 'ok' ? 4.6 : 2.6)]} size={fs} fill="#0e7490" weight={700}>{stats.hits} match{stats.hits === 1 ? '' : 'es'}</Label>
      )}
    </g>
  )
}

function useBoxes(items: SceneItem[], turns: number, W: number, H: number, mode: ColorMode, stats: Record<string, Stats>, roomHeight?: number, ox = 0) {
  return useMemo(() => {
    const maxInView = Math.max(0, ...items.map((i) => stats[i.id]?.bottles ?? 0))
    return items
      .map((it): Box => ({
        it,
        r: rotate({ x: it.x + ox, y: it.y, w: it.w, h: it.h }, turns, W, H),
        color: itemColor(it.kind, it.label, `${it.storage_path} ${it.storage_kind ?? ''}`, mode, stats[it.id], it.kind === 'storage' ? it.capacity : 0, maxInView),
        height: it.kind === 'room' && roomHeight ? roomHeight : HEIGHTS[it.kind] ?? 1,
        stats: stats[it.id],
      }))
      .sort((a, b) => depth(a.r) - depth(b.r))
  }, [items, turns, W, H, mode, stats, roomHeight, ox])
}

/** One floor or lab: floor plate, two glass back walls, the things standing on it. */
function PlanScene({ map, stats, mode, turns, selected, trail, searching, fs, onSelect, onOpen }: {
  map: SceneMap; stats: Record<string, Stats>; mode: ColorMode; turns: number; selected: string | null; trail?: Set<string>
  searching: boolean; fs: number; onSelect: (id: string | null) => void; onOpen: Props['onOpen']
}) {
  const [W, H] = rotatedSize(map.width, map.height, turns)
  const boxes = useBoxes(map.items, turns, map.width, map.height, mode, stats)
  const plate = boxFaces({ x: 0, y: 0, w: W, h: H }, -0.3, 0.3)
  const wallH = 2.8
  const step = W > 60 ? 10 : W > 25 ? 5 : 1
  const grid: ReactNode[] = []
  for (let x = step; x < W; x += step) grid.push(<line key={`x${x}`} x1={iso(x, 0)[0]} y1={iso(x, 0)[1]} x2={iso(x, H)[0]} y2={iso(x, H)[1]} />)
  for (let y = step; y < H; y += step) grid.push(<line key={`y${y}`} x1={iso(0, y)[0]} y1={iso(0, y)[1]} x2={iso(W, y)[0]} y2={iso(W, y)[1]} />)
  return (
    <g>
      <polygon points={poly(plate.left)} fill="#cbd5e1" />
      <polygon points={poly(plate.right)} fill="#94a3b8" />
      <polygon points={poly(plate.top)} fill="url(#ct-floor)" stroke="#94a3b8" strokeWidth={1} onClick={() => onSelect(null)} />
      <g stroke="rgba(100,116,139,0.18)" strokeWidth={0.8} style={{ pointerEvents: 'none' }}>{grid}</g>
      {/* glass back walls: the far x and y sides, so nothing in front is hidden */}
      <polygon points={poly([iso(0, 0), iso(W, 0), iso(W, 0, wallH), iso(0, 0, wallH)])} fill="url(#ct-glass)" stroke="rgba(100,116,139,0.5)" strokeWidth={1} style={{ pointerEvents: 'none' }} />
      <polygon points={poly([iso(0, 0), iso(0, H), iso(0, H, wallH), iso(0, 0, wallH)])} fill="url(#ct-glass2)" stroke="rgba(100,116,139,0.5)" strokeWidth={1} style={{ pointerEvents: 'none' }} />
      {boxes.map((b) => (
        <ItemBlock key={b.it.id} b={b} z0={0} fs={fs} selected={selected === b.it.id} trail={!!trail?.has(b.it.id)}
          lit={searching && (b.stats?.hits ?? 0) > 0} faded={searching && !(b.stats?.hits ?? 0) && selected !== b.it.id}
          onSelect={onSelect} onOpen={onOpen} />
      ))}
    </g>
  )
}

function sumFloor(f: SceneMap, stats: Record<string, Stats>) {
  let bottles = 0, hits = 0, alerts = 0
  for (const it of f.items) {
    const s = stats[it.id]
    if (!s) continue
    bottles += s.bottles
    hits += s.hits
    alerts += alertsOf(s).reduce((a, x) => a + x.n, 0)
  }
  return { bottles, hits, alerts }
}

type Placed = { f: SceneMap; z: number; ox: number; slab: Rect }

/** Floors stacked by level; maps on the same level (labs straight inside a building) side by side. */
export function buildingLayout(floors: SceneMap[], turns: number) {
  const levels = [...new Set(floors.map((f) => f.level))].sort((a, b) => a - b)
  const tiers = levels.map((lv) => floors.filter((f) => f.level === lv))
  const GAP = 2
  const PW = Math.max(...tiers.map((t) => t.reduce((a, f) => a + f.width, 0) + GAP * (t.length - 1)))
  const PH = Math.max(...floors.map((f) => f.height))
  const gap = Math.min(22, Math.max(7, (0.45 * (PW + PH)) / 2))
  const placed: Placed[] = []
  tiers.forEach((t, i) => {
    let ox = 0
    for (const f of t) {
      placed.push({ f, z: i * gap, ox, slab: rotate({ x: ox, y: 0, w: f.width, h: f.height }, turns, PW, PH) })
      ox += f.width + GAP
    }
  })
  const [RW, RH] = rotatedSize(PW, PH, turns)
  return { placed, gap, PW, PH, RW, RH, top: (tiers.length - 1) * gap }
}

/** A building: its floors as stacked glass slabs, pulled apart so every room shows. */
function BuildingScene({ scene, mode, turns, trail, searching, fs, onOpen }: {
  scene: Scene; mode: ColorMode; turns: number; trail?: Set<string>; searching: boolean; fs: number; onOpen: Props['onOpen']
}) {
  const [hover, setHover] = useState<string | null>(null)
  const { placed, PW, PH, RW, RH, top } = useMemo(() => buildingLayout(scene.floors, turns), [scene.floors, turns])
  const corners: [number, number][] = [[RW, 0], [RW, RH], [0, RH]]
  return (
    <g>
      {/* soft ground shadow and the dashed glass core joining the floors */}
      <polygon points={poly([iso(-1, -1), iso(RW + 3, -1), iso(RW + 3, RH + 3), iso(-1, RH + 3)])} fill="rgba(15,23,42,0.18)" filter="url(#ct-blur)" />
      {top > 0 && corners.map(([x, y]) => {
        const a = iso(x, y, 0)
        const b = iso(x, y, top)
        return <line key={`${x}-${y}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="rgba(14,116,144,0.35)" strokeWidth={1.4} strokeDasharray="6 5" style={{ pointerEvents: 'none' }} />
      })}
      {placed.map(({ f, z, ox, slab: r }) => {
        const slab = boxFaces(r, z - 0.45, 0.45)
        const tot = sumFloor(f, scene.stats)
        const onTrail = !!trail?.has(f.id)
        const dim = (hover && hover !== f.id) || (searching && !tot.hits && !onTrail)
        const go = () => onOpen(f.id)
        const lab = iso(r.x, r.y + r.h, z)
        return (
          <g key={f.id} className="ct-iso-floor" role="button" tabIndex={0}
            aria-label={`${f.name}${tot.bottles ? `: ${tot.bottles} bottles` : ''}${tot.alerts ? `, ${tot.alerts} things need attention` : ''}${tot.hits ? `, ${tot.hits} matching the search` : ''}. Open it`}
            style={{ opacity: dim ? 0.35 : 1, transform: hover === f.id ? `translateY(${-S * 0.6}px)` : undefined, cursor: 'pointer' }}
            onMouseEnter={() => setHover(f.id)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(f.id)} onBlur={() => setHover(null)}
            onClick={(e) => { e.stopPropagation(); go() }} onKeyDown={(e) => activate(e, go)}>
            <title>{f.name}: click to open</title>
            <polygon points={poly(slab.left)} fill="#e2e8f0" stroke="#94a3b8" strokeWidth={0.8} />
            <polygon points={poly(slab.right)} fill="#cbd5e1" stroke="#94a3b8" strokeWidth={0.8} />
            <polygon points={poly(slab.top)} fill="url(#ct-slab)" stroke={onTrail ? '#2563eb' : hover === f.id ? '#0891b2' : 'rgba(100,116,139,0.6)'} strokeWidth={onTrail || hover === f.id ? 2.5 : 1} />
            <FloorRooms f={f} z={z} ox={ox} PW={PW} PH={PH} turns={turns} mode={mode} stats={scene.stats} trail={trail} searching={searching} fs={fs} />
            <Label at={[lab[0] - fs * 0.6, lab[1] + fs * 1.8]} size={fs * 1.7} weight={700}>{f.name}</Label>
            <Label at={[lab[0] - fs * 0.6, lab[1] + fs * 3.6]} size={fs * 1.15} weight={500} fill="#475569">
              {[tot.bottles && `${tot.bottles} bottles`, tot.alerts && `${tot.alerts} to check`, tot.hits && `${tot.hits} found`].filter(Boolean).join(' · ') || `Level ${f.level}`}
            </Label>
          </g>
        )
      })}
    </g>
  )
}

/** Rooms on a floor slab in the building view: low glass blocks, coloured by the colour mode. */
function FloorRooms({ f, z, ox, PW, PH, turns, mode, stats, trail, searching, fs }: { f: SceneMap; z: number; ox: number; PW: number; PH: number; turns: number; mode: ColorMode; stats: Record<string, Stats>; trail?: Set<string>; searching: boolean; fs: number }) {
  const boxes = useBoxes(f.items.filter((i) => i.kind !== 'door'), turns, PW, PH, mode, stats, 1.4, ox)
  return (
    <g style={{ pointerEvents: 'none' }}>
      {boxes.map((b) => {
        const faces = boxFaces(b.r, z, b.height)
        const lit = searching && (b.stats?.hits ?? 0) > 0
        const onTrail = !!trail?.has(b.it.id)
        const glass = b.it.kind === 'room'
        const c = iso(b.r.x + b.r.w / 2, b.r.y + b.r.h / 2, z + b.height)
        const alerts = alertsOf(b.stats)
        return (
          <g key={b.it.id}>
            <polygon points={poly(faces.left)} fill={shade(b.color, -0.1)} fillOpacity={glass ? 0.5 : 1} stroke="rgba(15,23,42,0.25)" strokeWidth={0.6} />
            <polygon points={poly(faces.right)} fill={shade(b.color, -0.22)} fillOpacity={glass ? 0.6 : 1} stroke="rgba(15,23,42,0.25)" strokeWidth={0.6} />
            <polygon points={poly(faces.top)} fill={shade(b.color, 0.25)} fillOpacity={glass ? 0.8 : 1} stroke={onTrail ? '#2563eb' : 'rgba(15,23,42,0.3)'} strokeWidth={onTrail ? 2.5 : 0.6} />
            {glass && b.r.w * b.r.h > 4 && <Label at={[c[0], c[1] + fs * 0.4]} size={fs * 1.15}>{nameOf(b.it)}</Label>}
            {(lit || onTrail) && <Beacon r={b.r} z={z + b.height} size={fs} color={lit ? '#06b6d4' : '#2563eb'} />}
            {alerts.length > 0 && <Pin at={[c[0] + fs, c[1]]} n={alerts.reduce((a, x) => a + x.n, 0)} color={alerts[0].color === 'red' ? '#dc2626' : '#d97706'} size={fs * 0.8} />}
          </g>
        )
      })}
    </g>
  )
}

export default function Scene3D({ scene, mode, turns, selected, trail, onSelect, onOpen }: Props) {
  const reduced = useReducedMotion()
  const building = scene.floors.length > 0
  const searching = !!scene.q.trim()

  // everything's outline, for the camera
  const full = useMemo(() => {
    const pts: Pt[] = []
    if (building) {
      for (const { z, slab: r } of buildingLayout(scene.floors, turns).placed) {
        pts.push(iso(r.x, r.y, z + 5), iso(r.x + r.w, r.y, z), iso(r.x + r.w, r.y + r.h, z - 1), iso(r.x, r.y + r.h, z - 1), iso(r.x - 4, r.y + r.h + 4, z - 2))
      }
    } else {
      const [W, H] = rotatedSize(scene.width, scene.height, turns)
      pts.push(iso(0, 0, 3.8), iso(W, 0, 3), iso(W, H, -0.5), iso(0, H, -0.5), iso(0, H + 1, -0.5))
    }
    return bounds(pts, S * 1.2)
  }, [building, scene, turns])
  const fs = Math.min(48, Math.max(11, full.w / 62))

  // focus: glide in on the selected thing (plan view only)
  const target = useMemo<VB>(() => {
    const it = !building && selected ? scene.items.find((i) => i.id === selected) : null
    if (!it) return full
    const r = rotate({ x: it.x, y: it.y, w: it.w, h: it.h }, turns, scene.width, scene.height)
    const c = iso(r.x + r.w / 2, r.y + r.h / 2, 1)
    const w = Math.max(full.w / 1.5, Math.max(r.w, r.h) * S * 7)
    const h = (w * full.h) / full.w
    return { x: c[0] - w / 2, y: c[1] - h / 2, w, h }
  }, [building, selected, scene, turns, full])
  const vb = useAnimatedBox(target, reduced)

  return (
    <div className="ct-iso-stage" key={`${scene.id}-${turns}`}>
      <svg viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`} preserveAspectRatio="xMidYMid meet" className="ct-iso-svg"
        role="group" aria-label={`3D view of ${scene.name}`} onClick={() => onSelect(null)}>
        <defs>
          <linearGradient id="ct-floor" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#f8fafc" /><stop offset="1" stopColor="#e2e8f0" />
          </linearGradient>
          <linearGradient id="ct-slab" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#ffffff" stopOpacity="0.8" /><stop offset="1" stopColor="#ccfbf1" stopOpacity="0.5" />
          </linearGradient>
          <linearGradient id="ct-glass" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#bae6fd" stopOpacity="0.35" /><stop offset="1" stopColor="#e0f2fe" stopOpacity="0.12" />
          </linearGradient>
          <linearGradient id="ct-glass2" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#a5f3fc" stopOpacity="0.3" /><stop offset="1" stopColor="#ecfeff" stopOpacity="0.1" />
          </linearGradient>
          <filter id="ct-blur" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation={S * 0.8} /></filter>
        </defs>
        <g>
          {building
            ? <BuildingScene scene={scene} mode={mode} turns={turns} trail={trail} searching={searching} fs={fs} onOpen={onOpen} />
            : <PlanScene map={scene} stats={scene.stats} mode={mode} turns={turns} selected={selected} trail={trail} searching={searching} fs={fs} onSelect={onSelect} onOpen={onOpen} />}
        </g>
      </svg>
    </div>
  )
}
