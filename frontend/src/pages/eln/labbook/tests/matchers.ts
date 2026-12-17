// The few DOM matchers of jest-dom the ported abspace tests use (the repo has no jest-dom)
import { expect } from 'vitest'

interface DomMatchers<R = unknown> {
  toBeInTheDocument(): R
  toHaveAttribute(name: string, value?: string): R
  toHaveClass(name: string): R
  toHaveValue(value: string | number | null): R
  toBeDisabled(): R
  toHaveTextContent(text: string | RegExp): R
}

declare module 'vitest' {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface Assertion<T = any> extends DomMatchers<T> {} // eslint-disable-line @typescript-eslint/no-explicit-any
}

const el = (x: unknown) => x as HTMLElement | null

expect.extend({
  toBeInTheDocument(received: unknown) {
    const node = el(received)
    const pass = !!node && node.ownerDocument?.contains(node)
    return { pass, message: () => `expected element ${pass ? 'not ' : ''}to be in the document` }
  },
  toHaveAttribute(received: unknown, name: string, value?: string) {
    const node = el(received)
    const has = !!node?.hasAttribute(name)
    const actual = node?.getAttribute(name)
    const pass = value === undefined ? has : has && actual === value
    return { pass, message: () => `expected ${name}${value === undefined ? '' : `="${value}"`}${pass ? ' not' : ''}, got ${actual}` }
  },
  toHaveClass(received: unknown, name: string) {
    const pass = !!el(received)?.classList.contains(name)
    return { pass, message: () => `expected class "${name}"${pass ? ' not' : ''} in "${el(received)?.className}"` }
  },
  toHaveValue(received: unknown, value: string | number | null) {
    const actual = (received as HTMLInputElement).value
    const pass = String(actual) === String(value ?? '')
    return { pass, message: () => `expected value ${value}${pass ? ' not' : ''}, got ${actual}` }
  },
  toBeDisabled(received: unknown) {
    const pass = !!(received as HTMLButtonElement).disabled
    return { pass, message: () => `expected element ${pass ? 'not ' : ''}to be disabled` }
  },
  toHaveTextContent(received: unknown, text: string | RegExp) {
    const actual = el(received)?.textContent ?? ''
    const pass = typeof text === 'string' ? actual.includes(text) : text.test(actual)
    return { pass, message: () => `expected text ${String(text)}${pass ? ' not' : ''} in "${actual}"` }
  },
})
