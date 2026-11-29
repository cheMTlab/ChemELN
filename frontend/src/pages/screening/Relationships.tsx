import { Alert, Box, Card, Grid, Group, List, Select, Stack, Table, Text, Tooltip } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { api } from '../../api/client'
import type { Campaign, Relationships as Rel } from '../../api/modules'

function heat(t: number) {
  // white → apple blue → purple
  const a = Math.max(0, Math.min(1, t))
  return `hsl(${215 - 70 * a} ${40 + 50 * a}% ${97 - 45 * a}%)`
}

export default function Relationships({ c }: { c: Campaign }) {
  const rel = useQuery({ queryKey: ['relationships', c.id], queryFn: () => api<Rel>(`/api/campaigns/${c.id}/relationships/`) })
  const [resp, setResp] = useState<string | null>(c.responses[0]?.id ?? null)
  const d = rel.data
  if (!d) return null
  const matrix = resp ? d.interactions[resp]?.matrix : undefined
  const names = d.variables
  return (
    <Grid gutter="lg">
      <Grid.Col span={{ base: 12, md: 7 }}>
        <Card>
          <Group justify="space-between" mb="sm">
            <div>
              <Text fw={600}>Which variables act together?</Text>
              <Text size="xs" c="dimmed">Interaction strength: how much the effect of one variable depends on the other (share of variation explained by A×B).</Text>
            </div>
            <Select size="xs" w={160} data={c.responses.map((r) => ({ value: r.id, label: r.name }))} value={resp} onChange={setResp} />
          </Group>
          {names.length < 2 ? <Alert color="gray">Screen at least two variables to look for links.</Alert> : (
            <Box style={{ overflowX: 'auto' }}>
              <table style={{ borderCollapse: 'separate', borderSpacing: 4 }}>
                <thead>
                  <tr>
                    <th />
                    {names.map((n) => <th key={n}><Text size="xs" fw={600} style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)', maxHeight: 120 }}>{n}</Text></th>)}
                  </tr>
                </thead>
                <tbody>
                  {names.map((rn, i) => (
                    <tr key={rn}>
                      <th style={{ textAlign: 'right', paddingRight: 8 }}><Text size="xs" fw={600}>{rn}</Text></th>
                      {names.map((cn, j) => {
                        const cell = matrix?.[i]?.[j]
                        const diag = i === j
                        return (
                          <td key={cn}>
                            <Tooltip disabled={diag || !cell} label={cell ? `${rn} × ${cn}: explains ${(cell.gain * 100).toFixed(1)} % (F = ${cell.f})` : ''}>
                              <div style={{ width: 64, height: 48, borderRadius: 10, display: 'grid', placeItems: 'center', background: diag ? '#f5f5f7' : cell ? heat(cell.strength) : '#fafafa', border: '1px solid var(--ct-line)' }}>
                                <Text size="xs" fw={600} c={cell && cell.strength > 0.6 ? 'white' : 'dimmed'}>{diag ? '—' : cell ? `${(cell.gain * 100).toFixed(0)} %` : '·'}</Text>
                              </div>
                            </Tooltip>
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </Box>
          )}
        </Card>
        {d.design.length > 1 && (
          <Card mt="lg">
            <Text fw={600}>Were variables changed independently?</Text>
            <Text size="xs" c="dimmed" mb="sm">Correlation between factors in the runs as designed. High values mean their effects cannot be separated.</Text>
            <Table withColumnBorders>
              <Table.Thead><Table.Tr><Table.Th />{names.map((n) => <Table.Th key={n}>{n}</Table.Th>)}</Table.Tr></Table.Thead>
              <Table.Tbody>
                {names.map((rn, i) => (
                  <Table.Tr key={rn}>
                    <Table.Td fw={600}>{rn}</Table.Td>
                    {names.map((cn, j) => {
                      const r = d.design[i]?.[j] ?? 0
                      return <Table.Td key={cn} bg={i !== j && r >= 0.5 ? 'var(--mantine-color-red-light)' : undefined} ta="center">{i === j ? '—' : r.toFixed(2)}</Table.Td>
                    })}
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Card>
        )}
      </Grid.Col>
      <Grid.Col span={{ base: 12, md: 5 }}>
        <Stack>
          <Card style={{ background: 'linear-gradient(180deg,#f5f9ff,#ffffff)' }}>
            <Text className="ct-eyebrow" mb="xs">What the data says</Text>
            <List spacing="xs">
              {d.plain.map((p, i) => <List.Item key={i}><Text size="sm">{p}</Text></List.Item>)}
            </List>
            {!d.plain.length && <Text size="sm" c="dimmed">Enter results for finished runs to see relationships.</Text>}
          </Card>
          {d.responses.length > 0 && (
            <Card>
              <Text fw={600} mb="xs">Between responses</Text>
              {d.responses.map((r) => (
                <Group key={`${r.a}-${r.b}`} justify="space-between">
                  <Text size="sm">{r.a} ↔ {r.b}</Text>
                  <Text size="sm" fw={600} c={Math.abs(r.r) >= 0.6 ? 'orange' : 'dimmed'}>r = {r.r.toFixed(2)} (n = {r.n})</Text>
                </Group>
              ))}
            </Card>
          )}
        </Stack>
      </Grid.Col>
    </Grid>
  )
}
