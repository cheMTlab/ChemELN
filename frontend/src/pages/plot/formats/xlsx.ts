/** Excel .xlsx: a zip of XML parts. Each sheet becomes a grid of cells (shared strings,
 * inline strings and numbers), read like delimited text. */
import type { Table } from '../types'
import { gridToTables } from './grid'

/** The files of a zip archive (stored or deflated), by name. */
export async function unzip(buf: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const b = new Uint8Array(buf)
  const dv = new DataView(buf)
  // end of central directory: the last "PK\5\6"
  let eocd = -1
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('Not a zip file')
  const count = dv.getUint16(eocd + 10, true)
  let p = dv.getUint32(eocd + 16, true)
  const out = new Map<string, Uint8Array>()
  const dec = new TextDecoder()
  for (let k = 0; k < count; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break
    const method = dv.getUint16(p + 10, true)
    const csize = dv.getUint32(p + 20, true)
    const nlen = dv.getUint16(p + 28, true)
    const xlen = dv.getUint16(p + 30, true)
    const clen = dv.getUint16(p + 32, true)
    const local = dv.getUint32(p + 42, true)
    const name = dec.decode(b.subarray(p + 46, p + 46 + nlen))
    p += 46 + nlen + xlen + clen
    const lstart = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true)
    const raw = b.subarray(lstart, lstart + csize)
    if (method === 0) out.set(name, raw)
    else if (method === 8) out.set(name, await inflate(raw))
  }
  return out
}

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate-raw')
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(ds)
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

const unxml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')

/** "BC12" → column index 54 (0-based). */
const colIndex = (ref: string) => {
  const letters = ref.replace(/\d+$/, '')
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

export async function parseXlsx(buf: ArrayBuffer, name: string): Promise<Table[]> {
  const files = await unzip(buf)
  const text = (f: string) => { const d = files.get(f); return d ? new TextDecoder().decode(d) : '' }
  const shared = [...text('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => unxml([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')))
  const rels = Object.fromEntries([...text('xl/_rels/workbook.xml.rels').matchAll(/<Relationship[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)].map((m) => [m[1], m[2]]))
  const relsAlt = Object.fromEntries([...text('xl/_rels/workbook.xml.rels').matchAll(/<Relationship[^>]*Target="([^"]+)"[^>]*Id="([^"]+)"/g)].map((m) => [m[2], m[1]]))
  const sheets = [...text('xl/workbook.xml').matchAll(/<sheet\b[^>]*>/g)].map((m) => {
    const nm = unxml(m[0].match(/name="([^"]*)"/)?.[1] ?? 'Sheet')
    const rid = m[0].match(/r:id="([^"]*)"/)?.[1] ?? ''
    const target = (rels[rid] ?? relsAlt[rid] ?? '').replace(/^\/?xl\//, '')
    return { nm, path: `xl/${target}` }
  })
  const out: Table[] = []
  for (const s of sheets) {
    const xml = text(s.path)
    if (!xml) continue
    const rows: string[][] = []
    for (const r of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const cells: string[] = []
      for (const c of (r[1] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1]
        const ref = attrs.match(/r="([A-Z]+\d+)"/)?.[1]
        const t = attrs.match(/t="([^"]+)"/)?.[1]
        const body = c[2] ?? ''
        const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1]
        let val = ''
        if (t === 's' && v !== undefined) val = shared[Number(v)] ?? ''
        else if (t === 'inlineStr') val = unxml([...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(''))
        else if (v !== undefined) val = unxml(v)
        const k = ref ? colIndex(ref) : cells.length
        while (cells.length < k) cells.push('')
        cells[k] = val
      }
      rows.push(cells)
    }
    out.push(...gridToTables(rows, `${name} › ${s.nm}`, 'Excel (.xlsx)', false))
  }
  return out
}
