// "Chart…" of the variants (port of abspace ScreeningChart.jsx): which data on X (one column) and on Y (one or more
// series), the kind of chart, the title and the axis names; downloaded as SVG, PNG or (with the export permission)
// as an Excel workbook made by the server.
import { type ReactNode, type RefObject, useMemo, useRef, useState } from 'react'

import Modal from '../labbook/Modal'
import { messageOf, screeningChartXlsx } from './api'
import { type AxisOption, chartOptions, niceTicks, numberAtStart } from './logic'
import type { Outcome, ScreeningExperiment, Variant } from './types'

const COLORS = ['#2a6fdb', '#e8590c', '#2f9e44', '#ae3ec9', '#f08c00', '#1098ad']
const WIDTH = 680
const HEIGHT = 400
const MARGIN = { top: 40, right: 24, bottom: 64, left: 64 }

export type ChartKind = 'line' | 'scatter' | 'bar'

interface ChartSvgProps {
  svgRef: RefObject<SVGSVGElement>
  title: string
  xLabel: string
  yLabel: string
  type: ChartKind
  x: AxisOption<string | number | null>
  series: AxisOption<number | null>[]
  variants: Variant[]
}

/** The chart as SVG: a line (or points) when X is a number in every variant, else bars grouped by X */
export function ChartSvg({ svgRef, title, xLabel, yLabel, type, x, series, variants }: ChartSvgProps) {
  const plotW = WIDTH - MARGIN.left - MARGIN.right
  const plotH = HEIGHT - MARGIN.top - MARGIN.bottom
  const xValues = variants.map((v) => x.value(v))
  const numericX = type !== 'bar' && xValues.every((value) => numberAtStart(value) !== null)
  const allY = series.flatMap((s) => variants.map((v) => s.value(v))).filter((y): y is number => y !== null)
  const yMax = allY.length ? Math.max(...allY, 0) : 1
  const yMin = allY.length ? Math.min(...allY, 0) : 0
  const yTicks = niceTicks(yMin, yMax === yMin ? yMin + 1 : yMax)
  const top = Math.max(yMax, yTicks.at(-1) ?? yMax)
  const bottom = Math.min(yMin, yTicks[0] ?? yMin)
  const yPos = (y: number) => MARGIN.top + plotH - ((y - bottom) / (top - bottom || 1)) * plotH

  let body: ReactNode
  let xAxis: ReactNode
  if (numericX) {
    const nums = xValues.map((value) => numberAtStart(value) as number)
    const xMin = Math.min(...nums)
    const xMax = Math.max(...nums)
    const xTicks = niceTicks(xMin, xMax === xMin ? xMin + 1 : xMax)
    const left = Math.min(xMin, xTicks[0] ?? xMin)
    const right = Math.max(xMax, xTicks.at(-1) ?? xMax)
    const xPos = (value: number) => MARGIN.left + ((value - left) / (right - left || 1)) * plotW
    xAxis = xTicks.map((t) => (
      <g key={t}>
        <line x1={xPos(t)} x2={xPos(t)} y1={MARGIN.top + plotH} y2={MARGIN.top + plotH + 5} stroke="#555" />
        <text x={xPos(t)} y={MARGIN.top + plotH + 18} textAnchor="middle" fontSize="11">{t}</text>
      </g>
    ))
    body = series.map((s, si) => {
      const points = variants.map((v, i) => [nums[i], s.value(v)] as [number, number | null])
        .filter((p): p is [number, number] => p[1] !== null).sort((a, b) => a[0] - b[0])
      const color = COLORS[si % COLORS.length]
      return (
        <g key={s.key}>
          {type === 'line' && points.length > 1 && (
            <polyline fill="none" stroke={color} strokeWidth="2"
              points={points.map(([px, py]) => `${xPos(px)},${yPos(py)}`).join(' ')} />
          )}
          {points.map(([px, py], i) => <circle key={i} cx={xPos(px)} cy={yPos(py)} r="4" fill={color} />)}
        </g>
      )
    })
  } else {
    const groups = variants.map((v) => String(x.value(v) ?? '') || '—')
    const band = plotW / Math.max(groups.length, 1)
    const barW = Math.max(4, (band * 0.7) / Math.max(series.length, 1))
    xAxis = groups.map((label, i) => (
      <text key={i} x={MARGIN.left + band * (i + 0.5)} y={MARGIN.top + plotH + 18} textAnchor="middle" fontSize="11">
        {label.length > 14 ? `${label.slice(0, 13)}…` : label}
      </text>
    ))
    body = series.map((s, si) => (
      <g key={s.key}>
        {variants.map((v, i) => {
          const y = s.value(v)
          if (y === null) return null
          const bx = MARGIN.left + band * i + (band - barW * series.length) / 2 + barW * si
          return <rect key={i} x={bx} y={Math.min(yPos(y), yPos(0))} width={barW} height={Math.abs(yPos(0) - yPos(y))}
            fill={COLORS[si % COLORS.length]} />
        })}
      </g>
    ))
  }

  return (
    <svg ref={svgRef} xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} width={WIDTH} height={HEIGHT}
      role="img" aria-label={title || 'Chart'} style={{ maxWidth: '100%', height: 'auto', background: '#fff' }}
      fontFamily="IBM Plex Sans, Arial, sans-serif">
      <rect x="0" y="0" width={WIDTH} height={HEIGHT} fill="#fff" />
      <text x={WIDTH / 2} y="22" textAnchor="middle" fontSize="15" fontWeight="600">{title}</text>
      {yTicks.map((t) => (
        <g key={t}>
          <line x1={MARGIN.left} x2={MARGIN.left + plotW} y1={yPos(t)} y2={yPos(t)} stroke="#e3e7ec" />
          <text x={MARGIN.left - 8} y={yPos(t) + 4} textAnchor="end" fontSize="11">{t}</text>
        </g>
      ))}
      <line x1={MARGIN.left} x2={MARGIN.left} y1={MARGIN.top} y2={MARGIN.top + plotH} stroke="#555" />
      <line x1={MARGIN.left} x2={MARGIN.left + plotW} y1={MARGIN.top + plotH} y2={MARGIN.top + plotH} stroke="#555" />
      {xAxis}
      {body}
      <text x={MARGIN.left + plotW / 2} y={HEIGHT - 26} textAnchor="middle" fontSize="12">{xLabel}</text>
      <text x="16" y={MARGIN.top + plotH / 2} textAnchor="middle" fontSize="12"
        transform={`rotate(-90 16 ${MARGIN.top + plotH / 2})`}>{yLabel}</text>
      {series.map((s, si) => (
        <g key={s.key} transform={`translate(${MARGIN.left + 8 + si * 150}, ${HEIGHT - 12})`}>
          <rect width="10" height="10" y="-9" fill={COLORS[si % COLORS.length]} />
          <text x="14" fontSize="11">{s.label.length > 20 ? `${s.label.slice(0, 19)}…` : s.label}</text>
        </g>
      ))}
    </svg>
  )
}

/** Saves a Blob as a file */
export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export interface ScreeningChartProps {
  exp: ScreeningExperiment
  variants: Variant[]
  outcomes: Outcome[]
  canExport?: boolean
  onClose: () => void
}

export default function ScreeningChart({ exp, variants, outcomes, onClose, canExport = false }: ScreeningChartProps) {
  const { xs, ys } = useMemo(() => chartOptions(exp, variants, outcomes), [exp, variants, outcomes])
  const [xKey, setXKey] = useState(xs[1]?.key ?? xs[0].key)
  const [yKeys, setYKeys] = useState<string[]>(ys.length ? [ys[0].key] : [])
  const [type, setType] = useState<ChartKind>('line')
  const x = xs.find((o) => o.key === xKey) ?? xs[0]
  const series = ys.filter((o) => yKeys.includes(o.key))
  const [title, setTitle] = useState('')
  const [xLabel, setXLabel] = useState('')
  const [yLabel, setYLabel] = useState('')
  const svgRef = useRef<SVGSVGElement>(null)
  const seriesLabels = series.map((s) => s.label).join(', ')
  const shownTitle = title || `${exp.code}: ${seriesLabels || 'Y'} vs ${x.label}`
  const fileStem = `${exp.code}_chart`
  const [excelBusy, setExcelBusy] = useState(false)
  const [excelError, setExcelError] = useState<string | null>(null)

  function toggleY(key: string, on: boolean) {
    setYKeys((prev) => (on ? [...prev, key] : prev.filter((k) => k !== key)))
  }

  // Excel: the data of the chart and the whole table of the screening
  async function downloadExcel() {
    setExcelBusy(true)
    setExcelError(null)
    try {
      const blob = await screeningChartXlsx(exp.id, {
        title: shownTitle, x_label: xLabel || x.label, y_label: yLabel || seriesLabels,
        kind: type,
        x: variants.map((v) => { const value = x.value(v); return value === null || value === undefined ? '' : value }),
        series: series.map((s) => ({ label: s.label, values: variants.map((v) => s.value(v)) })),
      })
      download(blob, `${fileStem}.xlsx`)
    } catch (err) {
      setExcelError(`Excel not created: ${messageOf(err)}`)
    } finally {
      setExcelBusy(false)
    }
  }

  const svgText = () => (svgRef.current ? new XMLSerializer().serializeToString(svgRef.current) : '')

  function downloadSvg() {
    download(new Blob([svgText()], { type: 'image/svg+xml' }), `${fileStem}.svg`)
  }

  function downloadPng() {
    const img = new Image()
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = WIDTH * 2
      canvas.height = HEIGHT * 2
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.scale(2, 2)
      ctx.drawImage(img, 0, 0)
      canvas.toBlob((blob) => { if (blob) download(blob, `${fileStem}.png`) }, 'image/png')
    }
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText())}`
  }

  return (
    <Modal title="Chart of the variants" onClose={onClose} maxWidth="760px">
      <div className="chart-controls">
        <label>
          X axis:
          <select className="select-filter" value={xKey} onChange={(e) => setXKey(e.target.value)}>
            {xs.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
          </select>
        </label>
        <fieldset className="chart-y">
          <legend>Y axis (one or more):</legend>
          {ys.map((o) => (
            <label key={o.key} className="check-line">
              <input type="checkbox" checked={yKeys.includes(o.key)} onChange={(e) => toggleY(o.key, e.target.checked)} />
              {o.label}
            </label>
          ))}
        </fieldset>
        <label>
          Kind:
          <select className="select-filter" value={type} onChange={(e) => setType(e.target.value as ChartKind)}>
            <option value="line">Line</option>
            <option value="scatter">Points</option>
            <option value="bar">Bars</option>
          </select>
        </label>
        <label>
          Title:
          <input type="text" value={title} placeholder={shownTitle} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>
          X name:
          <input type="text" value={xLabel} placeholder={x.label} onChange={(e) => setXLabel(e.target.value)} />
        </label>
        <label>
          Y name:
          <input type="text" value={yLabel} placeholder={seriesLabels} onChange={(e) => setYLabel(e.target.value)} />
        </label>
      </div>
      {series.length === 0 ? (
        <p className="muted">Choose at least one value for the Y axis.</p>
      ) : (
        <ChartSvg svgRef={svgRef} title={shownTitle} xLabel={xLabel || x.label} yLabel={yLabel || seriesLabels}
          type={type} x={x} series={series} variants={variants} />
      )}
      {excelError && <p className="error" role="alert">{excelError}</p>}
      <div className="modal-actions">
        <button type="button" className="btn-secondary" onClick={onClose}>Close</button>
        {canExport && (
          <button type="button" className="btn-secondary" onClick={downloadExcel} disabled={series.length === 0 || excelBusy}>
            {excelBusy ? 'Preparing…' : 'Download Excel'}
          </button>
        )}
        <button type="button" className="btn-secondary" onClick={downloadSvg} disabled={series.length === 0}>Download SVG</button>
        <button type="button" className="btn-primary" onClick={downloadPng} disabled={series.length === 0}>Download PNG</button>
      </div>
    </Modal>
  )
}
