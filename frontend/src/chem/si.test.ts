import { describe, expect, it } from 'vitest'

import { siParagraph } from './si'

describe('siParagraph', () => {
  it('never turns what was typed into HTML', () => {
    const { text, html } = siParagraph({ name: '<img src=x onerror=alert(1)>' }, { other: '<script>x</script> & co', nmr_1h: '7.26 (s, 1H)' }, undefined)
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
    expect(text).toContain('<script>x</script> & co') // the plain text keeps it as typed
  })
})
