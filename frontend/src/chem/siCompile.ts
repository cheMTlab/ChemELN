/** Supporting Information compiler: from the project's SI data (GET
 * /api/organizer/projects/:id/si-data/) to a document, then to Markdown or LaTeX (DOCX is in
 * siDocx.ts). Pure: no React, no network. */
import { type Char, siParagraph, type SiProduct } from './si'

export interface SiSpectrum { technique: string; label: string; attachment: string; name: string; url: string }
export interface SiCompound {
  id: string
  number: string
  name: string
  smiles: string
  formula: string
  role: string
  is_new: boolean
  reference: string
  procedure: string
  experiment_code: string
  scale_mmol: number | null
  product: SiProduct
  characterization: Char
  spectra: SiSpectrum[]
  check: { ok: boolean; missing_labels: string[]; problems: string[]; warnings: string[] }
}
export interface SiData {
  project: string
  manuscript_title: string
  journal: string
  general: { text: string; nmr: { nucleus: string; frequencies: string[] }[]; solvents: string[] }
  procedures: { label: string; title: string; experiment_code: string; text: string; compounds: string[] }[]
  compounds: SiCompound[]
  missing: { number: string; name: string; missing: string[]; problems: string[] }[]
}

/** A block of the document. `html` uses only <b> <i> <sub> <sup>. */
export type Block =
  | { kind: 'title'; text: string }
  | { kind: 'h1'; text: string }
  | { kind: 'h2'; text: string; html: string }
  | { kind: 'p'; text: string; html: string }
  | { kind: 'spectrum'; text: string; html: string; spectrum: SiSpectrum; compound: string }

const NUCLEUS_HTML: Record<string, [string, string]> = {
  '1h': ['¹H', '<sup>1</sup>H'],
  '13c': ['¹³C', '<sup>13</sup>C'],
  '19f': ['¹⁹F', '<sup>19</sup>F'],
  '31p': ['³¹P', '<sup>31</sup>P'],
  '11b': ['¹¹B', '<sup>11</sup>B'],
  '29si': ['²⁹Si', '<sup>29</sup>Si'],
  '15n': ['¹⁵N', '<sup>15</sup>N'],
}
const sub = (s: string) => s.replace(/([A-Za-z)])(\d+)/g, '$1<sub>$2</sub>')
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const p = (text: string, html = esc(text)): Block => ({ kind: 'p', text, html })

/** Compound order of the paper: by number, numerically ("2" < "10", "2a" < "2b"). */
export function byNumber(a: { number: string }, b: { number: string }) {
  return a.number.localeCompare(b.number, undefined, { numeric: true, sensitivity: 'base' })
}

export function generalNmrSentence(g: SiData['general']): Block | null {
  if (!g.nmr.length) return null
  const parts = g.nmr.map((n) => {
    const [t, h] = NUCLEUS_HTML[n.nucleus] ?? [n.nucleus, n.nucleus]
    return { t: `${n.frequencies.join(', ')} MHz (${t})`, h: `${n.frequencies.join(', ')} MHz (${h})` }
  })
  const solv = g.solvents.length ? ` in ${g.solvents.join(', ')}` : ''
  const solvH = g.solvents.length ? ` in ${g.solvents.map(sub).join(', ')}` : ''
  return p(
    `NMR spectra were recorded at ${parts.map((x) => x.t).join(', ')}${solv}. Chemical shifts (δ) are given in ppm and coupling constants (J) in Hz.`,
    `NMR spectra were recorded at ${parts.map((x) => x.h).join(', ')}${solvH}. Chemical shifts (<i>δ</i>) are given in ppm and coupling constants (<i>J</i>) in Hz.`,
  )
}

export function buildSi(d: SiData, opts: { formulas?: Record<string, string> } = {}): Block[] {
  const out: Block[] = [{ kind: 'title', text: 'Supporting Information' }]
  if (d.manuscript_title) out.push(p(d.manuscript_title, `<b>${esc(d.manuscript_title)}</b>`))
  out.push({ kind: 'h1', text: 'General Information' })
  if (d.general.text) for (const para of d.general.text.split(/\n\s*\n/)) out.push(p(para.trim()))
  const nmr = generalNmrSentence(d.general)
  if (nmr) out.push(nmr)
  if (d.procedures.length) {
    out.push({ kind: 'h1', text: 'General Procedures' })
    for (const gp of d.procedures) {
      const head = `General Procedure ${gp.label} (GP ${gp.label}): ${gp.title}`
      out.push({ kind: 'h2', text: head, html: esc(head) })
      if (gp.text) out.push(p(gp.text.trim()))
      if (gp.compounds.length) out.push(p(`Used for compound${gp.compounds.length > 1 ? 's' : ''} ${gp.compounds.join(', ')}.`))
    }
  }
  out.push({ kind: 'h1', text: 'Synthesis and Characterisation' })
  const compounds = [...d.compounds].sort(byNumber)
  for (const c of compounds) {
    const head = `${c.name}${c.number ? ` (${c.number})` : ''}`
    out.push({ kind: 'h2', text: head, html: `${esc(c.name)}${c.number ? ` (<b>${esc(c.number)}</b>)` : ''}` })
    if (c.procedure) {
      const scale = c.scale_mmol ? ` on a ${Number(c.scale_mmol.toPrecision(3))} mmol scale` : ''
      out.push(p(`Prepared following GP ${c.procedure}${scale} (${c.experiment_code}).`))
    }
    if (!c.is_new && c.reference) out.push(p(`Known compound; data in agreement with the literature (${c.reference}).`))
    const formula = c.characterization.hrms_formula || c.formula || opts.formulas?.[c.id]
    const para = siParagraph(c.product, c.characterization, formula, c.number || undefined)
    // the paragraph repeats the name: the heading already has it
    const text = para.text.replace(/^[^:]*:\s*/, '')
    const html = para.html.replace(/^<b>[^<]*<\/b>:\s*/, '')
    if (text) out.push(p(text, html))
  }
  const spectra = compounds.flatMap((c) => c.spectra.map((s) => ({ c, s })))
  if (spectra.length) {
    out.push({ kind: 'h1', text: 'Copies of Spectra' })
    for (const { c, s } of spectra) {
      const solvent = c.characterization[`${s.technique}_solvent`]
      const freq = c.characterization[`${s.technique}_freq`]
      const meta = [freq && `${freq} MHz`, solvent].filter(Boolean).join(', ')
      const label = s.label.replace('¹³C NMR', '¹³C{¹H} NMR')
      const text = `${label} spectrum of ${c.number || c.name}${meta ? ` (${meta})` : ''}`
      out.push({ kind: 'spectrum', text, html: `${esc(label)} spectrum of <b>${esc(c.number || c.name)}</b>${meta ? ` (${sub(esc(meta))})` : ''}`, spectrum: s, compound: c.number })
    }
  }
  return out
}

// --- Markdown ------------------------------------------------------------------------------
const htmlToMd = (h: string) =>
  h
    .replace(/<b>(.*?)<\/b>/g, '**$1**')
    .replace(/<i>(.*?)<\/i>/g, '*$1*')
    .replace(/<sup>(.*?)<\/sup>/g, '<sup>$1</sup>')
    .replace(/<sub>(.*?)<\/sub>/g, '<sub>$1</sub>')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')

export function toMarkdown(blocks: Block[]): string {
  const lines: string[] = []
  for (const b of blocks) {
    if (b.kind === 'title') lines.push(`# ${b.text}`)
    else if (b.kind === 'h1') lines.push(`## ${b.text}`)
    else if (b.kind === 'h2') lines.push(`### ${htmlToMd(b.html)}`)
    else if (b.kind === 'p') lines.push(htmlToMd(b.html))
    else lines.push(`- ${htmlToMd(b.html)}: [${b.spectrum.name}](${b.spectrum.url || '#'})`)
  }
  return lines.join('\n\n') + '\n'
}

// --- LaTeX ---------------------------------------------------------------------------------
const GREEK: Record<string, string> = { 'δ': '$\\delta$', 'α': '$\\alpha$', 'ν': '$\\nu$', 'λ': '$\\lambda$', 'ε': '$\\varepsilon$', 'μ': '$\\mu$', '°': '\\textdegree{}', '−': '--', '–': '--', '×': '$\\times$', '±': '$\\pm$', '˙': '' }
const SUPERS: Record<string, string> = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁺': '+', '⁻': '--' }

export function latexEscape(s: string): string {
  return s
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([%&#_$])/g, '\\$1')
    .replace(/[{}]/g, (m) => `\\${m}`)
    .replace(/[~^]/g, (m) => (m === '~' ? '\\textasciitilde{}' : '\\textasciicircum{}'))
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+/g, (m) => `\\textsuperscript{${[...m].map((ch) => SUPERS[ch]).join('')}}`)
    .replace(/[δανλεμ°−–×±˙]/g, (m) => GREEK[m])
}

const htmlToTex = (h: string) => {
  const parts = h.split(/(<\/?(?:b|i|sub|sup)>)/)
  const open: Record<string, string> = { '<b>': '\\textbf{', '<i>': '\\textit{', '<sub>': '\\textsubscript{', '<sup>': '\\textsuperscript{' }
  return parts
    .map((x) => (open[x] ? open[x] : /^<\/(b|i|sub|sup)>$/.test(x) ? '}' : latexEscape(x.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'))))
    .join('')
}

export const spectrumFile = (b: Extract<Block, { kind: 'spectrum' }>) =>
  `spectra/${(b.compound || 'x').replace(/[^\w-]+/g, '_')}_${b.spectrum.technique}.png`

export function toLatex(blocks: Block[]): string {
  const body: string[] = []
  for (const b of blocks) {
    if (b.kind === 'title') body.push(`\\section*{${latexEscape(b.text)}}`)
    else if (b.kind === 'h1') body.push(`\\subsection*{${latexEscape(b.text)}}`)
    else if (b.kind === 'h2') body.push(`\\paragraph{${htmlToTex(b.html)}}`)
    else if (b.kind === 'p') body.push(htmlToTex(b.html))
    else
      body.push(
        [
          '\\begin{figure}[p]',
          '  \\centering',
          `  \\includegraphics[width=\\textwidth]{${spectrumFile(b)}}`,
          `  \\caption*{${htmlToTex(b.html)}}`,
          '\\end{figure}',
        ].join('\n'),
      )
  }
  return [
    '\\documentclass[11pt]{article}',
    '\\usepackage[utf8]{inputenc}',
    '\\usepackage[T1]{fontenc}',
    '\\usepackage{textcomp,graphicx,caption}',
    '\\usepackage[margin=2.5cm]{geometry}',
    '\\begin{document}',
    '',
    body.join('\n\n'),
    '',
    '\\end{document}',
    '',
  ].join('\n')
}

/** Rich segments of a block for DOCX (and anything else that styles runs). */
export function segments(html: string): { text: string; b?: boolean; i?: boolean; sub?: boolean; sup?: boolean }[] {
  const out: { text: string; b?: boolean; i?: boolean; sub?: boolean; sup?: boolean }[] = []
  const state = { b: false, i: false, sub: false, sup: false }
  for (const x of html.split(/(<\/?(?:b|i|sub|sup)>)/)) {
    const m = x.match(/^<(\/?)(b|i|sub|sup)>$/)
    if (m) {
      state[m[2] as keyof typeof state] = !m[1]
      continue
    }
    if (!x) continue
    const text = x.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    out.push({ text, ...(state.b && { b: true }), ...(state.i && { i: true }), ...(state.sub && { sub: true }), ...(state.sup && { sup: true }) })
  }
  return out
}
