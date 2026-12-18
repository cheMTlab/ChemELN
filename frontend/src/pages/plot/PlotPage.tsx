/** Plot: drop instrument files (or pick them from the app), let CheMTlab recognise what they
 * hold, overlay, process and fit them, and export publication figures, data and fit tables. */
import {
  Accordion, ActionIcon, Alert, Anchor, Badge, Box, Button, Checkbox, ColorInput, FileButton, Grid, Group, Menu, Modal, NumberInput,
  Paper, ScrollArea, SegmentedControl, Select, Stack, Switch, Table, Text, TextInput, Title, Tooltip,
} from '@mantine/core'
import { IconChartLine, IconDownload, IconFileImport, IconFolder, IconPaperclip, IconTemplate, IconTrash, IconUpload } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type DragEvent, useMemo, useRef, useState } from 'react'

import { Link } from 'react-router-dom'

import { api } from '../../api/client'
import { AppFilesModal, type AttachPart, AttachModal } from './AppFiles'
import { useChartPalette } from '../../components/chartPalette'
import { Chart, chartSvg, DEFAULT_STYLE, type Style } from './Chart'
import { fileName, paramsCsv, pdfWithJpeg, rasterise, saveBlob, seriesCsv, svgBlob } from './exports'
import { type InFile, readFiles } from './formats'
import { combine } from './process'
import { newId, recognise, setKind } from './recognise'
import { StepList } from './Steps'
import { KIND_LABEL, type Kind, type Series, type Step, type Table as DataTable } from './types'
import { buildView, colourOf, DEFAULT_OPTS, suggestView, type ViewId, type ViewOpts, VIEWS } from './views'

const MAX_FILES = 400
const MAX_BYTES = 80 * 1024 * 1024

/** Every file under the dropped items, folders included (Bruker experiment folders). */
async function droppedFiles(dt: DataTransfer): Promise<InFile[]> {
  const out: InFile[] = []
  const walk = async (entry: FileSystemEntry, path: string): Promise<void> => {
    if (out.length >= MAX_FILES) return
    if (entry.isFile) {
      const f = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej))
      if (f.size <= MAX_BYTES) out.push({ name: f.name, path: path + f.name, data: await f.arrayBuffer() })
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader()
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej))
        if (!batch.length) break
        for (const e of batch) await walk(e, `${path}${entry.name}/`)
      }
    }
  }
  const entries = Array.from(dt.items).map((i) => i.webkitGetAsEntry?.()).filter((e): e is FileSystemEntry => !!e)
  if (entries.length) for (const e of entries) await walk(e, '')
  else for (const f of Array.from(dt.files)) out.push({ name: f.name, data: await f.arrayBuffer() })
  return out
}

const fromInputs = async (files: File[]): Promise<InFile[]> =>
  Promise.all(files.filter((f) => f.size <= MAX_BYTES).slice(0, MAX_FILES).map(async (f) => ({ name: f.name, path: f.webkitRelativePath || f.name, data: await f.arrayBuffer() })))

type Template = { id: string; name: string; setup: { view?: ViewId; style?: Partial<Style>; opts?: ViewOpts; steps?: Partial<Record<Kind, Step[]>>; labels?: Labels } }
type Labels = { x: string; y: string; y2: string }
type PageOf<T> = { results: T[] } | T[]

const fmt = (v: number | string) => (typeof v === 'number' ? (Math.abs(v) >= 1e5 || (Math.abs(v) < 1e-3 && v !== 0) ? v.toExponential(4) : String(+v.toPrecision(6))) : v)

export default function PlotPage() {
  const qc = useQueryClient()
  const [series, setSeries] = useState<Series[]>([])
  const [tables, setTables] = useState<Record<string, DataTable>>({})
  const [notes, setNotes] = useState<{ file: string; text: string }[]>([])
  const [view, setView] = useState<ViewId>('overlay')
  // the view follows what is dropped until you pick one yourself
  const [viewChosen, setViewChosen] = useState(false)
  const [opts, setOpts] = useState<ViewOpts>(DEFAULT_OPTS)
  const [ownStyle, setStyle] = useState<Style>(DEFAULT_STYLE)
  // the colours are the person's own setting, shared with every chart
  const chart = useChartPalette()
  const style: Style = useMemo(() => ({ ...ownStyle, palette: chart.palette.id, shapes: chart.shapes }), [ownStyle, chart.palette.id, chart.shapes])
  const [labels, setLabels] = useState<Labels>({ x: '', y: '', y2: '' })
  const [sel, setSel] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [over, setOver] = useState(false)
  const [appOpen, setAppOpen] = useState(false)
  const [attachOpen, setAttachOpen] = useState(false)
  const [mapFor, setMapFor] = useState<string | null>(null)
  const [tplName, setTplName] = useState('')
  const folder = useRef<HTMLInputElement>(null)
  const chartRef = useRef<HTMLDivElement>(null)

  const templates = useQuery({ queryKey: ['plot-templates'], queryFn: () => api<PageOf<Template>>('/api/plot-templates/?page_size=200') })
  const tplList = Array.isArray(templates.data) ? templates.data : templates.data?.results ?? []

  const add = async (files: InFile[]) => {
    if (!files.length) return
    setBusy(true)
    try {
      const r = await readFiles(files)
      const fresh: Series[] = []
      const tmap: Record<string, DataTable> = {}
      for (const t of r.tables) for (const s of recognise(t)) { fresh.push(s); tmap[s.id] = t }
      setTables((m) => ({ ...m, ...tmap }))
      setNotes((n) => [...n, ...r.notes, ...r.tables.flatMap((t) => (t.warnings ?? []).map((w) => ({ file: t.name, text: w })))])
      if (!viewChosen && fresh.length) setView(suggestView([...series, ...fresh].map((s) => s.kind)))
      setSeries((old) => [...old, ...fresh])
      if (!sel && fresh[0]) setSel(fresh[0].id)
    } finally {
      setBusy(false)
    }
  }
  const onDrop = async (e: DragEvent) => {
    e.preventDefault()
    setOver(false)
    await add(await droppedFiles(e.dataTransfer))
  }
  const update = (id: string, f: (s: Series) => Series) => setSeries((all) => all.map((s) => (s.id === id ? f(s) : s)))
  const remove = (id: string) => { setSeries((all) => all.filter((s) => s.id !== id)); if (sel === id) setSel(null) }
  const visible = series.filter((s) => !s.hidden)

  const built = useMemo(() => {
    const b = buildView(view, series, opts, style)
    const spec = { ...b.spec, xLabel: labels.x || b.spec.xLabel, yLabel: labels.y || b.spec.yLabel, y2Label: labels.y2 || b.spec.y2Label }
    return { ...b, spec }
  }, [view, series, opts, style, labels])
  const selected = series.find((s) => s.id === sel) ?? null
  const o = (patch: Partial<ViewOpts>) => setOpts((p) => ({ ...p, ...patch }))
  const st = (patch: Partial<Style>) => setStyle((p) => ({ ...p, ...patch }))
  const base = fileName(style.title || series[0]?.name || 'plot')

  // --- exports ---
  const svg = () => chartSvg(built.spec)
  const png = (dpi: number) => rasterise(svg(), style.width, style.height, dpi / 96)
  const pdf = async () => {
    const scale = 300 / 96
    const jpg = new Uint8Array(await (await rasterise(svg(), style.width, style.height, scale, 'image/jpeg')).arrayBuffer())
    return new Blob([pdfWithJpeg(jpg, Math.round(style.width * scale), Math.round(style.height * scale), style.width * 0.75, style.height * 0.75) as BlobPart], { type: 'application/pdf' })
  }
  const dataCsv = () => new Blob([seriesCsv(built.data)], { type: 'text/csv' })
  const fitCsv = () => new Blob([paramsCsv(built.params)], { type: 'text/csv' })
  const parts: AttachPart[] = [
    { name: `${base}.png`, label: 'Picture (PNG, 300 dpi)', kind: 'plot', blob: () => png(300) },
    { name: `${base}.svg`, label: 'Picture (SVG, editable)', kind: 'plot', blob: async () => svgBlob(svg()) },
    { name: `${base}-data.csv`, label: 'Processed data (CSV)', kind: 'data', blob: async () => dataCsv() },
    ...(built.params.length ? [{ name: `${base}-fit.csv`, label: 'Fit results (CSV)', kind: 'data', blob: async () => fitCsv() }] : []),
  ]
  const describeFigure = `Plot (${VIEWS.find((v) => v.id === view)?.label}) of ${visible.map((s) => s.name).join(', ')}`.slice(0, 500)

  // --- templates ---
  const saveTpl = useMutation({
    mutationFn: () => api('/api/plot-templates/', {
      method: 'POST',
      body: JSON.stringify({
        name: tplName.trim(),
        setup: { view, style, opts: { ...opts, source: '', irf: '', q: {} }, labels, steps: Object.fromEntries(Array.from(new Set(series.map((s) => s.kind))).map((k) => [k, series.find((s) => s.kind === k && s.steps.length)?.steps ?? []]).filter(([, v]) => (v as Step[]).length)) },
      }),
    }),
    onSuccess: () => { setTplName(''); qc.invalidateQueries({ queryKey: ['plot-templates'] }) },
  })
  const applyTpl = (t: Template) => {
    if (t.setup.view) { setView(t.setup.view); setViewChosen(true) }
    if (t.setup.style) setStyle({ ...DEFAULT_STYLE, ...t.setup.style })
    if (t.setup.opts) setOpts({ ...DEFAULT_OPTS, ...t.setup.opts })
    if (t.setup.labels) setLabels(t.setup.labels)
    const steps = t.setup.steps ?? {}
    setSeries((all) => all.map((s) => (steps[s.kind]?.length ? { ...s, steps: steps[s.kind]! } : s)))
  }
  const delTpl = useMutation({ mutationFn: (id: string) => api(`/api/plot-templates/${id}/`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['plot-templates'] }) })

  const sourceSelect = (label = 'Data (x, y)') => (
    <Select size="xs" label={label} value={opts.source || visible[0]?.id || null} onChange={(v) => o({ source: v ?? '' })}
      data={series.map((s) => ({ value: s.id, label: s.name }))} allowDeselect={false} />
  )
  const num = (label: string, key: keyof ViewOpts, extra: Record<string, unknown> = {}) => (
    <NumberInput size="xs" label={label} value={(opts[key] as number | '') ?? ''} onChange={(v) => o({ [key]: v === '' ? '' : Number(v) } as Partial<ViewOpts>)} decimalScale={10} {...extra} />
  )

  return (
    <Stack gap="md" onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
      <Group justify="space-between" align="flex-end">
        <div>
          <Title order={2}>Plot</Title>
          <Text size="sm" c="dimmed">Spectra, chromatograms, decays and titrations: drop the files, check what was recognised, then overlay, process, fit and export.</Text>
        </div>
        <Group gap="xs">
          <FileButton multiple onChange={async (f) => add(await fromInputs(f))}>
            {(p) => <Button {...p} leftSection={<IconUpload size={16} />} loading={busy}>Files</Button>}
          </FileButton>
          <Button variant="light" leftSection={<IconFolder size={16} />} onClick={() => folder.current?.click()}>Folder</Button>
          <input ref={folder} type="file" hidden multiple {...({ webkitdirectory: '' } as Record<string, string>)} onChange={async (e) => { await add(await fromInputs(Array.from(e.currentTarget.files ?? []))); e.currentTarget.value = '' }} />
          <Button variant="light" leftSection={<IconFileImport size={16} />} onClick={() => setAppOpen(true)}>From CheMTlab</Button>
        </Group>
      </Group>

      {!series.length && (
        <Paper withBorder p="xl" radius="md" style={{ borderStyle: 'dashed', background: over ? 'var(--mantine-color-blue-light)' : undefined, textAlign: 'center' }}>
          <IconChartLine size={40} stroke={1.3} />
          <Text fw={600} mt="xs">Drop files or folders here</Text>
          <Text size="sm" c="dimmed" maw={680} mx="auto">
            CSV, TXT and TSV exports with any separator or decimal comma (Cary, Shimadzu, PerkinElmer, Agilent ChemStation, Edinburgh/Horiba, Jasco, PicoQuant), JCAMP-DX, Excel (.xlsx), and Bruker processed spectra (a pdata folder with 1r and procs).
            Several files at once are overlaid; what each holds is recognised from its headers, units and shape, and you can change it.
          </Text>
        </Paper>
      )}

      {notes.length > 0 && (
        <Alert color="orange" withCloseButton onClose={() => setNotes([])} title="Some files need a look">
          <Stack gap={2}>{notes.map((n, i) => <Text key={i} size="sm"><b>{n.file}</b>: {n.text}</Text>)}</Stack>
        </Alert>
      )}

      {series.length > 0 && (
        <Grid gutter="md">
          <Grid.Col span={{ base: 12, md: 4, lg: 3 }}>
            <Stack gap="sm">
              <Paper withBorder p="sm" radius="md">
                <Group justify="space-between" mb={6}>
                  <Text fw={600} size="sm">Series ({series.length})</Text>
                  <Group gap={4}>
                    <Tooltip label="New series: the mean of the shown ones"><Button size="compact-xs" variant="subtle" disabled={visible.length < 2} onClick={() => setSeries((a) => [...a, combine(visible, 'average', newId())])}>Mean</Button></Tooltip>
                    <Tooltip label="New series: the first shown minus the second"><Button size="compact-xs" variant="subtle" disabled={visible.length !== 2} onClick={() => setSeries((a) => [...a, combine(visible, 'subtract', newId())])}>A − B</Button></Tooltip>
                    <Tooltip label="Remove all"><ActionIcon size="sm" variant="subtle" color="red" onClick={() => { setSeries([]); setTables({}); setSel(null); setNotes([]); setViewChosen(false) }} aria-label="Remove all series"><IconTrash size={14} /></ActionIcon></Tooltip>
                  </Group>
                </Group>
                <ScrollArea.Autosize mah={340}>
                  <Stack gap={4}>
                    {series.map((s) => (
                      <Group key={s.id} gap={6} wrap="nowrap" p={4} style={{ borderRadius: 6, background: s.id === sel ? 'var(--mantine-color-blue-light)' : undefined, cursor: 'pointer' }} onClick={() => setSel(s.id)}>
                        <Checkbox size="xs" checked={!s.hidden} onClick={(e) => e.stopPropagation()} onChange={(e) => update(s.id, (x) => ({ ...x, hidden: !e.currentTarget.checked }))} aria-label={`Show ${s.name}`} />
                        <Box w={12} h={12} style={{ borderRadius: 3, background: colourOf(series, s, style), flex: 'none' }} />
                        <Text size="xs" style={{ flex: 1, minWidth: 0 }} truncate>{s.name}</Text>
                        <Badge size="xs" variant="light">{s.kind}</Badge>
                      </Group>
                    ))}
                  </Stack>
                </ScrollArea.Autosize>
              </Paper>

              {selected && (
                <Paper withBorder p="sm" radius="md">
                  <Stack gap={6}>
                    <TextInput size="xs" label="Name" value={selected.name} onChange={(e) => { const v = e.currentTarget.value; update(selected.id, (x) => ({ ...x, name: v })) }} />
                    <Select size="xs" label="What it is" value={selected.kind} allowDeselect={false}
                      data={(Object.keys(KIND_LABEL) as Kind[]).map((k) => ({ value: k, label: KIND_LABEL[k] }))}
                      onChange={(v) => v && update(selected.id, (x) => setKind(x, v as Kind))} />
                    <Text size="xs" c="dimmed">Recognised as {KIND_LABEL[selected.kind].toLowerCase()} because {selected.reason}. From {selected.file} ({selected.format}), {selected.x.length} points.</Text>
                    <Group grow gap={6}>
                      <TextInput size="xs" label="x label" value={selected.xLabel} onChange={(e) => { const v = e.currentTarget.value; update(selected.id, (x) => ({ ...x, xLabel: v })) }} />
                      <TextInput size="xs" label="x unit" value={selected.xUnit} onChange={(e) => { const v = e.currentTarget.value; update(selected.id, (x) => ({ ...x, xUnit: v })) }} />
                    </Group>
                    <Group grow gap={6}>
                      <TextInput size="xs" label="y label" value={selected.yLabel} onChange={(e) => { const v = e.currentTarget.value; update(selected.id, (x) => ({ ...x, yLabel: v })) }} />
                      <TextInput size="xs" label="y unit" value={selected.yUnit} onChange={(e) => { const v = e.currentTarget.value; update(selected.id, (x) => ({ ...x, yUnit: v })) }} />
                    </Group>
                    <ColorInput size="xs" label="Colour" placeholder="from the palette" value={selected.colour ?? ''} onChange={(v) => update(selected.id, (x) => ({ ...x, colour: v || undefined }))} />
                    <Group gap="xs">
                      {tables[selected.id] && tables[selected.id].columns.length > 2 && <Button size="compact-xs" variant="light" onClick={() => setMapFor(selected.id)}>Columns…</Button>}
                      <Button size="compact-xs" variant="subtle" color="red" onClick={() => remove(selected.id)}>Remove</Button>
                    </Group>
                    <StepList s={selected} onChange={(steps) => update(selected.id, (x) => ({ ...x, steps }))} />
                  </Stack>
                </Paper>
              )}
            </Stack>
          </Grid.Col>

          <Grid.Col span={{ base: 12, md: 8, lg: 6 }}>
            <Stack gap="sm">
              <Group gap="xs" align="flex-end" wrap="wrap">
                <Select label="View" w={260} value={view} onChange={(v) => { if (v) { setView(v as ViewId); setViewChosen(true) } }} allowDeselect={false}
                  data={['Spectra and traces', 'Fits and plots'].map((g) => ({ group: g, items: VIEWS.filter((v) => v.group === g).map((v) => ({ value: v.id, label: v.label })) }))} />
                <Menu>
                  <Menu.Target><Button variant="light" leftSection={<IconDownload size={16} />}>Export</Button></Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Item onClick={() => saveBlob(svgBlob(svg()), `${base}.svg`)}>Picture: SVG (editable)</Menu.Item>
                    <Menu.Item onClick={async () => saveBlob(await png(300), `${base}.png`)}>Picture: PNG, 300 dpi</Menu.Item>
                    <Menu.Item onClick={async () => saveBlob(await png(600), `${base}-600dpi.png`)}>Picture: PNG, 600 dpi</Menu.Item>
                    <Menu.Item onClick={async () => saveBlob(await pdf(), `${base}.pdf`)}>Picture: PDF</Menu.Item>
                    <Menu.Divider />
                    <Menu.Item onClick={() => saveBlob(dataCsv(), `${base}-data.csv`)}>Processed data (CSV)</Menu.Item>
                    <Menu.Item disabled={!built.params.length} onClick={() => saveBlob(fitCsv(), `${base}-fit.csv`)}>Fit results (CSV)</Menu.Item>
                  </Menu.Dropdown>
                </Menu>
                <Button variant="light" leftSection={<IconPaperclip size={16} />} onClick={() => setAttachOpen(true)}>Attach to experiment</Button>
              </Group>
              <Text size="xs" c="dimmed">{VIEWS.find((v) => v.id === view)?.hint}</Text>
              <Chart ref={chartRef} spec={built.spec} />
              {built.notes.map((n, i) => <Alert key={i} color="blue" p="xs"><Text size="sm">{n}</Text></Alert>)}
              {built.params.length > 0 && (
                <Paper withBorder p="sm" radius="md">
                  <Text fw={600} size="sm" mb={4}>Results</Text>
                  <Table striped withRowBorders={false} fz="sm">
                    <Table.Tbody>
                      {built.params.map((r, i) => (
                        <Table.Tr key={i}>
                          {built.params.some((x) => x.group) && <Table.Td c="dimmed">{r.group}</Table.Td>}
                          <Table.Td>{r.name}</Table.Td>
                          <Table.Td ta="right" style={{ fontVariantNumeric: 'tabular-nums' }}>{fmt(r.value)}{r.se ? ` ± ${fmt(r.se)}` : ''}</Table.Td>
                          <Table.Td c="dimmed">{r.unit}</Table.Td>
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                </Paper>
              )}
              {built.tables.map((t, i) => (
                <Paper key={i} withBorder p="sm" radius="md">
                  <Text fw={600} size="sm" mb={4}>{t.title}</Text>
                  <ScrollArea.Autosize mah={260}>
                    <Table striped fz="xs">
                      <Table.Thead><Table.Tr>{t.columns.map((c) => <Table.Th key={c}>{c}</Table.Th>)}</Table.Tr></Table.Thead>
                      <Table.Tbody>{t.rows.map((r, k) => <Table.Tr key={k}>{r.map((v, j) => <Table.Td key={j}>{fmt(v)}</Table.Td>)}</Table.Tr>)}</Table.Tbody>
                    </Table>
                  </ScrollArea.Autosize>
                </Paper>
              ))}
            </Stack>
          </Grid.Col>

          <Grid.Col span={{ base: 12, lg: 3 }}>
            <Accordion multiple defaultValue={['view', 'style']} variant="separated">
              <Accordion.Item value="view">
                <Accordion.Control>View settings</Accordion.Control>
                <Accordion.Panel>
                  <Stack gap={6}>
                    {view === 'overlay' && <>
                      <SegmentedControl size="xs" value={opts.stack} onChange={(v) => o({ stack: v as 'none' | 'offset' })} data={[{ value: 'none', label: 'Overlaid' }, { value: 'offset', label: 'Offset (stacked)' }]} />
                      {opts.stack === 'offset' && num('Offset (fraction of the tallest)', 'offset', { step: 0.05, min: 0 })}
                      <Select size="xs" label="x axis direction" value={opts.reverseX} onChange={(v) => o({ reverseX: (v ?? 'auto') as 'auto' })} data={[{ value: 'auto', label: 'Automatic (ppm and IR high → low)' }, { value: 'yes', label: 'High → low' }, { value: 'no', label: 'Low → high' }]} allowDeselect={false} />
                      <Group grow gap={6}>{num('x from', 'xMin')}{num('x to', 'xMax')}</Group>
                      <Switch size="xs" label="Log y axis" checked={!!opts.logY} onChange={(e) => o({ logY: e.currentTarget.checked })} />
                      <Switch size="xs" label="Label peaks" checked={!!opts.peaks} onChange={(e) => o({ peaks: e.currentTarget.checked })} />
                      {opts.peaks && num('Peaks above (% of the tallest)', 'peakThreshold', { min: 0, max: 100 })}
                      <Switch size="xs" label="Chromatogram peak areas" checked={!!opts.areas} onChange={(e) => o({ areas: e.currentTarget.checked })} />
                      <TextInput size="xs" label="Integrals (NMR): regions" placeholder="7.4-7.1, 3.9-3.5, 1.4-1.0" value={opts.integrals} onChange={(e) => o({ integrals: e.currentTarget.value })} />
                      {opts.integrals && num('The first region counts (H)', 'refH', { min: 0 })}
                    </>}
                    {view === 'absem' && <>
                      <Switch size="xs" label="Normalise each spectrum" checked={!!opts.normalise} onChange={(e) => o({ normalise: e.currentTarget.checked })} />
                      <Text size="xs" c="dimmed">Absorption maximum looked for between (nm), to skip a UV band:</Text>
                      <Group grow gap={6}>{num('from', 'absFrom')}{num('to', 'absTo')}</Group>
                    </>}
                    {view === 'cd' && <Switch size="xs" label="Show the g-factor (Δε/ε)" checked={!!opts.gfactor} onChange={(e) => o({ gfactor: e.currentTarget.checked })} />}
                    {view === 'decay' && <>
                      <SegmentedControl size="xs" value={opts.method} onChange={(v) => o({ method: v as 'tail' | 'reconvolution' })} data={[{ value: 'reconvolution', label: 'Reconvolution (with IRF)' }, { value: 'tail', label: 'Tail fit' }]} />
                      <SegmentedControl size="xs" value={String(opts.nExp)} onChange={(v) => o({ nExp: Number(v) })} data={['1', '2', '3'].map((v) => ({ value: v, label: `${v}-exp.` }))} />
                      <Select size="xs" label="IRF" value={opts.irf || series.find((s) => s.kind === 'irf')?.id || null} onChange={(v) => o({ irf: v ?? '' })} data={series.map((s) => ({ value: s.id, label: s.name }))} clearable placeholder="the series marked IRF" />
                      {opts.method === 'tail' && num('Skip after the peak (time)', 'skip', { min: 0 })}
                      <Group grow gap={6}>{opts.method === 'reconvolution' && num('Fit from', 'fitFrom')}{num('Fit to', 'fitTo')}</Group>
                      <Switch size="xs" label="Log counts" checked={!opts.decayLinear} onChange={(e) => o({ decayLinear: !e.currentTarget.checked })} />
                    </>}
                    {view === 'sv' && <>
                      <Select size="xs" label="Data" value={opts.svMode} allowDeselect={false} onChange={(v) => o({ svMode: (v ?? 'ratio') as 'ratio' })}
                        data={[{ value: 'ratio', label: 'A series of [Q] vs I₀/I' }, { value: 'intensity', label: 'A series of [Q] vs I' }, { value: 'lifetime', label: 'A series of [Q] vs τ' }, { value: 'spectra', label: 'Emission spectra, one per [Q]' }]} />
                      {opts.svMode !== 'spectra' && sourceSelect()}
                      {opts.svMode === 'spectra' && visible.map((s) => (
                        <NumberInput key={s.id} size="xs" label={`[Q] (M) for ${s.name}`} value={opts.q?.[s.id] ?? ''} decimalScale={10}
                          onChange={(v) => o({ q: { ...opts.q, [s.id]: v === '' ? '' : Number(v) } })} />
                      ))}
                      {num('τ₀ (ns), for kq', 'tau0', { min: 0 })}
                    </>}
                    {view === 'mm' && <>{sourceSelect()}{num('Enzyme concentration (for kcat, same units as [S])', 'enzyme', { min: 0 })}<Switch size="xs" label="Show as Lineweaver–Burk" checked={!!opts.lb} onChange={(e) => o({ lb: e.currentTarget.checked })} /></>}
                    {view === 'kinetics' && <>{sourceSelect()}<SegmentedControl size="xs" value={String(opts.order)} onChange={(v) => o({ order: Number(v) as 1 | 2 })} data={[{ value: '1', label: 'First order' }, { value: '2', label: 'Second order' }]} />{opts.order === 2 && num('[A]₀ (M), for k', 'a0', { min: 0 })}</>}
                    {(view === 'eyring' || view === 'arrhenius') && <>{sourceSelect('T and k')}<Switch size="xs" label="x in °C" checked={!!opts.tempC} onChange={(e) => o({ tempC: e.currentTarget.checked })} /></>}
                    {view === 'binding' && <>{sourceSelect('[G] (M) and signal')}{num('[H]₀ (M)', 'H0', { min: 0 })}</>}
                    {view === 'calibration' && <>{sourceSelect('Standards')}<TextInput size="xs" label="Unknowns (signals)" placeholder="0.31, 0.47" value={opts.unknown} onChange={(e) => o({ unknown: e.currentTarget.value })} /></>}
                    {view === 'qy' && <>
                      <Text size="xs" c="dimmed">One line per solution: absorbance at the excitation wavelength, integrated emission.</Text>
                      <TextInput size="xs" label="Sample" placeholder="0.02, 1.1e6; 0.04, 2.3e6" value={opts.qySample} onChange={(e) => o({ qySample: e.currentTarget.value })} />
                      <TextInput size="xs" label="Reference" placeholder="0.02, 1.8e6; 0.04, 3.5e6" value={opts.qyRef} onChange={(e) => o({ qyRef: e.currentTarget.value })} />
                      {num('Φ of the reference', 'qyPhi', { min: 0, max: 1 })}
                      <Group grow gap={6}>{num('n sample', 'qyNs')}{num('n reference', 'qyNr')}</Group>
                    </>}
                  </Stack>
                </Accordion.Panel>
              </Accordion.Item>
              <Accordion.Item value="style">
                <Accordion.Control>Style</Accordion.Control>
                <Accordion.Panel>
                  <Stack gap={6}>
                    <TextInput size="xs" label="Title" value={style.title} onChange={(e) => st({ title: e.currentTarget.value })} />
                    <TextInput size="xs" label="x axis title" placeholder={built.spec.xLabel} value={labels.x} onChange={(e) => setLabels({ ...labels, x: e.currentTarget.value })} />
                    <TextInput size="xs" label="y axis title" placeholder={built.spec.yLabel} value={labels.y} onChange={(e) => setLabels({ ...labels, y: e.currentTarget.value })} />
                    {built.spec.y2Label !== undefined && <TextInput size="xs" label="Right axis title" value={labels.y2} onChange={(e) => setLabels({ ...labels, y2: e.currentTarget.value })} />}
                    <Group grow gap={6}>
                      <NumberInput size="xs" label="Width (px)" value={style.width} min={300} max={3000} onChange={(v) => st({ width: Number(v) || 900 })} />
                      <NumberInput size="xs" label="Height (px)" value={style.height} min={200} max={3000} onChange={(v) => st({ height: Number(v) || 560 })} />
                    </Group>
                    <Group grow gap={6}>
                      <NumberInput size="xs" label="Font size" value={style.font} min={8} max={40} onChange={(v) => st({ font: Number(v) || 15 })} />
                      <NumberInput size="xs" label="Line width" value={style.line} min={0.3} max={8} step={0.2} decimalScale={1} onChange={(v) => st({ line: Number(v) || 1.6 })} />
                    </Group>
                    <Select size="xs" label="Font" value={style.fontFamily} allowDeselect={false} onChange={(v) => st({ fontFamily: v ?? DEFAULT_STYLE.fontFamily })}
                      data={[{ value: 'Arial, Helvetica, sans-serif', label: 'Arial / Helvetica' }, { value: '"Times New Roman", Times, serif', label: 'Times' }, { value: 'Calibri, Carlito, sans-serif', label: 'Calibri' }]} />
                    <Stack gap={4}>
                      <Text size="xs" fw={500}>Colours</Text>
                      <Text size="xs" c="dimmed">Your palette, <b>{chart.palette.label}</b>{chart.palette.safe ? ` (${chart.palette.safe.split(':')[0].toLowerCase()})` : ''}, for every chart. Change it under <Anchor size="xs" component={Link} to="/account">Account settings</Anchor>.</Text>
                      <SegmentedControl size="xs" value={style.sequence} onChange={(v) => st({ sequence: v as Style['sequence'] })}
                        data={[{ value: 'palette', label: 'Palette' }, { value: 'viridis', label: 'Viridis' }, { value: 'cividis', label: 'Cividis' }]} />
                      <Text size="xs" c="dimmed">Viridis and cividis run from dark to light: for series in order (a titration, a temperature series).</Text>
                      <Switch size="xs" label="Line styles and markers, so series differ without colour" checked={chart.shapes} disabled={!!chart.palette.shapes} onChange={(e) => chart.setShapes(e.currentTarget.checked)} />
                    </Stack>
                    <Select size="xs" label="Legend" value={style.legend} allowDeselect={false} onChange={(v) => st({ legend: (v ?? 'tr') as Style['legend'] })}
                      data={[{ value: 'tr', label: 'Top right' }, { value: 'tl', label: 'Top left' }, { value: 'br', label: 'Bottom right' }, { value: 'bl', label: 'Bottom left' }, { value: 'off', label: 'None' }]} />
                    <SegmentedControl size="xs" value={style.frame} onChange={(v) => st({ frame: v as 'box' | 'axes' })} data={[{ value: 'box', label: 'Box' }, { value: 'axes', label: 'Axes only' }]} />
                    <Switch size="xs" label="Grid" checked={style.grid} onChange={(e) => st({ grid: e.currentTarget.checked })} />
                    <Switch size="xs" label="Ticks inside" checked={style.ticksIn} onChange={(e) => st({ ticksIn: e.currentTarget.checked })} />
                    <Switch size="xs" label="No y values (arbitrary units)" checked={style.hideYValues} onChange={(e) => st({ hideYValues: e.currentTarget.checked })} />
                  </Stack>
                </Accordion.Panel>
              </Accordion.Item>
              <Accordion.Item value="templates">
                <Accordion.Control icon={<IconTemplate size={16} />}>Templates</Accordion.Control>
                <Accordion.Panel>
                  <Stack gap={6}>
                    <Text size="xs" c="dimmed">A template keeps the view, its settings, the style and the processing steps per kind of data, not the data.</Text>
                    <Group gap={6} wrap="nowrap">
                      <TextInput size="xs" placeholder="Name" value={tplName} onChange={(e) => setTplName(e.currentTarget.value)} style={{ flex: 1 }} />
                      <Button size="xs" disabled={!tplName.trim()} loading={saveTpl.isPending} onClick={() => saveTpl.mutate()}>Save</Button>
                    </Group>
                    {tplList.map((t) => (
                      <Group key={t.id} gap={4} wrap="nowrap">
                        <Button size="compact-xs" variant="light" style={{ flex: 1 }} justify="start" onClick={() => applyTpl(t)}>{t.name}</Button>
                        <ActionIcon size="sm" variant="subtle" color="red" aria-label={`Delete the template ${t.name}`} onClick={() => delTpl.mutate(t.id)}><IconTrash size={12} /></ActionIcon>
                      </Group>
                    ))}
                  </Stack>
                </Accordion.Panel>
              </Accordion.Item>
            </Accordion>
          </Grid.Col>
        </Grid>
      )}

      <AppFilesModal opened={appOpen} onClose={() => setAppOpen(false)} onFiles={add} />
      <AttachModal opened={attachOpen} onClose={() => setAttachOpen(false)} parts={parts} description={describeFigure} />
      {mapFor && tables[mapFor] && (
        <ColumnMap table={tables[mapFor]} onClose={() => setMapFor(null)}
          onApply={(fresh) => {
            const t = tables[mapFor]
            setSeries((all) => [...all.filter((s) => tables[s.id] !== t), ...fresh])
            setTables((m) => ({ ...m, ...Object.fromEntries(fresh.map((s) => [s.id, t])) }))
            setSel(fresh[0]?.id ?? null)
            setMapFor(null)
          }} />
      )}
    </Stack>
  )
}

/** Choose the x column and the y columns of a table by hand. */
function ColumnMap({ table, onClose, onApply }: { table: DataTable; onClose: () => void; onApply: (s: Series[]) => void }) {
  const names = table.headers.map((h, i) => `${h || `Column ${i + 1}`}${table.units[i] ? ` (${table.units[i]})` : ''}`)
  const [x, setX] = useState('0')
  const [ys, setYs] = useState<string[]>(names.map((_, i) => String(i)).filter((i) => i !== '0'))
  const apply = () => onApply(recognise({ ...table, pairs: ys.filter((y) => y !== x).map((y) => ({ x: Number(x), y: Number(y), name: '' })) }))
  return (
    <Modal opened onClose={onClose} title={`Columns of ${table.name}`}>
      <Stack gap="sm">
        <Select label="x" value={x} onChange={(v) => setX(v ?? '0')} data={names.map((n, i) => ({ value: String(i), label: n }))} allowDeselect={false} />
        <Checkbox.Group label="y (one series each)" value={ys} onChange={setYs}>
          <Stack gap={4} mt={4}>{names.map((n, i) => <Checkbox key={i} value={String(i)} label={n} disabled={String(i) === x} />)}</Stack>
        </Checkbox.Group>
        <Group justify="flex-end"><Button variant="default" onClick={onClose}>Cancel</Button><Button onClick={apply} disabled={!ys.filter((y) => y !== x).length}>Apply</Button></Group>
      </Stack>
    </Modal>
  )
}
