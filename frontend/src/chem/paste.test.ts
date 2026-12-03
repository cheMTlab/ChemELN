import { describe, expect, it } from 'vitest'

import { readClipboard } from './paste'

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
