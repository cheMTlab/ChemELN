/** Bruker processed NMR data: the real spectrum `1r` with its `procs` parameters (and, when
 * the experiment folder was dropped, `acqus` for the nucleus and `title`). */
import type { Table } from '../types'

/** JCAMP-style parameter file (procs, acqus): ##$KEY= value. */
export function readParams(text: string): Record<string, string> {
  const p: Record<string, string> = {}
  for (const m of text.matchAll(/^##\$?([^=]+)=\s*(.*)$/gm)) p[m[1].trim().toUpperCase()] = m[2].trim()
  return p
}

export function parseBruker1r(data: ArrayBuffer, procsText: string, name: string, acqusText?: string, title?: string): Table {
  const p = readParams(procsText)
  const si = Number(p.SI)
  const offset = Number(p.OFFSET)
  const swp = Number(p.SW_P)
  const sf = Number(p.SF)
  const nc = Number(p.NC_PROC ?? 0)
  const little = Number(p.BYTORDP ?? 0) === 0
  const dtype = Number(p.DTYPP ?? 0) // 0 int32, 2 float64
  if (!(si > 0 && sf > 0 && swp > 0 && Number.isFinite(offset))) throw new Error('procs lacks SI, SF, SW_p or OFFSET')
  const dv = new DataView(data)
  const size = dtype === 2 ? 8 : 4
  const n = Math.min(si, Math.floor(data.byteLength / size))
  const scale = 2 ** nc
  const y = new Array<number>(n)
  for (let i = 0; i < n; i++) y[i] = (dtype === 2 ? dv.getFloat64(i * 8, little) : dv.getInt32(i * 4, little)) * scale
  const step = swp / sf / si
  const x = y.map((_, i) => offset - i * step)
  const acq = acqusText ? readParams(acqusText) : {}
  const nuc = (acq.NUC1 ?? '').replace(/[<>]/g, '')
  const meta: Record<string, string> = { SF: `${sf} MHz`, SI: String(si) }
  if (nuc && nuc !== 'off') meta.nucleus = nuc
  if (acq.SOLVENT) meta.solvent = acq.SOLVENT.replace(/[<>]/g, '')
  if (title?.trim()) meta.title = title.trim().split(/\r?\n/)[0]
  return {
    name, format: 'Bruker processed (1r + procs)', headers: ['δ', meta.title || (nuc ? `${nuc} NMR` : 'NMR')],
    units: ['ppm', ''], columns: [x, y], meta,
    hint: { kind: 'nmr', xLabel: 'δ', xUnit: 'ppm', yLabel: 'Intensity', yUnit: '', reverseX: true },
  }
}
