// Rich text of Procedure, Notes and Reference (ported from abspace shared/richText.js). The server keeps only the HTML
// the editor makes (eln/rich_text.py); the same rules here clean what is pasted and, as a second line of defence, what
// is shown. The HTML is rebuilt node by node: nothing is copied from the input without being checked.

const TAGS: Record<string, string> = {
  P: 'p', DIV: 'div', BR: 'br', STRONG: 'strong', B: 'strong', EM: 'em', I: 'em', U: 'u', INS: 'u', S: 's',
  STRIKE: 's', DEL: 's', SUB: 'sub', SUP: 'sup', SPAN: 'span', FONT: 'span', A: 'a', UL: 'ul', OL: 'ol', LI: 'li',
  H1: 'h2', H2: 'h2', H3: 'h3', H4: 'h4', H5: 'h4', H6: 'h4', BLOCKQUOTE: 'blockquote', TABLE: 'table',
  THEAD: 'thead', TBODY: 'tbody', TR: 'tr', TH: 'th', TD: 'td',
}
// Dropped with everything inside them
const DROPPED = new Set([
  'SCRIPT', 'STYLE', 'TEMPLATE', 'IFRAME', 'OBJECT', 'EMBED', 'NOSCRIPT', 'SVG', 'MATH', 'HEAD', 'TITLE',
  'TEXTAREA', 'SELECT', 'BUTTON', 'IMG', 'VIDEO', 'AUDIO', 'CANVAS', 'META', 'LINK',
])
const BLOCKS = new Set(['p', 'div', 'h2', 'h3', 'h4', 'li', 'td', 'th'])
const ALIGN = new Set(['left', 'right', 'center', 'justify'])
const COLOR = /^(#[0-9a-f]{3}|#[0-9a-f]{6}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\))$/i
const SPAN = /^[1-9]\d?$/
/**
 * A reagent of the tables written in the procedure: <span data-reagent="c…"> (c: a row of the stoichiometry, s: a
 * solvent; k, kt, kd: a conditions row, its temperature, its time); its text follows the table. abspace ids are
 * numbers (c12), ChemELN's are UUIDs (c3f2b0f9e-…): both are accepted, as on the server.
 */
export const REAGENT_KEY = /^(?:[cs]|k[td]?)(?:\d{1,9}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/
// Elements nested deeper lose the tag and keep their text: no deep recursion, as on the server
const MAX_DEPTH = 32
const XHTML = 'http://www.w3.org/1999/xhtml'

export function safeLink(href: string | null | undefined): string | null {
  const value = (href ?? '').trim()
  return /^(https?:\/\/|mailto:)/i.test(value) && !/[\s\x00-\x1f]/.test(value) ? value : null // eslint-disable-line no-control-regex
}

function keptStyle(tag: string, el: Element): string {
  const kept: Record<string, string> = {}
  for (const decl of (el.getAttribute('style') ?? '').split(';')) {
    const [rawName, ...rest] = decl.split(':')
    const name = (rawName ?? '').trim().toLowerCase()
    const value = rest.join(':').trim().toLowerCase().replace(/!important$/, '').trim()
    if (name === 'text-align' && BLOCKS.has(tag) && ALIGN.has(value)) kept[name] = value
    else if ((name === 'color' || name === 'background-color') && tag === 'span' && COLOR.test(value)) kept[name] = value
  }
  const align = (el.getAttribute('align') ?? '').trim().toLowerCase()
  if (BLOCKS.has(tag) && ALIGN.has(align) && !kept['text-align']) kept['text-align'] = align
  const color = (el.getAttribute('color') ?? '').trim().toLowerCase() // <font color>
  if (tag === 'span' && COLOR.test(color) && !kept.color) kept.color = color
  return Object.entries(kept).map(([k, v]) => `${k}: ${v}`).join('; ')
}

// <b style="font-weight:normal">: the wrapper of a Google Docs paste is bold that is not bold
function notBold(el: Element): boolean {
  let weight: string | null = null
  for (const decl of (el.getAttribute('style') ?? '').split(';')) {
    const [rawName, ...rest] = decl.split(':')
    if ((rawName ?? '').trim().toLowerCase() === 'font-weight') {
      weight = rest.join(':').trim().toLowerCase().replace(/!important$/, '').trim()
    }
  }
  return weight != null && ['normal', '400', 'lighter'].includes(weight)
}

// Dropped with what is inside it: also anything of SVG or MathML
function dropped(node: Element): boolean {
  return node.namespaceURI !== XHTML || DROPPED.has(node.tagName.toUpperCase())
}

// The text of an element without what dropped elements hold, at any depth (a loop, not a recursion)
function plainText(node: Node): string {
  let text = ''
  const stack: Node[] = [node]
  while (stack.length) {
    const current = stack.pop() as Node
    if (current.nodeType === Node.TEXT_NODE) text += current.textContent ?? ''
    else if (current.nodeType === Node.ELEMENT_NODE && !dropped(current as Element)) {
      for (let child = current.lastChild; child; child = child.previousSibling) stack.push(child)
    }
  }
  return text
}

function copyChildren(from: Node, to: Node, doc: Document, depth = 0) {
  for (const node of [...from.childNodes]) {
    if (node.nodeType === Node.TEXT_NODE) {
      to.appendChild(doc.createTextNode(node.textContent ?? ''))
      continue
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue
    const el = node as Element
    if (dropped(el)) continue
    if (depth >= MAX_DEPTH) {
      to.appendChild(doc.createTextNode(plainText(el)))
      continue
    }
    const tag = TAGS[el.tagName.toUpperCase()]
    if (!tag || (tag === 'strong' && notBold(el))) {
      copyChildren(el, to, doc, depth + 1) // unknown tag: its text stays
      continue
    }
    const out = doc.createElement(tag)
    if (tag === 'a') {
      const href = safeLink(el.getAttribute('href'))
      if (!href) {
        copyChildren(el, to, doc, depth + 1)
        continue
      }
      out.setAttribute('href', href)
      out.setAttribute('target', '_blank')
      out.setAttribute('rel', 'noopener noreferrer')
    }
    if (tag === 'td' || tag === 'th') {
      for (const name of ['colspan', 'rowspan']) {
        const value = (el.getAttribute(name) ?? '').trim()
        if (SPAN.test(value)) out.setAttribute(name, value)
      }
    }
    const style = keptStyle(tag, el)
    if (style) out.setAttribute('style', style)
    const reagent = tag === 'span' ? (el.getAttribute('data-reagent') ?? '').trim() : ''
    const isReagent = REAGENT_KEY.test(reagent)
    if (isReagent) out.setAttribute('data-reagent', reagent)
    if (tag === 'span' && !style && !isReagent) {
      copyChildren(el, to, doc, depth + 1) // a span without colour is just noise
      continue
    }
    if (tag !== 'br') copyChildren(el, out, doc, depth + 1)
    to.appendChild(out)
  }
}

/** The allowed HTML of a pasted, loaded or shown text, rebuilt node by node */
export function sanitizeHtml(html: string | null | undefined): string {
  if (!html) return ''
  const source = new DOMParser().parseFromString(String(html), 'text/html')
  const doc = document.implementation.createHTMLDocument('')
  const root = doc.createElement('div')
  copyChildren(source.body, root, doc)
  return root.innerHTML
}

/** Nothing readable: empty paragraphs and line breaks only (a table counts as content) */
export function isBlankHtml(html: string | null | undefined): boolean {
  if (!html) return true
  const doc = new DOMParser().parseFromString(String(html), 'text/html')
  return !(doc.body.textContent ?? '').replace(/\u00a0/g, ' ').trim() && !doc.body.querySelector('table')
}

function escapeText(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Plain text as paragraphs: blank lines separate them, single line breaks stay (as on the server) */
export function textToHtml(text: string | null | undefined): string | null {
  if (!text || !text.trim()) return null
  const clean = text.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '')
  return clean.split(/\n[ \t]*\n/).map((para) => `<p>${para.split('\n').map(escapeText).join('<br>')}</p>`).join('')
}
