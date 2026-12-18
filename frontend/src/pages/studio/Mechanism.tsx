/** Mechanism builder: free-energy profile of a reaction or catalytic cycle from computed
 * species, with the energetic span (Kozuch & Shaik, Acc. Chem. Res. 2011, 44, 101). */
import { ActionIcon, Alert, Badge, Box, Button, Card, Group, NumberInput, SegmentedControl, Select, Stack, Switch, Text, TextInput } from '@mantine/core'
import { IconArrowDown, IconArrowUp, IconChartLine, IconDeviceFloppy, IconPlus, IconTrash } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { api, patch, post } from '../../api/client'
import type { ComputeJob } from '../../api/modules'
import type { Page } from '../../api/types'
import ExportMenu from '../../components/ExportMenu'
import { notifyError, notifyOk } from '../../components/pickers'
import { axisLabel, EnergyChooser, energyTable, pickEnergy, SYMBOL, useEnergyChoice } from './energy'
import { halfLife } from './RotationBarrier'
import { KIND_LABEL } from './Workflows'
import { Refs } from './Refs'
import { useChartPalette } from '../../components/chartPalette'

const MONO = 'ui-monospace, Menlo, monospace'
type Term = { job: string; coef: number }
type Species = { id: string; label: string; kind: 'int' | 'ts'; terms: Term[] }
type Mech = { id: string; title: string; notes: string; data: { species?: Species[]; cycle?: boolean }; temperature: number }
type Energies = { species: { id: string; label: string; kind: string; ok: boolean; electronic_only: boolean; g: number | null; h: number | null; e: number | null; g_rrho?: number | null; h_rrho?: number | null; e_zpe?: number | null }[] }

/** Energetic span δE: max over intermediates i and TSs j of T_j − I_i (j after i) or
 * T_j − I_i + ΔG_r (j before i). Returns δE and the TOF-determining states. */
export function energeticSpan(g: (number | null)[], kinds: string[], cycle: boolean) {
  const n = g.length
  if (n < 2 || g.some((x) => x == null)) return null
  const G = g as number[]
  const dGr = cycle ? G[n - 1] - G[0] : 0
  const last = cycle ? n - 1 : n // the closing state equals the first one, one turnover lower
  let best = { span: -Infinity, tdi: -1, tdts: -1 }
  for (let i = 0; i < last; i++) {
    if (kinds[i] !== 'int') continue
    for (let j = 0; j < last; j++) {
      if (kinds[j] !== 'ts') continue
      const span = j > i ? G[j] - G[i] : cycle ? G[j] - G[i] + dGr : -Infinity
      if (span > best.span) best = { span, tdi: i, tdts: j }
    }
  }
  if (best.tdi < 0) return null
  return { ...best, dGr }
}

type ProfileProps = {
  species: Pick<Species, 'id' | 'label' | 'kind'>[]
  values: (number | null)[]
  span: ReturnType<typeof energeticSpan>
  axis?: string
  /** file name for the export menu; no menu without it */
  name?: string
  csv?: () => unknown[][]
}

export function Profile({ species, values, span, axis = 'ΔG (kcal/mol)', name, csv }: ProfileProps) {
  const pal = useChartPalette()
  const c0 = pal.style(0).colour, c1 = pal.style(1).colour
  const ref = useRef<HTMLDivElement>(null)
  const n = species.length
  const W = Math.max(520, n * 96), H = 280, L = 48, T = 26, B = 40
  const ok = values.filter((v): v is number => v != null)
  const lo = Math.min(0, ...ok) - 3, hi = Math.max(5, ...ok) + 5
  const y = (v: number) => T + ((hi - v) / (hi - lo)) * (H - T - B)
  const cx = (i: number) => L + 30 + i * ((W - L - 60) / Math.max(1, n - 1))
  return (
    <Box>
      {name && (
        <Group justify="flex-end" mb={-4}>
          <ExportMenu target={ref} name={name} csv={csv ?? (() => [['species', 'kind', axis], ...species.map((s, i) => [s.label, s.kind === 'ts' ? 'TS' : 'minimum', values[i]])])} />
        </Group>
      )}
      <Box ref={ref} style={{ overflowX: 'auto' }}>
      <svg viewBox={`0 0 ${W} ${H}`} width={W} style={{ display: 'block', fontFamily: 'Helvetica, Arial, sans-serif' }} role="img" aria-label="Energy profile">
        {[Math.ceil(lo / 10) * 10, ...Array.from({ length: 12 }, (_, k) => Math.ceil(lo / 10) * 10 + (k + 1) * 10)].filter((v) => v <= hi).map((v) => (
          <g key={v}><line x1={L} x2={W - 10} y1={y(v)} y2={y(v)} stroke="#f0f0f3" /><text x={L - 6} y={y(v) + 4} fontSize="10" textAnchor="end" fill="#86868b">{v}</text></g>
        ))}
        <text x={12} y={(H - B + T) / 2} fontSize="10" fill="#86868b" transform={`rotate(-90 12 ${(H - B + T) / 2})`} textAnchor="middle">{axis}</text>
        {species.map((s, i) => {
          const v = values[i]
          const prev = i > 0 ? values[i - 1] : null
          return (
            <g key={s.id}>
              {v != null && prev != null && <line x1={cx(i - 1) + 22} y1={y(prev)} x2={cx(i) - 22} y2={y(v)} stroke="#c7c7cc" strokeDasharray="4 3" />}
              {v != null && (
                <>
                  <line x1={cx(i) - 22} x2={cx(i) + 22} y1={y(v)} y2={y(v)} stroke={s.kind === 'ts' ? c1 : '#1d1d1f'} strokeWidth={span && (span.tdi === i || span.tdts === i) ? 5 : 3} />
                  <text x={cx(i)} y={y(v) - 7} fontSize="11" fontWeight={700} textAnchor="middle" fill={s.kind === 'ts' ? c1 : '#1d1d1f'}>{v.toFixed(1)}</text>
                </>
              )}
              <text x={cx(i)} y={H - 22} fontSize="10" textAnchor="middle" fill="#3a3a3c">{s.label.slice(0, 16)}</text>
              {span && span.tdi === i && <text x={cx(i)} y={H - 9} fontSize="9" textAnchor="middle" fill={c0} fontWeight={700}>TDI</text>}
              {span && span.tdts === i && <text x={cx(i)} y={H - 9} fontSize="9" textAnchor="middle" fill={c1} fontWeight={700}>TDTS</text>}
            </g>
          )
        })}
      </svg>
      </Box>
    </Box>
  )
}

export default function MechanismBuilder() {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['mechanisms'], queryFn: () => api<Page<Mech>>('/api/mechanisms/') })
  // every finished structure, not just the newest page
  const jobs = useQuery({ queryKey: ['compute-jobs', 'geometries'], queryFn: () => api<Page<ComputeJob>>('/api/compute-jobs/?geometry=1&page_size=1000') })
  const [id, setId] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [species, setSpecies] = useState<Species[]>([])
  const [cycle, setCycle] = useState(true)
  const [energy, setEnergy] = useEnergyChoice()
  const current = list.data?.results.find((m) => m.id === id)
  useEffect(() => {
    if (current) { setSpecies(current.data.species ?? []); setCycle(current.data.cycle ?? true); setTitle(current.title) }
  }, [current?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const energies = useQuery({
    queryKey: ['mech-energies', id, current?.data],
    queryFn: () => api<Energies>(`/api/mechanisms/${id}/energies/`),
    enabled: !!id,
  })
  const create = useMutation({
    mutationFn: () => post<Mech>('/api/mechanisms/', { title: title || 'Catalytic cycle', data: { species: [], cycle: true } }),
    onSuccess: (m) => { qc.invalidateQueries({ queryKey: ['mechanisms'] }); setId(m.id) },
    onError: notifyError,
  })
  const save = useMutation({
    mutationFn: () => patch<Mech>(`/api/mechanisms/${id}/`, { title, data: { species, cycle } }),
    onSuccess: () => { notifyOk('Profile saved'); qc.invalidateQueries({ queryKey: ['mechanisms'] }); qc.invalidateQueries({ queryKey: ['mech-energies'] }) },
    onError: notifyError,
  })
  const done = (jobs.data?.results ?? []).filter((j) => j.status === 'done' && j.energy_eh != null)
  const jobOptions = done.map((j) => ({
    value: j.id,
    label: j.label || `${j.title || j.smiles || 'structure'} · ${KIND_LABEL[j.kind] ?? j.kind}${j.results?.imaginary === 1 ? ' (TS)' : j.results?.imaginary === 0 ? ' (min)' : ''} · q${j.options?.charge ?? 0} m${j.options?.multiplicity ?? 1}`,
  }))
  const setSp = (i: number, s: Partial<Species>) => setSpecies(species.map((x, k) => (k === i ? { ...x, ...s } : x)))
  const move = (i: number, d: number) => { const n = [...species]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); setSpecies(n) }
  const vals = species.map((s) => {
    const e = energies.data?.species.find((x) => x.id === s.id)
    return e ? pickEnergy(e, energy) : null
  })
  const span = energeticSpan(vals, species.map((s) => s.kind), cycle)
  const tof = span ? (1.380649e-23 * 298.15 / 6.62607015e-34) * Math.exp(-span.span / (1.987204e-3 * 298.15)) : null
  const electronic = energies.data?.species.some((s) => s.electronic_only)

  return (
    <Stack gap="sm">
      <Group gap={6}><IconChartLine size={16} /><Text fw={600}>Mechanism: free-energy profile</Text></Group>
      <Group gap="xs" align="end">
        <Select size="xs" w={260} label="Profile" placeholder="choose or create" data={(list.data?.results ?? []).map((m) => ({ value: m.id, label: m.title }))} value={id} onChange={setId} />
        <TextInput size="xs" label={id ? 'Title' : 'New profile'} placeholder="Pd-catalysed C–N coupling" value={title} onChange={(e) => setTitle(e.target.value)} />
        {!id && <Button size="xs" onClick={() => create.mutate()} loading={create.isPending}>Create</Button>}
        {id && <Button size="xs" leftSection={<IconDeviceFloppy size={14} />} onClick={() => save.mutate()} loading={save.isPending}>Save & recompute</Button>}
      </Group>
      {id && (
        <>
          <Text size="xs" c="dimmed">Each species is a sum of finished calculations (e.g. catalyst + substrate, or intermediate + released product), so every point on the profile has the same atoms. Energies relative to the first species: pick ΔE, ΔE + ZPE, ΔH or ΔG (298.15 K, 1 M), with or without the quasi-harmonic corrections.</Text>
          {species.map((s, i) => (
            <Card key={s.id} withBorder padding="xs">
              <Group gap="xs" wrap="nowrap" align="end">
                <Badge circle color={s.kind === 'ts' ? 'red' : 'dark'}>{i + 1}</Badge>
                <TextInput size="xs" style={{ flex: 1 }} placeholder="label, e.g. Int-2 or TS2-3" value={s.label} onChange={(e) => setSp(i, { label: e.target.value })} />
                <SegmentedControl size="xs" value={s.kind} onChange={(k) => setSp(i, { kind: k as Species['kind'] })} data={[{ value: 'int', label: 'Intermediate' }, { value: 'ts', label: 'TS' }]} />
                <ActionIcon size="sm" variant="subtle" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up"><IconArrowUp size={14} /></ActionIcon>
                <ActionIcon size="sm" variant="subtle" disabled={i === species.length - 1} onClick={() => move(i, 1)} aria-label="Move down"><IconArrowDown size={14} /></ActionIcon>
                <ActionIcon size="sm" variant="subtle" color="red" onClick={() => setSpecies(species.filter((_, k) => k !== i))} aria-label="Remove"><IconTrash size={14} /></ActionIcon>
              </Group>
              <Stack gap={4} mt={6}>
                {s.terms.map((t, k) => (
                  <Group key={k} gap="xs" wrap="nowrap">
                    <NumberInput size="xs" w={70} value={t.coef} step={1} onChange={(x) => setSp(i, { terms: s.terms.map((tt, kk) => (kk === k ? { ...tt, coef: Number(x) || 0 } : tt)) })} aria-label="Coefficient" />
                    <Select size="xs" style={{ flex: 1 }} searchable placeholder="pick a calculation" data={jobOptions} value={t.job || null} onChange={(x) => setSp(i, { terms: s.terms.map((tt, kk) => (kk === k ? { ...tt, job: x ?? '' } : tt)) })} />
                    <ActionIcon size="sm" variant="subtle" color="gray" onClick={() => setSp(i, { terms: s.terms.filter((_, kk) => kk !== k) })} aria-label="Remove term"><IconTrash size={13} /></ActionIcon>
                  </Group>
                ))}
                <Button size="compact-xs" variant="subtle" leftSection={<IconPlus size={12} />} w="fit-content" onClick={() => setSp(i, { terms: [...s.terms, { job: '', coef: 1 }] })}>add a calculation</Button>
              </Stack>
            </Card>
          ))}
          <Group justify="space-between">
            <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={() => setSpecies([...species, { id: crypto.randomUUID(), label: species.length ? `Int-${species.length + 1}` : 'Cat + S', kind: 'int', terms: [{ job: '', coef: 1 }] }])}>Add species</Button>
            <Group gap="md">
              <Switch size="xs" label="Catalytic cycle (last = first after one turnover)" checked={cycle} onChange={(e) => setCycle(e.currentTarget.checked)} />
            </Group>
          </Group>
          <Group justify="flex-end"><EnergyChooser value={energy} onChange={setEnergy} /></Group>
          {species.length > 1 && (
            <Profile
              species={species} values={vals} span={span} axis={axisLabel(energy)} name={title || 'profile'}
              csv={() => energyTable(species.map((s) => ({ ...(energies.data?.species.find((x) => x.id === s.id) ?? { e: null, g: null }), label: s.label, kind: s.kind })))}
            />
          )}
          {electronic && <Alert color="orange" p="xs">Some calculations have no frequencies, so their electronic energy is used: add opt + freq for a consistent ΔG profile.</Alert>}
          {span && (
            <Card withBorder padding="sm" bg="#f5f5f7">
              <Text size="sm">
                Energetic span ({SYMBOL[energy.kind]}) <b>δE = {span.span.toFixed(1)} kcal/mol</b> between <b>{species[span.tdi].label}</b> (TOF-determining intermediate) and <b>{species[span.tdts].label}</b> (TOF-determining TS).
                {cycle && ` ΔG_r per turnover ${span.dGr.toFixed(1)} kcal/mol.`}
              </Text>
              {tof != null && <Text size="xs" c="dimmed" mt={4} ff={MONO}>TOF ≈ {tof.toExponential(2)} s⁻¹ at 298 K (one turnover every {halfLife(1 / tof)})</Text>}
              <Refs ids={['espan', 'eyring']} mt={4} />
              <Text size="10px" c="dimmed" mt={4}>The energetic span model: the rate is set by the highest TS and the lowest intermediate that precedes it (or follows it, plus ΔG_r), not by the single biggest step.</Text>
            </Card>
          )}
        </>
      )}
    </Stack>
  )
}
