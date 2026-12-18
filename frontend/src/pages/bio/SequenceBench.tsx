import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Code,
  CopyButton,
  Grid,
  Group,
  Loader,
  NumberInput,
  Pill,
  ScrollArea,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Table,
  Tabs,
  Text,
  Textarea,
  TextInput,
  Title,
  Tooltip,
} from '@mantine/core'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api, post } from '../../api/client'
import { fmt, notifyError } from '../../components/pickers'
import PlasmidMap from './PlasmidMap'
import type { SequenceReading } from './sequenceTypes'
import { fastaOf, GENETIC_CODE_NOTE, highlightRanges } from './sequenceTypes'

/** The sequence bench: paste DNA or protein and read everything off it. Nothing is saved. */
export default function SequenceBench() {
  const [params, setParams] = useSearchParams()
  const [text, setText] = useState('')
  const [kind, setKind] = useState<'auto' | 'dna' | 'protein'>('auto')
  const [circular, setCircular] = useState(false)
  const [minOrf, setMinOrf] = useState(60)
  const [fwd, setFwd] = useState('')
  const [rev, setRev] = useState('')
  const [chosen, setChosen] = useState<string[] | null>(null)
  const [result, setResult] = useState<SequenceReading | null>(null)
  const loadedFor = useRef<string | null>(null)

  const enzymes = useQuery({
    queryKey: ['restriction-enzymes'],
    queryFn: () => api<{ common: string[]; enzymes: { name: string; site: string; overhang: string; type_iis: boolean }[] }>('/api/bio/enzymes/'),
    staleTime: 60 * 60_000,
  })
  // opened from a plasmid or an oligo: load that sequence once
  const plasmidId = params.get('plasmid')
  const oligoId = params.get('oligo')
  const source = useQuery({
    queryKey: ['bench-source', plasmidId, oligoId],
    queryFn: () => api<{ name: string; sequence: string; circular?: boolean }>(plasmidId ? `/api/plasmids/${plasmidId}/` : `/api/oligos/${oligoId}/`),
    enabled: !!(plasmidId || oligoId),
  })
  useEffect(() => {
    const key = plasmidId || oligoId
    if (!source.data || !key || loadedFor.current === key) return
    loadedFor.current = key
    if (!source.data.sequence) {
      notifyError(new Error(`${source.data.name} has no sequence saved yet.`))
      return
    }
    setText(fastaOf(source.data.name, source.data.sequence))
    setCircular(!!source.data.circular)
  }, [source.data, plasmidId, oligoId])

  const read = useMutation({
    mutationFn: () =>
      post<SequenceReading>('/api/bio/sequence-tools/', {
        sequence: text,
        kind,
        circular,
        min_orf_aa: minOrf,
        enzymes: chosen ?? undefined,
        forward_primer: fwd,
        reverse_primer: rev,
      }),
    onSuccess: setResult,
    onError: notifyError,
  })
  const clear = () => {
    setText('')
    setResult(null)
    setFwd('')
    setRev('')
    loadedFor.current = null
    if (plasmidId || oligoId) setParams({})
  }
  const onFile = async (file: File | null) => {
    if (!file) return
    setText(await file.text())
    setResult(null)
  }

  return (
    <Stack>
      <Title order={1} fz={32}>Sequence bench</Title>
      <Text c="dimmed" size="sm">
        Paste a sequence, a FASTA record or a GenBank file: DNA gives GC, Tm, the reverse complement, reading frames, open reading frames and restriction sites; a protein gives its mass, ε₂₈₀ and pI. Nothing is saved, so you can try anything.
      </Text>
      <Card withBorder>
        <Stack gap="xs">
          <Textarea
            autosize
            minRows={4}
            maxRows={12}
            placeholder={'ATGGCTAGC…  or  >my gene\nATGGCT…  or a GenBank file'}
            value={text}
            onChange={(e) => { setText(e.currentTarget.value); setResult(null) }}
            styles={{ input: { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 } }}
          />
          <Group>
            <SegmentedControl
              size="xs"
              value={kind}
              onChange={(v) => { setKind(v as typeof kind); setResult(null) }}
              data={[
                { value: 'auto', label: 'Guess' },
                { value: 'dna', label: 'DNA' },
                { value: 'protein', label: 'Protein' },
              ]}
            />
            <Checkbox size="xs" label="Circular (plasmid)" checked={circular} onChange={(e) => { setCircular(e.currentTarget.checked); setResult(null) }} />
            <NumberInput size="xs" w={150} label={undefined} prefix="ORFs ≥ " suffix=" aa" min={10} max={2000} value={minOrf} onChange={(v) => setMinOrf(Number(v) || 60)} />
            <Button size="xs" variant="default" component="label">
              Open a file
              <input type="file" hidden accept=".fa,.fasta,.seq,.txt,.gb,.gbk,.genbank" onChange={(e) => onFile(e.currentTarget.files?.[0] ?? null)} />
            </Button>
            <Button size="xs" onClick={() => read.mutate()} loading={read.isPending} disabled={!text.trim()}>
              Read it
            </Button>
            {(text || result) && <Button size="xs" variant="subtle" onClick={clear}>Clear</Button>}
          </Group>
          <Group gap="xs" align="end">
            <TextInput size="xs" w={260} label="Forward primer (optional)" placeholder="5′→3′, a 5′ tail is fine" value={fwd} onChange={(e) => setFwd(e.currentTarget.value)} />
            <TextInput size="xs" w={260} label="Reverse primer (optional)" placeholder="5′→3′" value={rev} onChange={(e) => setRev(e.currentTarget.value)} />
            {enzymes.data && (
              <Select
                size="xs"
                w={220}
                label="Restriction enzymes"
                data={[
                  { value: 'common', label: `Common set (${enzymes.data.common.length})` },
                  { value: 'all', label: `Every enzyme (${enzymes.data.enzymes.length})` },
                ]}
                value={chosen === null ? 'common' : 'all'}
                allowDeselect={false}
                onChange={(v) => setChosen(v === 'all' ? enzymes.data.enzymes.map((e) => e.name) : null)}
              />
            )}
          </Group>
        </Stack>
      </Card>
      {read.isPending && <Loader size="sm" />}
      {result && <Reading r={result} />}
    </Stack>
  )
}

function Stat({ label, value, unit, hint }: { label: string; value: string | number | null | undefined; unit?: string; hint?: string }) {
  const body = (
    <div>
      <Text size="xs" c="dimmed">{label}</Text>
      <Text fw={600}>
        {value === null || value === undefined ? '—' : typeof value === 'number' ? fmt(value, 2) : value}
        {unit && value !== null && value !== undefined ? <Text span size="xs" c="dimmed"> {unit}</Text> : null}
      </Text>
    </div>
  )
  return hint ? <Tooltip label={hint} multiline w={260}><div>{body}</div></Tooltip> : body
}

function Reading({ r }: { r: SequenceReading }) {
  const [tab, setTab] = useState('overview')
  if (r.kind === 'protein' && r.protein) return <ProteinReading r={r} />
  const dna = r.dna
  if (!dna) return null
  const cutMarks = (r.sites ?? []).map((s) => s.cut)
  return (
    <Stack>
      <Card withBorder>
        <Group justify="space-between" mb="xs">
          <Group gap="xs">
            <Title order={3} fz={20}>{r.name || 'Sequence'}</Title>
            <Badge variant="light">{r.format}</Badge>
            <Badge variant="light" color={r.circular ? 'grape' : 'gray'}>{r.circular ? 'circular' : 'linear'}</Badge>
            {r.records > 1 && <Badge variant="light" color="orange">first of {r.records} records</Badge>}
          </Group>
          <CopyButton value={r.sequence}>
            {({ copied, copy }) => <Button size="compact-xs" variant="subtle" onClick={copy}>{copied ? 'Copied' : 'Copy sequence'}</Button>}
          </CopyButton>
        </Group>
        <SimpleGrid cols={{ base: 2, sm: 4, md: 7 }}>
          <Stat label="Length" value={dna.length} unit="bp" />
          <Stat label="GC" value={dna.gc_content} unit="%" />
          <Stat label="Tm" value={dna.tm} unit="°C" hint="Nearest-neighbour Tm, shown for sequences up to 60 bp (a primer)." />
          <Stat label="Mass (ds)" value={dna.mass_kda_ds} unit="kDa" />
          <Stat label="A / T" value={`${dna.counts.A} / ${dna.counts.T}`} />
          <Stat label="G / C" value={`${dna.counts.G} / ${dna.counts.C}`} />
          <Stat label="Ambiguous" value={dna.ambiguous} hint="Letters other than A, C, G and T (N, R, Y…)." />
        </SimpleGrid>
      </Card>
      {(r.features?.length ?? 0) > 0 && (
        <Card withBorder>
          <Text fw={600} size="sm" mb="xs">Map ({r.features.length} features from the file)</Text>
          <PlasmidMap name={r.name || 'sequence'} size={dna.length} features={r.features} circular={r.circular} />
        </Card>
      )}
      <Tabs value={tab} onChange={(t) => setTab(t ?? 'overview')} keepMounted={false}>
        <Tabs.List>
          <Tabs.Tab value="overview">Sequence</Tabs.Tab>
          <Tabs.Tab value="enzymes">Restriction sites</Tabs.Tab>
          <Tabs.Tab value="orfs">Open reading frames</Tabs.Tab>
          <Tabs.Tab value="frames">Reading frames</Tabs.Tab>
          {r.primers && <Tabs.Tab value="primers">Primers</Tabs.Tab>}
        </Tabs.List>
        <Tabs.Panel value="overview" pt="md">
          <SequenceView sequence={r.sequence} marks={cutMarks} reverse={dna.reverse_complement} />
        </Tabs.Panel>
        <Tabs.Panel value="enzymes" pt="md"><Enzymes r={r} /></Tabs.Panel>
        <Tabs.Panel value="orfs" pt="md"><Orfs r={r} /></Tabs.Panel>
        <Tabs.Panel value="frames" pt="md">
          <Stack gap="xs">
            <Text size="xs" c="dimmed">{GENETIC_CODE_NOTE}</Text>
            {r.frames.map((f) => (
              <div key={f.frame}>
                <Group gap="xs" mb={2}>
                  <Badge size="xs" variant="light" color={f.strand === 1 ? 'teal' : 'orange'}>frame {f.frame}</Badge>
                  <Text size="xs" c="dimmed">{f.protein.length} aa · {(f.protein.match(/\*/g) ?? []).length} stops</Text>
                </Group>
                <Code block fz={11} style={{ wordBreak: 'break-all', whiteSpace: 'pre-wrap' }}>{f.protein || '—'}</Code>
              </div>
            ))}
          </Stack>
        </Tabs.Panel>
        {r.primers && (
          <Tabs.Panel value="primers" pt="md"><Primers r={r} /></Tabs.Panel>
        )}
      </Tabs>
    </Stack>
  )
}

/** The sequence in rows of 60, numbered, with cut positions marked. */
function SequenceView({ sequence, marks, reverse }: { sequence: string; marks: number[]; reverse: string }) {
  const [strand, setStrand] = useState('top')
  const shown = strand === 'top' ? sequence : reverse
  const cuts = useMemo(() => new Set(strand === 'top' ? marks : []), [marks, strand])
  const rows = useMemo(() => highlightRanges(shown, 60), [shown])
  return (
    <Stack gap="xs">
      <Group>
        <SegmentedControl size="xs" value={strand} onChange={setStrand} data={[{ value: 'top', label: "5′→3′" }, { value: 'bottom', label: 'Reverse complement' }]} />
        <CopyButton value={shown}>
          {({ copied, copy }) => <Button size="compact-xs" variant="subtle" onClick={copy}>{copied ? 'Copied' : 'Copy this strand'}</Button>}
        </CopyButton>
        {cuts.size > 0 && <Text size="xs" c="dimmed">▾ marks a cut</Text>}
      </Group>
      <ScrollArea.Autosize mah={420}>
        <div style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12, lineHeight: 1.6 }}>
          {rows.map((row) => (
            <div key={row.start} style={{ whiteSpace: 'pre' }}>
              <Text span c="dimmed" fz={11}>{String(row.start).padStart(7, ' ')}  </Text>
              {row.text.split('').map((base, i) => {
                const pos = row.start + i
                return (
                  <span key={pos} style={cuts.has(pos) ? { borderRight: '2px solid var(--mantine-color-red-6)' } : undefined}>
                    {base}
                  </span>
                )
              })}
            </div>
          ))}
        </div>
      </ScrollArea.Autosize>
    </Stack>
  )
}

function Enzymes({ r }: { r: SequenceReading }) {
  const [onlyCutters, setOnlyCutters] = useState(true)
  const rows = (r.enzymes ?? []).filter((e) => !onlyCutters || e.cuts > 0)
  return (
    <Grid>
      <Grid.Col span={{ base: 12, md: 7 }}>
        <Group mb="xs">
          <Checkbox size="xs" label="Only enzymes that cut" checked={onlyCutters} onChange={(e) => setOnlyCutters(e.currentTarget.checked)} />
          <Text size="xs" c="dimmed">{r.single_cutters?.length ?? 0} cut exactly once</Text>
        </Group>
        <ScrollArea.Autosize mah={420}>
          <Table fz="xs" striped withColumnBorders stickyHeader>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Enzyme</Table.Th>
                <Table.Th>Site</Table.Th>
                <Table.Th>Cuts</Table.Th>
                <Table.Th>At</Table.Th>
                <Table.Th>Ends</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((e) => (
                <Table.Tr key={e.enzyme}>
                  <Table.Td fw={500}>
                    {e.enzyme}
                    {e.type_iis && <Tooltip label="Cuts outside its recognition site (Golden Gate)"><Badge size="xs" ml={4} variant="light" color="grape">IIS</Badge></Tooltip>}
                  </Table.Td>
                  <Table.Td ff="ui-monospace, Menlo, monospace">{e.site}</Table.Td>
                  <Table.Td>
                    <Badge size="xs" variant="light" color={e.cuts === 1 ? 'teal' : e.cuts === 0 ? 'gray' : 'blue'}>{e.cuts}</Badge>
                  </Table.Td>
                  <Table.Td>{e.positions.slice(0, 6).join(', ')}{e.positions.length > 6 ? '…' : ''}</Table.Td>
                  <Table.Td>{e.overhang}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </ScrollArea.Autosize>
      </Grid.Col>
      <Grid.Col span={{ base: 12, md: 5 }}>
        <Text fw={600} size="sm" mb="xs">Fragments of a digest with every cutter above</Text>
        {(r.digest?.length ?? 0) === 0 ? (
          <Text size="sm" c="dimmed">No enzyme in this set cuts the sequence.</Text>
        ) : (
          <>
            <Gel fragments={r.digest} />
            <Text size="xs" c="dimmed" mt="xs">
              {r.digest.length} fragments: {r.digest.map((f) => f.length).join(', ')} bp
            </Text>
          </>
        )}
        {(r.non_cutters?.length ?? 0) > 0 && (
          <Alert mt="md" color="gray" py={6}>
            <Text size="xs">
              Does not cut, so free for cloning: {r.non_cutters.slice(0, 18).join(', ')}
              {r.non_cutters.length > 18 ? ` and ${r.non_cutters.length - 18} more` : ''}.
            </Text>
          </Alert>
        )}
      </Grid.Col>
    </Grid>
  )
}

/** Fragment sizes drawn as bands, the way they would run on an agarose gel. */
function Gel({ fragments }: { fragments: { length: number }[] }) {
  const max = Math.max(...fragments.map((f) => f.length), 1)
  const min = Math.min(...fragments.map((f) => f.length), max)
  const y = (bp: number) => {
    const lo = Math.log10(Math.max(min * 0.6, 50))
    const hi = Math.log10(max * 1.6)
    return 8 + 84 * (1 - (Math.log10(Math.max(bp, 50)) - lo) / Math.max(hi - lo, 0.01))
  }
  return (
    <svg viewBox="0 0 120 100" style={{ width: '100%', maxWidth: 260, background: 'var(--mantine-color-dark-8)', borderRadius: 4 }}>
      {fragments.map((f, i) => (
        <g key={i}>
          <rect x={20} y={y(f.length)} width={54} height={3} rx={1} fill="var(--mantine-color-teal-4)" opacity={0.9} />
          <text x={80} y={y(f.length) + 3.5} fontSize={6} fill="var(--mantine-color-gray-4)">{f.length} bp</text>
        </g>
      ))}
    </svg>
  )
}

function Orfs({ r }: { r: SequenceReading }) {
  if (!r.orfs?.length) return <Text size="sm" c="dimmed">No open reading frame of that length. Lower the minimum, or try the circular box if this is a plasmid.</Text>
  return (
    <Stack gap="sm">
      {r.orfs.map((o, i) => (
        <Card withBorder key={i} py="xs">
          <Group gap="xs" mb={4}>
            <Badge size="xs" variant="light" color={o.strand === 1 ? 'teal' : 'orange'}>{o.strand === 1 ? 'forward' : 'reverse'} strand</Badge>
            <Text size="sm" fw={600}>{o.aa} aa</Text>
            <Text size="xs" c="dimmed">from {o.start} · {o.nt} bp{o.wraps ? ' · runs across the join' : ''}</Text>
            {o.properties && <Text size="xs" c="dimmed">· {fmt(o.properties.mass_kda, 1)} kDa · pI {o.properties.pi}</Text>}
            <CopyButton value={o.protein}>
              {({ copied, copy }) => <Button size="compact-xs" variant="subtle" onClick={copy} ml="auto">{copied ? 'Copied' : 'Copy protein'}</Button>}
            </CopyButton>
          </Group>
          <Code block fz={11} style={{ wordBreak: 'break-all', whiteSpace: 'pre-wrap' }}>{o.protein}</Code>
        </Card>
      ))}
    </Stack>
  )
}

function Primers({ r }: { r: SequenceReading }) {
  const p = r.primers
  if (!p) return null
  const amp = p.amplicon
  return (
    <Stack>
      <SimpleGrid cols={{ base: 1, md: 2 }}>
        {(['forward', 'reverse'] as const).map((key) =>
          p[key] ? (
            <Card withBorder key={key}>
              <Text fw={600} size="sm" tt="capitalize" mb="xs">{key} primer</Text>
              <SimpleGrid cols={3} mb="xs">
                <Stat label="Length" value={p[key]!.length} unit="nt" />
                <Stat label="GC" value={p[key]!.gc_content} unit="%" />
                <Stat label="Tm" value={p[key]!.tm} unit="°C" />
              </SimpleGrid>
              {p[key]!.sites.length === 0 ? (
                <Alert color="orange" py={6}><Text size="xs">Does not bind this template (the last 15 bases must match exactly).</Text></Alert>
              ) : (
                <Stack gap={4}>
                  {p[key]!.sites.map((s, i) => (
                    <Group key={i} gap="xs">
                      <Badge size="xs" variant="light" color={s.strand === 1 ? 'teal' : 'orange'}>{s.strand === 1 ? 'top' : 'bottom'} strand</Badge>
                      <Text size="xs">3′ end at {s.end3} · {s.matched} of {s.matched + s.tail} bases match{s.tail ? ` (${s.tail} nt tail)` : ''} · Tm {fmt(s.tm, 1)} °C</Text>
                    </Group>
                  ))}
                  {p[key]!.sites.length > 1 && <Text size="xs" c="orange">Binds in more than one place.</Text>}
                </Stack>
              )}
            </Card>
          ) : null,
        )}
      </SimpleGrid>
      {p.tm_difference !== undefined && (
        <Group gap="xs">
          <Text size="sm">Tm difference: <b>{p.tm_difference} °C</b></Text>
          {p.tm_difference > 5 ? <Pill bg="orange.2">over 5 °C: the pair may anneal unevenly</Pill> : <Pill bg="teal.2">well matched</Pill>}
        </Group>
      )}
      {amp === null && <Alert color="orange">No product: the pair does not face each other on this template.</Alert>}
      {amp && (
        <Alert color="teal" title={`Product: ${amp.length} bp`}>
          <Text size="sm">From {amp.start} to {amp.end}{amp.forward_sites > 1 || amp.reverse_sites > 1 ? '. One of the primers binds more than once, so other products are possible.' : '.'}</Text>
        </Alert>
      )}
    </Stack>
  )
}

function ProteinReading({ r }: { r: SequenceReading }) {
  const p = r.protein!
  return (
    <Stack>
      <Card withBorder>
        <Group gap="xs" mb="xs">
          <Title order={3} fz={20}>{r.name || 'Protein'}</Title>
          <Badge variant="light">{r.format}</Badge>
        </Group>
        <SimpleGrid cols={{ base: 2, sm: 4, md: 6 }}>
          <Stat label="Length" value={p.length} unit="aa" />
          <Stat label="Mass" value={p.mass_kda} unit="kDa" />
          <Stat label="pI" value={p.pi} hint="Where the chain carries no net charge (EMBOSS pKa values)." />
          <Stat label="Charge at pH 7" value={p.charge_ph7} />
          <Stat label="ε₂₈₀ (reduced)" value={p.extinction_reduced} unit="M⁻¹cm⁻¹" hint="Pace: 5500 per Trp + 1490 per Tyr." />
          <Stat label="ε₂₈₀ (cystines)" value={p.extinction_cystine} unit="M⁻¹cm⁻¹" hint="With every pair of cysteines oxidised: + 125 each." />
          <Stat label="A₂₈₀ of 1 mg/mL" value={p.a280_1mg_ml} hint="Divide a measured A280 by this to get mg/mL." />
          <Stat label="GRAVY" value={p.gravy} hint="Kyte–Doolittle mean hydropathy: positive is hydrophobic." />
          <Stat label="Trp / Tyr / Cys" value={`${p.tryptophans} / ${p.tyrosines} / ${p.cysteines}`} />
          <Stat label="Acidic / basic" value={`${p.acidic} / ${p.basic}`} />
          {p.unknown_residues > 0 && <Stat label="Unknown (X/B/Z)" value={p.unknown_residues} hint="Left out of the mass and ε." />}
        </SimpleGrid>
        {p.no_aromatics && (
          <Alert color="orange" mt="sm" py={6}>
            <Text size="xs">No Trp or Tyr, so A₂₈₀ cannot measure this protein. Use a Bradford or BCA assay.</Text>
          </Alert>
        )}
      </Card>
      <SimpleGrid cols={{ base: 1, md: 2 }}>
        <Card withBorder>
          <Group justify="space-between" mb="xs">
            <Text fw={600} size="sm">Sequence</Text>
            <CopyButton value={r.sequence}>
              {({ copied, copy }) => <Button size="compact-xs" variant="subtle" onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>}
            </CopyButton>
          </Group>
          <ScrollArea.Autosize mah={260}>
            <div style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12, lineHeight: 1.6 }}>
              {highlightRanges(r.sequence, 60).map((row) => (
                <div key={row.start} style={{ whiteSpace: 'pre' }}>
                  <Text span c="dimmed" fz={11}>{String(row.start).padStart(6, ' ')}  </Text>
                  {row.text}
                </div>
              ))}
            </div>
          </ScrollArea.Autosize>
        </Card>
        <Card withBorder>
          <Text fw={600} size="sm" mb="xs">Composition</Text>
          <ScrollArea.Autosize mah={260}>
            <Table fz="xs" striped>
              <Table.Tbody>
                {p.composition.map((c) => (
                  <Table.Tr key={c.aa}>
                    <Table.Td w={30} fw={600}>{c.aa}</Table.Td>
                    <Table.Td>{c.name}</Table.Td>
                    <Table.Td ta="right">{c.count}</Table.Td>
                    <Table.Td ta="right" c="dimmed">{c.percent} %</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </ScrollArea.Autosize>
        </Card>
      </SimpleGrid>
    </Stack>
  )
}
