import { describe, expect, it } from 'vitest'

import { evaluate } from './expr'

describe('formula evaluator', () => {
  it('follows precedence, power and unary minus', () => {
    expect(evaluate('1 + 2 * 3', {})).toBe(7)
    expect(evaluate('2 ^ 3 ^ 2', {})).toBe(512)
    expect(evaluate('-2 ^ 2', {})).toBe(-4)
    expect(evaluate('(1 + 2) * 3', {})).toBe(9)
  })
  it('knows variables, constants and functions', () => {
    expect(evaluate('c * V / 1000', { c: 2, V: 500 })).toBe(1)
    expect(evaluate('ln(e)', {})).toBeCloseTo(1)
    expect(evaluate('max(1, x, 3)', { x: 5 })).toBe(5)
    expect(evaluate('R * T0', {})).toBeCloseTo(2271.1, 0)
    expect(evaluate('1.5e-3 * 2', {})).toBeCloseTo(0.003)
  })
  it('refuses anything else', () => {
    expect(() => evaluate('alert(1)', {})).toThrow()
    expect(() => evaluate("x'", { x: 1 })).toThrow()
    expect(() => evaluate('1 +', {})).toThrow()
    expect(() => evaluate('y', {})).toThrow()
  })
})
