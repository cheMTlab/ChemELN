/** Find a property: instant descriptors (RDKit), logP from water vs octanol and isodesmic pKa
 * (GFN2-xTB, ALPB water). */
import { Alert, Badge, Button, Group, Loader, Paper, SimpleGrid, Stack, Text } from '@mantine/core'
import { IconPlayerPlay } from '@tabler/icons-react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { type ReactNode, useState } from 'react'

import { api, post } from '../../api/client'
import { notifyError, notifyOk } from '../../components/pickers'
import { type Locked, lockedBody } from './locked'
import { Refs } from './Refs'
import { untilComplete } from './resultState'

const MONO = 'ui-monospace, Menlo, monospace'

export type Site = { kind: 'acid' | 'base'; atom: number; label: string; what: string; other_form: string; ref_acid: string; ref_base: string; ref_pka: number }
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
  const sites = quick.data?.acid_sites ?? []
  const d = res.data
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
      <Group gap="xs">
        <Button size="xs" leftSection={<IconPlayerPlay size={14} />} disabled={!site || !molfile} loading={run.isPending} onClick={() => site && run.mutate(site)}>Compute pKa</Button>
      </Group>
      {wf && !d?.complete && <Group gap="xs"><Loader size="xs" /><Text size="xs" c="dimmed">Four optimisations with frequencies in water…</Text></Group>}
      {d?.pka != null && (
        <SimpleGrid cols={{ base: 2, sm: 3 }} spacing="xs">
          <Tile label={d.site.kind === 'acid' ? `pKa (${d.site.label}, ${d.site.what})` : `pKaH (${d.site.label}, ${d.site.what})`} value={d.pka.toFixed(1)} hint={`reference ${d.site.ref_acid}: ${d.site.ref_pka}`} />
          <Tile label="ΔG of the exchange" value={`${d.dg_kcal?.toFixed(2)} kcal/mol`} hint="1.36 kcal/mol = 1 pKa unit" />
        </SimpleGrid>
      )}
      {d?.warning && <Alert color="orange" p="xs">{d.warning}</Alert>}
      {d?.states.filter((s) => s.status === 'failed').map((s) => <Alert key={s.role} color="red" p="xs">{s.role}: {s.error}</Alert>)}
      <Refs ids={['pkaIsodesmic', 'gfn2', 'alpb']} />
      <Text size="10px" c="dimmed">Errors of the method cancel against a matched reference: tested here within 0.2–0.7 units for benzoic acid, p-cresol, 3-picoline and ethylamine, but several units off for formic acid and nitro compounds (flagged). One conformer per species; zwitterions and multiple sites interact (each site is computed on its own).</Text>
    </Stack>
  )
}
