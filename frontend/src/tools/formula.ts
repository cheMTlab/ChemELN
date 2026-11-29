/** Molecular formula parsing: average and monoisotopic masses, composition, DBE. */

// [average mass, monoisotopic mass of the most abundant isotope, valence for DBE]
export const ELEMENTS: Record<string, [number, number, number]> = {
  H: [1.008, 1.0078250319, 1], D: [2.0141, 2.0141017778, 1], He: [4.0026, 4.0026032, 0],
  Li: [6.94, 7.0160034, 1], Be: [9.0122, 9.0121822, 2], B: [10.81, 11.0093054, 3], C: [12.011, 12.0, 4],
  N: [14.007, 14.0030740052, 3], O: [15.999, 15.9949146221, 2], F: [18.998, 18.99840320, 1],
  Ne: [20.18, 19.9924402, 0], Na: [22.99, 22.9897697, 1], Mg: [24.305, 23.9850419, 2],
  Al: [26.982, 26.9815384, 3], Si: [28.085, 27.9769265, 4], P: [30.974, 30.9737615, 3],
  S: [32.06, 31.97207069, 2], Cl: [35.45, 34.96885271, 1], Ar: [39.948, 39.9623831, 0],
  K: [39.098, 38.9637069, 1], Ca: [40.078, 39.9625912, 2], Sc: [44.956, 44.9559102, 3],
  Ti: [47.867, 47.9479471, 4], V: [50.942, 50.9439637, 3], Cr: [51.996, 51.9405119, 3],
  Mn: [54.938, 54.9380496, 2], Fe: [55.845, 55.9349421, 2], Co: [58.933, 58.9332002, 2],
  Ni: [58.693, 57.9353479, 2], Cu: [63.546, 62.9296011, 2], Zn: [65.38, 63.9291466, 2],
  Ga: [69.723, 68.925581, 3], Ge: [72.63, 73.9211782, 4], As: [74.922, 74.9215964, 3],
  Se: [78.971, 79.9165218, 2], Br: [79.904, 78.9183376, 1], Kr: [83.798, 83.911507, 0],
  Rb: [85.468, 84.9117893, 1], Sr: [87.62, 87.9056143, 2], Y: [88.906, 88.9058479, 3],
  Zr: [91.224, 89.9047037, 4], Nb: [92.906, 92.9063775, 5], Mo: [95.95, 97.9054078, 6],
  Ru: [101.07, 101.9043495, 3], Rh: [102.91, 102.905504, 3], Pd: [106.42, 105.903483, 2],
  Ag: [107.87, 106.905093, 1], Cd: [112.41, 113.9033581, 2], In: [114.82, 114.903878, 3],
  Sn: [118.71, 119.9021966, 4], Sb: [121.76, 120.903818, 3], Te: [127.6, 129.9062228, 2],
  I: [126.9, 126.904468, 1], Xe: [131.29, 131.9041545, 0], Cs: [132.91, 132.905447, 1],
  Ba: [137.33, 137.905241, 2], La: [138.91, 138.906348, 3], Ce: [140.12, 139.905434, 3],
  Gd: [157.25, 157.924101, 3], Hf: [178.49, 179.946549, 4], Ta: [180.95, 180.947996, 5],
  W: [183.84, 183.950931, 6], Re: [186.21, 186.955751, 7], Os: [190.23, 191.961479, 4],
  Ir: [192.22, 192.962924, 3], Pt: [195.08, 194.964774, 2], Au: [196.97, 196.966552, 1],
  Hg: [200.59, 201.970626, 2], Tl: [204.38, 204.974412, 1], Pb: [207.2, 207.976636, 2],
  Bi: [208.98, 208.980383, 3], U: [238.03, 238.0507826, 6],
}

export type Composition = Record<string, number>

/** Parses C6H5COOH, Ca(OH)2, [Cu(NH3)4]SO4, CuSO4·5H2O / CuSO4.5H2O. */
export function parseFormula(formula: string): Composition {
  const parts = formula.replace(/\s+/g, '').split(/[·.*•]/)
  const total: Composition = {}
  for (const part of parts) {
    const m = part.match(/^(\d+)(.*)$/)
    const mult = m ? Number(m[1]) : 1
    const comp = parseGroup(m ? m[2] : part)
    for (const [el, n] of Object.entries(comp)) total[el] = (total[el] ?? 0) + n * mult
  }
  if (!Object.keys(total).length) throw new Error('Empty formula')
  return total
}

function parseGroup(s: string): Composition {
  const stack: Composition[] = [{}]
  let i = 0
  while (i < s.length) {
    const ch = s[i]
    if (ch === '(' || ch === '[') {
      stack.push({})
      i++
    } else if (ch === ')' || ch === ']') {
      i++
      let num = ''
      while (i < s.length && /\d/.test(s[i])) num += s[i++]
      const g = stack.pop()!
      const top = stack[stack.length - 1]
      if (!top) throw new Error('Unbalanced brackets')
      for (const [el, n] of Object.entries(g)) top[el] = (top[el] ?? 0) + n * (num ? Number(num) : 1)
    } else if (/[A-Z]/.test(ch)) {
      let el = ch
      i++
      while (i < s.length && /[a-z]/.test(s[i])) el += s[i++]
      let num = ''
      while (i < s.length && /\d/.test(s[i])) num += s[i++]
      if (!ELEMENTS[el]) throw new Error(`Unknown element ${el}`)
      const top = stack[stack.length - 1]
      top[el] = (top[el] ?? 0) + (num ? Number(num) : 1)
    } else if (ch === '+' || ch === '-') {
      i++ // ignore charges
    } else {
      throw new Error(`Unexpected "${ch}"`)
    }
  }
  if (stack.length !== 1) throw new Error('Unbalanced brackets')
  return stack[0]
}

export const molarMass = (c: Composition) => Object.entries(c).reduce((m, [el, n]) => m + ELEMENTS[el][0] * n, 0)
export const exactMass = (c: Composition) => Object.entries(c).reduce((m, [el, n]) => m + ELEMENTS[el][1] * n, 0)
export const ELECTRON = 0.000548579909

export function massPercent(c: Composition): Record<string, number> {
  const M = molarMass(c)
  return Object.fromEntries(Object.entries(c).map(([el, n]) => [el, (100 * ELEMENTS[el][0] * n) / M]))
}

/** Double-bond equivalents (rings + π bonds) from valences. */
export function dbe(c: Composition): number {
  let s = 0
  for (const [el, n] of Object.entries(c)) s += n * (ELEMENTS[el][2] - 2)
  return s / 2 + 1
}

export const hill = (c: Composition) => {
  const keys = Object.keys(c)
  const order = keys.includes('C') ? ['C', 'H', ...keys.filter((k) => k !== 'C' && k !== 'H').sort()] : keys.sort()
  return order.filter((k) => c[k]).map((k) => `${k}${c[k] === 1 ? '' : c[k]}`).join('')
}
