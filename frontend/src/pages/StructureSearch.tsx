/** One structure search everywhere: inventory, lab books, screening, plates and your
 * calculations. Exact (same compound), similar (Tanimoto) or contains (substructure). */
import { Alert, Anchor, Badge, Button, Card, Group, Loader, SegmentedControl, SimpleGrid, Slider, Stack, Text, TextInput, Title } from '@mantine/core'
import { IconHexagons, IconPencil, IconSearch } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'

import { api, errorText, post } from '../api/client'
import { useApp } from '../components/context'
import PubChemCard from '../components/PubChemCard'
import { SmilesImage } from '../components/SmilesImage'
import StructureEditorModal from '../components/StructureEditorModal'

type Item = { title: string; subtitle: string; link: string; smiles: string; score: number; exact: boolean; stereo_differs?: boolean }
type Area = { area: string; label: string; count: number; items: Item[] }
type Result = { query: { smiles: string; inchikey: string }; mode: string; total: number; areas: Area[]; resolved: { name: string; cas: string } | null }

const MODES = [
  { value: 'exact', label: 'Exact' },
  { value: 'similar', label: 'Similar' },
  { value: 'substructure', label: 'Contains' },
]

export default function StructureSearch() {
  const { config } = useApp()
  const [params, setParams] = useSearchParams()
  const structure = params.get('structure') ?? ''
  const mode = params.get('mode') ?? 'similar'
  const threshold = Number(params.get('t') ?? 0.6)
  const [text, setText] = useState(structure)
  const [drawing, setDrawing] = useState(false)
  const set = (patch: Record<string, string>) => setParams({ structure, mode, t: String(threshold), ...patch })
  const q = useQuery({
    queryKey: ['structure-search', structure, mode, threshold],
    queryFn: () => api<Result>(`/api/chem/structure-search/?structure=${encodeURIComponent(structure)}&mode=${mode}&threshold=${threshold}`),
    enabled: !!structure,
    retry: false,
  })
  return (
    <Stack gap="lg">
      <div>
        <Title order={1} fz={32}>Structure search</Title>
        <Text c="dimmed">One search through the inventory, lab books, screening campaigns, plates & assays and your calculations (only what you are allowed to see).</Text>
      </div>
      <Card withBorder>
        <form onSubmit={(e) => { e.preventDefault(); if (text.trim()) set({ structure: text.trim() }) }}>
          <Group align="end" gap="xs">
            <TextInput style={{ flex: 1, minWidth: 260 }} label="Structure" placeholder="SMILES, a CAS number or a name, or draw it" value={text} onChange={(e) => setText(e.target.value)} leftSection={<IconHexagons size={16} />} />
            <Button variant="default" leftSection={<IconPencil size={16} />} onClick={() => setDrawing(true)}>Draw</Button>
            <Button type="submit" leftSection={<IconSearch size={16} />} disabled={!text.trim()}>Search</Button>
          </Group>
        </form>
        <Group mt="sm" gap="lg" align="center">
          <SegmentedControl value={mode} onChange={(m) => set({ mode: m })} data={MODES} />
          {mode === 'similar' && (
            <Group gap="xs" style={{ flex: 1, maxWidth: 360 }}>
              <Text size="sm" c="dimmed">Similarity ≥ {Math.round(threshold * 100)} %</Text>
              <Slider style={{ flex: 1 }} min={0.3} max={0.95} step={0.05} value={threshold} onChangeEnd={(t) => set({ t: String(t) })} label={(v) => `${Math.round(v * 100)} %`} />
            </Group>
          )}
          <Text size="xs" c="dimmed">{mode === 'exact' ? 'Same compound (stereo variants shown too).' : mode === 'similar' ? 'Tanimoto similarity of Morgan fingerprints.' : 'Everything that contains the drawn fragment (SMARTS works too).'}</Text>
        </Group>
      </Card>

      {q.isFetching && <Group><Loader size="sm" /><Text c="dimmed">Searching everywhere…</Text></Group>}
      {q.error && <Alert color="red">{errorText(q.error)}</Alert>}
      {q.data && (
        <>
          <Group gap="sm">
            {q.data.query.smiles && <SmilesImage smiles={q.data.query.smiles} width={120} height={80} />}
            <div>
              {q.data.resolved && <Text fw={600}>{q.data.resolved.name}{q.data.resolved.cas ? ` (${q.data.resolved.cas})` : ''}</Text>}
              <Text size="sm" c="dimmed">{q.data.total} match{q.data.total === 1 ? '' : 'es'} in {q.data.areas.filter((a) => a.count).length} area(s)</Text>
            </div>
          </Group>
          {mode !== 'substructure' && !q.data.areas.find((a) => a.area === 'inventory')?.items.some((it) => it.exact) && (
            <PubChemCard query={q.data.query.smiles || structure} smiles={!!q.data.query.smiles} actions={(d) => (
              <Button size="compact-sm" component={Link} to={`/inventory/new?q=${encodeURIComponent(d.cas || d.smiles || d.name)}`}>Add a bottle to the inventory</Button>
            )} />
          )}
          <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
            {q.data.areas.map((a) => (
              <Card key={a.area} withBorder padding="md" style={{ opacity: a.count ? 1 : 0.6 }}>
                <Group justify="space-between" mb="xs">
                  <Text fw={600}>{a.label}</Text>
                  <Badge variant="light" color={a.count ? 'blue' : 'gray'}>{a.count}</Badge>
                </Group>
                {!a.count && <Text size="sm" c="dimmed">Nothing here.</Text>}
                <Stack gap={6}>
                  {a.items.map((it, k) => (
                    <Group key={k} gap="sm" wrap="nowrap" align="center">
                      <SmilesImage smiles={it.smiles} width={70} height={50} />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <Anchor component={Link} to={it.link} size="sm" fw={500} style={{ wordBreak: 'break-word' }}>{it.title}</Anchor>
                        <Text size="xs" c="dimmed">{it.subtitle}</Text>
                      </div>
                      {it.exact
                        ? <Badge size="sm" color={it.stereo_differs ? 'orange' : 'teal'}>{it.stereo_differs ? 'stereo differs' : 'exact'}</Badge>
                        : mode === 'similar' ? <Badge size="sm" variant="outline">{Math.round(it.score * 100)} %</Badge> : null}
                    </Group>
                  ))}
                  {a.count > a.items.length && <Text size="xs" c="dimmed">…and {a.count - a.items.length} more: narrow the search.</Text>}
                </Stack>
              </Card>
            ))}
          </SimpleGrid>
        </>
      )}
      <StructureEditorModal
        opened={drawing}
        onClose={() => setDrawing(false)}
        editorKind={config.structure_editor}
        title="Draw the structure to search"
        submitLabel="Search"
        onSubmit={async (molfile) => {
          setDrawing(false)
          try {
            const r = await post<{ smiles: string }>('/api/chem/analyse/', { structure: molfile })
            setText(r.smiles)
            set({ structure: r.smiles })
          } catch {
            /* nothing drawn */
          }
        }}
      />
    </Stack>
  )
}
