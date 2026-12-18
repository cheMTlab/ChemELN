import { describe, expect, it } from 'vitest'

import { addToDrawing, molfileAtoms, readClipboard } from './paste'

function dt(data: Record<string, string>, extraTypes: string[] = []): DataTransfer {
  return { getData: (t: string) => data[t] ?? '', types: [...Object.keys(data), ...extraTypes] } as unknown as DataTransfer
}

describe('ChemDraw paste', () => {
  it('prefers CDXML, then molfile, then plain text', () => {
    expect(readClipboard(dt({ 'chemical/x-cdxml': '<CDXML/>', 'text/plain': 'CCO' }))).toEqual({ kind: 'text', text: '<CDXML/>' })
    expect(readClipboard(dt({ 'text/plain': '50-78-2' }))).toEqual({ kind: 'text', text: '50-78-2' })
  })
  it('finds CDXML inside an HTML flavour', () => {
    const got = readClipboard(dt({ 'text/html': '<html><body><CDXML><page/></CDXML></body></html>' }))
    expect(got?.kind).toBe('text')
    expect(got && got.kind === 'text' && got.text).toContain('<CDXML><page/></CDXML>')
  })
  it('recognises a picture-only clipboard', () => {
    expect(readClipboard(dt({}, ['Files', 'image/png']))).toEqual({ kind: 'picture', types: ['Files', 'image/png'] })
    expect(readClipboard(dt({}))).toBeNull()
  })
})

const EMPTY = '\n  Ketcher\n\n  0  0  0  0  0  0  0  0  0  0999 V2000\nM  END\n'
const ONE = '\n  Ketcher\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    0.0000 C   0  0\nM  END\n'

describe('pasting into a drawing', () => {
  it("leaves Ketcher's own copies to Ketcher", () => {
    expect(readClipboard(dt({ 'chemical/x-indigo-ket': '{"root":{}}', 'chemical/x-mdl-molfile': ONE }))).toBeNull()
    expect(readClipboard(dt({ 'text/plain': '{"root":{"nodes":[]}}' }))).toBeNull()
  })
  it('counts atoms in V2000 and V3000 molfiles', () => {
    expect(molfileAtoms(EMPTY)).toBe(0)
    expect(molfileAtoms(ONE)).toBe(1)
    expect(molfileAtoms('x\nM  V30 COUNTS 7 6 0 0 0\n')).toBe(7)
  })
  it('adds a paste next to what is drawn and only fills an empty drawing', async () => {
    const calls: string[] = []
    let current = ONE
    const editor = {
      getMolfile: async () => current,
      setMolfile: async (m: string) => { calls.push('set'); current = m },
      addMolfile: async () => { calls.push('add') },
    }
    await addToDrawing(editor, ONE)
    expect(calls).toEqual(['add'])
    current = EMPTY
    await addToDrawing(editor, ONE)
    expect(calls).toEqual(['add', 'set'])
  })
})
