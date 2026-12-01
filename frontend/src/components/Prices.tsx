/** Price comparison for one compound: catalogue offers, past orders, bought bottles; links to
 * every supplier's catalogue; add prices by hand or by pasting a supplier's price table. */
import { Alert, Anchor, Badge, Button, Card, Collapse, Group, NumberInput, Select, SimpleGrid, Stack, Table, Text, Textarea, TextInput, Tooltip } from '@mantine/core'
import { IconBox, IconClipboardText, IconExternalLink, IconPlus, IconShoppingCart, IconTrophy } from '@tabler/icons-react'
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
const fmtG = (g: number) => (g >= 1000 ? `${(g / 1000).toPrecision(3)} kg` : g >= 1 ? `${g.toPrecision(3)} g` : `${(g * 1000).toPrecision(3)} mg`)
const money = (v: number, cur: string, digits = 2) => `${v.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${cur}`

type Row = { package_amount: number; package_unit: string; price: number; currency: string }

type Plan = { supplier: string; cost: number; grams: number; currency: string; picks: { e: PriceEntry; n: number }[] }

/** Cheapest mix of one supplier's pack sizes that covers `need` grams (small exhaustive search). */
export function cheapestPlan(entries: PriceEntry[], need: number): Plan | null {
  const sizes = entries.filter((e) => e.grams && e.grams > 0).sort((a, b) => b.grams! - a.grams!).slice(0, 6)
  if (!sizes.length || need <= 0) return null
  let best: Plan | null = null
  const counts = new Array(sizes.length).fill(0)
  const go = (i: number, grams: number, cost: number) => {
    if (best && cost >= best.cost) return
    if (grams >= need - 1e-9) {
      best = { supplier: sizes[0].supplier, cost, grams, currency: sizes[0].currency, picks: sizes.map((e, k) => ({ e, n: counts[k] })).filter((p) => p.n > 0) }
      return
    }
    if (i === sizes.length) return
    const max = Math.ceil((need - grams) / sizes[i].grams!)
    for (let n = max; n >= 0; n--) {
      counts[i] = n
      go(i + 1, grams + n * sizes[i].grams!, cost + n * sizes[i].price)
    }
    counts[i] = 0
  }
  go(0, 0, 0)
  return best
}

const NEED_UNITS = ['mg', 'g', 'kg', 'mL', 'L', 'mmol', 'mol']
function toGrams(x: number, unit: string, mw: number | null, density: number | null): number | null {
  const f: Record<string, number> = { mg: 1e-3, g: 1, kg: 1e3 }
  if (unit in f) return x * f[unit]
  if (unit === 'mL' || unit === 'L') return density ? x * (unit === 'L' ? 1000 : 1) * density : null
  if (unit === 'mmol' || unit === 'mol') return mw ? x * (unit === 'mol' ? 1 : 1e-3) * mw : null
  return null
}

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
  const [need, setNeed] = useState<number | ''>('')
  const [needUnit, setNeedUnit] = useState('g')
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
  const needG = d && need !== '' ? toGrams(Number(need), needUnit, d.mw, d.density) : null
  // current catalogue prices (not old purchases) per supplier, in the home currency
  const plans: Plan[] = []
  if (d && needG) {
    const bySupplier = new Map<string, PriceEntry[]>()
    for (const e of d.entries) {
      if (e.source !== 'offer' || e.currency !== d.currency || !e.grams) continue
      bySupplier.set(e.supplier, [...(bySupplier.get(e.supplier) ?? []), e])
    }
    for (const list of bySupplier.values()) {
      const p = cheapestPlan(list, needG)
      if (p) plans.push(p)
    }
    plans.sort((a, b) => a.cost - b.cost)
  }
  const maxPerG = Math.max(0, ...(d?.entries.filter((e) => e.currency === d.currency).map((e) => e.per_g ?? 0) ?? []))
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

      {d && d.stock.bottles > 0 && (
        <Alert color="teal" variant="light" p="xs" mb="sm" icon={<IconBox size={16} />}>
          <Text size="sm">
            <b>Already in stock:</b> {d.stock.bottles} bottle{d.stock.bottles > 1 ? 's' : ''}
            {d.stock.grams != null && ` (${fmtG(d.stock.grams)})`}
            {d.stock.places.length > 0 && ` in ${d.stock.places.join(', ')}`}.{' '}
            <Anchor component={Link} to={`/inventory?q=${encodeURIComponent(compoundName)}`} size="sm">Show them</Anchor>
          </Text>
        </Alert>
      )}

      <Group gap="xs" align="end" mb="sm" wrap="wrap">
        <NumberInput size="xs" w={110} label="I need" min={0} placeholder="amount" value={need} onChange={(x) => setNeed(x === '' ? '' : Number(x))} />
        <Select size="xs" w={90} data={NEED_UNITS} value={needUnit} onChange={(x) => setNeedUnit(x ?? 'g')} aria-label="Unit" />
        {need !== '' && needG == null && <Text size="xs" c="orange">{['mL', 'L'].includes(needUnit) ? 'Needs the density' : 'Needs the molar mass'} to convert.</Text>}
        {needG != null && !plans.length && <Text size="xs" c="dimmed">No catalogue prices to plan with yet.</Text>}
      </Group>
      {plans.length > 0 && needG != null && (
        <Stack gap={4} mb="sm">
          {plans.slice(0, 3).map((p, i) => (
            <Group key={p.supplier} gap="xs" wrap="nowrap" p={6} style={{ borderRadius: 8, background: i === 0 ? 'var(--mantine-color-teal-light)' : '#f5f5f7' }}>
              <Text size="sm" fw={i === 0 ? 700 : 500} style={{ flex: 1, wordBreak: 'break-word' }}>
                {i === 0 && 'Cheapest: '}{p.picks.map((x) => `${x.n} × ${x.e.package_amount} ${x.e.package_unit}`).join(' + ')} from {p.supplier}
                <Text span size="xs" c="dimmed"> · {fmtG(p.grams - needG)} spare</Text>
              </Text>
              <Text size="sm" ff={MONO} fw={i === 0 ? 700 : 400} className="ct-nowrap">{money(p.cost, p.currency)}</Text>
              <Tooltip label="Order this"><Button size="compact-xs" variant="subtle" component={Link} to={orderLink(compoundId, compoundName, p.picks[0].e)}><IconShoppingCart size={13} /></Button></Tooltip>
            </Group>
          ))}
        </Stack>
      )}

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
                    {e.per_g != null && e.currency === d.currency && maxPerG > 0 && (
                      <div style={{ height: 3, borderRadius: 2, marginTop: 2, marginLeft: 'auto', width: `${Math.max(6, (e.per_g / maxPerG) * 100)}%`, background: e.best ? 'var(--mantine-color-teal-6)' : 'var(--mantine-color-gray-4)' }} />
                    )}
                    {e.times_best != null && e.times_best > 1 && <Text size="10px" c="dimmed">×{e.times_best}</Text>}
                    {e.per_g_pure != null && e.purity != null && e.purity < 99.5 && <Text size="10px" c="dimmed">{money(e.per_g_pure, e.currency, 3)} pure</Text>}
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
