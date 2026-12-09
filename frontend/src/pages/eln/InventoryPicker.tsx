/** Pick reagents straight from the inventory: search bottles by name, CAS, barcode or by a
 * drawn structure (similar or contains), see where each one is and how much is left, and add it
 * to the reaction (or link it to a row that has no bottle yet). */
import { ActionIcon, Alert, Anchor, Badge, Box, Button, Card, Group, Loader, Modal, NumberInput, ScrollArea, SegmentedControl, Select, Slider, Stack, Switch, Text, TextInput, Tooltip } from '@mantine/core'
import { useDebouncedValue } from '@mantine/hooks'
import { IconCheck, IconFlask, IconHexagons, IconMapPin, IconPencil, IconPlus, IconSearch, IconX } from '@tabler/icons-react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { api, post } from '../../api/client'
import type { ComponentRole } from '../../api/modules'
import type { Container, Page, PubChemResult } from '../../api/types'
import { useApp } from '../../components/context'
import { notifyError } from '../../components/pickers'
import PubChemCard from '../../components/PubChemCard'
import { SmilesImage } from '../../components/SmilesImage'
import StructureEditorModal from '../../components/StructureEditorModal'

type Hit = Container & { similarity?: number }

const ROLES = [
  { value: 'reactant', label: 'Starting material' },
  { value: 'reagent', label: 'Reagent' },
  { value: 'catalyst', label: 'Catalyst' },
  { value: 'solvent', label: 'Solvent' },
]
/** Bottles one can take now (in use by someone is shown, with who). */
const USABLE = 'available,almost_finished_auto,almost_finished,in_use,borrowed'
const defaultEq = (r: ComponentRole) => (r === 'solvent' ? '' : r === 'catalyst' ? 0.05 : 1)

type Props = {
  opened: boolean
  onClose: () => void
  /** add: new rows in this experiment/step; link: give the chosen bottle to `onPick`. */
  mode: 'add' | 'link'
  experimentId?: string
  step?: number
  role?: ComponentRole
  /** Start with a structure search for this compound (link mode). */
  smiles?: string
  name?: string
  onPick?: (container: Container) => void
  onAdded?: () => void
  /** "Not in the inventory": open the plain add dialog instead. */
  onWithoutBottle?: () => void
}

export default function InventoryPicker({ opened, onClose, mode, experimentId, step = 1, role = 'reagent', smiles = '', name = '', onPick, onAdded, onWithoutBottle }: Props) {
  const { config } = useApp()
  const [text, setText] = useState('')
  const [structure, setStructure] = useState('') // SMILES or a molfile
  const [structSmiles, setStructSmiles] = useState('')
  const [how, setHow] = useState<'similar' | 'substructure'>('similar')
  const [threshold, setThreshold] = useState(0.6)
  const [all, setAll] = useState(false)
  const [drawing, setDrawing] = useState(false)
  const [r, setR] = useState<ComponentRole>(role)
  const [eq, setEq] = useState<number | ''>(defaultEq(role))
  const [added, setAdded] = useState<Record<string, boolean>>({})
  const [q] = useDebouncedValue(text.trim(), 250)

  // each opening starts from what the caller knows
  useEffect(() => {
    if (!opened) return
    setR(role); setEq(defaultEq(role)); setAdded({}); setAll(false); setHow('similar'); setThreshold(0.6)
    setText(smiles ? '' : name)
    setStructure(smiles); setStructSmiles(smiles)
  }, [opened]) // eslint-disable-line react-hooks/exhaustive-deps

  const hits = useQuery({
    queryKey: ['inventory-picker', q, structure, how, threshold, all],
    enabled: opened && (!!q || !!structure),
    retry: false,
    queryFn: async () => {
      const p = new URLSearchParams()
      if (!all) p.set('status', USABLE)
      if (q) p.set('q', q)
      if (structure) { p.set(how, structure); if (how === 'similar') p.set('threshold', String(threshold)) }
      const main = api<Page<Hit>>(`/api/containers/?${p}`)
      // a barcode or label code typed in: that exact bottle as well
      const code = !structure && /^\S{4,}$/.test(q)
        ? Promise.all([
          api<Page<Hit>>(`/api/containers/?barcode=${encodeURIComponent(q)}`).catch(() => null),
          api<Page<Hit>>(`/api/containers/?label_code=${encodeURIComponent(q)}`).catch(() => null),
        ])
        : Promise.resolve([null, null])
      const [m, [b, l]] = await Promise.all([main, code])
      const out: Hit[] = [...(b?.results ?? []), ...(l?.results ?? [])]
      for (const h of m.results) if (!out.some((x) => x.id === h.id)) out.push(h)
      return { items: out, more: m.count > m.results.length ? m.count - m.results.length : 0 }
    },
  })

  const add = useMutation({
    mutationFn: (c: Hit) => post('/api/reaction-components/', { experiment: experimentId, step, role: r, container: c.id, compound: null, name: '', smiles: '', equivalents: eq === '' ? null : eq }),
    onSuccess: (_d, c) => { setAdded((x) => ({ ...x, [c.id]: true })); onAdded?.() },
    onError: notifyError,
  })

  // not in the inventory: a row filled in from PubChem (name, structure, molar mass, density)
  const addPubChem = useMutation({
    mutationFn: (d: PubChemResult) => post('/api/reaction-components/', { experiment: experimentId, step, role: r, container: null, compound: d.existing_id, name: d.name, smiles: d.smiles, mw: d.mw, density: d.density ?? null, equivalents: eq === '' ? null : eq }),
    onSuccess: (_x, d) => { setAdded((x) => ({ ...x, [`cid-${d.pubchem_cid}`]: true })); onAdded?.() },
    onError: notifyError,
  })

  const useDrawing = async (mol: string) => {
    setDrawing(false)
    setStructure(mol)
    setText('')
    try { setStructSmiles((await post<{ smiles: string }>('/api/chem/analyse/', { structure: mol })).smiles) } catch { setStructSmiles('') }
  }

  const list = hits.data?.items ?? []
  const pick = (c: Hit) => {
    if (mode === 'link') { onPick?.(c); onClose() } else add.mutate(c)
  }

  return (
    <Modal opened={opened} onClose={onClose} size="xl" title={mode === 'add' ? `Add from the inventory · step ${step}` : `Pick a bottle${name ? ` for ${name}` : ''}`}>
      <Stack gap="sm">
        <Group align="end" gap="xs" wrap="nowrap">
          <TextInput
            style={{ flex: 1 }}
            label="Search the inventory"
            placeholder="Name, CAS, formula, barcode or label code"
            leftSection={<IconSearch size={16} />}
            value={text}
            onChange={(e) => setText(e.currentTarget.value)}
            data-autofocus
          />
          <Button variant={structure ? 'light' : 'default'} leftSection={<IconPencil size={16} />} onClick={() => setDrawing(true)}>
            {structure ? 'Edit structure' : 'Search by structure'}
          </Button>
        </Group>

        {structure && (
          <Card withBorder padding="xs" radius="md">
            <Group gap="md" wrap="wrap">
              <Box className="ct-structure" p={2} style={{ display: 'grid', placeItems: 'center' }}>
                {structSmiles ? <SmilesImage smiles={structSmiles} width={96} height={64} /> : <IconHexagons size={28} color="#aeaeb2" />}
              </Box>
              <Stack gap={6} style={{ flex: 1, minWidth: 220 }}>
                <SegmentedControl size="xs" value={how} onChange={(v) => setHow(v as typeof how)} data={[{ value: 'similar', label: 'Same or similar' }, { value: 'substructure', label: 'Contains this' }]} />
                {how === 'similar' ? (
                  <Group gap="xs">
                    <Text size="xs" c="dimmed" w={110}>similarity ≥ {Math.round(threshold * 100)} %</Text>
                    <Slider style={{ flex: 1 }} size="sm" min={0.3} max={1} step={0.05} value={threshold} onChange={setThreshold} label={(v) => `${Math.round(v * 100)} %`} />
                  </Group>
                ) : <Text size="xs" c="dimmed">Every bottle whose compound contains the drawn fragment.</Text>}
              </Stack>
              <Tooltip label="Clear the structure"><ActionIcon variant="subtle" color="gray" onClick={() => { setStructure(''); setStructSmiles('') }} aria-label="Clear the structure"><IconX size={16} /></ActionIcon></Tooltip>
            </Group>
          </Card>
        )}

        <Group justify="space-between" gap="sm">
          {mode === 'add' ? (
            <Group gap="xs" align="end">
              <Select size="xs" w={170} label="Add as" data={ROLES} value={r} allowDeselect={false} onChange={(x) => { if (x) { setR(x as ComponentRole); setEq(defaultEq(x as ComponentRole)) } }} />
              {r !== 'solvent' && <NumberInput size="xs" w={110} label="Equivalents" min={0} decimalScale={4} value={eq} onChange={(x) => setEq(x === '' ? '' : Number(x))} />}
            </Group>
          ) : <span />}
          <Switch size="xs" label="Also empty and finished bottles" checked={all} onChange={(e) => setAll(e.currentTarget.checked)} />
        </Group>

        <ScrollArea.Autosize mah="min(56vh, 560px)" type="auto" offsetScrollbars>
          <Stack gap={6}>
            {!q && !structure && <Text size="sm" c="dimmed" ta="center" py="lg">Type a name, CAS or barcode, or draw a structure.</Text>}
            {hits.isFetching && !list.length && <Group justify="center" py="lg"><Loader size="sm" /><Text size="sm" c="dimmed">Searching the inventory…</Text></Group>}
            {hits.error && <Alert color="red" p="xs">{(hits.error as Error).message}</Alert>}
            {hits.data && !list.length && (
              <Text size="sm" c="dimmed" ta="center" py="lg">
                No bottle found{!all ? ' that can be used now' : ''}.{' '}
                {!all && <Anchor size="sm" onClick={() => setAll(true)}>Include empty and finished ones</Anchor>}
              </Text>
            )}
            {hits.data && !list.length && (
              <PubChemCard query={structSmiles || (structure ? '' : q)} smiles={!!structSmiles} actions={(d) => (
                <>
                  {mode === 'add' && (
                    <Button size="compact-sm" loading={addPubChem.isPending} disabled={!!added[`cid-${d.pubchem_cid}`]} color={added[`cid-${d.pubchem_cid}`] ? 'teal' : 'blue'}
                      leftSection={added[`cid-${d.pubchem_cid}`] ? <IconCheck size={14} /> : <IconPlus size={14} />} onClick={() => addPubChem.mutate(d)}>
                      {added[`cid-${d.pubchem_cid}`] ? 'Added' : 'Add to the reaction (no bottle)'}
                    </Button>
                  )}
                  <Button size="compact-sm" variant="light" component="a" href={`/inventory/new?q=${encodeURIComponent(d.cas || d.smiles || d.name)}`} target="_blank" rel="noreferrer">Register a bottle of it</Button>
                </>
              )} />
            )}
            {list.map((c) => <Row key={c.id} c={c} done={!!added[c.id]} busy={add.isPending && add.variables?.id === c.id} action={mode === 'add' ? 'Add' : 'Use this bottle'} onPick={() => pick(c)} />)}
            {!!hits.data?.more && <Text size="xs" c="dimmed" ta="center">{hits.data.more} more: narrow the search to see them.</Text>}
          </Stack>
        </ScrollArea.Autosize>

        <Group justify="space-between">
          {onWithoutBottle ? <Anchor size="sm" onClick={() => { onClose(); onWithoutBottle() }}>Not in the inventory? Add it without a bottle</Anchor> : <span />}
          <Button variant="default" onClick={onClose}>{Object.keys(added).length ? `Done (${Object.keys(added).length} added)` : 'Close'}</Button>
        </Group>
      </Stack>
      <StructureEditorModal opened={drawing} onClose={() => setDrawing(false)} onSubmit={useDrawing} editorKind={config.structure_editor} initialMolfile={structure && structure.includes('\n') ? structure : undefined} title="Draw the structure to look for" submitLabel="Search" />
    </Modal>
  )
}

function Row({ c, done, busy, action, onPick }: { c: Hit; done: boolean; busy: boolean; action: string; onPick: () => void }) {
  const d = c.compound_detail
  const usable = !['empty', 'finished', 'missing', 'disposed'].includes(c.status)
  const place = [c.location_path, c.compartment].filter(Boolean).join(' · ')
  return (
    <Card withBorder padding="xs" radius="md" style={{ opacity: usable ? 1 : 0.6 }}>
      <Group gap="sm" wrap="nowrap" align="center">
        <Box className="ct-structure" w={76} h={56} p={2} style={{ flexShrink: 0, display: 'grid', placeItems: 'center' }}>
          {d.smiles ? <SmilesImage smiles={d.smiles} width={72} height={52} /> : <IconFlask size={22} color="#aeaeb2" />}
        </Box>
        <Box style={{ flex: 1, minWidth: 0 }}>
          <Group gap={6} wrap="nowrap">
            <Text fw={600} size="sm" truncate title={d.name}>{d.name}</Text>
            {c.similarity != null && <Badge size="xs" variant="light" color={c.similarity >= 0.999 ? 'teal' : 'gray'}>{c.similarity >= 0.999 ? 'same compound' : `${Math.round(c.similarity * 100)} % similar`}</Badge>}
          </Group>
          <Text size="xs" c="dimmed" truncate>
            {[d.cas, d.formula, c.purity ? `${Number(c.purity)} %` : '', c.supplier].filter(Boolean).join(' · ')}
          </Text>
          <Group gap={6} mt={2} wrap="wrap">
            <Text size="xs" ff="ui-monospace, Menlo, monospace">{c.barcode}</Text>
            <Badge size="xs" variant="light" color={c.status_color || (usable ? 'teal' : 'gray')}>{c.status_label || c.status}</Badge>
            {c.in_use_by_name && <Badge size="xs" variant="outline" color="orange">in use by {c.in_use_by_name}</Badge>}
            {c.is_expired && <Badge size="xs" color="red" variant="light">expired</Badge>}
            {c.storage_warning && <Badge size="xs" color="orange" variant="light" title={c.storage_warning}>storage</Badge>}
          </Group>
          {place && <Text size="xs" c="dimmed" truncate title={place}><IconMapPin size={11} style={{ verticalAlign: -1 }} /> {place}</Text>}
        </Box>
        <Stack gap={4} align="end" style={{ flexShrink: 0 }}>
          <Text size="sm" fw={600} ff="ui-monospace, Menlo, monospace">{Number(c.amount)} {c.unit}</Text>
          <Text size="10px" c="dimmed">{c.group_name}</Text>
          <Button size="compact-sm" variant={done ? 'light' : 'filled'} color={done ? 'teal' : 'blue'} loading={busy} onClick={onPick} leftSection={done ? <IconCheck size={14} /> : <IconPlus size={14} />}>
            {done ? 'Added' : action}
          </Button>
        </Stack>
      </Group>
    </Card>
  )
}
