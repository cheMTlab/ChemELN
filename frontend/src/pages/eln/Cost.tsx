/** Reaction cost: what the reagents cost and what a gram of product costs. */
import { Anchor, Badge, Box, Card, Collapse, Group, Stack, Text, Tooltip, UnstyledButton } from '@mantine/core'
import { IconChevronDown, IconCoin } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'

import { api } from '../../api/client'

type Row = { id: string; name: string; role: string; step: number; grams: number | null; per_g: number | null; cost: number | null; currency: string; source: string; supplier: string; compound: string | null; share?: number }
type Cost = { currency: string; rows: Row[]; total: number; missing: string[]; product: { name: string; grams: number | null; isolated: boolean }; per_g_product: number | null; biggest: string | null }

const money = (v: number, cur: string) => `${v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur}`
const SOURCE: Record<string, string> = { 'bottle used': 'price of the bottle you used', offer: 'catalogue price', order: 'last price paid', bottle: 'price of a bottle in stock' }

export default function ReactionCost({ experimentId, version }: { experimentId: string; version?: string }) {
  const [open, setOpen] = useState(false)
  const q = useQuery({ queryKey: ['exp-cost', experimentId, version], queryFn: () => api<Cost>(`/api/experiments/${experimentId}/cost/`) })
  const d = q.data
  // nothing to say until at least one reagent is a known compound
  if (!d || !d.rows.some((r) => r.compound)) return null
  const priced = d.rows.filter((r) => r.cost != null)
  return (
    <Card>
      <UnstyledButton onClick={() => setOpen((o) => !o)} w="100%">
        <Group justify="space-between" wrap="nowrap">
          <Group gap={6}><IconCoin size={16} /><Text className="ct-eyebrow">Reaction cost</Text></Group>
          <IconChevronDown size={14} style={{ transform: open ? 'rotate(180deg)' : undefined, transition: 'transform 150ms' }} />
        </Group>
        <Group gap="lg" mt={6} align="end">
          <div>
            <Text size="xl" fw={700} ff="ui-monospace, Menlo, monospace">{priced.length ? money(d.total, d.currency) : '—'}</Text>
            <Text size="xs" c="dimmed">reagents{d.missing.length ? ` (${d.missing.length} without a price)` : ''}</Text>
          </div>
          {d.per_g_product != null && (
            <div>
              <Text size="lg" fw={700} ff="ui-monospace, Menlo, monospace">{money(d.per_g_product, d.currency)}</Text>
              <Text size="xs" c="dimmed">per g of {d.product.isolated ? 'isolated' : 'theoretical'} product</Text>
            </div>
          )}
        </Group>
        {d.biggest && priced.length > 1 && <Text size="xs" mt={4}>Biggest cost: <b>{d.biggest}</b>{(() => { const b = priced.find((r) => r.name === d.biggest); return b?.share != null ? ` (${b.share}%)` : '' })()}</Text>}
      </UnstyledButton>
      <Collapse in={open}>
        <Stack gap={6} mt="sm">
          {d.rows.map((r) => (
            <Box key={r.id}>
              <Group justify="space-between" wrap="nowrap" gap="xs">
                <Text size="sm" style={{ wordBreak: 'break-word' }}>{r.name || r.role}</Text>
                {r.cost != null ? (
                  <Tooltip label={`${r.grams?.toPrecision(3)} g × ${r.per_g} ${r.currency}/g · ${SOURCE[r.source] ?? r.source}${r.supplier ? ` (${r.supplier})` : ''}`} multiline maw={300}>
                    <Text size="sm" ff="ui-monospace, Menlo, monospace" className="ct-nowrap">{money(r.cost, r.currency)}</Text>
                  </Tooltip>
                ) : (
                  r.compound
                    ? <Anchor component={Link} to={`/orders?new=1&compound=${r.compound}&name=${encodeURIComponent(r.name)}`} size="xs" className="ct-nowrap">add a price</Anchor>
                    : <Badge size="xs" variant="light" color="gray">no compound</Badge>
                )}
              </Group>
              {r.share != null && <div style={{ height: 3, borderRadius: 2, width: `${Math.max(3, r.share)}%`, background: 'var(--mantine-color-orange-4)' }} />}
            </Box>
          ))}
          <Text size="10px" c="dimmed">Uses the price of the bottle you took when it is known, otherwise the cheapest current price. Solvents count too: at scale they often dominate.</Text>
        </Stack>
      </Collapse>
    </Card>
  )
}
