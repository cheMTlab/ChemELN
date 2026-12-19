// The status pills (eln.css): a 12 % tint of the status colour behind the colour mixed 72 % with black. Whatever
// palette is chosen, the word must stay readable (WCAG AA, 4.5:1).
import { expect, test } from 'vitest'

import { PALETTES } from '../../components/sectionColors'

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
const mix = (c: number[], share: number, other: number) => c.map((v) => v * share + other * (1 - share))
const lum = (c: number[]) => {
  const [r, g, b] = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: number[], b: number[]) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

test.each(PALETTES.map((p) => [p.label, p] as const))('status pills stay readable with %s', (_label, palette) => {
  for (const tone of ['neutral', 'info', 'success', 'danger'] as const) {
    const colour = rgb(palette.tones[tone])
    const ratio = contrast(mix(colour, 0.12, 1), mix(colour, 0.72, 0))
    expect(ratio, `${tone} ${palette.tones[tone]}`).toBeGreaterThanOrEqual(4.5)
  }
})
