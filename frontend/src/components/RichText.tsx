/** Scientific text with proper sub- and superscripts:
 *   K_SV → K<sub>SV</sub>, E_T(30), k_B; e^intercept, x^2;
 *   H2O, Na2SO4, Pd(PPh3)4, Et3NH+ (formula digits down, charges up); DMSO-d6; pKa, pKa2. */
import { Fragment, type ReactNode } from 'react'

// a token that looks like a chemical formula: element symbols (and groups) with counts
const FORMULA = /^(?:\(?(?:[A-Z][a-z]?|Ph|Me|Et|Bu|Pr|Ac|Ts|Bn)\d*\)?\d*)+[+-−]?$/
const ELEMENT_RUN = /([A-Z][a-z]?|Ph|Me|Et|Bu|Pr|Ac|Ts|Bn|\))(\d+)/g

function formula(token: string, key: string): ReactNode {
  // A260, Q5, C18: a letter and a number, not a formula
  if (/^[A-Za-z]\d{2,}$/.test(token) || !/\d/.test(token) && !/[+−-]$/.test(token)) return token
  const charge = /[A-Za-z)\d]([+−-])$/.exec(token)
  const body = charge ? token.slice(0, -1) : token
  const out: ReactNode[] = []
  let last = 0
  let k = 0
  for (const m of body.matchAll(ELEMENT_RUN)) {
    const i = m.index!
    out.push(body.slice(last, i + m[1].length))
    out.push(<sub key={`${key}s${k++}`}>{m[2]}</sub>)
    last = i + m[0].length
  }
  out.push(body.slice(last))
  if (charge) out.push(<sup key={`${key}c`}>{charge[1] === '-' ? '−' : charge[1]}</sup>)
  return <Fragment key={key}>{out}</Fragment>
}

export function rich(text: string): ReactNode {
  if (!text) return text
  const out: ReactNode[] = []
  // split into words and the rest, keeping separators
  const parts = text.split(/(\s+|[,;:=/·×]+)/)
  parts.forEach((p, i) => {
    const key = `p${i}`
    if (!p || /^\s+$/.test(p) || /^[,;:=/·×]+$/.test(p)) { out.push(p); return }
    // explicit markers first: K_SV, E_T(30), k_B, e^x, x^2
    if (/[_^]/.test(p)) {
      const bits = p.split(/([_^])(\{[^}]*\}|[A-Za-z0-9+\-−]+)/)
      const nodes: ReactNode[] = []
      for (let j = 0; j < bits.length; j++) {
        if (bits[j] === '_' || bits[j] === '^') {
          const v = (bits[j + 1] ?? '').replace(/^\{|\}$/g, '')
          nodes.push(bits[j] === '_' ? <sub key={`${key}x${j}`}>{v}</sub> : <sup key={`${key}x${j}`}>{v}</sup>)
          j++
        } else if (bits[j]) nodes.push(bits[j])
      }
      out.push(<Fragment key={key}>{nodes}</Fragment>)
      return
    }
    // SN1, SN2, SNAr: the N is the subscript
    const sn = /^(\(?)S(N)(1|2|Ar)(\)?)$/.exec(p)
    if (sn) { out.push(<Fragment key={key}>{sn[1]}S<sub>N</sub>{sn[3]}{sn[4]}</Fragment>); return }
    // pKa, pKa2, pKb
    const pk = /^(\(?)pK([ab])(\d?)(\)?)$/.exec(p)
    if (pk) { out.push(<Fragment key={key}>{pk[1]}pK<sub>{pk[2]}{pk[3]}</sub>{pk[4]}</Fragment>); return }
    // deuterated solvents: DMSO-d6, THF-d8
    const d = /^(.+-d)(\d+)$/.exec(p)
    if (d) { out.push(<Fragment key={key}>{d[1]}<sub>{d[2]}</sub></Fragment>); return }
    // formula inside brackets or with a trailing bracket: (H2O), (CH3)
    const wrap = /^([([]?)(.*?)([)\]]?)$/.exec(p)!
    const core = wrap[2]
    if (core && FORMULA.test(core) && /[A-Z]/.test(core)) {
      out.push(<Fragment key={key}>{wrap[1]}{formula(core, key)}{wrap[3]}</Fragment>)
      return
    }
    out.push(p)
  })
  return <>{out}</>
}

/** For places that only take plain text (chart axes): Unicode subscript digits. */
const SUB: Record<string, string> = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉', '+': '₊', '-': '₋' }
export function plainSub(text: string): string {
  const sub = (v: string) => [...v].map((c) => SUB[c] ?? c).join('')
  return text
    .replace(/_\{([^}]*)\}|_([0-9+-]+)/g, (_m, a, b) => sub(a ?? b))
    .split(/(\s+|[,;:=/·×()]+)/)
    .map((tok) => (FORMULA.test(tok) && /[A-Z]/.test(tok) && /\d/.test(tok) && !/^[A-Za-z]\d{2,}$/.test(tok)
      ? tok.replace(ELEMENT_RUN, (_m, el, n) => el + sub(n))
      : tok))
    .join('')
}
