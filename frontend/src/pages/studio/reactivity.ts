/** Conceptual-DFT reactivity of two reactants from vertical IP/EA and condensed Fukui indices.
 *
 * μ = −(IP + EA)/2 (chemical potential), η = IP − EA (hardness, Parr–Pearson), ω = μ²/2η
 * (electrophilicity, Parr 1999). Electrons flow from the higher μ to the lower one,
 * ΔN = (μA − μB)/(ηA + ηB) (> 0: A gives electrons to B). Δω above ~1 eV marks a polar
 * reaction (Domingo). FMO-like gaps from IP/EA: IP(A) − EA(B) is "HOMO(A) → LUMO(B)"; the
 * smaller of the two is the dominant interaction (e.g. normal vs inverse electron demand).
 */

export type Fukui = { atom: number; symbol: string; f_plus: number; f_minus: number; f_zero: number }
export type Descriptors = { ip: number; ea: number; fukui?: Fukui[]; radical?: boolean; label?: string }

export function cdft(d: Descriptors) {
  const mu = -(d.ip + d.ea) / 2
  const eta = d.ip - d.ea
  return { mu, eta, omega: (mu * mu) / (2 * eta) }
}

const top = (f: Fukui[] | undefined, key: 'f_plus' | 'f_minus' | 'f_zero', n = 1) =>
  [...(f ?? [])].filter((x) => x.symbol !== 'H').sort((a, b) => b[key] - a[key]).slice(0, n)

export function pairAnalysis(A: Descriptors, B: Descriptors, concerted = false) {
  const a = cdft(A), b = cdft(B)
  const dN = (a.mu - b.mu) / (a.eta + b.eta) // > 0: A donates to B
  const donor = dN >= 0 ? 'A' : 'B'
  const gapAB = A.ip - B.ea // A's HOMO with B's LUMO
  const gapBA = B.ip - A.ea
  const dOmega = Math.abs(a.omega - b.omega)
  const radical = A.radical || B.radical
  // suggested bonding atoms
  let pairs: [number, number][] = []
  let rationale = ''
  const n = concerted ? 2 : 1
  if (radical) {
    const ra = top(A.fukui, 'f_zero', n), rb = top(B.fukui, 'f_zero', n)
    pairs = ra.map((x, i) => [x.atom, rb[i]?.atom ?? rb[0]?.atom] as [number, number]).filter((p) => p[1] != null)
    rationale = 'radical reaction: the largest f⁰ on each partner'
  } else {
    const nuc = donor === 'A' ? A : B, ele = donor === 'A' ? B : A
    const tn = top(nuc.fukui, 'f_minus', n), te = top(ele.fukui, 'f_plus', n)
    const raw = tn.map((x, i) => [x.atom, te[i]?.atom ?? te[0]?.atom] as [number, number]).filter((p) => p[1] != null)
    pairs = donor === 'A' ? raw : raw.map(([x, y]) => [y, x] as [number, number])
    rationale = `${donor} is the nucleophile: its largest f⁻ meets the largest f⁺ of ${donor === 'A' ? 'B' : 'A'}`
  }
  return {
    a, b, dN, donor,
    electrophile: a.omega > b.omega ? 'A' : 'B',
    dOmega,
    polar: dOmega > 1.0 ? 'polar' : dOmega > 0.5 ? 'moderately polar' : 'non-polar',
    gapAB, gapBA,
    dominant: gapAB <= gapBA ? 'HOMO(A) → LUMO(B)' : 'HOMO(B) → LUMO(A)',
    pairs, rationale,
  }
}
