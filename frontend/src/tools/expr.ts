/** A small, safe formula language for lab-manager calculators (no eval): numbers, names,
 * + - * / ^ (power, right-associative), unary minus, parentheses, functions and constants. */

const FUNCS: Record<string, (...a: number[]) => number> = {
  ln: Math.log, log: Math.log10, log10: Math.log10, log2: Math.log2, exp: Math.exp, sqrt: Math.sqrt,
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
  abs: Math.abs, min: Math.min, max: Math.max, pow: Math.pow, round: (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d,
  floor: Math.floor, ceil: Math.ceil,
}
export const CONSTANTS: Record<string, number> = {
  pi: Math.PI, e: Math.E, R: 8.314462618, NA: 6.02214076e23, F: 96485.33212, h: 6.62607015e-34,
  c: 299792458, kB: 1.380649e-23, T0: 273.15,
}

type Tok = { t: 'num'; v: number } | { t: 'id'; v: string } | { t: 'op'; v: string }

function lex(s: string): Tok[] {
  const out: Tok[] = []
  let i = 0
  while (i < s.length) {
    const ch = s[i]
    if (/\s/.test(ch)) { i++; continue }
    const num = s.slice(i).match(/^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/)
    if (num) { out.push({ t: 'num', v: Number(num[0]) }); i += num[0].length; continue }
    const id = s.slice(i).match(/^[A-Za-z_]\w*/)
    if (id) { out.push({ t: 'id', v: id[0] }); i += id[0].length; continue }
    if ('+-*/^(),'.includes(ch)) { out.push({ t: 'op', v: ch }); i++; continue }
    throw new Error(`Unexpected "${ch}" in the formula`)
  }
  return out
}

export function evaluate(src: string, vars: Record<string, number>): number {
  const toks = lex(src)
  let p = 0
  const peek = () => toks[p]
  const isOp = (v: string) => peek()?.t === 'op' && peek()!.v === v
  const expect = (v: string) => { if (!isOp(v)) throw new Error(`Expected "${v}" in the formula`); p++ }
  const expr = (): number => {
    let x = term()
    while (isOp('+') || isOp('-')) { const o = toks[p++].v; const y = term(); x = o === '+' ? x + y : x - y }
    return x
  }
  const term = (): number => {
    let x = unary()
    while (isOp('*') || isOp('/')) { const o = toks[p++].v; const y = unary(); x = o === '*' ? x * y : x / y }
    return x
  }
  const unary = (): number => {
    if (isOp('-')) { p++; return -unary() }
    if (isOp('+')) { p++; return unary() }
    return power()
  }
  const power = (): number => {
    const b = atom()
    if (isOp('^')) { p++; return b ** unary() }
    return b
  }
  const atom = (): number => {
    const tk = toks[p++]
    if (!tk) throw new Error('The formula ends too early')
    if (tk.t === 'num') return tk.v
    if (tk.t === 'op' && tk.v === '(') { const x = expr(); expect(')'); return x }
    if (tk.t === 'id') {
      if (isOp('(')) {
        const f = FUNCS[tk.v]
        if (!f) throw new Error(`Unknown function ${tk.v}()`)
        p++
        const args: number[] = []
        if (!isOp(')')) { args.push(expr()); while (isOp(',')) { p++; args.push(expr()) } }
        expect(')')
        return f(...args)
      }
      if (tk.v in vars) return vars[tk.v]
      if (tk.v in CONSTANTS) return CONSTANTS[tk.v]
      throw new Error(`Unknown name "${tk.v}"`)
    }
    throw new Error(`Unexpected "${tk.v}" in the formula`)
  }
  const x = expr()
  if (p < toks.length) throw new Error(`Unexpected "${toks[p].v}" in the formula`)
  return x
}
