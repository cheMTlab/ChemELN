/** Each section's colour: its button in the top bar, its page tiles, Home's quick functions, and the accent of
 * every page in it (buttons, tabs, selections, links). Each person can pick their own, saved in their
 * preferences as `section_colors`. */
import type { Me } from '../api/client'

export type SectionColors = Record<string, string>

export type Palette = { id: string; label: string; colors: SectionColors }

const palette = (id: string, label: string, c: [string, string, string, string, string, string]): Palette => ({
  id,
  label,
  colors: { projects: c[0], notebooks: c[1], chemistry: c[2], biology: c[3], inventory: c[4], lab: c[5] },
})

export const PALETTES: Palette[] = [
  palette('default', 'Default', ['#7950f2', '#0071e3', '#4c6ef5', '#40c057', '#12b886', '#fd7e14']),
  palette('vivid', 'Vivid', ['#af52de', '#007aff', '#5856d6', '#34c759', '#00a3a3', '#ff9500']),
  palette('soft', 'Soft', ['#9775c6', '#5b8dd6', '#7082d4', '#6aa874', '#4fa3a5', '#e0914f']),
  palette('earth', 'Earth', ['#7b5ea7', '#2f6690', '#3a506b', '#5a8f29', '#2a9d8f', '#c8553d']),
  palette('ocean', 'Ocean', ['#3d5a80', '#0077b6', '#023e8a', '#2a9d8f', '#0096c7', '#e07a5f']),
  palette('classic', 'All blue', ['#0071e3', '#0071e3', '#0071e3', '#0071e3', '#0071e3', '#0071e3']),
]

export const DEFAULT_COLORS: SectionColors = PALETTES[0].colors

export const isHex = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)

/** The person's colours, section by section; the default where they chose none. */
export function sectionColors(me: Me | undefined): SectionColors {
  const saved = (me?.preferences?.section_colors ?? {}) as Record<string, unknown>
  const out: SectionColors = { ...DEFAULT_COLORS }
  for (const [k, v] of Object.entries(saved)) if (k in out && isHex(v)) out[k] = v.toLowerCase()
  return out
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const toHex = (c: number[]) => '#' + c.map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0')).join('')
const mix = (hex: string, to: number, w: number) => toHex(rgb(hex).map((x) => x + (to - x) * w))

/** Ten shades around the colour, the colour itself at 6 (the theme's primary shade). */
export function shades(hex: string): string[] {
  return [
    ...[0.9, 0.8, 0.62, 0.44, 0.26, 0.12].map((w) => mix(hex, 255, w)),
    hex,
    ...[0.12, 0.22, 0.32].map((w) => mix(hex, 0, w)),
  ]
}

export const alpha = (hex: string, a: number) => `rgba(${rgb(hex).join(', ')}, ${a})`

/** The theme's primary colour ("apple") follows the open section: every Mantine component without a colour of
 * its own, the links, and the lab book's accent. `null` brings back the theme's own blue. */
export function applyAccent(hex: string | null) {
  const style = document.documentElement.style
  const name = '--mantine-color-apple'
  const vars: Record<string, string> = {}
  if (hex) {
    shades(hex).forEach((s, i) => (vars[`${name}-${i}`] = s))
    Object.assign(vars, {
      [`${name}-filled`]: hex,
      [`${name}-filled-hover`]: shades(hex)[7],
      [`${name}-light`]: alpha(hex, 0.1),
      [`${name}-light-hover`]: alpha(hex, 0.12),
      [`${name}-light-color`]: hex,
      [`${name}-outline`]: hex,
      [`${name}-outline-hover`]: alpha(hex, 0.05),
      [`${name}-text`]: hex,
    })
  }
  for (let i = style.length - 1; i >= 0; i--) {
    const p = style[i]
    if (p.startsWith(name) && !(p in vars)) style.removeProperty(p)
  }
  for (const [k, v] of Object.entries(vars)) style.setProperty(k, v)
}
