/** Find a property: instant descriptors (RDKit), logP from water vs octanol and isodesmic pKa
 * (GFN2-xTB, ALPB water). */
import { Alert, Badge, Button, Group, Loader, NumberInput, Paper, SegmentedControl, SimpleGrid, Stack, Switch, Text, Tooltip } from '@mantine/core'
import { IconPlayerPlay } from '@tabler/icons-react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { type ReactNode, useState } from 'react'

import { api, post } from '../../api/client'
import { notifyError, notifyOk } from '../../components/pickers'
import { type Locked, lockedBody } from './locked'
import { Refs } from './Refs'
import Viewer3D from './Viewer3D'
import { untilComplete } from './resultState'
import RefineDft from './RefineDft'

const MONO = 'ui-monospace, Menlo, monospace'

export type Site = {
  kind: 'acid' | 'base'; atom: number; label: string; what: string; other_form: string; ref_acid: string | null; ref_base: string | null; ref_pka: number | null
  // carbon acids: DMSO scale, approximate; typical_error from the benchmark, reliable false = not offered
  ch?: boolean; scale?: string; typical_error?: number | null; reliable?: boolean; note?: string
}
type Quick = {
  mw: number; logp_crippen: number; mr_crippen: number; tpsa: number; hbd: number; hba: number; rotatable_bonds: number; rings: number; aromatic_rings: number
  fsp3: number; heavy_atoms: number; charge: number; qed: number | null; lipinski_violations: string[]; veber_ok: boolean; log_s_esol: number; solubility_mg_ml: number
  sa_score: number | null; acid_sites: Site[]
}
type Status = { states: { role: string; status: string; error: string }[]; complete: boolean }

function Tile({ label, value, hint }: { label: ReactNode; value: ReactNode; hint?: ReactNode }) {
  return (
    <Paper p={8} radius="md" bg="#f5f5f7">
      <Text size="10px" c="dimmed">{label}</Text>
      <Text size="sm" fw={700} ff={MONO}>{value}</Text>
      {hint && <Text size="10px" c="dimmed">{hint}</Text>}
    </Paper>
  )
}

export function useDescriptors(molfile?: string) {
  return useQuery({
    queryKey: ['descriptors', molfile],
    queryFn: () => post<Quick>('/api/chem/descriptors/', { structure: molfile }),
    enabled: !!molfile,
    staleTime: Infinity,
  })
}

/** Everything that needs no calculation: computed as soon as there is a structure. */
export function DescriptorsCard({ molfile }: { molfile?: string }) {
  const q = useDescriptors(molfile)
  if (!molfile) return <Text size="sm" c="dimmed">Convert a structure first.</Text>
  if (q.isLoading) return <Loader size="sm" />
  if (q.error) return <Alert color="red" p="xs">{String((q.error as Error).message)}</Alert>
  const d = q.data!
  const sol = d.log_s_esol > -1 ? 'very soluble' : d.log_s_esol > -2 ? 'soluble' : d.log_s_esol > -4 ? 'moderately soluble' : d.log_s_esol > -6 ? 'poorly soluble' : 'insoluble'
  return (
    <Stack gap={6}>
      <Group gap={6} wrap="wrap">
        {d.lipinski_violations.length === 0
          ? <Badge color="teal" variant="light" style={{ textTransform: 'none' }}>Rule of five: passes</Badge>
          : <Badge color="orange" variant="light" style={{ textTransform: 'none' }}>Rule of five: {d.lipinski_violations.join(', ')}</Badge>}
        <Badge color={d.veber_ok ? 'teal' : 'orange'} variant="light" style={{ textTransform: 'none' }}>Veber: {d.veber_ok ? 'passes' : 'fails'} (≤ 10 rotatable bonds, TPSA ≤ 140 Å²)</Badge>
      </Group>
      <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="xs">
        <Tile label="logP (Crippen)" value={d.logp_crippen.toFixed(2)} hint="octanol/water, atom contributions" />
        <Tile label="TPSA" value={`${d.tpsa} Å²`} hint={d.tpsa > 140 ? 'poor membrane permeation' : d.tpsa < 90 ? 'can cross the blood–brain barrier' : ''} />
        <Tile label="Solubility (ESOL)" value={`log S ${d.log_s_esol.toFixed(1)}`} hint={`${sol}, ≈ ${d.solubility_mg_ml < 0.01 ? d.solubility_mg_ml.toExponential(1) : d.solubility_mg_ml.toFixed(2)} mg/mL`} />
        <Tile label="QED drug-likeness" value={d.qed ?? '–'} hint="0 unlike … 1 like a drug" />
        <Tile label="H-bond donors / acceptors" value={`${d.hbd} / ${d.hba}`} />
        <Tile label="Rotatable bonds" value={d.rotatable_bonds} hint={`${d.rings} rings, ${d.aromatic_rings} aromatic`} />
        <Tile label="Fsp³" value={d.fsp3} hint="fraction of sp³ carbons" />
        <Tile label="Molar refractivity" value={d.mr_crippen} hint="m³/mol ×10⁻⁶, polarisability" />
        {d.sa_score != null && <Tile label="Synthetic accessibility" value={d.sa_score} hint="1 easy … 10 hard" />}
        <Tile label="MW" value={d.mw} hint={`${d.heavy_atoms} heavy atoms`} />
      </SimpleGrid>
      <Refs ids={['crippen', 'tpsa', 'esol', 'qed', 'lipinski', 'veber', 'sascore']} />
      <Text size="10px" c="dimmed">From the 2D structure (RDKit), instantly. Crippen logP and ESOL are within about 0.5–1 log unit for ordinary organic molecules; check them with the physics-based logP below for anything unusual.</Text>
    </Stack>
  )
}

type Sterics = {
  sasa: number; vdw_volume: number
  sterimol?: { L: number; B1: number; B5: number; atoms: number; bond: string }
  buried?: { percent_buried: number; radius: number; include_h: boolean; center: string }
}

/** Steric descriptors on the 3D geometry: surface and volume at once; Sterimol of a substituent
 * and the percent buried volume around an atom, picked on the model. */
export function StericsCard({ xyz }: { xyz?: string }) {
  const [mode, setMode] = useState<'sterimol' | 'buried'>('sterimol')
  const [sel, setSel] = useState<number[]>([])
  const [center, setCenter] = useState<number | null>(null)
  const [radius, setRadius] = useState(3.5)
  const [withH, setWithH] = useState(false)
  const pair = mode === 'sterimol' && sel.length === 2 ? sel : null
  const q = useQuery({
    queryKey: ['sterics', xyz, pair, center, radius, withH],
    queryFn: () => post<Sterics>('/api/chem/sterics/', { xyz, ...(pair ? { sterimol: pair } : {}), ...(center != null ? { center, radius, include_h: withH } : {}) }),
    enabled: !!xyz,
    staleTime: Infinity,
    placeholderData: (prev) => prev,
  })
  if (!xyz) return <Text size="sm" c="dimmed">Convert a structure first.</Text>
  const pick = (i: number) => {
    if (mode === 'buried') { setCenter(center === i ? null : i); return }
    setSel(sel.length >= 2 ? [i] : sel.includes(i) ? sel.filter((x) => x !== i) : [...sel, i])
  }
  const d = q.data
  return (
    <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm">
      <Viewer3D xyz={xyz} labels highlight={mode === 'buried' ? (center != null ? [center] : []) : sel} onPick={pick} height={280} />
      <Stack gap={6}>
        <SegmentedControl size="xs" value={mode} onChange={(v) => setMode(v as 'sterimol' | 'buried')} data={[{ value: 'sterimol', label: 'Sterimol (a substituent)' }, { value: 'buried', label: '% buried volume (around an atom)' }]} />
        <Text size="xs" c="dimmed">
          {mode === 'sterimol'
            ? <>Click the atom the substituent hangs on (or the H it replaces), then the substituent's first atom.{sel.length === 1 ? ' Now its first atom.' : ''}</>
            : <>Click the centre: a metal, or the reactive atom of a catalyst or ligand (for a ligand without its metal, the values are larger than SambVca's with the metal in place).</>}
        </Text>
        {mode === 'buried' && (
          <Group gap="xs" align="end">
            <NumberInput size="xs" w={110} label="Sphere radius (Å)" min={2} max={6} step={0.5} decimalScale={1} value={radius} onChange={(v) => setRadius(Number(v) || 3.5)} />
            <Switch size="xs" label="Include hydrogens" checked={withH} onChange={(e) => setWithH(e.currentTarget.checked)} />
          </Group>
        )}
        {q.error && <Alert color="red" p="xs">{String((q.error as Error).message)}</Alert>}
        {d && (
          <SimpleGrid cols={{ base: 2, sm: 3 }} spacing="xs">
            {d.sterimol && pair && <>
              <Tile label={`Sterimol L (${d.sterimol.bond})`} value={`${d.sterimol.L.toFixed(2)} Å`} hint="length along the bond" />
              <Tile label="Sterimol B1" value={`${d.sterimol.B1.toFixed(2)} Å`} hint="narrowest width" />
              <Tile label="Sterimol B5" value={`${d.sterimol.B5.toFixed(2)} Å`} hint={`widest width, ${d.sterimol.atoms} atoms`} />
            </>}
            {d.buried && center != null && <Tile label={`% buried volume (${d.buried.center})`} value={`${d.buried.percent_buried.toFixed(1)} %`} hint={`${d.buried.radius} Å sphere${d.buried.include_h ? ', with H' : ', without H'}`} />}
            <Tile label="Solvent-accessible surface" value={`${d.sasa} Å²`} hint="probe 1.4 Å" />
            <Tile label="van der Waals volume" value={`${d.vdw_volume} Å³`} />
          </SimpleGrid>
        )}
        <Refs ids={['sterimol', 'buriedVolume']} />
        <Text size="10px" c="dimmed">On this 3D geometry (one conformer): optimise it, or use a calculation's geometry, before comparing. Bondi radii; Sterimol values differ from Verloop's CPK tables by about 0.1–0.3 Å; %Vbur uses Bondi × 1.17, as SambVca.</Text>
      </Stack>
    </SimpleGrid>
  )
}

/** logP from the molecule optimised in water and in octanol (GFN2-xTB, ALPB). */
export function LogpCard({ molfile, charge, mult, locked }: { molfile?: string; charge: number; mult: number; locked?: Locked | null }) {
  const [wf, setWf] = useState<string | null>(null)
  const quick = useDescriptors(molfile)
  const run = useMutation({
    mutationFn: () => post<{ workflow: string }>('/api/chem/logp/', { structure: molfile, charge, multiplicity: mult, ...lockedBody(locked) }),
    onSuccess: (r) => { setWf(r.workflow); notifyOk('logP started: two optimisations, a minute or two') },
    onError: notifyError,
  })
  const res = useQuery({
    queryKey: ['logp', wf],
    queryFn: () => api<Status & { logp?: number; dg_transfer_kcal?: number }>(`/api/chem/logp/${wf}/`),
    enabled: !!wf,
    refetchInterval: untilComplete(5000),
  })
  const d = res.data
  return (
    <Stack gap={6}>
      <Text size="sm">The molecule optimised in water and in octanol with GFN2-xTB (ALPB): logP = ΔG(water → octanol) / (−RT ln 10). Works where atom contributions fail (ions, unusual groups, intramolecular H-bonds).</Text>
      <Group gap="xs">
        <Button size="xs" leftSection={<IconPlayerPlay size={14} />} disabled={!molfile} loading={run.isPending} onClick={() => run.mutate()}>Compute logP</Button>
        {quick.data && <Text size="xs" c="dimmed">Crippen estimate: {quick.data.logp_crippen.toFixed(2)}</Text>}
      </Group>
      {wf && !d?.complete && <Group gap="xs"><Loader size="xs" /><Text size="xs" c="dimmed">Optimising in water, then in octanol…</Text></Group>}
      {d?.logp != null && (
        <SimpleGrid cols={{ base: 2, sm: 3 }} spacing="xs">
          <Tile label="logP (xtb, water/octanol)" value={d.logp.toFixed(2)} hint={quick.data ? `Crippen ${quick.data.logp_crippen.toFixed(2)}` : ''} />
          <Tile label="ΔG transfer water → octanol" value={`${d.dg_transfer_kcal?.toFixed(2)} kcal/mol`} />
        </SimpleGrid>
      )}
      {d?.states.filter((s) => s.status === 'failed').map((s) => <Alert key={s.role} color="red" p="xs">{s.role}: {s.error}</Alert>)}
      <Refs ids={['gfn2', 'alpb']} />
      <Text size="10px" c="dimmed">ALPB uses dry octanol and no conformer search: expect about one log unit of error, more for zwitterions and strong H-bond donors. Neutral molecules give logP; for an ion this is the ion's own partition (log D needs the pKa).</Text>
    </Stack>
  )
}

/** Isodesmic pKa against a reference acid of the same kind (GFN2-xTB, ALPB water). */
export function PkaCard({ molfile, charge, mult, locked }: { molfile?: string; charge: number; mult: number; locked?: Locked | null }) {
  const quick = useDescriptors(molfile)
  const [site, setSite] = useState<Site | null>(null)
  const [wf, setWf] = useState<string | null>(null)
  const run = useMutation({
    mutationFn: (s: Site) => post<{ workflow: string }>('/api/chem/pka/', { structure: molfile, atom: s.atom, kind: s.kind, charge, multiplicity: mult, ...lockedBody(locked) }),
    onSuccess: (r) => { setWf(r.workflow); notifyOk('pKa started: four optimisations with frequencies, a few minutes') },
    onError: notifyError,
  })
  const res = useQuery({
    queryKey: ['pka', wf],
    queryFn: () => api<Status & { pka?: number; dg_kcal?: number; site: Site; warning?: string }>(`/api/chem/pka/${wf}/`),
    enabled: !!wf,
    refetchInterval: untilComplete(5000),
  })
  const all = quick.data?.acid_sites ?? []
  const sites = all.filter((s) => !s.ch)
  const chSites = all.filter((s) => s.ch)
  const d = res.data
  const ch = !!(d?.site ?? site)?.ch
  return (
    <Stack gap={6}>
      <Text size="sm">Pick a site: the molecule and its other protonation state are compared with a reference of the same kind and known pKa (HA + Ref⁻ → A⁻ + HRef), every species optimised with frequencies in water.</Text>
      {quick.isLoading && <Loader size="xs" />}
      {quick.data && !sites.length && <Text size="sm" c="dimmed">No acidic proton or basic atom of a kind this recipe knows (carboxylic acids, phenols, thiols, alcohols, ammonium and pyridinium ions; amines, anilines, pyridine-type N).</Text>}
      <Group gap={6} wrap="wrap">
        {sites.map((s) => (
          <Button key={`${s.kind}${s.atom}`} size="compact-sm" variant={site === s ? 'filled' : 'light'} color={s.kind === 'acid' ? 'red' : 'blue'} onClick={() => setSite(s)}>
            {s.label} · {s.what} ({s.kind === 'acid' ? 'gives H⁺' : 'takes H⁺'})
          </Button>
        ))}
      </Group>
      {site && (
        <Text size="xs" c="dimmed">
          {site.kind === 'acid' ? 'Conjugate base' : 'Conjugate acid'}: <Text span ff={MONO} size="xs">{site.other_form}</Text> · reference: <Text span ff={MONO} size="xs">{site.ref_acid}</Text> (pKa {site.ref_pka})
        </Text>
      )}
      {chSites.length > 0 && (
        <>
          <Text size="xs" fw={600} mt={4}>C–H acids (approximate, pKa in DMSO)</Text>
          <Group gap={6} wrap="wrap">
            {chSites.map((s) => (
              <Tooltip key={`ch${s.atom}`} label={s.reliable ? `typical error ±${s.typical_error} pKa units for this class (benchmark in the docs)` : s.note} multiline maw={320}>
                <Button size="compact-sm" variant={site === s ? 'filled' : 'light'} color="grape" disabled={!s.reliable} onClick={() => setSite(s)}>
                  {s.label} · {s.what}{s.reliable ? '' : ' (not offered)'}
                </Button>
              </Tooltip>
            ))}
          </Group>
          {chSites.filter((s) => !s.reliable).map((s) => <Text key={`n${s.atom}`} size="xs" c="orange">{s.label}: {s.note}</Text>)}
        </>
      )}
      {site?.ch && <Text size="xs" c="dimmed">Carbon acid: compared with {site.ref_acid} (pKa {site.ref_pka} in DMSO, Bordwell), every species in DMSO (ALPB) after a conformer search; eight calculations, several minutes. Approximate: about ±{site.typical_error} pKa units for this class.</Text>}
      <Group gap="xs">
        <Button size="xs" leftSection={<IconPlayerPlay size={14} />} disabled={!site || !molfile} loading={run.isPending} onClick={() => site && run.mutate(site)}>Compute pKa</Button>
      </Group>
      {wf && !d?.complete && <Group gap="xs"><Loader size="xs" /><Text size="xs" c="dimmed">{ch ? 'Conformer searches, then optimisations with frequencies in DMSO…' : 'Four optimisations with frequencies in water…'}</Text></Group>}
      {d?.pka != null && (
        <SimpleGrid cols={{ base: 2, sm: 3 }} spacing="xs">
          <Tile label={d.site.ch ? `pKa in DMSO, approximate (${d.site.label}, ${d.site.what})` : d.site.kind === 'acid' ? `pKa (${d.site.label}, ${d.site.what})` : `pKaH (${d.site.label}, ${d.site.what})`} value={d.site.ch ? `${d.pka.toFixed(1)} ± ${d.site.typical_error}` : d.pka.toFixed(1)} hint={`reference ${d.site.ref_acid}: ${d.site.ref_pka}${d.site.ch ? ' (DMSO)' : ''}`} />
          <Tile label="ΔG of the exchange" value={`${d.dg_kcal?.toFixed(2)} kcal/mol`} hint="1.36 kcal/mol = 1 pKa unit" />
        </SimpleGrid>
      )}
      {d?.warning && <Alert color="orange" p="xs">{d.warning}</Alert>}
      {wf && d?.pka != null && <RefineDft workflow={wf} ready={!!d.complete} />}
      {d?.states.filter((s) => s.status === 'failed').map((s) => <Alert key={s.role} color="red" p="xs">{s.role}: {s.error}</Alert>)}
      <Refs ids={ch ? ['pkaIsodesmic', 'bordwell', 'gfn2', 'alpb'] : ['pkaIsodesmic', 'gfn2', 'alpb']} />
      <Text size="10px" c="dimmed">Errors of the method cancel against a matched reference: tested here within 0.2–0.7 units for benzoic acid, p-cresol, 3-picoline and ethylamine, but several units off for formic acid and nitro compounds (flagged). One conformer per species; zwitterions and multiple sites interact (each site is computed on its own).</Text>
    </Stack>
  )
}
