// Reaction SMILES groupings (ported from abspace shared/structure-editor/groupedReactionSmiles.js).
// The reaction SMILES the server derives from the table groups salts in parentheses, "A.(B.C).D>>E": one molecule
// made of several fragments. Indigo, reading it so, treats the reaction as a query and aromatic rings become
// "single or aromatic" bonds. Ketcher's grouping is the extended one, "A.B.C.D>>E |f:1.2|", which Indigo reads
// well: these helpers convert between the two. Strings without groupings (or already extended) stay as they are.

// Fragments of one part (reactants, agents or products): each "(...)" at the start of a component is a group
function splitPart(part: string): { fragments: string[]; groups: { from: number; count: number }[] } | null {
  const fragments: string[] = []
  const groups: { from: number; count: number }[] = []
  let i = 0
  let current = ''
  const flush = () => {
    if (current) fragments.push(current)
    current = ''
  }
  while (i < part.length) {
    const ch = part[i]
    if (ch === '(' && current === '') {
      // A branch ("CC(=O)O") always follows an atom: a parenthesis at the start of a component is a group
      let depth = 0
      let j = i
      for (; j < part.length; j++) {
        if (part[j] === '(') depth++
        else if (part[j] === ')' && --depth === 0) break
      }
      if (j >= part.length) return null
      const inner = part.slice(i + 1, j).split('.').filter(Boolean)
      groups.push({ from: fragments.length, count: inner.length })
      fragments.push(...inner)
      i = j + 1
      if (part[i] === '.') i++
      continue
    }
    if (ch === '.') {
      flush()
      i++
      continue
    }
    current += ch
    i++
  }
  flush()
  return { fragments, groups }
}

export function groupedToExtendedSmiles(smiles: string | null | undefined): string {
  const text = String(smiles ?? '').trim()
  if (!text || text.startsWith('{') || text.includes(' |') || !text.includes('(')) return text
  const parts = text.split('>')
  if (parts.length !== 3) return text
  const pieces = parts.map(splitPart)
  if (pieces.some((p) => !p) || !pieces.some((p) => p!.groups.length)) return text
  const grouped: string[] = []
  let offset = 0
  for (const { fragments, groups } of pieces as NonNullable<ReturnType<typeof splitPart>>[]) {
    for (const { from, count } of groups) {
      if (count > 1) grouped.push(Array.from({ length: count }, (_, k) => offset + from + k).join('.'))
    }
    offset += fragments.length
  }
  const base = pieces.map((p) => p!.fragments.join('.')).join('>')
  return grouped.length ? `${base} |f:${grouped.join(',')}|` : base
}

// The reverse, for the SMILES coming out of Ketcher ("A.B.C>>D |f:0.1|"): the server reads the groups in parentheses
// ("(A.B).C>>D"), not the extended format. An extension that is not only "f:" leaves the string as it is.
function topLevelFragments(part: string): string[] {
  const pieces: string[] = []
  let depth = 0
  let inAtom = false
  let start = 0
  for (let i = 0; i < part.length; i++) {
    const ch = part[i]
    if (ch === '[') inAtom = true
    else if (ch === ']') inAtom = false
    else if (inAtom) continue
    else if (ch === '(') depth++
    else if (ch === ')') depth--
    else if (ch === '.' && depth === 0) {
      pieces.push(part.slice(start, i))
      start = i + 1
    }
  }
  pieces.push(part.slice(start))
  return pieces.filter(Boolean)
}

export function extendedToGroupedSmiles(smiles: string | null | undefined): string {
  const text = String(smiles ?? '').trim()
  const match = /^(\S+)\s+\|(.*)\|$/.exec(text)
  if (!match || !match[2].startsWith('f:')) return text
  const tokens = match[2].slice(2).split(',')
  if (!tokens.every((t) => /^\d+(\.\d+)+$/.test(t))) return text
  const parts = match[1].split('>')
  if (parts.length !== 3) return text
  const fragments = parts.map(topLevelFragments)
  const total = fragments.reduce((sum, f) => sum + f.length, 0)
  const groupAt = new Map<number, number[]>() // index of the first fragment -> indices of the group
  const inGroup = new Set<number>()
  for (const token of tokens) {
    const indices = token.split('.').map(Number)
    const consecutive = indices.every((n, k) => n < total && (k === 0 || n === indices[k - 1] + 1))
    if (!consecutive || indices.some((n) => inGroup.has(n))) return text
    indices.forEach((n) => inGroup.add(n))
    groupAt.set(indices[0], indices)
  }
  let index = 0
  const rebuilt = fragments.map((part) => {
    const out: string[] = []
    const end = index + part.length
    while (index < end) {
      const group = groupAt.get(index)
      if (group) {
        if (index + group.length > end) return null // the group crosses the arrow
        out.push(`(${part.slice(index - (end - part.length), index - (end - part.length) + group.length).join('.')})`)
        index += group.length
      } else {
        out.push(part[index - (end - part.length)])
        index++
      }
    }
    return out.join('.')
  })
  return rebuilt.includes(null) ? text : rebuilt.join('>')
}

// Net charge of one fragment from its bracket atoms: "[NH4+]" 1, "[O-]" -1, "[Fe+3]" and "[Fe+++]" 3; a nitro group
// "[N+](=O)[O-]" 0
export function netCharge(smiles: string | null | undefined): number {
  let total = 0
  for (const match of String(smiles ?? '').matchAll(/\[([^\]]+)\]/g)) {
    const inner = match[1].replace(/:\d+$/, '')
    const charge = /([+-])(\d+|[+-]*)$/.exec(inner)
    if (!charge) continue
    const size = /^\d+$/.test(charge[2]) ? Number(charge[2]) : 1 + charge[2].length
    total += charge[1] === '+' ? size : -size
  }
  return total
}

// Since 25/11 the "+" between two molecules is not needed: Ketcher groups the fragments of reactants (or products)
// drawn without a "+" between them ("A.B.C>>D |f:0.1.2|"); only the ions among them stay together (a salt drawn as
// two ions), every neutral fragment is a molecule of its own. The ions of a group are put one after the other, so
// that extendedToGroupedSmiles can write them "(A.B)". Anything else than a plain "f:" grouping stays as it is.
export function ionsOnlyGroups(smiles: string | null | undefined): string {
  const text = String(smiles ?? '').trim()
  const match = /^(\S+)\s+\|(.*)\|$/.exec(text)
  if (!match || !match[2].startsWith('f:')) return text
  const tokens = match[2].slice(2).split(',')
  if (!tokens.every((t) => /^\d+(\.\d+)+$/.test(t))) return text
  const parts = match[1].split('>')
  if (parts.length !== 3) return text
  const fragments = parts.map(topLevelFragments)
  const all = fragments.flat()
  const partOf = fragments.flatMap((part, p) => part.map(() => p))
  const groups: number[][] = []
  for (const token of tokens) {
    const indices = token.split('.').map(Number)
    if (indices.some((n) => n >= all.length || partOf[n] !== partOf[indices[0]])) return text
    const ions = indices.filter((n) => netCharge(all[n]) !== 0)
    if (ions.length > 1) groups.push(ions)
  }
  // The new order of each part: a group of ions where its first ion is, the other fragments where they are
  const order: number[] = []
  const placed = new Set<number>()
  all.forEach((_, n) => {
    if (placed.has(n)) return
    const group = groups.find((g) => g.includes(n))
    for (const m of group ?? [n]) {
      order.push(m)
      placed.add(m)
    }
  })
  const position = new Map(order.map((n, k) => [n, k]))
  const rebuilt = [0, 1, 2].map((p) => order.filter((n) => partOf[n] === p).map((n) => all[n]).join('.')).join('>')
  if (!groups.length) return rebuilt
  return `${rebuilt} |f:${groups.map((g) => g.map((n) => position.get(n)).join('.')).join(',')}|`
}

/** The molecules of one side of a reaction SMILES: top-level dots split, a "(A.B)" group is one molecule */
export function partMolecules(part: string): string[] {
  const pieces: string[] = []
  let depth = 0
  let start = 0
  let inAtom = false
  for (let i = 0; i < part.length; i += 1) {
    const char = part[i]
    if (char === '[') inAtom = true
    else if (char === ']') inAtom = false
    else if (inAtom) continue
    else if (char === '(') depth += 1
    else if (char === ')') depth -= 1
    else if (char === '.' && depth === 0) {
      pieces.push(part.slice(start, i))
      start = i + 1
    }
  }
  pieces.push(part.slice(start))
  return pieces.map((p) => ungroup(p.trim())).filter(Boolean)
}

function ungroup(piece: string) {
  if (!piece.startsWith('(') || !piece.endsWith(')')) return piece
  let depth = 0
  for (let i = 0; i < piece.length; i += 1) {
    if (piece[i] === '(') depth += 1
    else if (piece[i] === ')') depth -= 1
    if (depth === 0) return i === piece.length - 1 ? piece.slice(1, -1) : piece
  }
  return piece
}
