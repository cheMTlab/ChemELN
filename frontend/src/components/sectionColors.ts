/** Each section's colour: its button in the top bar, its page tiles, Home's quick functions, and the accent of
 * every page in it (buttons, tabs, selections, links). Each person can pick their own, saved in their
 * preferences as `section_colors`. */
import type { Me } from '../api/client'

export type SectionColors = Record<string, string>

/** What a colour means wherever it carries meaning: a status, a badge, an alert. */
export type Tones = { neutral: string; info: string; success: string; warning: string; danger: string }

/** A palette colours the whole site: the sections, every chart's series (in order), the
 * status tones and a map's colour scale. The colour-blind safe ones keep all of these apart
 * for the colour-vision deficiency they name; `shapes` turns on line styles and markers. */
export type Palette = {
  id: string
  label: string
  colors: SectionColors
  series: string[]
  tones: Tones
  sequential: 'viridis' | 'cividis' | 'greys'
  safe?: string
  shapes?: boolean
}

type Six = [string, string, string, string, string, string]
const sections = (c: Six): SectionColors => ({ projects: c[0], notebooks: c[1], chemistry: c[2], biology: c[3], inventory: c[4], lab: c[5] })
const STANDARD_TONES: Tones = { neutral: '#8e8e93', info: '#0a84ff', success: '#30a14e', warning: '#f08c00', danger: '#e5484d' }
const OKABE_ITO = ['#0072B2', '#D55E00', '#009E73', '#CC79A7', '#E69F00', '#56B4E9', '#000000', '#F0E442']

const palette = (id: string, label: string, c: Six, extra: Partial<Palette> = {}): Palette => ({
  id,
  label,
  colors: sections(c),
  // a site palette's charts use its own colours, the most different first
  series: [c[1], c[5], c[3], c[0], c[4], c[2]],
  tones: STANDARD_TONES,
  sequential: 'viridis',
  ...extra,
})

export const PALETTES: Palette[] = [
  palette('default', 'Default', ['#7950f2', '#0071e3', '#4c6ef5', '#40c057', '#12b886', '#fd7e14']),
  palette('vivid', 'Vivid', ['#af52de', '#007aff', '#5856d6', '#34c759', '#00a3a3', '#ff9500']),
  palette('soft', 'Soft', ['#9775c6', '#5b8dd6', '#7082d4', '#6aa874', '#4fa3a5', '#e0914f']),
  palette('earth', 'Earth', ['#7b5ea7', '#2f6690', '#3a506b', '#5a8f29', '#2a9d8f', '#c8553d']),
  palette('ocean', 'Ocean', ['#3d5a80', '#0077b6', '#023e8a', '#2a9d8f', '#0096c7', '#e07a5f']),
  palette('classic', 'All blue', ['#0071e3', '#0071e3', '#0071e3', '#0071e3', '#0071e3', '#0071e3'], { series: OKABE_ITO }),
  // colour-blind safe: section colours dark enough for white text, series and tones apart
  palette('okabe-ito', 'Okabe–Ito', ['#9b4f8c', '#0072b2', '#2b7fb5', '#008a65', '#a66f00', '#c45500'], {
    safe: 'Colour-blind safe (all common types)', series: OKABE_ITO,
    tones: { neutral: '#7a7a7a', info: '#0072b2', success: '#009e73', warning: '#e69f00', danger: '#d55e00' },
  }),
  palette('tol-bright', 'Tol bright', ['#aa3377', '#4477aa', '#2f86a6', '#228833', '#8a7c1a', '#cc4455'], {
    safe: 'Colour-blind safe (all common types)', series: ['#4477AA', '#EE6677', '#228833', '#CCBB44', '#66CCEE', '#AA3377', '#BBBBBB'],
    tones: { neutral: '#808080', info: '#4477aa', success: '#228833', warning: '#ccbb44', danger: '#ee6677' },
  }),
  palette('tol-muted', 'Tol muted', ['#882255', '#332288', '#3f7fa6', '#117733', '#2f8a7c', '#aa4455'], {
    safe: 'Colour-blind safe (all common types)', series: ['#332288', '#CC6677', '#117733', '#DDCC77', '#88CCEE', '#882255', '#44AA99', '#999933', '#AA4499'],
    tones: { neutral: '#808080', info: '#332288', success: '#117733', warning: '#ddcc77', danger: '#cc6677' },
  }),
  palette('red-green', 'Red–green safe', ['#785ef0', '#3366cc', '#4d73d9', '#1f5fa8', '#a86400', '#c41f6e'], {
    safe: 'For deuteranopia and protanopia: blue, orange and magenta instead of green and red', series: ['#648FFF', '#FE6100', '#785EF0', '#FFB000', '#DC267F', '#222222'],
    tones: { neutral: '#7a7a7a', info: '#785ef0', success: '#3366cc', warning: '#ffb000', danger: '#dc267f' }, sequential: 'cividis',
  }),
  palette('blue-yellow', 'Blue–yellow safe', ['#a3245f', '#0b6e75', '#3d5c66', '#00796b', '#5f5f5f', '#c2185b'], {
    safe: 'For tritanopia: reds, teals and greys instead of blue against green and yellow against violet', series: ['#D81B60', '#00796B', '#222222', '#FFA000', '#80DEEA', '#9E9E9E'],
    tones: { neutral: '#7a7a7a', info: '#455a64', success: '#00796b', warning: '#f4511e', danger: '#c2185b' },
  }),
  palette('contrast', 'High contrast', ['#000000', '#1f1f1f', '#333333', '#000000', '#1f1f1f', '#333333'], {
    safe: 'Black and greys, with line styles, markers and icons: for any colour vision, and print', series: ['#000000', '#5A5A5A', '#8C8C8C', '#B4B4B4'],
    tones: { neutral: '#6b6b6b', info: '#000000', success: '#000000', warning: '#4d4d4d', danger: '#000000' }, sequential: 'greys', shapes: true,
  }),
]

export const paletteById = (id: unknown): Palette | undefined => PALETTES.find((p) => p.id === id)

/** The palette the person chose (its series, tones and scale), the default otherwise. A palette
 * whose section colours were then changed one by one still gives its series and tones. */
export function paletteOf(me: Me | undefined | null): Palette {
  return paletteById(me?.preferences?.palette) ?? PALETTES[0]
}

export const tones = (me: Me | undefined | null): Tones => paletteOf(me).tones

/** What each status means, as a tone (its colour) and an icon (the cue that is not colour). */
export const STATUS_CUES: Record<string, { tone: keyof Tones; icon: 'pencil' | 'progress' | 'check' | 'alert' | 'x' | 'signature' | 'clock' | 'pause' | 'archive' }> = {
  draft: { tone: 'neutral', icon: 'pencil' },
  planned: { tone: 'neutral', icon: 'clock' },
  submitted: { tone: 'warning', icon: 'clock' },
  in_progress: { tone: 'info', icon: 'progress' },
  running: { tone: 'info', icon: 'progress' },
  ordered: { tone: 'info', icon: 'progress' },
  partial: { tone: 'info', icon: 'progress' },
  design: { tone: 'info', icon: 'pencil' },
  active: { tone: 'success', icon: 'progress' },
  completed: { tone: 'success', icon: 'check' },
  done: { tone: 'success', icon: 'check' },
  approved: { tone: 'success', icon: 'check' },
  received: { tone: 'success', icon: 'check' },
  ok: { tone: 'success', icon: 'check' },
  signed: { tone: 'success', icon: 'signature' },
  did_not_work: { tone: 'warning', icon: 'alert' },
  on_hold: { tone: 'warning', icon: 'pause' },
  failed: { tone: 'danger', icon: 'x' },
  rejected: { tone: 'danger', icon: 'x' },
  discarded: { tone: 'danger', icon: 'x' },
  cancelled: { tone: 'neutral', icon: 'x' },
  skipped: { tone: 'neutral', icon: 'x' },
  archived: { tone: 'neutral', icon: 'archive' },
}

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

/** Sets a Mantine colour scale (`--mantine-color-<name>-*`) to shades of `hex`; `null` brings back
 * the theme's own. */
function applyScale(name: string, hex: string | null) {
  const style = document.documentElement.style
  const v = `--mantine-color-${name}`
  const vars: Record<string, string> = {}
  if (hex) {
    shades(hex).forEach((s, i) => (vars[`${v}-${i}`] = s))
    Object.assign(vars, {
      [`${v}-filled`]: hex,
      [`${v}-filled-hover`]: shades(hex)[7],
      [`${v}-light`]: alpha(hex, 0.1),
      [`${v}-light-hover`]: alpha(hex, 0.12),
      [`${v}-light-color`]: shades(hex)[7],
      [`${v}-outline`]: hex,
      [`${v}-outline-hover`]: alpha(hex, 0.05),
      [`${v}-text`]: shades(hex)[7],
    })
  }
  for (let i = style.length - 1; i >= 0; i--) {
    const p = style[i]
    if ((p === v || p.startsWith(`${v}-`)) && !(p in vars)) style.removeProperty(p)
  }
  for (const [k, val] of Object.entries(vars)) style.setProperty(k, val)
}

/** The theme's primary colour ("apple") follows the open section: every Mantine component without a colour of
 * its own, the links, and the lab book's accent. `null` brings back the theme's own blue. */
export function applyAccent(hex: string | null) {
  applyScale('apple', hex)
  if (hex) document.documentElement.style.setProperty('--mantine-color-apple-light-color', hex)
}

/** Badges, alerts and buttons that say success, warning or danger (Mantine's green, teal, red,
 * orange, yellow) take the palette's tones, so a colour-blind safe palette makes them safe
 * everywhere at once. The default palette keeps Mantine's own colours. */
export function applyTones(p: Palette) {
  const own = p.tones === STANDARD_TONES
  const map: Record<string, string | null> = {
    green: own ? null : p.tones.success,
    teal: own ? null : p.tones.success,
    red: own ? null : p.tones.danger,
    orange: own ? null : p.tones.warning,
    yellow: own ? null : p.tones.warning,
  }
  for (const [name, hex] of Object.entries(map)) applyScale(name, hex)
  // the lab book's status dots (eln.css reads these; its defaults are today's colours), and
  // their shapes (ring, circle, square, cross, tick) for the colour-blind safe palettes
  const root = document.documentElement
  const status = statusColors(p)
  for (const [k, v] of Object.entries(status)) {
    if (own) root.style.removeProperty(`--ct-status-${k}`)
    else root.style.setProperty(`--ct-status-${k}`, v)
  }
  if (p.safe) root.dataset.statusShapes = 'on'
  else delete root.dataset.statusShapes
}

/** The lab book's statuses in a palette's tones (and `warning`: completed, did not work). */
export const statusColors = (p: Palette): Record<'draft' | 'in_progress' | 'completed' | 'discarded' | 'signed' | 'warning' | 'did_not_work', string> => ({
  draft: p.tones.neutral, in_progress: p.tones.info, completed: p.tones.success, discarded: p.tones.danger, signed: p.tones.success,
  // completed, but it did not work (both names are read by the lab book)
  warning: p.tones.warning,
  did_not_work: p.tones.warning,
})
