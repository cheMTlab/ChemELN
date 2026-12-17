/** View outputs: drop or pick ORCA, Gaussian, xtb, .fchk, .molden, .hess, .engrad, .xyz or cube
 * files and see what is in them. Nothing is saved: cubes and .xyz are read in the browser, the
 * rest is parsed in memory on the server and forgotten (backend outview.py). */
import { ActionIcon, Badge, Box, Button, Card, CloseButton, Group, Paper, ScrollArea, SegmentedControl, SimpleGrid, Slider, Stack, Switch, Table, Text, Tooltip } from '@mantine/core'
import { IconDownload, IconFileUpload, IconTrash } from '@tabler/icons-react'
import { useRef, useState, type ReactNode } from 'react'

import { api, errorText } from '../../api/client'
import ExportMenu from '../../components/ExportMenu'
import { downloadCsv } from '../../components/exporting'
import Viewer3D from './Viewer3D'
import { download, trajectory } from './xyz'
import {
  ACCEPT, baseName, broadenEv, broadenIr, chargeRows, compareRows, type CubeData, defaultIso, EV_NM, excitationRows, KCAL, type Loaded,
  modeRows, nmrRows, nmWindow, type OutputResult, paramRows, readCube, readsInBrowser, readXyz, relativeEnergies, stepRows,
} from './outview'

const MONO = 'ui-monospace, Menlo, monospace'
const MAX_UPLOAD = 80 * 1024 * 1024
let seq = 0

export default function ViewOutputs() {
  const [files, setFiles] = useState<Loaded[]>([])
  const [layout, setLayout] = useState<'one' | 'side' | 'compare'>('one')
  const [current, setCurrent] = useState<string | null>(null)
  const [over, setOver] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  const update = (id: string, patch: Partial<Loaded>) => setFiles((fs) => fs.map((f) => (f.id === id ? ({ ...f, ...patch } as Loaded) : f)))

  const add = (list: File[]) => {
    if (!list.length) return
    const items = list.map((f) => ({ id: `f${Date.now().toString(36)}-${++seq}`, name: f.name, size: f.size, status: 'loading' as const, file: f }))
    setFiles((fs) => [...fs, ...items.map((it): Loaded => ({ id: it.id, name: it.name, size: it.size, status: 'loading' }))])
    setCurrent(items[0].id)
    const toServer: typeof items = []
    for (const it of items) {
      if (readsInBrowser(it.name)) {
        it.file.text().then((text) => {
          try {
            if (/\.(cube|cub)$/i.test(it.name)) update(it.id, { status: 'cube', cube: readCube(it.name, text) })
            else update(it.id, { status: 'output', result: readXyz(it.name, text) })
          } catch (e) {
            update(it.id, { status: 'error', error: (e as Error).message })
          }
        }, (e) => update(it.id, { status: 'error', error: String(e) }))
      } else if (it.size > MAX_UPLOAD) {
        update(it.id, { status: 'error', error: `Too large to read here (${(it.size / 1048576).toFixed(0)} MB; up to 80 MB).` })
      } else {
        toServer.push(it)
      }
    }
    // one request per file: a large output does not hold up the small ones
    for (const it of toServer) {
      const fd = new FormData()
      fd.append('files', it.file, it.name)
      api<{ results: (OutputResult | { name: string; error: string })[] }>('/api/chem/view-outputs/', { method: 'POST', body: fd })
        .then((r) => {
          const res = r.results[0]
          if (!res || 'error' in res) update(it.id, { status: 'error', error: res ? res.error : 'No result.' })
          else update(it.id, { status: 'output', result: res })
        })
        .catch((e) => update(it.id, { status: 'error', error: errorText(e) }))
    }
  }

  const remove = (id: string) => {
    setFiles((fs) => fs.filter((f) => f.id !== id))
    if (current === id) setCurrent(files.find((f) => f.id !== id)?.id ?? null)
  }
  const outputs = files.filter((f): f is Loaded & { status: 'output' } => f.status === 'output').map((f) => f.result)
  const shown = layout === 'one' ? files.filter((f) => f.id === (current ?? files[0]?.id)) : files

  return (
    <Stack gap="sm">
      <Box
        onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); add([...e.dataTransfer.files]) }}
        onClick={() => input.current?.click()}
        style={{ border: `2px dashed ${over ? '#0071e3' : '#d2d2d7'}`, borderRadius: 12, padding: files.length ? 12 : 28, textAlign: 'center', cursor: 'pointer', background: over ? 'rgba(0,113,227,0.05)' : undefined }}
      >
        <Group justify="center" gap="xs">
          <IconFileUpload size={20} color="#0071e3" />
          <Text size="sm" fw={600}>Drop output files here, or click to choose them</Text>
        </Group>
        <Text size="xs" c="dimmed" mt={4}>
          ORCA (.out, .hess, .engrad), Gaussian (.log, .out, .fchk), xtb (output, xtbopt.log), .molden, .xyz and trajectories, cube files (.cube, .cub).
          Nothing is saved: cubes and .xyz are read in your browser; the rest is read on the server and forgotten at once.
        </Text>
        <input ref={input} type="file" multiple accept={ACCEPT} hidden onChange={(e) => { add([...(e.target.files ?? [])]); e.target.value = '' }} />
      </Box>

      {files.length > 0 && (
        <Group justify="space-between" wrap="wrap" gap="xs">
          <Group gap={6} wrap="wrap">
            {files.map((f) => (
              <Badge key={f.id} size="lg" radius="sm" variant={layout === 'one' && f.id === (current ?? files[0]?.id) ? 'filled' : 'light'}
                color={f.status === 'error' ? 'red' : f.status === 'loading' ? 'gray' : 'blue'} style={{ cursor: 'pointer', textTransform: 'none' }}
                onClick={() => { setCurrent(f.id); setLayout('one') }}
                rightSection={<CloseButton size="xs" aria-label={`Close ${f.name}`} onClick={(e) => { e.stopPropagation(); remove(f.id) }} />}>
                {f.name}{f.status === 'loading' ? ' …' : ''}
              </Badge>
            ))}
            <Tooltip label="Close every file"><ActionIcon variant="subtle" color="gray" onClick={() => { setFiles([]); setCurrent(null) }}><IconTrash size={14} /></ActionIcon></Tooltip>
          </Group>
          <SegmentedControl size="xs" value={layout} onChange={(v) => setLayout(v as typeof layout)} data={[
            { value: 'one', label: 'One at a time' }, { value: 'side', label: 'Side by side' },
            { value: 'compare', label: `Compare table${outputs.length ? ` (${outputs.length})` : ''}`, disabled: outputs.length < 2 },
          ]} />
        </Group>
      )}

      {layout === 'compare' && outputs.length >= 2 ? <CompareTable rs={outputs} /> : (
        <SimpleGrid cols={{ base: 1, sm: layout === 'side' && shown.length > 1 ? 2 : 1 }} spacing="sm">
          {shown.map((f) => <FileCard key={f.id} f={f} compact={layout === 'side'} />)}
        </SimpleGrid>
      )}
    </Stack>
  )
}

function FileCard({ f, compact }: { f: Loaded; compact: boolean }) {
  if (f.status === 'loading') return <Card withBorder radius="md" p="md"><Text size="sm" c="dimmed">Reading {f.name}…</Text></Card>
  if (f.status === 'error') return <Card withBorder radius="md" p="md"><Text size="sm" fw={600}>{f.name}</Text><Text size="xs" c="red">{f.error}</Text></Card>
  if (f.status === 'cube') return <CubeCard c={f.cube} />
  return <OutputCard r={f.result} compact={compact} />
}

// --- one output -------------------------------------------------------------------------------

function OutputCard({ r, compact }: { r: OutputResult; compact: boolean }) {
  const [step, setStep] = useState<number | null>(null)
  const [mode, setMode] = useState<number | null>(null)
  const animated = r.modes.filter((m) => m.vectors.length > 0)
  const geom = step != null && r.steps[step] ? r.steps[step].xyz : r.xyz
  const name = baseName(r.name)
  const title = [r.program, r.version].filter(Boolean).join(' ')
  return (
    <Card withBorder radius="md" p="md">
      <Group justify="space-between" mb={6} wrap="wrap">
        <Group gap={6}>
          <Text fw={700} size="sm">{r.name}</Text>
          {title && <Badge size="sm" variant="light">{title}</Badge>}
          {r.ok === false && <Badge size="sm" color="orange" variant="light">did not finish normally</Badge>}
        </Group>
        {r.xyz && <Button size="compact-xs" variant="subtle" leftSection={<IconDownload size={12} />} onClick={() => download(`${name}.xyz`, geom)}>Geometry (.xyz)</Button>}
      </Group>
      {r.warnings.map((w) => <Text key={w} size="xs" c="orange">{w}</Text>)}
      <SimpleGrid cols={{ base: 1, md: compact ? 1 : 2 }} spacing="sm">
        <Box>
          {geom ? (
            <Viewer3D xyz={geom} height={compact ? 260 : 320} name={name}
              mode={mode != null ? animated[mode] : null} modes={animated.length ? animated : undefined} modeIndex={mode ?? undefined} onMode={setMode} />
          ) : <Text size="xs" c="dimmed">No geometry in this file.</Text>}
          {step != null && <Text size="10px" c="dimmed" mt={2}>Showing step {step + 1} of {r.steps.length}. <Text span size="10px" c="blue" style={{ cursor: 'pointer' }} onClick={() => setStep(null)}>Back to the final geometry</Text></Text>}
        </Box>
        <DataTable title="Parameters" rows={paramRows(r)} file={`${name} parameters`} mono={[1]} />
      </SimpleGrid>

      {r.steps.length > 1 && (
        <Section title={r.kind === 'xyz' ? 'Trajectory' : 'Optimisation'} extra={
          <Button size="compact-xs" variant="subtle" leftSection={<IconDownload size={12} />} onClick={() => download(`${name} trajectory.xyz`, trajectory(r.steps.map((s) => ({ xyz: s.xyz, energy_eh: s.e }))))}>Trajectory (.xyz)</Button>
        }>
          <StepPlot r={r} step={step} onStep={(i) => { setStep(i); setMode(null) }} name={name} />
        </Section>
      )}

      {r.modes.length > 0 && (
        <Section title={`Frequencies (${r.modes.length}${r.modes.some((m) => m.freq < 0) ? `, ${r.modes.filter((m) => m.freq < 0).length} imaginary` : ''})`}>
          <Group gap={4} mb={6}>
            {r.modes.slice(0, 60).map((m, i) => {
              const k = animated.indexOf(m)
              const on = k >= 0 && k === mode
              return (
                <Box key={i} component="button" disabled={k < 0} onClick={() => { setMode(on ? null : k); setStep(null) }} title={m.ir != null ? `IR ${m.ir.toFixed(1)} km/mol` : 'no displacements in this file'} style={{
                  border: `1px solid ${m.freq < 0 ? '#ff3b30' : '#d2d2d7'}`, background: on ? (m.freq < 0 ? '#ff3b30' : '#1d1d1f') : 'white',
                  color: on ? 'white' : m.freq < 0 ? '#ff3b30' : '#1d1d1f', borderRadius: 999, padding: '1px 8px', fontSize: 11, fontFamily: MONO, cursor: k < 0 ? 'default' : 'pointer',
                }}>{m.freq < 0 ? `${Math.abs(m.freq).toFixed(0)}i` : m.freq.toFixed(0)}</Box>
              )
            })}
            {r.modes.length > 60 && <Text size="xs" c="dimmed">+{r.modes.length - 60} (all in the CSV)</Text>}
          </Group>
          <Text size="10px" c="dimmed" mb={4}>{animated.length ? 'Click a frequency to animate the mode in the 3D view (click again to stop).' : 'This file has frequencies but no displacements to animate.'}</Text>
          {r.modes.some((m) => m.ir != null) ? <IrPlot r={r} name={name} /> : <DataTable title="Frequencies" rows={modeRows(r.modes)} file={`${name} frequencies`} />}
        </Section>
      )}

      {r.excitations.length > 0 && (
        <Section title={`Excited states (${r.excitations.length})`}>
          <UvPlot r={r} name={name} />
          <DataTable title="Excitations" rows={excitationRows(r.excitations, r.ecd)} file={`${name} excitations`} />
        </Section>
      )}

      {r.orbitals && r.orbitals.levels.length > 0 && (
        <Section title="Frontier orbitals">
          <Group gap={8}>
            {r.orbitals.levels.map((l) => (
              <Text key={l.index} size="xs" ff={MONO} c={l.index === r.orbitals!.homo ? 'blue' : l.index === r.orbitals!.lumo ? 'red' : 'dimmed'}>
                {l.index === r.orbitals!.homo ? 'HOMO ' : l.index === r.orbitals!.lumo ? 'LUMO ' : `#${l.index + 1} `}{l.ev.toFixed(2)} eV
              </Text>
            ))}
            {r.orbitals.gap_ev != null && <Text size="xs" fw={700}>gap {r.orbitals.gap_ev.toFixed(2)} eV</Text>}
          </Group>
        </Section>
      )}

      {Object.keys(r.charges).length > 0 && (
        <Section title="Atomic charges"><DataTable rows={chargeRows(r)} file={`${name} charges`} mono={[2, 3, 4, 5, 6]} /></Section>
      )}
      {r.nmr.length > 0 && (
        <Section title="NMR shieldings"><DataTable rows={nmrRows(r)} file={`${name} NMR shieldings`} mono={[2, 3]} />
          <Text size="10px" c="dimmed" mt={2}>Absolute isotropic shieldings σ. A chemical shift is δ = σ(reference) − σ, with the reference (e.g. TMS) at the same level of theory.</Text>
        </Section>
      )}
    </Card>
  )
}

function Section({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <Box mt="sm" pt="xs" style={{ borderTop: '1px solid #f0f0f2' }}>
      <Group justify="space-between" mb={4}><Text fw={600} size="sm">{title}</Text>{extra}</Group>
      {children}
    </Box>
  )
}

function DataTable({ title, rows, file, mono = [] }: { title?: string; rows: unknown[][]; file: string; mono?: number[] }) {
  const [head, ...body] = rows
  return (
    <Box>
      <Group justify="space-between" mb={2}>
        {title ? <Text size="xs" fw={600}>{title}</Text> : <span />}
        <Button size="compact-xs" variant="subtle" leftSection={<IconDownload size={12} />} onClick={() => downloadCsv(file, rows)}>CSV</Button>
      </Group>
      <ScrollArea.Autosize mah={320}>
        <Table striped withTableBorder fz="xs" verticalSpacing={3}>
          <Table.Thead><Table.Tr>{head.map((h, i) => <Table.Th key={i}>{String(h)}</Table.Th>)}</Table.Tr></Table.Thead>
          <Table.Tbody>
            {body.map((r, i) => (
              <Table.Tr key={i}>{r.map((v, j) => <Table.Td key={j} ff={mono.includes(j) || typeof v === 'number' ? MONO : undefined}>{fmtCell(v)}</Table.Td>)}</Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </ScrollArea.Autosize>
    </Box>
  )
}

const fmtCell = (v: unknown) => (typeof v === 'number' ? (Number.isInteger(v) ? String(v) : String(+v.toPrecision(12))) : String(v ?? ''))

// --- plots ------------------------------------------------------------------------------------

type Pt = { x: number; y: number }

/** A small SVG line plot with ticks: optional sticks, a zero line, clickable points. */
function Plot({ lines, sticks = [], xLabel, yLabel, reverse = false, points, picked, onPick, label, wholeX = false }: {
  lines: { pts: Pt[]; colour: string; fill?: boolean }[]; sticks?: { x: number; y: number; colour?: string }[]; xLabel: string; yLabel: string
  reverse?: boolean; points?: Pt[]; picked?: number | null; onPick?: (i: number) => void; label: string
  /** whole numbers only on the x axis (steps) */
  wholeX?: boolean
}) {
  const W = 560, H = 210, L = 52, R = 12, T = 10, B = 34
  const all = [...lines.flatMap((l) => l.pts), ...sticks, ...(points ?? [])]
  const xs = all.map((p) => p.x), ys = all.map((p) => p.y)
  const x0 = Math.min(...xs), x1 = Math.max(...xs)
  let y0 = Math.min(0, ...ys), y1 = Math.max(0, ...ys)
  if (y1 - y0 < 1e-12) { y1 += 1; y0 -= y0 < 0 ? 1 : 0 }
  const pad = (y1 - y0) * 0.06
  y1 += pad; if (y0 < 0) y0 -= pad
  const sx = (x: number) => (reverse ? L + ((x1 - x) / (x1 - x0 || 1)) * (W - L - R) : L + ((x - x0) / (x1 - x0 || 1)) * (W - L - R))
  const sy = (y: number) => T + (1 - (y - y0) / (y1 - y0)) * (H - T - B)
  const xt = ticks(x0, x1, 7).filter((v) => !wholeX || Number.isInteger(v)), yt = ticks(y0, y1, 5)
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxWidth: W, display: 'block' }} role="img" aria-label={label}>
      <rect x={0} y={0} width={W} height={H} fill="white" />
      {yt.map((v) => <g key={`y${v}`}><line x1={L} x2={W - R} y1={sy(v)} y2={sy(v)} stroke="#f0f0f2" /><text x={L - 4} y={sy(v) + 3} fontSize="9" textAnchor="end" fill="#86868b">{fmtTick(v)}</text></g>)}
      {xt.map((v) => <g key={`x${v}`}><line x1={sx(v)} x2={sx(v)} y1={H - B} y2={H - B + 4} stroke="#86868b" /><text x={sx(v)} y={H - B + 14} fontSize="9" textAnchor="middle" fill="#86868b">{fmtTick(v)}</text></g>)}
      <line x1={L} x2={W - R} y1={sy(0)} y2={sy(0)} stroke="#86868b" strokeWidth={0.8} />
      <text x={(L + W - R) / 2} y={H - 4} fontSize="10" textAnchor="middle" fill="#1d1d1f">{xLabel}</text>
      <text x={11} y={(T + H - B) / 2} fontSize="10" textAnchor="middle" fill="#1d1d1f" transform={`rotate(-90 11 ${(T + H - B) / 2})`}>{yLabel}</text>
      {sticks.map((s, i) => <line key={`s${i}`} x1={sx(s.x)} x2={sx(s.x)} y1={sy(0)} y2={sy(s.y)} stroke={s.colour ?? '#1d1d1f'} strokeWidth={1} />)}
      {lines.map((l, i) => {
        const d = l.pts.map((p, k) => `${k ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ')
        return <path key={`l${i}`} d={l.fill ? `${d} L${sx(l.pts[l.pts.length - 1].x)},${sy(0)} L${sx(l.pts[0].x)},${sy(0)} Z` : d} fill={l.fill ? `${l.colour}22` : 'none'} stroke={l.colour} strokeWidth={1.5} />
      })}
      {points?.map((p, i) => (
        <circle key={`p${i}`} cx={sx(p.x)} cy={sy(p.y)} r={picked === i ? 5 : 3.2} fill={picked === i ? '#ff9500' : '#0071e3'} stroke="white" strokeWidth={1}
          style={{ cursor: onPick ? 'pointer' : undefined }} onClick={() => onPick?.(i)}><title>{`step ${i + 1}: ${p.y.toFixed(2)}`}</title></circle>
      ))}
    </svg>
  )
}

function ticks(a: number, b: number, n: number): number[] {
  const span = b - a
  if (!(span > 0)) return [a]
  const raw = span / n, mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= n) ?? 10 * mag
  const out: number[] = []
  for (let v = Math.ceil(a / step) * step; v <= b + 1e-9 * span; v += step) out.push(+v.toPrecision(10))
  return out
}
const fmtTick = (v: number) => (Math.abs(v) >= 1000 || Number.isInteger(v) ? String(Math.round(v)) : String(+v.toPrecision(3)))

function StepPlot({ r, step, onStep, name }: { r: OutputResult; step: number | null; onStep: (i: number) => void; name: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const last = r.steps[r.steps.length - 1].e
  const pts = r.steps.map((s, i) => ({ x: i + 1, y: s.e != null && last != null ? (s.e - last) * KCAL : NaN })).filter((p) => Number.isFinite(p.y))
  return (
    <Box>
      <Group justify="space-between">
        <Text size="xs" c="dimmed">{r.steps.length} steps{pts.length ? ` · energy relative to the last step` : ' · no energies in this file'}. Click a point (or use the slider) to see that geometry.</Text>
        {pts.length > 0 && <ExportMenu target={ref} name={`${name} energy per step`} csv={() => stepRows(r.steps)} />}
      </Group>
      {pts.length > 1 && <Box ref={ref}><Plot label="Energy per optimisation step" lines={[{ pts, colour: '#0071e3' }]} points={pts} picked={step} onPick={onStep} wholeX xLabel="step" yLabel="ΔE (kcal/mol)" /></Box>}
      <Slider mt={4} size="xs" min={1} max={r.steps.length} value={(step ?? r.steps.length - 1) + 1} onChange={(v) => onStep(v - 1)} label={(v) => `step ${v}`} />
    </Box>
  )
}

function IrPlot({ r, name }: { r: OutputResult; name: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [fwhm, setFwhm] = useState(20)
  const lines = r.modes.filter((m) => m.freq > 0 && m.ir != null).map((m) => ({ x: m.freq, y: m.ir! }))
  const top = Math.max(4000, ...lines.map((l) => l.x + 100))
  const curve = broadenIr(lines, fwhm, [0, Math.ceil(top / 500) * 500])
  const cmax = Math.max(1e-9, ...curve.map((p) => p.y)), smax = Math.max(1e-9, ...lines.map((l) => l.y))
  return (
    <Box>
      <Group justify="space-between" wrap="wrap">
        <Group gap={6} w={260}><Text size="xs" c="dimmed">width (FWHM)</Text><Slider style={{ flex: 1 }} size="xs" min={2} max={80} value={fwhm} onChange={setFwhm} label={(v) => `${v} cm⁻¹`} /></Group>
        <ExportMenu target={ref} name={`${name} IR`} csv={() => [['Wavenumber (cm-1)', 'Intensity (broadened, km/mol scale)'], ...curve.map((p) => [+p.x.toFixed(2), +((p.y / cmax) * smax).toFixed(4)]), [], ...modeRows(r.modes)]} />
      </Group>
      <Box ref={ref}>
        <Plot label="IR spectrum" reverse xLabel="wavenumber (cm⁻¹)" yLabel="IR intensity (km/mol)"
          lines={[{ pts: curve.map((p) => ({ x: p.x, y: (p.y / cmax) * smax })), colour: '#0071e3', fill: true }]} sticks={lines} />
      </Box>
      <Text size="10px" c="dimmed">Harmonic, unscaled frequencies with Lorentzian bands; the sticks are the computed intensities.</Text>
    </Box>
  )
}

function UvPlot({ r, name }: { r: OutputResult; name: string }) {
  const uv = useRef<HTMLDivElement>(null)
  const cd = useRef<HTMLDivElement>(null)
  const [sigma, setSigma] = useState(0.25)
  const win = nmWindow(r.excitations)
  const abs = broadenEv(r.excitations.map((e) => ({ ev: e.ev, y: e.f })), sigma, win)
  const ecd = r.ecd ? broadenEv(r.excitations.map((e) => ({ ev: e.ev, y: e.r ?? 0 })), sigma, win) : []
  const inWin = (e: { nm: number }) => e.nm >= win[0] && e.nm <= win[1]
  const amax = Math.max(1e-12, ...abs.map((p) => p.y)), fmax = Math.max(1e-12, ...r.excitations.map((e) => e.f))
  const csv = () => [['Wavelength (nm)', 'Energy (eV)', 'Absorption (f, broadened)', ...(r.ecd ? ['ECD (R, broadened)'] : [])],
    ...abs.map((p, i) => [+p.x.toFixed(2), +(EV_NM / p.x).toFixed(4), +p.y.toFixed(6), ...(r.ecd ? [+ecd[i].y.toFixed(6)] : [])])]
  return (
    <Box mb="xs">
      <Group justify="space-between" wrap="wrap">
        <Group gap={6} w={260}><Text size="xs" c="dimmed">band width σ</Text><Slider style={{ flex: 1 }} size="xs" min={0.05} max={0.6} step={0.01} value={sigma} onChange={setSigma} label={(v) => `${v.toFixed(2)} eV`} /></Group>
        <ExportMenu target={uv} name={`${name} UV-Vis`} csv={csv} />
      </Group>
      <Box ref={uv}>
        <Plot label="UV-Vis spectrum" xLabel="wavelength (nm)" yLabel="absorbance (f, scaled)"
          lines={[{ pts: abs.map((p) => ({ x: p.x, y: (p.y / amax) * fmax })), colour: '#0071e3', fill: true }]}
          sticks={r.excitations.filter(inWin).map((e) => ({ x: e.nm, y: e.f, colour: e.mult === 3 ? '#ff9500' : '#1d1d1f' }))} />
      </Box>
      {r.ecd && (
        <>
          <Group justify="space-between" mt={4}><Text size="xs" fw={600}>ECD</Text><ExportMenu target={cd} name={`${name} ECD`} csv={csv} /></Group>
          <Box ref={cd}>
            <Plot label="ECD spectrum" xLabel="wavelength (nm)" yLabel="Δε (R, scaled)"
              lines={[{ pts: ecd, colour: '#af52de' }]} sticks={r.excitations.filter(inWin).map((e) => ({ x: e.nm, y: (e.r ?? 0) * (Math.max(...ecd.map((p) => Math.abs(p.y))) / Math.max(1e-12, ...r.excitations.map((x) => Math.abs(x.r ?? 0)))), colour: '#af52de' }))} />
          </Box>
        </>
      )}
      <Text size="10px" c="dimmed">Vertical excitations broadened with Gaussians (σ in eV); sticks are the oscillator strengths{r.ecd ? ' and rotatory strengths' : ''}. Band shapes are illustrative.</Text>
    </Box>
  )
}

// --- cubes --------------------------------------------------------------------------------------

function CubeCard({ c }: { c: CubeData }) {
  const [iso, setIso] = useState(defaultIso(c))
  const [isoLive, setIsoLive] = useState(iso)
  const [signed, setSigned] = useState(c.signed)
  const top = Math.max(Math.abs(c.min), Math.abs(c.max))
  const max = +Math.max(0.001, Math.min(top, 0.5)).toPrecision(2)
  const rows = [['Quantity', 'Value'], ['Title', c.title], ['Atoms', c.natoms], ['Grid points', c.points.join(' × ')], ['Grid spacing (Å)', +c.spacing.toFixed(4)], ['Smallest value', c.min], ['Largest value', c.max]]
  return (
    <Card withBorder radius="md" p="md">
      <Group justify="space-between" mb={6} wrap="wrap">
        <Group gap={6}><Text fw={700} size="sm">{c.name}</Text><Badge size="sm" variant="light">cube</Badge></Group>
        <Group gap="md">
          <Group gap={6} w={260}>
            <Text size="xs" c="dimmed">isovalue</Text>
            <Slider style={{ flex: 1 }} size="xs" min={max / 500} max={max} step={max / 500} value={Math.min(isoLive, max)} onChange={setIsoLive} onChangeEnd={setIso} label={(v) => v.toPrecision(2)} />
          </Group>
          <Switch size="xs" label="± lobes" checked={signed} onChange={(e) => setSigned(e.currentTarget.checked)} />
        </Group>
      </Group>
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm">
        <Box>
          <Viewer3D key={signed ? 's' : 'u'} xyz={c.xyz} volume={{ cube: c.cube, iso, signed }} height={340} name={baseName(c.name)} />
          <Text size="10px" c="dimmed" mt={2}>Blue: +{iso.toPrecision(2)}{signed ? `; red: −${iso.toPrecision(2)}` : ''}. Orbitals and spin densities have two signs; densities are positive only.</Text>
        </Box>
        <Paper><DataTable title="Cube file" rows={rows} file={`${baseName(c.name)} cube`} /></Paper>
      </SimpleGrid>
    </Card>
  )
}

// --- several files ------------------------------------------------------------------------------

function CompareTable({ rs }: { rs: OutputResult[] }) {
  const rel = relativeEnergies(rs)
  const rows = compareRows(rs)
  const withRel = rel.some((v) => v != null) ? [...rows, ['ΔE (to the lowest)', 'kcal/mol', ...rel.map((v) => (v == null ? '' : +v.toFixed(2)))]] : rows
  return (
    <Card withBorder radius="md" p="md">
      <DataTable title={`${rs.length} files side by side`} rows={withRel} file="outputs compared" />
      <Text size="10px" c="dimmed" mt={4}>ΔE compares the final electronic energies as they are, and is shown only when every file with an energy has the same atoms and the same method.</Text>
    </Card>
  )
}
