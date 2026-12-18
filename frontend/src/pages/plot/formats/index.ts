/** Files → tables: the format is told from the content (zip, JCAMP labels, Bruker binary with
 * its parameter file, delimited text), not only from the extension. */
import type { Table } from '../types'
import { parseBruker1r } from './bruker'
import { decodeText, parseDelimited } from './grid'
import { parseJcamp } from './jcamp'
import { parseXlsx } from './xlsx'

/** A dropped or picked file: `path` is its place in a dropped folder ("exp/10/pdata/1/1r"). */
export type InFile = { name: string; path?: string; data: ArrayBuffer }
export type Read = { tables: Table[]; notes: { file: string; text: string }[] }

const base = (p: string) => p.replace(/\\/g, '/').split('/').pop() ?? p
const dir = (p: string) => p.replace(/\\/g, '/').split('/').slice(0, -1).join('/')
/** Bruker files that only describe a spectrum: read with the 1r, never on their own. */
const BRUKER_AUX = new Set(['procs', 'proc2s', 'acqus', 'acqu', 'acqu2s', 'title', 'proc', 'procs.bak', 'outd', 'audita.txt', 'auditp.txt', 'pulseprogram', 'uxnmr.par', 'precom.output', 'scon2', 'shimvalues', 'specpar', 'format.temp', 'clevels', 'thumb.png', 'uxnmr.info', 'prosol_history', 'cpdprg2', 'cpdprg', 'stanprogram', 'lastscan'])

function isBinary(b: Uint8Array) {
  const s = b.subarray(0, Math.min(b.length, 1024))
  let ctl = 0
  let zero = 0
  for (const c of s) {
    if (c === 0) zero++
    else if (c < 9 || (c > 13 && c < 32)) ctl++
  }
  // UTF-16 text has a zero in every other byte, not scattered control characters
  return ctl > s.length * 0.05 || (zero > s.length * 0.05 && zero < s.length * 0.4)
}

export async function readFiles(files: InFile[]): Promise<Read> {
  const tables: Table[] = []
  const notes: Read['notes'] = []
  const byPath = new Map(files.map((f) => [(f.path || f.name).replace(/\\/g, '/'), f]))
  const textOf = (f?: InFile) => (f ? decodeText(f.data) : undefined)
  const sibling = (f: InFile, nm: string, up = 0) => {
    let d = dir(f.path || f.name)
    for (let i = 0; i < up; i++) d = dir(d)
    const hit = byPath.get(d ? `${d}/${nm}` : nm)
    if (hit) return hit
    // dropped as loose files: the only file of that name
    const all = files.filter((g) => base(g.path || g.name) === nm)
    return all.length === 1 ? all[0] : undefined
  }
  const has1r = files.some((f) => base(f.path || f.name) === '1r')
  for (const f of files) {
    const nm = base(f.path || f.name)
    const low = nm.toLowerCase()
    try {
      const b = new Uint8Array(f.data)
      if (nm === '1r') {
        const procs = sibling(f, 'procs')
        if (!procs) { notes.push({ file: f.name, text: 'A Bruker 1r needs its procs file (drop the whole pdata/1 folder, or 1r and procs together).' }); continue }
        const label = (f.path || f.name).replace(/\/pdata\/\d+\/1r$/, '').replace(/\/1r$/, '') || f.name
        tables.push(parseBruker1r(f.data, textOf(procs)!, label, textOf(sibling(f, 'acqus', 2)), textOf(sibling(f, 'title'))))
        continue
      }
      if (BRUKER_AUX.has(low) || ['1i', '2rr', '2ii', '2ri', '2ir'].includes(low)) {
        if (!has1r && (low === 'procs' || low === 'acqus')) notes.push({ file: f.name, text: 'A Bruker parameter file on its own: drop it with the 1r (or the whole experiment folder).' })
        continue
      }
      if (low === 'fid' || low === 'ser') { notes.push({ file: f.name, text: 'Raw Bruker FID: not read (it needs Fourier transform and phasing). Drop the processed pdata/1 folder (1r) instead.' }); continue }
      if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4) {
        if (/\.(xlsx|xlsm)$/i.test(nm)) { tables.push(...(await parseXlsx(f.data, f.name))); continue }
        notes.push({ file: f.name, text: 'A zip archive: unpack it and drop its files (or the folder).' })
        continue
      }
      if (/\.xls$/i.test(nm)) { notes.push({ file: f.name, text: 'Old Excel (.xls) is not read: save it as .xlsx or CSV.' }); continue }
      if (isBinary(b)) { notes.push({ file: f.name, text: 'A binary instrument file: not read. Export it as text (CSV, TXT or JCAMP-DX) from the instrument software.' }); continue }
      const text = decodeText(f.data)
      if (/^\s*##/.test(text) || /##JCAMP/i.test(text.slice(0, 2000))) {
        const t = parseJcamp(text, f.name)
        if (t.length) { tables.push(...t); continue }
      }
      const t = parseDelimited(text, f.name)
      if (!t.length) notes.push({ file: f.name, text: 'No block of numbers found in this file.' })
      tables.push(...t)
    } catch (e) {
      notes.push({ file: f.name, text: `Could not be read: ${(e as Error).message}` })
    }
  }
  for (const t of tables) for (const w of t.warnings ?? []) notes.push({ file: t.name, text: w })
  return { tables, notes }
}
