/** Price comparison for one compound: catalogue offers, past orders, bought bottles; links to
 * every supplier's catalogue; add prices by hand or by pasting a supplier's price table. */
import { Anchor, Badge, Button, Card, Collapse, Group, NumberInput, Select, SimpleGrid, Stack, Table, Text, Textarea, TextInput, Tooltip } from '@mantine/core'
import { IconClipboardText, IconExternalLink, IconPlus, IconShoppingCart, IconTrophy } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'

import { api, del, post } from '../api/client'
import type { PriceComparison, PriceEntry, Supplier } from '../api/modules'
import type { Page } from '../api/types'
import { fmtDate, notifyError, notifyOk } from './pickers'

const MONO = 'ui-monospace, Menlo, monospace'
const UNITS = ['mg', 'g', 'kg', 'uL', 'mL', 'L', 'mmol', 'mol']
const SOURCE: Record<PriceEntry['source'], [string, string]> = {
  offer: ['catalogue', 'blue'],
  order: ['paid', 'teal'],
  bottle: ['bottle', 'gray'],
}
const money = (v: number, cur: string, digits = 2) => `${v.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${cur}`

type Row = { package_amount: number; package_unit: string; price: number; currency: string }

export function orderLink(compoundId: string, name: string, e?: Partial<PriceEntry>) {
  const p = new URLSearchParams({ new: '1', compound: compoundId, name })
  if (e?.supplier) p.set('supplier', e.supplier)
  if (e?.catalog_number) p.set('catalog', e.catalog_number)
  if (e?.package_amount) p.set('amount', String(e.package_amount))
  if (e?.package_unit) p.set('unit', e.package_unit)
  if (e?.price != null) p.set('price', String(e.price))
  return `/orders?${p.toString()}`
}

export default function PriceComparisonCard({ compoundId, compoundName, compact = false }: { compoundId: string; compoundName: string; compact?: boolean }) {
  const qc = useQueryClient()
  const key = ['prices', compoundId]
  const data = useQuery({ queryKey: key, queryFn: () => api<PriceComparison>(`/api/compounds/${compoundId}/prices/`) })
  const suppliers = useQuery({ queryKey: ['suppliers', 'all'], queryFn: () => api<Page<Supplier>>('/api/suppliers/?page_size=200'), staleTime: 300_000 })
  const [adding, setAdding] = useState(false)
  const [pasting, setPasting] = useState(false)
  const blank = { supplier: null as string | null, supplier_name: '', catalog_number: '', package_amount: 25 as number | '', package_unit: 'g', price: '' as number | '', currency: '', url: '' }
  const [v, setV] = useState(blank)
  const [text, setText] = useState('')
  const [rows, setRows] = useState<Row[]>([])
  const refresh = () => qc.invalidateQueries({ queryKey: key })

  const add = useMutation({
    mutationFn: (items: Partial<typeof v>[]) => Promise.all(items.map((it) => post('/api/supplier-offers/', { compound: compoundId, ...v, ...it, currency: it.currency || v.currency || undefined }))),
    onSuccess: (r) => { notifyOk(r.length > 1 ? `${r.length} prices saved` : 'Price saved'); setAdding(false); setPasting(false); setRows([]); setText(''); setV(blank); refresh() },
    onError: notifyError,
  })
  const parse = useMutation({
    mutationFn: () => post<{ rows: Row[] }>('/api/supplier-offers-parse/', { text }),
    onSuccess: (r) => { setRows(r.rows); if (!r.rows.length) notifyError(new Error('No “size + price” lines found. Copy the price table rows, e.g. “25 g  € 45.00”.')) },
  })
  const remove = useMutation({ mutationFn: (id: string) => del(`/api/supplier-offers/${id}/`), onSuccess: refresh, onError: notifyError })

  const d = data.data
  const supplierOk = !!v.supplier || !!v.supplier_name.trim()
  const supplierFields = (
    <Group grow align="end">
      <Select label="Supplier" searchable clearable placeholder="choose" data={(suppliers.data?.results ?? []).map((s) => ({ value: s.id, label: s.name }))} value={v.supplier} onChange={(x) => setV({ ...v, supplier: x })} />
      {!v.supplier && <TextInput label="…or type a name" value={v.supplier_name} onChange={(e) => setV({ ...v, supplier_name: e.target.value })} />}
      <TextInput label="Catalogue no." value={v.catalog_number} onChange={(e) => setV({ ...v, catalog_number: e.target.value })} />
    </Group>
  )
  return (
    <Card withBorder>
      <Group justify="space-between" mb="xs" wrap="wrap">
        <Group gap={6}><IconTrophy size={16} /><Text fw={600}>Prices</Text>{d?.best && <Badge variant="light" color="teal">best {money(d.best.per_g!, d.currency, 3)}/g · {d.best.supplier}</Badge>}</Group>
        <Group gap="xs">
          <Button size="compact-xs" variant="subtle" leftSection={<IconClipboardText size={13} />} onClick={() => { setPasting((p) => !p); setAdding(false) }}>Paste price table</Button>
          <Button size="compact-xs" variant="subtle" leftSection={<IconPlus size={13} />} onClick={() => { setAdding((a) => !a); setPasting(false) }}>Add price</Button>
        </Group>
      </Group>

      {d && d.sites.length > 0 && (
        <Group gap={6} mb="sm">
          <Text size="xs" c="dimmed">Search catalogues:</Text>
          {d.sites.map((s) => (
            <Badge key={s.name} component="a" href={s.url} target="_blank" rel="noopener noreferrer" variant="outline" color="gray" rightSection={<IconExternalLink size={10} />} style={{ cursor: 'pointer', textTransform: 'none' }}>
              {s.name}
            </Badge>
          ))}
          <Button size="compact-xs" variant="light" onClick={() => d.sites.forEach((s) => window.open(s.url, '_blank', 'noopener'))}>Open all</Button>
        </Group>
      )}

      <Collapse in={pasting}>
        <Stack gap="xs" mb="sm" p="sm" style={{ background: '#f5f5f7', borderRadius: 10 }}>
          <Text size="xs" c="dimmed">On the supplier's product page, select the size/price table, copy, and paste it here. Each “size + price” line becomes a price.</Text>
          {supplierFields}
          <Textarea autosize minRows={3} maxRows={8} ff={MONO} placeholder={'25 g   € 18.50\n100 g  € 45.00\n500 g  € 160.00'} value={text} onChange={(e) => setText(e.target.value)} />
          <Group gap="xs">
            <Button size="xs" variant="default" onClick={() => parse.mutate()} loading={parse.isPending} disabled={!text.trim()}>Read prices</Button>
            {rows.length > 0 && <Button size="xs" disabled={!supplierOk} loading={add.isPending} onClick={() => add.mutate(rows)}>Save {rows.length} prices</Button>}
          </Group>
          {rows.length > 0 && (
            <Group gap={6}>{rows.map((r, i) => <Badge key={i} variant="white" color="dark" style={{ textTransform: 'none' }}>{r.package_amount} {r.package_unit} · {money(r.price, r.currency)}</Badge>)}</Group>
          )}
          {rows.length > 0 && !supplierOk && <Text size="xs" c="orange">Choose the supplier first.</Text>}
        </Stack>
      </Collapse>

      <Collapse in={adding}>
        <Stack gap="xs" mb="sm" p="sm" style={{ background: '#f5f5f7', borderRadius: 10 }}>
          {supplierFields}
          <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="xs">
            <NumberInput label="Package" min={0} value={v.package_amount} onChange={(x) => setV({ ...v, package_amount: x === '' ? '' : Number(x) })} />
            <Select label="Unit" data={UNITS} value={v.package_unit} onChange={(x) => setV({ ...v, package_unit: x ?? 'g' })} />
            <NumberInput label="Price" min={0} decimalScale={2} value={v.price} onChange={(x) => setV({ ...v, price: x === '' ? '' : Number(x) })} />
            <TextInput label="Currency" placeholder={d?.currency ?? 'EUR'} maxLength={3} value={v.currency} onChange={(e) => setV({ ...v, currency: e.target.value.toUpperCase() })} />
          </SimpleGrid>
          <TextInput label="Product page (optional)" placeholder="https://…" value={v.url} onChange={(e) => setV({ ...v, url: e.target.value })} />
          <Group><Button size="xs" disabled={!supplierOk || v.price === '' || v.package_amount === ''} loading={add.isPending} onClick={() => add.mutate([{}])}>Save price</Button></Group>
        </Stack>
      </Collapse>

      {d && d.entries.length > 0 ? (
        <Table.ScrollContainer minWidth={compact ? 420 : 640}>
          <Table verticalSpacing={6} highlightOnHover>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Supplier</Table.Th>
                <Table.Th>Package</Table.Th>
                <Table.Th ta="right">Price</Table.Th>
                <Table.Th ta="right">per g</Table.Th>
                {!compact && <Table.Th ta="right">per mol</Table.Th>}
                {!compact && <Table.Th>Date</Table.Th>}
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {d.entries.map((e) => (
                <Table.Tr key={`${e.source}${e.id}`} style={e.best ? { background: 'var(--mantine-color-teal-light)' } : undefined}>
                  <Table.Td>
                    <Group gap={6} wrap="nowrap">
                      {e.url ? <Anchor href={e.url} target="_blank" rel="noopener noreferrer" size="sm" fw={500}>{e.supplier || '—'}</Anchor> : <Text size="sm" fw={500}>{e.supplier || '—'}</Text>}
                      <Badge size="xs" variant="light" color={SOURCE[e.source][1]}>{SOURCE[e.source][0]}</Badge>
                    </Group>
                    {(e.catalog_number || e.note) && <Text size="xs" c="dimmed">{[e.catalog_number, e.purity != null ? `${e.purity}%` : '', e.note].filter(Boolean).join(' · ')}</Text>}
                  </Table.Td>
                  <Table.Td className="ct-nowrap"><Text size="sm" ff={MONO}>{e.package_amount} {e.package_unit}</Text></Table.Td>
                  <Table.Td ta="right" className="ct-nowrap"><Text size="sm" ff={MONO}>{money(e.price, e.currency)}</Text></Table.Td>
                  <Table.Td ta="right" className="ct-nowrap">
                    {e.per_g != null ? (
                      <Tooltip label={e.times_best && e.times_best > 1 ? `${e.times_best}× the best price` : 'cheapest per gram'} disabled={!e.times_best}>
                        <Text size="sm" ff={MONO} fw={e.best ? 700 : 400}>{money(e.per_g, e.currency, e.per_g < 1 ? 3 : 2)}</Text>
                      </Tooltip>
                    ) : <Text size="xs" c="dimmed">{['uL', 'mL', 'L'].includes(e.package_unit) ? 'needs density' : '—'}</Text>}
                    {e.times_best != null && e.times_best > 1 && <Text size="10px" c="dimmed">×{e.times_best}</Text>}
                  </Table.Td>
                  {!compact && <Table.Td ta="right" className="ct-nowrap"><Text size="sm" ff={MONO}>{e.per_mol != null ? money(e.per_mol, e.currency, 0) : '—'}</Text></Table.Td>}
                  {!compact && <Table.Td className="ct-nowrap"><Text size="xs" c={e.stale ? 'orange' : 'dimmed'}>{fmtDate(e.date)}{e.stale ? ' · old' : ''}</Text></Table.Td>}
                  <Table.Td>
                    <Group gap={2} wrap="nowrap" justify="end">
                      <Tooltip label="Order this"><Button size="compact-xs" variant="subtle" component={Link} to={orderLink(compoundId, compoundName, e)}><IconShoppingCart size={13} /></Button></Tooltip>
                      {e.source === 'offer' && <Button size="compact-xs" variant="subtle" color="gray" onClick={() => remove.mutate(e.id)}>×</Button>}
                    </Group>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      ) : (
        data.isSuccess && <Text size="sm" c="dimmed">No prices yet. Open the catalogues above, then paste a supplier's price table or add a price; past orders and bottle prices appear here automatically.</Text>
      )}
      {d?.notes.map((n) => <Text key={n} size="xs" c="dimmed" mt={4}>{n}</Text>)}
    </Card>
  )
}
