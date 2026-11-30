/** Everything the planned runs consume, against what the inventory holds. */
import { Alert, Badge, Button, Card, Group, NumberInput, Stack, Table, Text, Tooltip } from '@mantine/core'
import { IconShoppingCart } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'

import { api, errorText } from '../../api/client'
import type { Campaign, Materials } from '../../api/modules'

const MONO = 'ui-monospace, Menlo, monospace'
const n = (x: number, d = 3) => Number(x.toPrecision(d)).toLocaleString()
const mass = (mg: number) => (mg >= 1000 ? `${n(mg / 1000)} g` : `${n(mg)} mg`)
const vol = (ml: number) => (ml < 1 ? `${n(ml * 1000)} µL` : `${n(ml)} mL`)

export default function MaterialsPanel({ c }: { c: Campaign }) {
  const [scale, setScale] = useState<number | ''>('')
  const [margin, setMargin] = useState<number>(10)
  const q = useQuery({
    queryKey: ['materials', c.id, scale, margin],
    queryFn: () => api<Materials>(`/api/campaigns/${c.id}/materials/?margin=${margin}${scale ? `&scale=${scale}` : ''}`),
    retry: false,
  })
  if (q.isError) return <Alert color="gray">{errorText(q.error)}</Alert>
  const m = q.data
  const short = m?.items.filter((i) => i.enough === false) ?? []
  return (
    <Stack>
      <Text size="sm" c="dimmed">
        Every planned or running run is the source reaction with its own catalyst, base, additive, equivalents and concentration. Amounts are summed per substance and compared with the available bottles you can see.
      </Text>
      <Group align="end">
        <NumberInput label="Scale per run (limiting reagent)" placeholder={m?.scale_mmol ? `${n(m.scale_mmol)} (from the reaction)` : 'mmol'} value={scale} onChange={(x) => setScale(x === '' ? '' : Number(x))} rightSection={<Text size="xs" c="dimmed" pr={8}>mmol</Text>} rightSectionWidth={50} w={240} />
        <NumberInput label="Extra for losses" value={margin} onChange={(x) => setMargin(Number(x) || 0)} min={0} max={100} rightSection={<Text size="xs" c="dimmed" pr={8}>%</Text>} w={140} />
        {m && <Text size="sm" mb={8}>{m.runs} run(s) still to do</Text>}
      </Group>
      {short.length > 0 && <Alert color="orange" p="xs">Not enough in stock: {short.map((s) => s.name).join(', ')}.</Alert>}
      <Card padding={0}>
        <Table.ScrollContainer minWidth={760}>
          <Table verticalSpacing={8}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Substance</Table.Th>
                <Table.Th ta="right">Runs</Table.Th>
                <Table.Th ta="right" w={120}>Needed</Table.Th>
                <Table.Th>In stock</Table.Th>
                <Table.Th w={170} />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {m?.items.map((i) => {
                const byVol = i.solution || i.role === 'solvent'
                return (
                  <Table.Tr key={(i.compound ?? '') + i.name}>
                    <Table.Td>
                      <Text size="sm" fw={600} style={{ wordBreak: 'break-word' }}>{i.name}</Text>
                      <Group gap={4}>
                        <Badge size="xs" variant="light" color={i.role === 'catalyst' ? 'grape' : i.role === 'solvent' ? 'gray' : 'blue'}>{i.role}</Badge>
                        {i.mmol > 0 && <Text size="10px" c="dimmed" ff={MONO}>{n(i.mmol)} mmol in total</Text>}
                      </Group>
                    </Table.Td>
                    <Table.Td ta="right"><Text size="sm">{i.runs}</Text></Table.Td>
                    <Table.Td ta="right">
                      <Text size="sm" ff={MONO} fw={600} style={{ whiteSpace: 'nowrap' }}>{byVol ? (i.need_ml ? vol(i.need_ml) : '—') : i.need_mg ? mass(i.need_mg) : '—'}</Text>
                      {!byVol && i.need_ml > 0 && <Text size="10px" c="dimmed" ff={MONO}>≈ {vol(i.need_ml)}</Text>}
                      {i.note && <Text size="10px" c="dimmed">{i.note}</Text>}
                      {i.unknown_runs > 0 && (
                        <Tooltip label="Molar mass, density or equivalents missing for some runs">
                          <Text size="10px" c="orange">{i.unknown_runs} run(s) without an amount</Text>
                        </Tooltip>
                      )}
                    </Table.Td>
                    <Table.Td>
                      {i.compound === null ? (
                        <Text size="xs" c="dimmed">Not linked to the inventory</Text>
                      ) : i.containers.length === 0 ? (
                        <Text size="xs" c="red">No available bottle</Text>
                      ) : (
                        <Stack gap={2}>
                          {i.containers.slice(0, 4).map((b) => (
                            <Text key={b.id} size="xs">
                              <Text span ff={MONO}>{b.barcode}</Text> · {b.amount} {b.unit}{b.location ? ` · ${b.location}` : ''}
                              {b.group ? <Text span c="dimmed"> ({b.group})</Text> : null}
                            </Text>
                          ))}
                          {i.containers.length > 4 && <Text size="10px" c="dimmed">+ {i.containers.length - 4} more</Text>}
                        </Stack>
                      )}
                    </Table.Td>
                    <Table.Td>
                      <Group gap={6} justify="flex-end" wrap="nowrap">
                        {i.enough === true && <Badge color="teal" variant="light">enough</Badge>}
                        {i.enough === false && <Badge color="orange" variant="light">short</Badge>}
                        {i.enough !== true && (
                          <Button size="compact-xs" variant="subtle" leftSection={<IconShoppingCart size={12} />} component={Link} to={`/orders?new=1${i.compound ? `&compound=${i.compound}` : ''}&name=${encodeURIComponent(i.name)}`}>
                            Order
                          </Button>
                        )}
                      </Group>
                    </Table.Td>
                  </Table.Tr>
                )
              })}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        {m && m.items.length === 0 && <Text size="sm" c="dimmed" p="md">No runs left to plan.</Text>}
      </Card>
    </Stack>
  )
}
