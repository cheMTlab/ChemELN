/** Supporting Information text in journal style, shared by the ELN (one product) and the
 * Project Organizer (the whole SI). Pure functions: no React, no network. */
import { type Composition, ELECTRON, exactMass, hill, massPercent, parseFormula } from '../tools/formula'

export type Char = Record<string, string>

/** What the paragraph needs from a product row (an ELN `Component` has all of it). */
export interface SiProduct {
  name: string
  actual_mass_mg?: number | null
  mw?: number | null
  product_purity?: number | null
  yield_percent?: number | null
}

export const NUCLEI = [
  { id: '1h', label: '¹H NMR', html: '<sup>1</sup>H NMR', ratio: 1, el: 'H' },
  { id: '13c', label: '¹³C NMR', html: '<sup>13</sup>C NMR', ratio: 0.25145, el: 'C' },
  { id: '19f', label: '¹⁹F NMR', html: '<sup>19</sup>F NMR', ratio: 0.94077, el: 'F' },
  { id: '31p', label: '³¹P NMR', html: '<sup>31</sup>P NMR', ratio: 0.40481, el: 'P' },
  { id: '11b', label: '¹¹B NMR', html: '<sup>11</sup>B NMR', ratio: 0.32084, el: 'B' },
  { id: '29si', label: '²⁹Si NMR', html: '<sup>29</sup>Si NMR', ratio: 0.19867, el: 'Si' },
  { id: '15n', label: '¹⁵N NMR', html: '<sup>15</sup>N NMR', ratio: 0.10136, el: 'N' },
]

export const ADDUCTS: { value: string; label: string; add: Composition; charge: number }[] = [
  { value: 'M+H', label: '[M + H]⁺', add: { H: 1 }, charge: 1 },
  { value: 'M+Na', label: '[M + Na]⁺', add: { Na: 1 }, charge: 1 },
  { value: 'M+K', label: '[M + K]⁺', add: { K: 1 }, charge: 1 },
  { value: 'M+NH4', label: '[M + NH₄]⁺', add: { N: 1, H: 4 }, charge: 1 },
  { value: 'M', label: '[M]⁺˙', add: {}, charge: 1 },
  { value: 'M-H', label: '[M − H]⁻', add: { H: -1 }, charge: -1 },
  { value: 'M+2H', label: '[M + 2H]²⁺', add: { H: 2 }, charge: 2 },
]

const combine = (a: Composition, b: Composition) => {
  const out: Composition = { ...a }
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + v
  for (const k of Object.keys(out)) if (out[k] === 0) delete out[k]
  return out
}

export function hrmsCalc(formula: string, adduct: string) {
  const a = ADDUCTS.find((x) => x.value === adduct) ?? ADDUCTS[0]
  let comp: Composition
  try {
    comp = parseFormula(formula)
  } catch {
    return null
  }
  if (!Object.keys(comp).length) return null
  const ion = combine(comp, a.add)
  const mz = (exactMass(ion) - a.charge * ELECTRON) / Math.abs(a.charge)
  return { mz, ionFormula: hill(ion), label: a.label }
}

/** Sum of "nH" integrations in a ¹H NMR string, e.g. "(d, J = 7.6 Hz, 2H)" → 2. */
export function countProtons(text: string) {
  return [...text.matchAll(/(\d+(?:\.\d+)?)\s*H\b/g)].reduce((s, m) => s + Number(m[1]), 0)
}
/** Number of signals in a ¹³C list (counts comma-separated shifts; "128.5 (2C)" counts as 2). */
export function countCarbons(text: string) {
  const body = text.replace(/^[^δ]*δ/, '')
  let n = 0
  for (const part of body.split(/[,;]/)) {
    if (!/\d+\.\d/.test(part)) continue
    const m = part.match(/\((\d+)\s*C\)/)
    n += m ? Number(m[1]) : 1
  }
  return n
}

const end = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`)
const sub = (s: string) => s.replace(/([A-Za-z)])(\d+)/g, '$1<sub>$2</sub>')

/** Escape what the user typed before it goes into the HTML version (it is shown as HTML). */
const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function siParagraph(p: SiProduct, c: Char, formula: string | undefined, number?: number | string): { text: string; html: string } {
  const text = buildSi(p, c, formula, number).text
  const safeC: Char = Object.fromEntries(Object.entries(c).map(([k, v]) => [k, escHtml(String(v ?? ''))]))
  const html = buildSi({ ...p, name: escHtml(p.name ?? '') }, safeC, formula, number === undefined ? undefined : escHtml(String(number))).html
  return { text, html }
}

function buildSi(p: SiProduct, c: Char, formula: string | undefined, number?: number | string): { text: string; html: string } {
  const T: string[] = []
  const H: string[] = []
  const add = (t: string, h = t) => { T.push(end(t)); H.push(end(h)) }
  const head = `${p.name || 'Product'}${number !== undefined ? ` (${number})` : ''}`
  T.push(`${head}:`)
  H.push(`<b>${head}</b>:`)
  const amount: string[] = []
  if (p.actual_mass_mg) amount.push(`${p.actual_mass_mg >= 1000 ? `${(p.actual_mass_mg / 1000).toFixed(2)} g` : `${Number(p.actual_mass_mg.toPrecision(3))} mg`}`)
  if (p.actual_mass_mg && p.mw) amount.push(`${Number(((p.actual_mass_mg * (p.product_purity ?? 100)) / 100 / p.mw).toPrecision(3))} mmol`)
  if (p.yield_percent !== null && p.yield_percent !== undefined) amount.push(`${Math.round(p.yield_percent)}%`)
  const app = c.appearance ? c.appearance.charAt(0).toUpperCase() + c.appearance.slice(1) : 'Obtained'
  if (c.appearance || amount.length) add(`${app}${amount.length ? ` (${amount.join(', ')})` : ''}`)
  if (c.rf) {
    const extra = [c.rf_eluent, c.tlc_stain].filter(Boolean).join(', ')
    add(`Rf = ${c.rf}${extra ? ` (${extra})` : ''}`, `<i>R</i><sub>f</sub> = ${c.rf}${extra ? ` (${sub(extra)})` : ''}`)
  }
  if (c.mp) add(`Mp ${c.mp}`)
  if (c.bp) add(`Bp ${c.bp}`)
  if (c.alpha) {
    const inner = [c.alpha_c && `c ${c.alpha_c}`, c.alpha_solvent].filter(Boolean).join(', ')
    add(`[α]D${c.alpha_t || '20'} = ${c.alpha}${inner ? ` (${inner})` : ''}`, `[α]<sub>D</sub><sup>${c.alpha_t || '20'}</sup> = ${c.alpha}${inner ? ` (<i>${inner.split(',')[0]}</i>${inner.includes(',') ? `,${sub(inner.split(',').slice(1).join(','))}` : ''})` : ''}`)
  }
  for (const n of NUCLEI) {
    const peaks = c[`nmr_${n.id}`]
    if (!peaks) continue
    const meta = [c[`nmr_${n.id}_freq`] && `${c[`nmr_${n.id}_freq`]} MHz`, c[`nmr_${n.id}_solvent`]].filter(Boolean).join(', ')
    const body = peaks.trim().replace(/^δ\s*/, '')
    add(`${n.label}${meta ? ` (${meta})` : ''} δ ${body}`, `${n.html}${meta ? ` (${sub(meta)})` : ''} δ ${body.replace(/\bJ\s*=/g, '<i>J</i> =')}`)
  }
  if (c.ir) add(`IR${c.ir_method ? ` (${c.ir_method})` : ''} ν ${c.ir.replace(/\s*cm.?1\s*$/i, '')} cm−1`, `IR${c.ir_method ? ` (${c.ir_method})` : ''} <i>ν</i> ${c.ir.replace(/\s*cm.?1\s*$/i, '')} cm<sup>−1</sup>`)
  if (c.uv) add(`UV-Vis${c.uv_solvent ? ` (${c.uv_solvent})` : ''} λmax (ε) ${c.uv}`, `UV-Vis${c.uv_solvent ? ` (${sub(c.uv_solvent)})` : ''} <i>λ</i><sub>max</sub> (<i>ε</i>) ${c.uv}`)
  if (c.lrms) add(`LRMS ${c.lrms}`)
  const f = c.hrms_formula || formula
  const calc = f && c.hrms_found ? hrmsCalc(f, c.hrms_adduct || 'M+H') : null
  if (calc) {
    const ion = c.hrms_ion ? ` (${c.hrms_ion})` : ''
    add(`HRMS${ion} m/z: ${calc.label} calcd for ${calc.ionFormula} ${calc.mz.toFixed(4)}; found ${c.hrms_found}`, `HRMS${ion} <i>m/z</i>: ${calc.label.replace('⁺˙', '<sup>+•</sup>').replace('²⁺', '<sup>2+</sup>').replace('⁺', '<sup>+</sup>').replace('⁻', '<sup>−</sup>')} calcd for ${sub(calc.ionFormula)} ${calc.mz.toFixed(4)}; found ${c.hrms_found}`)
  } else if (c.hrms) add(`HRMS ${c.hrms}`)
  if (formula && (c.ea_c || c.ea_h || c.ea_n)) {
    try {
      const pct = massPercent(parseFormula(formula))
      const els = ['C', 'H', 'N', 'S'].filter((e) => pct[e] !== undefined && (e !== 'S' || c.ea_s))
      const calcd = els.map((e) => `${e}, ${pct[e].toFixed(2)}`).join('; ')
      const found = els.map((e) => `${e}, ${c[`ea_${e.toLowerCase()}`] || '—'}`).join('; ')
      add(`Anal. calcd for ${formula}: ${calcd}. Found: ${found}`, `Anal. calcd for ${sub(formula)}: ${calcd}. Found: ${found}`)
    } catch { /* invalid formula */ }
  }
  if (c.hplc_tr || c.hplc_ee) {
    const cond = [c.hplc_column, c.hplc_eluent, c.hplc_flow && `${c.hplc_flow} mL/min`, c.hplc_nm && `${c.hplc_nm} nm`].filter(Boolean).join(', ')
    add(`${c.hplc_ee ? `${c.hplc_ee}% ee, ` : ''}determined by chiral HPLC${cond ? ` (${cond})` : ''}${c.hplc_tr ? `: ${c.hplc_tr}` : ''}`, `${c.hplc_ee ? `${c.hplc_ee}% ee, ` : ''}determined by chiral HPLC${cond ? ` (${cond})` : ''}${c.hplc_tr ? `: ${c.hplc_tr.replace(/t[Rr]/g, '<i>t</i><sub>R</sub>')}` : ''}`)
  }
  if (c.xray_ccdc) add(`CCDC ${c.xray_ccdc} contains the crystallographic data`)
  if (c.other) add(c.other)
  return { text: T.join(' '), html: H.join(' ') }
}

