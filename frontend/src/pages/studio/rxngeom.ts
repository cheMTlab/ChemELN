/** Geometry of bimolecular reactant complexes: approach along an atom's outward direction
 * (e.g. backside attack) or face-to-face stacking for concerted cycloadditions. */

export type Vec = [number, number, number]
export type Mol = { sym: string[]; pos: Vec[]; charge: number; mult: number; label: string }

export const RADII: Record<string, number> = { H: 0.31, C: 0.76, N: 0.71, O: 0.66, F: 0.57, P: 1.07, S: 1.05, Cl: 1.02, Br: 1.2, I: 1.39, B: 0.84, Si: 1.11 }

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const mul = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k, a[2] * k]
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a: Vec): Vec => { const l = Math.hypot(...a) || 1; return mul(a, 1 / l) }
const dist = (a: Vec, b: Vec) => Math.hypot(...sub(a, b))
/** Rodrigues rotation of v about a unit axis k by angle t. */
const rot = (v: Vec, k: Vec, t: number): Vec => add(add(mul(v, Math.cos(t)), mul(cross(k, v), Math.sin(t))), mul(k, dot(k, v) * (1 - Math.cos(t))))
const centroid = (p: Vec[]): Vec => mul(p.reduce((s, x) => add(s, x), [0, 0, 0] as Vec), 1 / p.length)

export function parseXyzMol(xyz: string, charge = 0, mult = 1, label = ''): Mol {
  const lines = xyz.trim().split('\n')
  const n = parseInt(lines[0], 10)
  const sym: string[] = [], pos: Vec[] = []
  for (const l of lines.slice(2, 2 + n)) { const p = l.trim().split(/\s+/); sym.push(p[0]); pos.push([+p[1], +p[2], +p[3]]) }
  return { sym, pos, charge, mult, label }
}
export const toXyz = (sym: string[], pos: Vec[], title: string) => `${sym.length}\n${title}\n${sym.map((s, i) => `${s} ${pos[i].map((v) => v.toFixed(6)).join(' ')}`).join('\n')}\n`

/** Place B so that its atom b faces A's atom a along A's outward direction, at distance d,
 * then rotate B about that axis by theta (radians). */
export function placeComplex(A: Mol, B: Mol, a: number, b: number, d: number, theta: number): Vec[] {
  let uA = sub(A.pos[a], centroid(A.pos))
  uA = Math.hypot(...uA) < 1e-3 ? [0, 0, 1] : norm(uA)
  let uB = sub(B.pos[b], centroid(B.pos))
  uB = Math.hypot(...uB) < 1e-3 ? [0, 0, 1] : norm(uB)
  const target = mul(uA, -1)
  // rotation taking uB onto -uA
  const axis = cross(uB, target)
  const s = Math.hypot(...axis), c = dot(uB, target)
  const k: Vec = s < 1e-6 ? (Math.abs(uB[0]) < 0.9 ? norm(cross(uB, [1, 0, 0])) : norm(cross(uB, [0, 1, 0]))) : mul(axis, 1 / s)
  const ang = s < 1e-6 ? (c > 0 ? 0 : Math.PI) : Math.atan2(s, c)
  const bAtom = B.pos[b]
  return B.pos.map((p) => {
    let v = rot(sub(p, bAtom), k, ang)
    v = rot(v, uA, theta)
    return add(add(A.pos[a], mul(uA, d)), v)
  })
}

/** Local plane normal of a molecule at a pair of atoms: from the atom farthest from their line. */
function pairNormal(M: Mol, i: number, j: number): Vec {
  const e = norm(sub(M.pos[j], M.pos[i]))
  let best: Vec | null = null, bd = 0.3
  M.pos.forEach((p, k) => {
    if (k === i || k === j) return
    const v = sub(p, M.pos[i])
    const perp = sub(v, mul(e, dot(v, e)))
    if (Math.hypot(...perp) > bd) { bd = Math.hypot(...perp); best = perp }
  })
  const ref: Vec = best ?? (Math.abs(e[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])
  return norm(cross(e, ref))
}

/** Face-to-face approach for a concerted cycloaddition: B's pair (b, b2) is laid parallel
 * over A's pair (a, a2), the two π-faces facing each other, midpoints d apart; then B is
 * turned by theta about the approach normal. */
export function placeConcerted(A: Mol, B: Mol, a: number, b: number, a2: number, b2: number, d: number, theta = 0): Vec[] {
  const e1 = norm(sub(A.pos[a2], A.pos[a])), e3 = pairNormal(A, a, a2), e2 = cross(e3, e1)
  const f1 = norm(sub(B.pos[b2], B.pos[b])), f3 = pairNormal(B, b, b2), f2 = cross(f3, f1)
  const midA = mul(add(A.pos[a], A.pos[a2]), 0.5), midB = mul(add(B.pos[b], B.pos[b2]), 0.5)
  // put B on the side of A's face that points away from A's own centre
  const side = dot(sub(centroid(A.pos), midA), e3) > 0 ? -1 : 1
  const n = mul(e3, side)
  const tgt: [Vec, Vec, Vec] = [e1, mul(e2, -side), mul(e3, -side)] // f1, f2, f3 map onto these
  return B.pos.map((p) => {
    const v = sub(p, midB)
    const c: Vec = [dot(v, f1), dot(v, f2), dot(v, f3)]
    let w = add(add(mul(tgt[0], c[0]), mul(tgt[1], c[1])), mul(tgt[2], c[2]))
    w = rot(w, n, theta)
    return add(add(midA, mul(n, d)), w)
  })
}

/** Rotation about the approach axis that brings a second pair of atoms closest (concerted). */
export function bestTheta(A: Mol, B: Mol, a: number, b: number, d: number, a2: number, b2: number) {
  let best = 0, bd = Infinity
  for (let deg = 0; deg < 360; deg += 3) {
    const p = placeComplex(A, B, a, b, d, (deg * Math.PI) / 180)
    const x = dist(A.pos[a2], p[b2])
    if (x < bd) { bd = x; best = deg }
  }
  return best
}



/** A hand placement of one fragment: rotation about its own centre (degrees, about x then y
 * then z) and a shift (Å). */
export type Move = { dx: number; dy: number; dz: number; rx: number; ry: number; rz: number }
export const NO_MOVE: Move = { dx: 0, dy: 0, dz: 0, rx: 0, ry: 0, rz: 0 }

export function transformFragment(pos: Vec[], m: Move): Vec[] {
  if (!pos.length) return pos
  const c = centroid(pos)
  const t = (deg: number) => (deg * Math.PI) / 180
  return pos.map((p) => {
    let v = sub(p, c)
    if (m.rx) v = rot(v, [1, 0, 0], t(m.rx))
    if (m.ry) v = rot(v, [0, 1, 0], t(m.ry))
    if (m.rz) v = rot(v, [0, 0, 1], t(m.rz))
    return add(add(v, c), [m.dx, m.dy, m.dz])
  })
}

/** Put an extra partner (catalyst, base, second substrate) next to an existing complex, clear of
 * it: along +y for the first extra, −y for the second, then ±z; move it by hand afterwards. */
export function placeBeside(existing: Vec[], frag: Vec[], k: number): Vec[] {
  if (!frag.length) return frag
  const c0 = existing.length ? centroid(existing) : ([0, 0, 0] as Vec)
  const r0 = existing.length ? Math.max(...existing.map((p) => dist(p, c0))) : 0
  const c1 = centroid(frag)
  const r1 = Math.max(...frag.map((p) => dist(p, c1)))
  const dirs: Vec[] = [[0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
  const target = add(c0, mul(dirs[k % dirs.length], r0 + r1 + 2.5))
  return frag.map((p) => add(sub(p, c1), target))
}
