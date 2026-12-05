/** Geometry and colours for the 3D (isometric) lab maps. Pure functions, no React. */

/** Pixels per metre in the SVG. Large enough that labels never need sub-pixel font sizes. */
export const S = 24
const C = Math.cos(Math.PI / 6)

export type Pt = [number, number]

/** Isometric projection: x runs right-down, y left-down, z up (all in metres). */
export function iso(x: number, y: number, z = 0): Pt {
  return [(x - y) * C * S, ((x + y) * 0.5 - z) * S]
}

export const poly = (pts: Pt[]) => pts.map(([a, b]) => `${a.toFixed(1)},${b.toFixed(1)}`).join(' ')

export type Rect = { x: number; y: number; w: number; h: number }

/** Turn a rectangle a number of quarter turns inside a W × H plan (to look from another side). */
export function rotate(r: Rect, turns: number, W: number, H: number): Rect {
  const t = ((turns % 4) + 4) % 4
  if (t === 0) return r
  if (t === 1) return { x: H - r.y - r.h, y: r.x, w: r.h, h: r.w }
  if (t === 2) return { x: W - r.x - r.w, y: H - r.y - r.h, w: r.w, h: r.h }
  return { x: r.y, y: W - r.x - r.w, w: r.h, h: r.w }
}

/** Plan size after turning. */
export const rotatedSize = (W: number, H: number, turns: number): [number, number] => (turns % 2 ? [H, W] : [W, H])

/** The three visible faces of a box standing on z0: top, left (front, y side) and right (front, x side). */
export function boxFaces(r: Rect, z0: number, height: number) {
  const { x, y, w, h } = r
  const t = z0 + height
  return {
    top: [iso(x, y, t), iso(x + w, y, t), iso(x + w, y + h, t), iso(x, y + h, t)] as Pt[],
    left: [iso(x, y + h, z0), iso(x + w, y + h, z0), iso(x + w, y + h, t), iso(x, y + h, t)] as Pt[],
    right: [iso(x + w, y, z0), iso(x + w, y + h, z0), iso(x + w, y + h, t), iso(x + w, y, t)] as Pt[],
  }
}

/** Painter's order: far things first. */
export const depth = (r: Rect) => r.x + r.y + (r.w + r.h) / 2

/** Bounding box (SVG units) of some points, with a margin. */
export function bounds(pts: Pt[], margin = 0) {
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  const x = Math.min(...xs) - margin
  const y = Math.min(...ys) - margin
  return { x, y, w: Math.max(...xs) + margin - x, h: Math.max(...ys) + margin - y }
}

/** Mix a hex colour with white (amount > 0) or black (amount < 0). */
export function shade(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16)
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) =>
    Math.round(amount >= 0 ? c + (255 - c) * amount : c * (1 + amount)),
  )
  return `#${ch.map((c) => c.toString(16).padStart(2, '0')).join('')}`
}

/** How tall things stand (metres), so a fume hood towers over a bench. */
export const HEIGHTS: Record<string, number> = {
  fume_hood: 2.3, bench: 0.9, desk: 0.75, glovebox: 1.6, instrument: 1.2, storage: 1.9,
  consumables: 1.3, waste: 0.9, safety: 1.4, gas: 1.6, door: 0.05, room: 2.6, other: 1,
}

/** Natural look: what the thing looks like in a real lab. */
export function naturalColor(kind: string, label = '', storagePath = ''): string {
  const text = `${label} ${storagePath}`.toLowerCase()
  if (kind === 'storage' || kind === 'consumables') {
    if (/fridge|freezer|cold|-20|-80|4 ?°/.test(text)) return '#e8f1f8' // white appliance
    if (/flam|solvent/.test(text)) return '#facc15' // yellow safety cabinet
    if (/acid|base|corros/.test(text)) return '#60a5fa' // blue acid cabinet
    if (/toxic|poison/.test(text)) return '#a78bfa'
    return kind === 'consumables' ? '#fdba74' : '#b6c2cf' // steel
  }
  return ({
    fume_hood: '#7dd3fc', bench: '#e2e8f0', desk: '#e7d8c3', glovebox: '#a5b4fc', instrument: '#5eead4',
    waste: '#9ca3af', safety: '#f87171', gas: '#93c5fd', door: '#4ade80', room: '#dbeafe', other: '#d1d5db',
  } as Record<string, string>)[kind] ?? '#d1d5db'
}

/** Storage classes in UN transport-placard colours, so they read like the signs on the doors. */
export const CLASS_INFO: Record<string, { label: string; color: string }> = {
  flam_liquid: { label: 'Flammable liquid', color: '#ef4444' },
  flam_solid: { label: 'Flammable solid', color: '#f87171' },
  pyrophoric: { label: 'Pyrophoric', color: '#991b1b' },
  water_reactive: { label: 'Water-reactive', color: '#2563eb' },
  oxidizer: { label: 'Oxidizer', color: '#eab308' },
  org_peroxide: { label: 'Organic peroxide', color: '#c026d3' },
  explosive: { label: 'Explosive', color: '#ea580c' },
  gas: { label: 'Compressed gas', color: '#16a34a' },
  toxic: { label: 'Acutely toxic', color: '#7c3aed' },
  corrosive: { label: 'Corrosive', color: '#334155' },
  general: { label: 'General', color: '#94a3b8' },
}

export type Stats = {
  bottles: number; classes: Record<string, number>; expired: number; expiring: number; low: number
  peroxide: number; conflicts: number; missing: number; hits: number; clashes: string[][]
}

export type ColorMode = 'look' | 'hazard' | 'fill' | 'attention'

/** Things that need doing in a cabinet or room, most urgent first. */
export function alertsOf(s: Stats | undefined): { key: string; label: string; n: number; color: string }[] {
  if (!s) return []
  return [
    { key: 'clash', label: 'classes that should be kept apart', n: s.clashes.length, color: 'red' },
    { key: 'expired', label: 'expired', n: s.expired, color: 'red' },
    { key: 'peroxide', label: 'peroxide test due', n: s.peroxide, color: 'grape' },
    { key: 'conflicts', label: 'not allowed in this storage', n: s.conflicts, color: 'orange' },
    { key: 'missing', label: 'missing', n: s.missing, color: 'gray' },
    { key: 'expiring', label: 'expiring within 30 days', n: s.expiring, color: 'yellow' },
    { key: 'low', label: 'running low', n: s.low, color: 'yellow' },
  ].filter((a) => a.n > 0)
}

/** Most common storage class (general only if nothing else is there). */
export function dominantClass(s: Stats | undefined): string | null {
  if (!s || !s.bottles) return null
  const rest = Object.entries(s.classes).filter(([k]) => k !== 'general').sort((a, b) => b[1] - a[1])
  return rest[0]?.[0] ?? 'general'
}

/** 0–1 fill: bottles over the bottles it holds; without a set size, relative to the fullest one in view. */
export function fillOf(s: Stats | undefined, capacity: number, maxInView: number): number | null {
  if (!s) return null
  if (capacity > 0) return s.bottles / capacity
  return maxInView > 0 ? s.bottles / maxInView : 0
}

export function fillColor(f: number): string {
  if (f > 1) return '#b91c1c'
  if (f >= 0.85) return '#ef4444'
  if (f >= 0.6) return '#f59e0b'
  if (f > 0) return '#22c55e'
  return '#cbd5e1'
}

const MUTED = '#e5e7eb'

/** Colour of a map item in a colour mode. Things that store nothing go grey in the data modes. */
export function itemColor(kind: string, label: string, storagePath: string, mode: ColorMode, s: Stats | undefined, capacity: number, maxInView: number): string {
  if (mode === 'look' || (!s && kind !== 'storage' && kind !== 'consumables')) {
    return mode === 'look' ? naturalColor(kind, label, storagePath) : MUTED
  }
  if (mode === 'hazard') {
    if (s?.clashes.length) return '#dc2626'
    const d = dominantClass(s)
    return d ? CLASS_INFO[d]?.color ?? '#94a3b8' : MUTED
  }
  if (mode === 'fill') {
    const f = fillOf(s, capacity, maxInView)
    return f == null ? MUTED : fillColor(f)
  }
  const a = alertsOf(s)
  if (!a.length) return s?.bottles ? '#86efac' : MUTED
  return ['red', 'grape'].includes(a[0].color) ? '#ef4444' : a[0].color === 'orange' ? '#fb923c' : '#facc15'
}

/** Short spoken summary for screen readers and tooltips. */
export function describe(name: string, s: Stats | undefined): string {
  if (!s) return name
  const parts = [`${s.bottles} bottle${s.bottles === 1 ? '' : 's'}`]
  for (const a of alertsOf(s)) parts.push(`${a.n} ${a.label}`)
  if (s.hits) parts.push(`${s.hits} matching the search`)
  return `${name}: ${parts.join(', ')}`
}
