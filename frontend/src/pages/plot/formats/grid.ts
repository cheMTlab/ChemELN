/** Delimited text (CSV, TSV, TXT, DAT, ASC) and spreadsheet grids → tables: the delimiter,
 * the decimal comma, the header rows, the metadata above the numbers and vendor layouts
 * (Cary paired columns, Jasco XUNITS/YUNITS, Edinburgh/Horiba label blocks). */
import type { Kind, Table } from '../types'

/** Text from bytes: UTF-16 (with a BOM or many zero bytes), UTF-8, else Windows-1252. */
export function decodeText(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf)
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2))
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2))
  const sample = b.subarray(0, Math.min(b.length, 400))
  let zeros = 0
  for (let i = 1; i < sample.length; i += 2) if (sample[i] === 0) zeros++
  if (sample.length > 10 && zeros > sample.length / 4) return new TextDecoder('utf-16le').decode(b)
  const utf8 = new TextDecoder('utf-8').decode(b)
  return utf8.includes('\uFFFD') ? new TextDecoder('windows-1252').decode(b) : utf8.replace(/^\uFEFF/, '')
}

const NUM = /^[+-]?(\d+([.,]\d*)?|[.,]\d+)([eE][+-]?\d+)?$/

/** A number from a cell ("1,5" with a decimal comma); NaN for an empty or non-numeric cell. */
export function num(s: string, decimalComma = false): number {
  const t = s.trim().replace(/^"|"$/g, '')
  if (!t) return NaN
  if (!NUM.test(t)) return NaN
  if (t.includes(',')) {
    if (!decimalComma) return NaN
    return Number(t.replace(',', '.'))
  }
  return Number(t)
}
const isNum = (s: string, dc: boolean) => Number.isFinite(num(s, dc))
const isBlank = (s: string) => !s.trim() || /^"?\s*"?$/.test(s) || /^(nan|n\/a|-{1,2})$/i.test(s.trim())

type Delim = { name: string; split: (l: string) => string[] }
const csvSplit = (sep: string) => (line: string) => {
  const out: string[] = []
  let cur = ''
  let q = false
  for (const ch of line) {
    if (ch === '"') q = !q
    else if (ch === sep && !q) { out.push(cur); cur = '' } else cur += ch
  }
  out.push(cur)
  return out
}
const DELIMS: Delim[] = [
  { name: 'tab', split: (l) => l.split('\t') },
  { name: 'semicolon', split: csvSplit(';') },
  { name: 'comma', split: csvSplit(',') },
  { name: 'spaces', split: (l) => l.trim().split(/\s+/) },
  { name: 'bar', split: (l) => l.split('|') },
]

/** The longest run of rows that are numbers (blank cells allowed; at least one number). */
function numericBlock(rows: string[][], dc: boolean) {
  let best = { start: -1, end: -1, cols: 0, score: 0 }
  let start = -1
  let cols = 0
  const close = (end: number) => {
    if (start < 0) return
    const n = end - start
    const score = n * Math.max(cols, 1) * (cols >= 2 ? 2 : 1)
    if (n >= 3 && score > best.score) best = { start, end, cols, score }
    start = -1
    cols = 0
  }
  rows.forEach((r, i) => {
    const cells = trimTrailing(r)
    const ok = cells.length > 0 && cells.some((c) => isNum(c, dc)) && cells.every((c) => isNum(c, dc) || isBlank(c))
    if (ok) {
      if (start < 0) start = i
      cols = Math.max(cols, cells.length)
    } else close(i)
  })
  close(rows.length)
  return best
}
const trimTrailing = (r: string[]) => {
  let n = r.length
  while (n > 0 && !r[n - 1].trim()) n--
  return r.slice(0, n)
}

/** Header text → label and unit: "Wavelength (nm)", "Abs [a.u.]", "Wavelength nm.", "Time/ns". */
export function splitUnit(h: string): { label: string; unit: string } {
  const t = h.trim().replace(/^"|"$/g, '').trim()
  let m = t.match(/^(.*?)\s*[([]\s*([^)\]]*)\s*[)\]]\s*$/)
  if (m && m[1]) return { label: m[1].trim(), unit: m[2].trim() }
  m = t.match(/^(.*?)\s*\/\s*([^/\s]+)$/)
  if (m && m[1] && /^(nm|ns|ps|us|µs|ms|s|min|h|cm-1|cm⁻¹|ppm|hz|ev|mau|mv|k|°c|m|mm|µm|um|nM|µM|uM|mM|M)$/i.test(m[2])) return { label: m[1].trim(), unit: m[2] }
  m = t.match(/^(.*?)\s+(nm|cm-1|1\/cm|ppm|ns|ps|min|mdeg|mAU|mV|eV)\.?$/i)
  if (m && m[1]) return { label: m[1].trim(), unit: m[2] }
  return { label: t.replace(/\.$/, ''), unit: '' }
}

const keyOf = (s: string) => s.trim().replace(/^[#"\s]+|[:="\s]+$/g, '')

/** A grid of cells → tables (normally one: the main numeric block with what is above it). */
export function gridToTables(rows: string[][], name: string, format: string, dc: boolean): Table[] {
  const blk = numericBlock(rows, dc)
  if (blk.start < 0) return []
  const meta: Record<string, string> = {}
  const above = rows.slice(0, blk.start).map(trimTrailing)
  // the header row: the last non-empty row above the numbers with mostly text cells
  let hi = -1
  for (let i = above.length - 1; i >= 0; i--) {
    const r = above[i]
    if (!r.length || r.every((c) => !c.trim())) continue
    const text = r.filter((c) => c.trim() && !isNum(c, dc)).length
    if (text >= Math.max(1, Math.ceil(r.filter((c) => c.trim()).length / 2)) && r.length >= Math.min(blk.cols, 2)) hi = i
    break
  }
  for (let i = 0; i < above.length; i++) {
    if (i === hi) continue
    const r = above[i].filter((c, k) => k === 0 || c.trim())
    if (!r.length || !r[0].trim()) continue
    const kv = r[0].match(/^\s*#*\s*([^:=]+?)\s*[:=]\s*(.*)$/)
    if (r.length === 1 && kv) meta[keyOf(kv[1])] = kv[2].trim()
    else if (r.length >= 2) meta[keyOf(r[0])] = r.slice(1).map((c) => c.trim()).filter(Boolean).join(', ')
    else meta[`line ${i + 1}`] = r[0].trim()
  }
  const cols = blk.cols
  const columns: number[][] = Array.from({ length: cols }, () => [])
  for (let i = blk.start; i < blk.end; i++) {
    const r = rows[i]
    for (let k = 0; k < cols; k++) columns[k].push(num(r[k] ?? '', dc))
  }
  let headers = hi >= 0 ? above[hi].map((c) => c.trim().replace(/^"|"$/g, '')) : []
  const names = hi > 0 && above[hi - 1].length > 1 ? above[hi - 1].map((c) => c.trim().replace(/^"|"$/g, '')) : undefined
  headers = Array.from({ length: cols }, (_, k) => headers[k] ?? '')
  const t: Table = { name, format, headers: [], units: [], columns, meta }
  const split = headers.map(splitUnit)
  t.headers = split.map((s) => s.label)
  t.units = split.map((s) => s.unit)
  applyVendor(t, names)
  // a single column: the channel (or point) number is x
  if (cols === 1) {
    t.columns = [columns[0].map((_, i) => i), columns[0]]
    t.headers = ['Channel', t.headers[0] || 'Counts']
    t.units = ['', t.units[0] || '']
  }
  if (rows.length - blk.end > 3 && numericBlock(rows.slice(blk.end), dc).start >= 0) {
    t.warnings = [...(t.warnings ?? []), 'The file has more numbers further down; only the largest block was read.']
  }
  return [t]
}

/** Vendor layouts that change how the block is read. */
function applyVendor(t: Table, names?: string[]) {
  const m = Object.fromEntries(Object.entries(t.meta).map(([k, v]) => [k.toLowerCase().replace(/[\s_]/g, ''), v]))
  // Jasco: XUNITS / YUNITS / Y2UNITS / Y3UNITS, then XYDATA
  if (m.xunits && m.yunits) {
    const ys = [m.yunits, m.y2units, m.y3units].filter(Boolean)
    const parts = [m.xunits, ...ys].map(jascoUnit)
    t.headers = parts.map((p) => p.label).slice(0, t.columns.length)
    t.units = parts.map((p) => p.unit).slice(0, t.columns.length)
    t.format += ', Jasco'
    if (/cd|mdeg|ellip/i.test(m.yunits)) t.hint = { kind: /cm|wavenumber/i.test(m.xunits) ? 'vcd' : 'cd' }
  }
  // Edinburgh / Horiba Fluoracle: Labels, Type, XAxis, YAxis rows
  if (m.labels && (m.type || m.xaxis)) {
    const labels = (t.meta.Labels ?? m.labels).split(', ')
    // one value per column ("Wavelength, Wavelength"): the first says it
    const first = (v?: string) => v?.split(', ')[0]
    const type = first(m.type) ?? ''
    const xa = splitUnit(first(m.xaxis) ?? 'Wavelength (nm)')
    if (/time|decay|tcspc|resolved|lifetime/i.test(type + m.xaxis) && !xa.unit) xa.unit = 'ns'
    if (/wavelength/i.test(xa.label) && !xa.unit) xa.unit = 'nm'
    const ya = splitUnit(first(m.yaxis) ?? 'Counts')
    t.headers = [xa.label, ...labels.map((l) => l || ya.label)]
    t.units = [xa.unit, ...labels.map(() => ya.unit)]
    t.format += ', Edinburgh/Horiba'
    const kind: Kind | undefined = /excitation/i.test(type) ? 'excitation' : /emission|synchronous/i.test(type) ? 'emission'
      : /time|decay|tcspc|resolved|lifetime/i.test(type) ? 'decay' : undefined
    if (kind) t.hint = { kind }
  }
  // paired columns: x,y,x,y… with the same x header (Agilent Cary, many exports)
  const n = t.columns.length
  if (n >= 4 && n % 2 === 0) {
    const xs = Array.from({ length: n / 2 }, (_, k) => t.headers[2 * k])
    const sameHeader = xs[0] && xs.every((h) => h.toLowerCase() === xs[0].toLowerCase())
    const monotonic = Array.from({ length: n / 2 }, (_, k) => isMonotonic(t.columns[2 * k])).every(Boolean)
    if (sameHeader && monotonic) {
      t.pairs = Array.from({ length: n / 2 }, (_, k) => ({ x: 2 * k, y: 2 * k + 1, name: names?.[2 * k] || `${t.headers[2 * k + 1] || 'y'} ${k + 1}` }))
      if (/wavelength/i.test(xs[0]) && names) t.format += ', Cary-style pairs'
    }
  }
}

function jascoUnit(s: string): { label: string; unit: string } {
  const u = s.trim()
  if (/^nanometers?$/i.test(u)) return { label: 'Wavelength', unit: 'nm' }
  if (/^1\/cm$|wavenumber/i.test(u)) return { label: 'Wavenumber', unit: 'cm⁻¹' }
  const m = u.match(/^(.*?)\s*\[(.*)\]$/)
  if (m) return { label: m[1] === 'CD' ? 'CD' : m[1].charAt(0) + m[1].slice(1).toLowerCase(), unit: m[2] }
  if (/^absorbance$/i.test(u)) return { label: 'Absorbance', unit: '' }
  return { label: u, unit: '' }
}

export function isMonotonic(v: number[]): boolean {
  const f = v.filter(Number.isFinite)
  if (f.length < 3) return false
  let up = 0
  let down = 0
  for (let i = 1; i < f.length; i++) {
    if (f[i] > f[i - 1]) up++
    else if (f[i] < f[i - 1]) down++
  }
  return up === 0 || down === 0 ? up + down > 0 : Math.max(up, down) / (up + down) > 0.98
}

/** Delimited text → tables: the delimiter and decimal comma that give the largest numeric block. */
export function parseDelimited(text: string, name: string): Table[] {
  const lines = text.split(/\r\n|\r|\n/)
  let best: { rows: string[][]; d: Delim; dc: boolean; score: number } | null = null
  for (const d of DELIMS) {
    const rows = lines.map((l) => (l.trim() ? d.split(l) : []))
    for (const dc of d.name === 'comma' ? [false] : [false, true]) {
      const b = numericBlock(rows, dc)
      // prefer a real delimiter to spaces, and a point to a comma when both read alike
      const score = b.score * (d.name === 'spaces' ? 0.9 : 1) * (dc ? 0.95 : 1)
      if (b.start >= 0 && (!best || score > best.score)) best = { rows, d, dc, score }
    }
  }
  if (!best) return []
  const label = best.d.name === 'spaces' ? 'whitespace' : best.d.name
  return gridToTables(best.rows, name, `Text (${label}${best.dc ? ', decimal comma' : ''})`, best.dc)
}
