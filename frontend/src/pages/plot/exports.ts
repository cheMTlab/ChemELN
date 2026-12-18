/** Plot exports: SVG (the chart markup itself), PNG at a chosen resolution, a one-page PDF
 * holding the picture, and CSV of the processed data and of the fitted parameters. */
import type { Processed } from './types'

export function saveBlob(blob: Blob, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1500)
}

export const svgBlob = (svg: string) => new Blob([svg], { type: 'image/svg+xml' })

/** Draw the SVG on a canvas `scale` times its size (3 ≈ 300 dpi for a 900 px wide figure printed
 * at 9 cm... the dpi follows from the print size) and encode it. */
export function rasterise(svg: string, width: number, height: number, scale: number, type: 'image/png' | 'image/jpeg' = 'image/png'): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const c = document.createElement('canvas')
      c.width = Math.round(width * scale)
      c.height = Math.round(height * scale)
      const ctx = c.getContext('2d')
      if (!ctx) return reject(new Error('No canvas'))
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, c.width, c.height)
      ctx.drawImage(img, 0, 0, c.width, c.height)
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('The picture could not be made'))), type, 0.95)
    }
    img.onerror = () => reject(new Error('The chart could not be drawn'))
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  })
}

/** A one-page PDF whose page is the picture (a JPEG), `width` × `height` points. */
export function pdfWithJpeg(jpeg: Uint8Array, pxW: number, pxH: number, width: number, height: number): Uint8Array {
  const enc = new TextEncoder()
  const parts: Uint8Array[] = []
  const offsets: number[] = []
  let len = 0
  const add = (b: Uint8Array | string) => { const u = typeof b === 'string' ? enc.encode(b) : b; parts.push(u); len += u.length }
  const obj = (n: number, body: (string | Uint8Array)[]) => { offsets[n] = len; add(`${n} 0 obj\n`); body.forEach(add); add('\nendobj\n') }
  add('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')
  const W = width.toFixed(2)
  const H = height.toFixed(2)
  const content = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`
  obj(1, ['<< /Type /Catalog /Pages 2 0 R >>'])
  obj(2, ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>'])
  obj(3, [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`])
  obj(4, [`<< /Type /XObject /Subtype /Image /Width ${pxW} /Height ${pxH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, jpeg, '\nendstream'])
  obj(5, [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`])
  const xref = len
  add(`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`)
  add(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
  const out = new Uint8Array(len)
  let p = 0
  for (const u of parts) { out.set(u, p); p += u.length }
  return out
}

const csvCell = (v: unknown) => {
  const s = typeof v === 'number' ? (Number.isFinite(v) ? String(v) : '') : String(v ?? '')
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
export const toCsv = (rows: unknown[][]) => rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n'

const axis = (label: string, unit: string) => (unit ? `${label} (${unit})` : label)

/** The processed series side by side: a name row, a header row, then x,y pairs per series. */
export function seriesCsv(list: { name: string; d: Processed }[]): string {
  const rows: unknown[][] = [list.flatMap((s) => [s.name, '']), list.flatMap((s) => [axis(s.d.xLabel, s.d.xUnit), axis(s.d.yLabel, s.d.yUnit)])]
  const n = Math.max(0, ...list.map((s) => s.d.x.length))
  for (let i = 0; i < n; i++) rows.push(list.flatMap((s): (number | string)[] => (i < s.d.x.length ? [s.d.x[i], s.d.y[i]] : ['', ''])))
  return toCsv(rows)
}

export type ParamRow = { group?: string; name: string; value: number | string; se?: number; unit?: string }

export const paramsCsv = (rows: ParamRow[]) => toCsv([['Series', 'Parameter', 'Value', 'Standard error', 'Unit'], ...rows.map((r) => [r.group ?? '', r.name, r.value, r.se ?? '', r.unit ?? ''])])

/** A safe file name from a title. */
export const fileName = (s: string) => (s.trim().replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').slice(0, 80) || 'plot')
