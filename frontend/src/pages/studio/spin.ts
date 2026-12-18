/** Spin of molecules that meet. Spin is conserved on one surface: together they can be anything
 * from |S_a − S_b| to S_a + S_b, and the lowest is the default (bonds form between paired
 * electrons). Two doublet radicals couple as a singlet; a triplet meeting a closed-shell
 * molecule stays a triplet (a sensitised [2+2], a triplet carbene adding to an alkene). */
export function spinChoices(mults: number[]) {
  const u = mults.map((m) => Math.max(0, m - 1))
  const total = u.reduce((a, b) => a + b, 0)
  const top = Math.max(0, ...u)
  const lowest = Math.max(top - (total - top), total % 2) + 1
  return {
    unpaired: total,
    /** the default: the lowest total spin allowed */
    lowest,
    /** every unpaired electron parallel */
    highest: total + 1,
    /** paired as far as the electron count allows: only after an intersystem crossing */
    paired: (total % 2) + 1,
  }
}

export type SpinMode = 'conserved' | 'parallel' | 'singlet'

export function totalMultiplicity(mults: number[], mode: SpinMode): number {
  const c = spinChoices(mults)
  return mode === 'parallel' ? c.highest : mode === 'singlet' ? c.paired : c.lowest
}
