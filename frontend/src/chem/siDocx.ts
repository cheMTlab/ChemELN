/** Word (.docx) export of the Supporting Information, with the spectra drawn as pictures. */
import { AlignmentType, Document, HeadingLevel, ImageRun, Packer, Paragraph, TextRun } from 'docx'

import { type Block, segments } from './siCompile'

export type Picture = { data: ArrayBuffer; width: number; height: number }

const runs = (html: string) =>
  segments(html).map(
    (s) =>
      new TextRun({
        text: s.text,
        bold: s.b,
        italics: s.i,
        subScript: s.sub,
        superScript: s.sup,
      }),
  )

/** `pictures`: by attachment id, the image of each spectrum (missing ones are listed only). */
export async function toDocx(blocks: Block[], pictures: Record<string, Picture>): Promise<Blob> {
  const children: Paragraph[] = []
  for (const b of blocks) {
    if (b.kind === 'title') children.push(new Paragraph({ text: b.text, heading: HeadingLevel.TITLE }))
    else if (b.kind === 'h1') children.push(new Paragraph({ text: b.text, heading: HeadingLevel.HEADING_1 }))
    else if (b.kind === 'h2') children.push(new Paragraph({ children: runs(b.html), heading: HeadingLevel.HEADING_3 }))
    else if (b.kind === 'p') children.push(new Paragraph({ children: runs(b.html), spacing: { after: 160 }, alignment: AlignmentType.JUSTIFIED }))
    else {
      const pic = pictures[b.spectrum.attachment]
      if (pic) {
        const width = 600
        children.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [new ImageRun({ type: 'png', data: pic.data, transformation: { width, height: Math.round((width * pic.height) / pic.width) } })],
          }),
        )
      }
      children.push(new Paragraph({ children: runs(b.html + (pic ? '' : ` (file: ${b.spectrum.name})`)), alignment: AlignmentType.CENTER, spacing: { after: 240 } }))
    }
  }
  const doc = new Document({ sections: [{ children }] })
  return Packer.toBlob(doc)
}

/** Draw x/y points as a spectrum (reversed x for NMR and IR) on a white PNG. */
export async function spectrumPicture(
  s: { points: { x: number; y: number }[]; reverse_x: boolean; x_units: string },
  width = 1600,
  height = 700,
): Promise<Picture> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('No canvas')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, width, height)
  const pad = { l: 40, r: 40, t: 30, b: 70 }
  const xs = s.points.map((p) => p.x)
  const ys = s.points.map((p) => p.y)
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)]
  const [y0, y1] = [Math.min(...ys), Math.max(...ys)]
  const X = (x: number) => {
    const f = (x - x0) / (x1 - x0 || 1)
    return pad.l + (s.reverse_x ? 1 - f : f) * (width - pad.l - pad.r)
  }
  const Y = (y: number) => height - pad.b - ((y - y0) / (y1 - y0 || 1)) * (height - pad.t - pad.b)
  ctx.strokeStyle = '#000'
  ctx.lineWidth = 1.5
  ctx.beginPath()
  s.points.forEach((p, i) => (i ? ctx.lineTo(X(p.x), Y(p.y)) : ctx.moveTo(X(p.x), Y(p.y))))
  ctx.stroke()
  // x axis with ticks
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(pad.l, height - pad.b + 10)
  ctx.lineTo(width - pad.r, height - pad.b + 10)
  ctx.stroke()
  ctx.fillStyle = '#000'
  ctx.font = '22px Helvetica, Arial, sans-serif'
  ctx.textAlign = 'center'
  const step = niceStep((x1 - x0) / 10)
  for (let t = Math.ceil(x0 / step) * step; t <= x1; t += step) {
    ctx.beginPath()
    ctx.moveTo(X(t), height - pad.b + 10)
    ctx.lineTo(X(t), height - pad.b + 18)
    ctx.stroke()
    ctx.fillText(String(Number(t.toPrecision(6))), X(t), height - pad.b + 42)
  }
  if (s.x_units) ctx.fillText(s.x_units, width / 2, height - 8)
  const blob: Blob = await new Promise((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error('No image'))), 'image/png'))
  return { data: await blob.arrayBuffer(), width, height }
}

export function niceStep(raw: number): number {
  if (!(raw > 0)) return 1
  const mag = 10 ** Math.floor(Math.log10(raw))
  const n = raw / mag
  return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * mag
}
