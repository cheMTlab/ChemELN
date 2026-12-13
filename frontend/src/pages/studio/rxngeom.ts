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

/** One atom bonding to two atoms of the other partner at once: carbene or nitrene [2+1],
 * cheletropic additions, a halonium or epoxidation-like approach. The apex sits d above the
 * middle of the pair, along the pair's π normal, pointing its own substituents away.
 * `apexInB`: the shared atom belongs to B (pair a, a2 in A); otherwise it is A's atom a and
 * the pair (b, b2) belongs to B. Returns B's positions, turned by theta about the approach. */
export function placeApex(A: Mol, B: Mol, apexInB: boolean, i: number, j: number, k: number, d: number, theta = 0): Vec[] {
  const turn = (v: Vec, axis: Vec) => (theta ? rot(v, axis, theta) : v)
  const orient = (from: Vec, to: Vec): ((v: Vec) => Vec) => {
    const axis = cross(from, to)
    const s = Math.hypot(...axis), c = dot(from, to)
    if (s < 1e-6) {
      if (c > 0) return (v) => v
      const perp: Vec = Math.abs(from[0]) < 0.9 ? norm(cross(from, [1, 0, 0])) : norm(cross(from, [0, 1, 0]))
      return (v) => rot(v, perp, Math.PI)
    }
    const ax = mul(axis, 1 / s), ang = Math.atan2(s, c)
    return (v) => rot(v, ax, ang)
  }
  if (apexInB) {
    // pair (i, j) in A, apex k in B
    const mid = mul(add(A.pos[i], A.pos[j]), 0.5)
    let n = pairNormal(A, i, j)
    if (dot(sub(centroid(A.pos), mid), n) > 0) n = mul(n, -1)
    let u = sub(centroid(B.pos), B.pos[k])
    u = Math.hypot(...u) < 1e-3 ? [0, 0, 1] : norm(u)
    const R = orient(u, n) // B's body points away from A
    return B.pos.map((p) => add(add(mid, mul(n, d)), turn(R(sub(p, B.pos[k])), n)))
  }
  // apex i in A, pair (j, k) in B
  let uA = sub(A.pos[i], centroid(A.pos))
  uA = Math.hypot(...uA) < 1e-3 ? [0, 0, 1] : norm(uA)
  const midB = mul(add(B.pos[j], B.pos[k]), 0.5)
  let f = pairNormal(B, j, k)
  if (dot(sub(centroid(B.pos), midB), f) > 0) f = mul(f, -1) // f points from B's face outwards
  const R = orient(f, mul(uA, -1)) // the face looks back at the apex
  return B.pos.map((p) => add(add(A.pos[i], mul(uA, d)), turn(R(sub(p, midB)), uA)))
}

export type Pair = [number, number]

/** Lay B next to A for any set of bonds that change (atoms numbered A first, then B).
 * Uses the bonds between A and B: one → head-on approach; two sharing an atom → apex
 * approach ([2+1]); two separate → face to face ([2+2], [3+2], [4+2]). Bonds inside A or
 * inside B (the C–X of an SN2, the C–H of an E2) do not move anything. */
export function placeForPairs(A: Mol, B: Mol, pairs: Pair[], d: number, theta = 0): Vec[] | null {
  const nA = A.sym.length
  const inter = pairs
    .map(([x, y]) => (x < nA && y >= nA ? [x, y - nA] : y < nA && x >= nA ? [y, x - nA] : null))
    .filter((p): p is Pair => !!p)
  if (!inter.length) return null
  const [[a, b], second] = inter
  if (!second) return placeComplex(A, B, a, b, d, theta)
  const [a2, b2] = second
  if (a === a2 && b === b2) return placeComplex(A, B, a, b, d, theta)
  if (b === b2) return placeApex(A, B, true, a, a2, b, d, theta)
  if (a === a2) return placeApex(A, B, false, a, b, b2, d, theta)
  return placeConcerted(A, B, a, b, a2, b2, d, theta)
}

/** Typical bonded distance of two elements and whether a pair is now bonded (forming vs breaking). */
export function bondChange(sym: string[], pos: Vec[], i: number, j: number, radii: Record<string, number>) {
  const now = dist(pos[i], pos[j])
  const bonded = (radii[sym[i]] ?? 0.8) + (radii[sym[j]] ?? 0.8)
  const breaking = now < 1.3 * bonded
  return { now: +now.toFixed(2), target: breaking ? +(now + 1.6).toFixed(2) : +(1.05 * bonded).toFixed(2), breaking }
}

/** bondChange for every picked bond, with the end of a 1,2-shift's breaking bond set by the
 * geometry: the migrating atom M stays next to its old partner A (A–B bonded, M moves from A to
 * B), so A···M ends near the geminal distance, not 1.6 Å further. Scanning it further pulls M
 * off the molecule (an atom loss instead of the shift). */
export function pairChanges(sym: string[], pos: Vec[], pairs: Pair[], radii: Record<string, number>) {
  const ch = pairs.map(([a, b]) => bondChange(sym, pos, a, b, radii))
  const bondLen = (i: number, j: number) => (radii[sym[i]] ?? 0.8) + (radii[sym[j]] ?? 0.8)
  return ch.map((c, k) => {
    if (!c.breaking) return c
    const [x, y] = pairs[k]
    for (const [m, a] of [[x, y], [y, x]]) {
      const f = pairs.findIndex(([p, q], kk) => kk !== k && !ch[kk].breaking && (p === m || q === m) && p !== a && q !== a)
      if (f < 0) continue
      const b = pairs[f][0] === m ? pairs[f][1] : pairs[f][0]
      const dab = dist(pos[a], pos[b])
      if (dab > 1.3 * bondLen(a, b)) continue  // A and B not bonded: a transfer between partners
      const r = ch[f].target
      const geminal = Math.sqrt(r * r + dab * dab - 2 * r * dab * Math.cos((115 * Math.PI) / 180))
      return { ...c, target: +Math.max(c.now + 0.4, geminal).toFixed(2) }
    }
    return c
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

/** Separate molecules in a structure (atoms joined by bonds), from covalent radii. */
export function fragments(sym: string[], pos: Vec[]): number[][] {
  const n = sym.length
  const seen = new Array<boolean>(n).fill(false)
  const out: number[][] = []
  for (let s = 0; s < n; s++) {
    if (seen[s]) continue
    const part: number[] = []
    const stack = [s]
    seen[s] = true
    while (stack.length) {
      const i = stack.pop()!
      part.push(i)
      for (let j = 0; j < n; j++) {
        if (seen[j]) continue
        const r = (RADII[sym[i]] ?? 0.8) + (RADII[sym[j]] ?? 0.8)
        if (dist(pos[i], pos[j]) < 1.25 * r) { seen[j] = true; stack.push(j) }
      }
    }
    out.push(part.sort((a, b) => a - b))
  }
  return out
}

/** The structure with each fragment moved by hand (rotation about its own centre, then a shift). */
export function moveFragments(pos: Vec[], frags: number[][], moves: Move[]): Vec[] {
  const out = pos.slice()
  frags.forEach((f, k) => {
    const m = moves[k]
    if (!m) return
    const moved = transformFragment(f.map((i) => pos[i]), m)
    f.forEach((i, t) => { out[i] = moved[t] })
  })
  return out
}

/** Shift that brings atoms a and b to distance d by moving b's side along a→b. */
export function shiftToDistance(pos: Vec[], a: number, b: number, d: number): Vec {
  const v = sub(pos[b], pos[a])
  const now = Math.hypot(...v) || 1
  return mul(v, (d - now) / now)
}

/** Molecular formula of some atoms, Hill order (C, H, then alphabetical): "C2H4", "Cl". */
export function formula(sym: string[]): string {
  const n: Record<string, number> = {}
  sym.forEach((s) => { n[s] = (n[s] ?? 0) + 1 })
  const keys = Object.keys(n).sort((a, b) => (a === 'C' ? -1 : b === 'C' ? 1 : a === 'H' ? -1 : b === 'H' ? 1 : a.localeCompare(b)))
  return keys.map((k) => `${k}${n[k] > 1 ? n[k] : ''}`).join('')
}

/** Every separate molecule of the partners (in the order their atoms are joined), to move one by
 * one: a partner that is itself a complex or an ion pair gives several pieces. Labels: the
 * partner's name when it is one molecule, else its name and each molecule's formula. */
export function splitPieces(parts: { name: string; mol: { sym: string[]; pos: Vec[] } }[]): { label: string; atoms: number[] }[] {
  const out: { label: string; atoms: number[] }[] = []
  let offset = 0
  for (const { name, mol } of parts) {
    const frs = fragments(mol.sym, mol.pos)
    const seen: Record<string, number> = {}
    for (const f of frs) {
      let label = name || 'Molecule'
      if (frs.length > 1) {
        const fm = formula(f.map((i) => mol.sym[i]))
        seen[fm] = (seen[fm] ?? 0) + 1
        const dup = frs.filter((g) => formula(g.map((i) => mol.sym[i])) === fm).length > 1
        label = `${name ? `${name}: ` : ''}${fm}${dup ? ` (${seen[fm]})` : ''}`
      }
      out.push({ label, atoms: f.map((i) => i + offset) })
    }
    offset += mol.sym.length
  }
  return out
}

/** A picked bond's key, the same whichever atom was tapped first. */
export const pairKey = ([a, b]: Pair) => (a < b ? `${a}-${b}` : `${b}-${a}`)

/** pairChanges with the user's switches: a picked bond tapped to switch is scanned the other
 * way (a forming bond breaks, to +1.6 Å; a breaking bond forms, to 1.05 × its usual length). */
export function withSwitches(changes: { now: number; target: number; breaking: boolean }[], sym: string[], pairs: Pair[], switched: string[], radii: Record<string, number>) {
  return changes.map((c, k) => {
    if (!pairs[k] || !switched.includes(pairKey(pairs[k]))) return { ...c, switched: false }
    const [a, b] = pairs[k]
    const bonded = (radii[sym[a]] ?? 0.8) + (radii[sym[b]] ?? 0.8)
    const breaking = !c.breaking
    return { ...c, breaking, switched: true, target: breaking ? +(c.now + 1.6).toFixed(2) : +(1.05 * bonded).toFixed(2) }
  })
}

/** Switch a picked bond between forming and breaking. */
export const toggleSwitch = (switched: string[], pair: Pair) => {
  const k = pairKey(pair)
  return switched.includes(k) ? switched.filter((x) => x !== k) : [...switched, k]
}
