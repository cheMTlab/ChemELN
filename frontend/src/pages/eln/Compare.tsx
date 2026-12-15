/** Experiments side by side: conditions, reagents and outcomes, with the differences highlighted. */
import { Anchor, Badge, Box, Card, Group, Loader, Rating, Stack, Table, Text, Title } from '@mantine/core'
import { useQueries } from '@tanstack/react-query'
import { type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'

import { api } from '../../api/client'
import type { Component, Experiment } from '../../api/modules'
import { ReactionScheme } from '../../components/SmilesImage'
import { StatusDot, statusWord } from './status'

const MONO = 'ui-monospace, Menlo, monospace'
const sig = (x: number | null | undefined, n = 3) => (x === null || x === undefined ? '' : String(Number(x.toPrecision(n))))
const DIFF = '#fff6d6'

const keyOf = (c: Component) => c.compound ?? c.name.trim().toLowerCase()

function finalProduct(e: Experiment) {
  const n = 1 + (e.steps?.length ?? 0)
  return e.components.find((c) => c.role === 'product' && c.step === n)
}
function concentration(e: Experiment) {
  const rows = e.components.filter((c) => c.step === 1)
  const lim = rows.find((c) => c.is_limiting)
  const vol = rows.filter((c) => c.role === 'solvent').reduce((s, c) => s + (c.volume_ml ?? 0), 0)
  return lim?.mmol && vol ? `${sig(lim.mmol / vol)} M` : ''
}
function amount(c: Component | undefined) {
  if (!c) return ''
  if (c.role === 'solvent') return c.volume_ml ? `${sig(c.volume_ml)} mL` : '✓'
  const eq = c.equivalents !== null ? `${sig(c.equivalents)} eq` : ''
  return [eq, c.mass_mg ? `${sig(c.mass_mg)} mg` : c.volume_ml ? `${sig(c.volume_ml)} mL` : ''].filter(Boolean).join(' · ')
}

function Row({ label, values, render }: { label: string; values: string[]; render?: (v: string, i: number) => ReactNode }) {
  const differ = new Set(values.map((v) => v.trim().toLowerCase())).size > 1
  return (
    <Table.Tr>
      <Table.Th style={{ whiteSpace: 'nowrap', textTransform: 'none', fontSize: 12, verticalAlign: 'top' }}>{label}</Table.Th>
      {values.map((v, i) => (
        <Table.Td key={i} style={{ background: differ ? DIFF : undefined, verticalAlign: 'top' }}>
          {render ? render(v, i) : <Text size="sm" ff={/\d/.test(v) ? MONO : undefined} style={{ wordBreak: 'break-word' }}>{v || '—'}</Text>}
        </Table.Td>
      ))}
    </Table.Tr>
  )
}

export default function Compare() {
  const [sp] = useSearchParams()
  const ids = (sp.get('ids') ?? '').split(',').filter(Boolean).slice(0, 6)
  const qs = useQueries({ queries: ids.map((id) => ({ queryKey: ['experiment', id], queryFn: () => api<Experiment>(`/api/experiments/${id}/`) })) })
  if (ids.length < 2) return <Text>Choose two or more experiments in the lab notebook and press “Compare”.</Text>
  if (qs.some((q) => q.isPending)) return <Group justify="center" p="xl"><Loader /></Group>
  const exps = qs.map((q) => q.data).filter(Boolean) as Experiment[]

  // every reagent that appears in any of the experiments (step 1, not products), in a stable order
  const keys: { key: string; name: string; role: string }[] = []
  for (const e of exps)
    for (const c of e.components.filter((x) => x.step === 1 && x.role !== 'product'))
      if (!keys.some((k) => k.key === keyOf(c))) keys.push({ key: keyOf(c), name: c.name, role: c.role })
  const order: Record<string, number> = { reactant: 0, catalyst: 1, reagent: 2, solvent: 3 }
  keys.sort((a, b) => (order[a.role] ?? 9) - (order[b.role] ?? 9))
  const yields = exps.map((e) => finalProduct(e)?.yield_percent ?? null)
  const bestYield = Math.max(...yields.map((y) => y ?? -1))

  return (
    <Stack>
      <div>
        <Title order={1} fz={30}>Compare experiments</Title>
        <Text c="dimmed">Highlighted rows differ between the experiments; that is usually where the answer is.</Text>
      </div>
      <Card padding={0}>
        <Table.ScrollContainer minWidth={260 + exps.length * 240}>
          <Table verticalSpacing={8} horizontalSpacing="md" withColumnBorders>
            <Table.Thead>
              <Table.Tr>
                <Table.Th w={170} />
                {exps.map((e) => (
                  <Table.Th key={e.id} style={{ textTransform: 'none', verticalAlign: 'top' }}>
                    <Anchor component={Link} to={`/eln/${e.id}`} ff={MONO} fw={700}>{e.code}</Anchor>
                    <Text size="sm" fw={600} c="dark" style={{ wordBreak: 'break-word' }}>{e.title}</Text>
                    <Text size="xs" c="dimmed" fw={400}>{e.owner_name} · {new Date(e.created_at).toLocaleDateString()}</Text>
                  </Table.Th>
                ))}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              <Table.Tr>
                <Table.Th style={{ textTransform: 'none', fontSize: 12 }}>Scheme</Table.Th>
                {exps.map((e) => <Table.Td key={e.id}>{e.reaction_smiles ? <Box maw={300}><ReactionScheme smiles={e.reaction_smiles} /></Box> : <Text size="sm" c="dimmed">—</Text>}</Table.Td>)}
              </Table.Tr>
              <Row label="Yield" values={yields.map((y) => (y === null ? '' : `${sig(y)} %`))} render={(v, i) => (
                <Group gap={6}>
                  <Text fz={22} fw={700} c={yields[i] === null ? 'dimmed' : (yields[i] ?? 0) >= 70 ? 'teal' : (yields[i] ?? 0) >= 40 ? 'orange' : 'red'}>{v || '—'}</Text>
                  {yields[i] !== null && yields[i] === bestYield && exps.length > 1 && <Badge color="yellow" variant="light">best</Badge>}
                </Group>
              )} />
              <Row label="Isolated" values={exps.map((e) => { const p = finalProduct(e); return p?.actual_mass_mg ? `${sig(p.actual_mass_mg)} mg` : '' })} />
              <Row label="Outcome" values={exps.map((e) => String(e.rating ?? ''))} render={(v) => (v ? <Rating value={Number(v)} readOnly size="sm" /> : <Text size="sm" c="dimmed">—</Text>)} />
              <Row label="Reaction type" values={exps.map((e) => e.reaction_type ?? '')} />
              <Row label="Status" values={exps.map((e) => statusWord(e))} render={(_v, i) => <StatusDot e={exps[i]} />} />
              <Row label="Scale" values={exps.map((e) => { const l = e.components.find((c) => c.is_limiting && c.step === 1); return l?.mmol ? `${sig(l.mmol)} mmol` : '' })} />
              <Row label="Temperature" values={exps.map((e) => e.temperature)} />
              <Row label="Time" values={exps.map((e) => e.duration)} />
              <Row label="Solvent" values={exps.map((e) => e.solvent || e.components.filter((c) => c.step === 1 && c.role === 'solvent').map((c) => c.name).join(' / '))} />
              <Row label="Concentration" values={exps.map(concentration)} />
              <Row label="Atmosphere" values={exps.map((e) => e.atmosphere)} />
              {keys.map((k) => (
                <Row
                  key={k.key}
                  label={`${k.name}`}
                  values={exps.map((e) => amount(e.components.find((c) => c.step === 1 && c.role !== 'product' && keyOf(c) === k.key)))}
                  render={(v) => <Text size="sm" ff={MONO} c={v ? undefined : 'dimmed'}>{v || 'not used'}</Text>}
                />
              ))}
              <Row label="Characterisation" values={exps.map((e) => { const c = finalProduct(e)?.characterization ?? {}; return ['nmr_1h', 'nmr_13c', 'hrms_found', 'ir', 'mp'].filter((k) => c[k]).map((k) => ({ nmr_1h: '¹H', nmr_13c: '¹³C', hrms_found: 'HRMS', ir: 'IR', mp: 'mp' })[k]).join(' ') })} />
              <Row label="Observations" values={exps.map((e) => e.observations)} render={(v) => <Text size="xs" style={{ whiteSpace: 'pre-wrap' }}>{v || '—'}</Text>} />
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      </Card>
    </Stack>
  )
}
