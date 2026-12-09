import {
  Badge,
  Button,
  Checkbox,
  CloseButton,
  Group,
  Image,
  Menu,
  Modal,
  Pagination,
  Paper,
  Select,
  SegmentedControl,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'

import { api, post } from '../api/client'
import type { Container, Page } from '../api/types'
import { BottleStatusBadge, StatusFilter, useStatusOptions } from '../components/BottleStatus'
import Hazards from '../components/Hazards'
import StructureEditorModal from '../components/StructureEditorModal'
import { formatAmount, useApp } from '../components/context'
import { LocationPicker, notifyError } from '../components/pickers'

type BulkResult = { done: number; skipped: { id: string; barcode: string; reason: string }[] }

/** Status and/or place for every selected bottle; each one keeps its own history entry. */
function BulkChange({ ids, what, onClose, onDone }: { ids: string[]; what: 'status' | 'move' | 'both'; onClose: () => void; onDone: (r: BulkResult) => void }) {
  const opts = useStatusOptions()
  const [status, setStatus] = useState<string | null>(null)
  const [location, setLocation] = useState<string | null>(null)
  const [noPlace, setNoPlace] = useState(false)
  const [note, setNote] = useState('')
  const [result, setResult] = useState<BulkResult | null>(null)
  const withStatus = what !== 'move'
  const withMove = what !== 'status'
  const run = useMutation({
    mutationFn: () => post<BulkResult>('/api/containers/bulk/', {
      ids,
      note,
      ...(withStatus && status ? { status } : {}),
      ...(withMove && (location || noPlace) ? { location: noPlace ? null : location } : {}),
    }),
    onSuccess: (r) => { setResult(r); onDone(r) },
    onError: notifyError,
  })
  const ready = (withStatus && !!status) || (withMove && (!!location || noPlace))
  return (
    <Modal opened onClose={onClose} title={`${what === 'move' ? 'Move' : what === 'status' ? 'Change the status of' : 'Change'} ${ids.length} bottle${ids.length === 1 ? '' : 's'}`}>
      {result ? (
        <Stack gap="xs">
          <Text>{result.done} bottle{result.done === 1 ? '' : 's'} changed.</Text>
          {!!result.skipped.length && (
            <Paper withBorder p="xs">
              <Text size="sm" fw={500} c="orange" mb={4}>{result.skipped.length} not changed:</Text>
              {result.skipped.map((x) => <Text key={x.id} size="xs">{x.barcode || x.id}: {x.reason}</Text>)}
            </Paper>
          )}
          <Group justify="flex-end"><Button onClick={onClose}>Close</Button></Group>
        </Stack>
      ) : (
        <Stack gap="sm">
          {withStatus && (
            <Select label="New status" placeholder="Choose a status" data={(opts.data ?? []).filter((o) => o.user_selectable).map((o) => ({ value: o.key, label: o.key === 'in_use' ? 'In use by me' : o.label }))}
              value={status} onChange={setStatus} />
          )}
          {withMove && (
            <>
              <LocationPicker label="Move to" value={location} onChange={(v) => { setLocation(v); if (v) setNoPlace(false) }} disabled={noPlace} />
              <Checkbox size="xs" label="Remove their location (no fixed place)" checked={noPlace} onChange={(e) => { setNoPlace(e.currentTarget.checked); if (e.currentTarget.checked) setLocation(null) }} />
            </>
          )}
          <TextInput label="Note (optional, saved in each bottle's history)" placeholder="e.g. stock-take 2026, moved to the new cabinet" value={note} onChange={(e) => setNote(e.target.value)} />
          <Text size="xs" c="dimmed">Same rules as on each bottle's page: anyone can set a status; only the owning group's members move a bottle. Bottles that cannot change are listed afterwards.</Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>Cancel</Button>
            <Button disabled={!ready} loading={run.isPending} onClick={() => run.mutate()}>Apply to {ids.length}</Button>
          </Group>
        </Stack>
      )}
    </Modal>
  )
}

/** Filters that arrive in the link (from Locations, a lab map, an order…), shown so they can be
 * removed: otherwise a new search would quietly stay inside them. */
const LINK_FILTERS = ['location', 'compound', 'group', 'mine', 'hazard', 'barcode', 'label_code'] as const

function LinkFilters({ params, onClear }: { params: URLSearchParams; onClear: (keys: string[]) => void }) {
  const location = params.get('location')
  const compound = params.get('compound')
  const loc = useQuery({
    queryKey: ['location', location],
    queryFn: () => api<{ path: string }>(`/api/locations/${location}/`),
    enabled: !!location,
  })
  const cpd = useQuery({
    queryKey: ['compound', compound],
    queryFn: () => api<{ name: string }>(`/api/compounds/${compound}/`),
    enabled: !!compound,
  })
  const text: Record<string, string> = {
    location: `In ${loc.data?.path ?? 'one place'} (and inside it)`,
    compound: `Compound: ${cpd.data?.name ?? '…'}`,
    group: 'One group only',
    mine: 'My bottles',
    hazard: `Hazard: ${params.get('hazard')}`,
    barcode: `Barcode ${params.get('barcode')}`,
    label_code: `Code ${params.get('label_code')}`,
  }
  const active = LINK_FILTERS.filter((k) => params.get(k))
  if (!active.length) return null
  return (
    <Group gap="xs">
      <Text size="sm" c="dimmed">Showing only:</Text>
      {active.map((k) => (
        <Badge key={k} variant="light" size="lg" rightSection={
          <CloseButton size="xs" aria-label={`Remove the filter ${text[k]}`} onClick={() => onClear([k])} />
        }>
          {text[k]}
        </Badge>
      ))}
      {active.length > 1 && <Button size="xs" variant="subtle" onClick={() => onClear([...active])}>Clear all</Button>}
    </Group>
  )
}

export default function Inventory() {
  const { config } = useApp()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const [text, setText] = useState(params.get('q') ?? '')
  const [drawing, setDrawing] = useState(false)
  const [mode, setMode] = useState<'substructure' | 'similar'>('substructure')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulk, setBulk] = useState<'status' | 'move' | 'both' | null>(null)
  const qc = useQueryClient()

  const query = new URLSearchParams(params)
  const results = useQuery({
    queryKey: ['containers', query.toString()],
    queryFn: () => api<Page<Container>>(`/api/containers/?${query}`),
  })

  function update(changes: Record<string, string | null>) {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v)
      else next.delete(k)
    }
    next.delete('page')
    setParams(next)
  }

  async function onSearch() {
    const value = text.trim()
    // A barcode scanner types the code and presses Enter: jump straight to that container.
    // The short bottle code printed in bold in the list (e.g. "C06-3") works the same way.
    if (value) {
      for (const key of ['barcode', 'label_code']) {
        const hit = await api<Page<Container>>(`/api/containers/?${key}=${encodeURIComponent(value)}`)
        if (hit.count === 1) return navigate(`/containers/${hit.results[0].id}`)
      }
    }
    update({ q: value || null })
  }

  function toggle(id: string) {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setSelected(next)
  }

  const pageIds = results.data?.results.map((c) => c.id) ?? []
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id))
  const someOnPage = pageIds.some((id) => selected.has(id))
  function togglePage() {
    const next = new Set(selected)
    pageIds.forEach((id) => (allOnPage ? next.delete(id) : next.add(id)))
    setSelected(next)
  }

  const printLabels = (layout: string) =>
    window.open(`/api/containers/labels/?layout=${layout}&ids=${[...selected].join(',')}`)

  const structureQuery = params.get('substructure') ?? params.get('similar')
  const page = Number(params.get('page') ?? 1)

  return (
    <Stack>
      <Group justify="space-between">
        <Title order={3}>{params.get('trash') ? 'Inventory trash bin' : 'Inventory'}</Title>
        <Group gap="xs">
          <Button variant={params.get('trash') ? 'filled' : 'default'} color="gray"
            onClick={() => update({ trash: params.get('trash') ? null : '1' })}>
            {params.get('trash') ? 'Back to the inventory' : 'Trash bin'}
          </Button>
          <Button component={Link} to="/inventory/new">Add container</Button>
        </Group>
      </Group>

      <Group align="flex-end">
        <TextInput
          flex={1}
          label="Search or scan"
          placeholder="Name, CAS, formula, synonym, or scan a barcode"
          value={text}
          onChange={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => e.key === 'Enter' && onSearch()}
          autoFocus
        />
        <Button onClick={onSearch}>Search</Button>
        <SegmentedControl
          value={mode}
          onChange={(v) => setMode(v as typeof mode)}
          data={[{ label: 'Substructure', value: 'substructure' },
                 { label: 'Similar', value: 'similar' }]}
        />
        <Button variant="light" onClick={() => setDrawing(true)}>Draw structure</Button>
      </Group>

      {structureQuery && (
        <Group gap="xs">
          <Badge variant="light" size="lg">
            {params.has('substructure') ? 'Substructure' : 'Similarity'} search active
          </Badge>
          <Button size="xs" variant="subtle"
            onClick={() => update({ substructure: null, similar: null })}>
            Clear
          </Button>
        </Group>
      )}

      <LinkFilters params={params} onClear={(keys) => update(Object.fromEntries(keys.map((k) => [k, null])))} />

      {params.get('trash') && (
        <Text size="sm" c="dimmed">Finished bottles that left the inventory because the group had other bottles of the same compound. They are kept here for good, with their full history.</Text>
      )}
      <Group justify="space-between">
        <Group gap="xs">
          <Text size="sm" c="dimmed">{results.data?.count ?? 0} containers</Text>
          <StatusFilter value={params.get('status')} onChange={(v) => update({ status: v })} />
        </Group>
      </Group>

      {selected.size > 0 && (
        <Paper withBorder radius="md" p="xs" bg="var(--mantine-color-blue-light)" style={{ position: 'sticky', top: 64, zIndex: 5 }}>
          <Group justify="space-between" gap="xs">
            <Text size="sm" fw={500}>{selected.size} selected{selected.size > pageIds.filter((id) => selected.has(id)).length ? ' (also on other pages)' : ''}</Text>
            <Group gap="xs">
              <Button size="xs" onClick={() => setBulk('status')}>Change status</Button>
              <Button size="xs" onClick={() => setBulk('move')}>Move</Button>
              <Button size="xs" variant="light" onClick={() => setBulk('both')}>Status and place</Button>
              <Menu>
                <Menu.Target>
                  <Button size="xs" variant="default">Print labels</Button>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item onClick={() => printLabels('roll-62x29')}>Label printer (62 × 29 mm)</Menu.Item>
                  <Menu.Item onClick={() => printLabels('a4-3x7')}>A4 sheet (3 × 7)</Menu.Item>
                </Menu.Dropdown>
              </Menu>
              <Button size="xs" variant="subtle" color="gray" onClick={() => setSelected(new Set())}>Clear</Button>
            </Group>
          </Group>
        </Paper>
      )}
      {bulk && (
        <BulkChange ids={[...selected]} what={bulk} onClose={() => setBulk(null)}
          onDone={(r) => {
            qc.invalidateQueries({ queryKey: ['containers'] })
            // keep only the bottles that could not change, so they can be handled next
            setSelected(new Set(r.skipped.map((x) => x.id)))
          }} />
      )}

      <Table.ScrollContainer minWidth={800}>
        <Table highlightOnHover verticalSpacing="xs">
          <Table.Thead>
            <Table.Tr>
              <Table.Th w={40}>
                <Checkbox checked={allOnPage} indeterminate={someOnPage && !allOnPage} onChange={togglePage}
                  aria-label="Select every bottle on this page" disabled={!pageIds.length} />
              </Table.Th>
              <Table.Th>Structure</Table.Th>
              <Table.Th>Compound</Table.Th>
              <Table.Th>Amount</Table.Th>
              <Table.Th>Location</Table.Th>
              <Table.Th>Group</Table.Th>
              <Table.Th>Hazards</Table.Th>
              <Table.Th>Status</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {results.data?.results.map((c) => (
              <Table.Tr key={c.id} style={{ cursor: 'pointer' }}
                onClick={() => navigate(`/containers/${c.id}`)}>
                <Table.Td onClick={(e) => e.stopPropagation()}>
                  <Checkbox checked={selected.has(c.id)} onChange={() => toggle(c.id)}
                    aria-label={`Select ${c.barcode}`} />
                </Table.Td>
                <Table.Td>
                  {c.compound_detail.smiles && (
                    <Image src={`/api/compounds/${c.compound}/depict/`} w={90} h={60}
                      fit="contain" alt="" />
                  )}
                </Table.Td>
                <Table.Td>
                  <Text fw={500}>{c.compound_detail.name}</Text>
                  <Text size="xs" c="dimmed">
                    {c.label_code && <b>{c.label_code} · </b>}{c.compound_detail.cas || c.compound_detail.formula} · {c.barcode}
                  </Text>
                </Table.Td>
                <Table.Td>{formatAmount(c.amount, c.unit)}</Table.Td>
                <Table.Td>
                  <Text size="sm">{c.location_path || '—'}</Text>
                  {c.storage_warning && <Badge color="orange" size="xs">storage conflict</Badge>}
                </Table.Td>
                <Table.Td>{c.group_name}</Table.Td>
                <Table.Td>
                  <Hazards pictograms={c.compound_detail.ghs_pictograms}
                    signalWord={c.compound_detail.signal_word} />
                </Table.Td>
                <Table.Td>
                  {c.is_expired && <Badge color="red" variant="light" mb={2}>expired</Badge>}
                  <BottleStatusBadge c={c} />
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>

      {structureQuery && params.has('similar') && (results.data?.count ?? 0) >= 200 && (
        <Text size="sm" c="dimmed">Showing the 200 closest bottles. Raise the similarity or add a name to narrow the search.</Text>
      )}
      {/* a similarity search comes back in one list (closest first), not in pages */}
      {!params.has('similar') && (results.data?.count ?? 0) > 50 && (
        <Pagination
          total={Math.ceil((results.data?.count ?? 0) / 50)}
          value={page}
          onChange={(p) => { const n = new URLSearchParams(params); n.set('page', String(p)); setParams(n) }}
        />
      )}

      <StructureEditorModal
        opened={drawing}
        onClose={() => setDrawing(false)}
        editorKind={config.structure_editor}
        submitLabel="Search"
        onSubmit={async (molfile) => {
          // Molfiles are too long for a URL; the server turns the drawing into SMILES.
          const { smiles } = await api<{ smiles: string }>('/api/chem/analyse/', {
            method: 'POST',
            body: JSON.stringify({ structure: molfile }),
          })
          update(mode === 'substructure'
            ? { substructure: smiles, similar: null }
            : { similar: smiles, substructure: null })
        }}
      />
    </Stack>
  )
}
