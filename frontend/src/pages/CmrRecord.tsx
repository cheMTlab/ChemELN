/** Record of work with carcinogenic, mutagenic and reprotoxic substances (EU 2004/37/EC). */
import { Alert, Anchor, Badge, Box, Button, Card, Grid, Group, SegmentedControl, SimpleGrid, Stack, Switch, Table, Text, TextInput, ThemeIcon, Title, UnstyledButton } from '@mantine/core'
import { IconAlertTriangle, IconDownload, IconPrinter, IconShieldHalfFilled } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'

import { api } from '../api/client'
import { useApp } from '../components/context'

type Rec = {
  date: string
  source: 'experiment' | 'inventory'
  activity: string
  experiment_id: string | null
  role: string
  substance: string
  cas: string
  category: '1A/1B' | '2'
  effects: string[]
  h_codes: string[]
  amount: number | null
  unit: string
  duration: string
  conditions: string
  container: string
  location: string
}
type Sub = { substance: string; cas: string; category: string; effects: string[]; h_codes: string[]; handlings: number; first: string; last: string; totals: Record<string, number> }
type Report = { person: { id: string; name: string; email: string }; generated: string; summary: { handlings: number; days: number; category_1: number; substances: Sub[] }; records: Rec[] }
type Person = { id: string; name: string; email: string; handlings_12m: number; category_1_12m: number; last: string | null; active?: boolean }

// local calendar date (toISOString would give the UTC date, a day off near midnight)
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const PERIODS = [
  { value: '3m', label: '3 months' },
  { value: '12m', label: '12 months' },
  { value: '5y', label: '5 years' },
  { value: 'all', label: 'All' },
  { value: 'custom', label: 'Custom' },
]
const EFFECT_COLOR: Record<string, string> = { carcinogenic: 'red', mutagenic: 'grape', reprotoxic: 'pink' }

function Tile({ label, value, color }: { label: string; value: string | number; color?: string }) {
  return (
    <Card padding="md">
      <Text size="xs" c="dimmed">{label}</Text>
      <Text fz={28} fw={700} c={color}>{value}</Text>
    </Card>
  )
}

export default function CmrRecord() {
  const { me } = useApp()
  const people = useQuery({ queryKey: ['cmr-people'], queryFn: () => api<Person[]>('/api/safety/cmr-people/') })
  const [who, setWho] = useState<string | null>(null)
  const [period, setPeriod] = useState('12m')
  const [from, setFrom] = useState(iso(new Date(Date.now() - 365 * 864e5)))
  const [to, setTo] = useState(iso(new Date()))
  const [cat2, setCat2] = useState(true)
  const range = useMemo(() => {
    const now = new Date()
    if (period === 'custom') return { from, to }
    if (period === 'all') return { from: '', to: '' }
    const days = period === '3m' ? 91 : period === '12m' ? 365 : 5 * 365
    return { from: iso(new Date(now.getTime() - days * 864e5)), to: iso(now) }
  }, [period, from, to])
  const qs = `?${who ? `user=${who}&` : ''}from=${range.from}&to=${range.to}&cat2=${cat2 ? 1 : 0}`
  const rep = useQuery({ queryKey: ['cmr', qs], queryFn: () => api<Report>(`/api/safety/cmr-report/${qs}`) })
  const r = rep.data
  const many = (people.data?.length ?? 0) > 1

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="end" wrap="wrap">
        <div>
          <Group gap="sm">
            <ThemeIcon size={40} radius="md" color="red" variant="light"><IconShieldHalfFilled size={24} /></ThemeIcon>
            <Title order={1} fz={30}>CMR exposure record</Title>
          </Group>
          <Text c="dimmed" mt={6} maw={760}>
            Every handling of carcinogenic, mutagenic or reprotoxic substances, taken from the lab book and the inventory. EU law (Directive 2004/37/EC) asks for this record for category 1A/1B substances and for it to be kept for 40 years. Print it or download the CSV for your safety officer.
          </Text>
        </div>
        <Group gap="xs" className="ct-noprint">
          <Button variant="default" leftSection={<IconPrinter size={16} />} onClick={() => window.print()}>Print</Button>
          <Button leftSection={<IconDownload size={16} />} component="a" href={`/api/safety/cmr-report/${qs}&export=csv`}>CSV</Button>
        </Group>
      </Group>

      <Grid gutter="lg">
        {many && (
          <Grid.Col span={{ base: 12, md: 3 }} className="ct-noprint">
            <Card padding="xs">
              <Text size="xs" fw={600} c="dimmed" tt="uppercase" px="xs" py={6} style={{ letterSpacing: '0.04em' }}>People (last 12 months)</Text>
              {people.data?.map((p) => {
                const active = (who ?? me?.id) === p.id
                return (
                  <UnstyledButton key={p.id} onClick={() => setWho(p.id === me?.id ? null : p.id)} px="xs" py={8} style={{ display: 'block', width: '100%', borderRadius: 8, background: active ? 'var(--mantine-color-apple-light)' : undefined }}>
                    <Group justify="space-between" wrap="nowrap">
                      <div style={{ minWidth: 0 }}>
                        <Text size="sm" fw={active ? 600 : 500} style={{ wordBreak: 'break-word' }}>{p.name}</Text>
                        <Text size="10px" c="dimmed">{p.active === false ? 'left · ' : ''}{p.last ? `last ${p.last}` : 'no CMR handling'}</Text>
                      </div>
                      {p.category_1_12m > 0 ? <Badge color="red" variant="light">{p.category_1_12m}</Badge> : p.handlings_12m > 0 ? <Badge color="orange" variant="light">{p.handlings_12m}</Badge> : null}
                    </Group>
                  </UnstyledButton>
                )
              })}
            </Card>
          </Grid.Col>
        )}
        <Grid.Col span={{ base: 12, md: many ? 9 : 12 }}>
          <Stack>
            <Card padding="sm" className="ct-noprint">
              <Group gap="md" wrap="wrap" align="end">
                <SegmentedControl data={PERIODS} value={period} onChange={setPeriod} />
                {period === 'custom' && (
                  <>
                    <TextInput type="date" label="From" value={from} onChange={(e) => setFrom(e.target.value)} w={160} />
                    <TextInput type="date" label="To" value={to} onChange={(e) => setTo(e.target.value)} w={160} />
                  </>
                )}
                <Switch label="Include category 2 (suspected)" checked={cat2} onChange={(e) => setCat2(e.currentTarget.checked)} />
              </Group>
            </Card>

            {r && (
              <>
                <Text fw={600} fz={20}>{r.person.name} <Text span c="dimmed" fz="sm" fw={400}>· {r.person.email} · {range.from || 'beginning'} to {range.to || 'today'}</Text></Text>
                <SimpleGrid cols={{ base: 2, md: 4 }}>
                  <Tile label="Handlings" value={r.summary.handlings} />
                  <Tile label="Days with exposure" value={r.summary.days} />
                  <Tile label="Category 1A/1B handlings" value={r.summary.category_1} color={r.summary.category_1 ? 'red' : undefined} />
                  <Tile label="Different substances" value={r.summary.substances.length} />
                </SimpleGrid>

                {r.summary.handlings === 0 ? (
                  <Alert color="teal" variant="light">No CMR substance handled in this period.</Alert>
                ) : (
                  <>
                    <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }}>
                      {r.summary.substances.map((s) => (
                        <Card key={s.substance + s.cas} padding="md" style={{ borderLeft: `4px solid var(--mantine-color-${s.category === '1A/1B' ? 'red' : 'orange'}-6)` }}>
                          <Group justify="space-between" align="start" wrap="nowrap">
                            <div style={{ minWidth: 0 }}>
                              <Text fw={700} style={{ wordBreak: 'break-word' }}>{s.substance}</Text>
                              {s.cas && <Text size="xs" c="dimmed">CAS {s.cas}</Text>}
                            </div>
                            <Badge color={s.category === '1A/1B' ? 'red' : 'orange'}>Cat. {s.category}</Badge>
                          </Group>
                          <Group gap={4} mt={8}>
                            {s.effects.map((e) => <Badge key={e} size="xs" variant="light" color={EFFECT_COLOR[e]}>{e}</Badge>)}
                            {s.h_codes.map((h) => <Badge key={h} size="xs" variant="outline" color="gray">{h}</Badge>)}
                          </Group>
                          <Group justify="space-between" mt={10}>
                            <Text size="sm"><b>{s.handlings}</b> handling{s.handlings > 1 ? 's' : ''}</Text>
                            <Text size="sm" ff="ui-monospace, Menlo, monospace">{Object.entries(s.totals).map(([u, v]) => `${v} ${u}`).join(' + ') || '—'}</Text>
                          </Group>
                          <Text size="10px" c="dimmed" mt={2}>{s.first === s.last ? s.first : `${s.first} → ${s.last}`}</Text>
                        </Card>
                      ))}
                    </SimpleGrid>

                    <Card padding={0}>
                      <Table.ScrollContainer minWidth={820}>
                        <Table verticalSpacing={8} striped>
                          <Table.Thead>
                            <Table.Tr>
                              <Table.Th>Date</Table.Th>
                              <Table.Th>Substance</Table.Th>
                              <Table.Th ta="right">Amount</Table.Th>
                              <Table.Th>Activity</Table.Th>
                              <Table.Th>Conditions</Table.Th>
                              <Table.Th>Bottle</Table.Th>
                            </Table.Tr>
                          </Table.Thead>
                          <Table.Tbody>
                            {r.records.map((x, i) => (
                              <Table.Tr key={i}>
                                <Table.Td style={{ whiteSpace: 'nowrap' }}><Text size="sm">{x.date}</Text></Table.Td>
                                <Table.Td>
                                  <Group gap={6} wrap="nowrap">
                                    {x.category === '1A/1B' && <IconAlertTriangle size={14} color="var(--mantine-color-red-6)" />}
                                    <Text size="sm" fw={500}>{x.substance}</Text>
                                  </Group>
                                  <Text size="10px" c="dimmed">{x.role || 'inventory'}{x.cas ? ` · ${x.cas}` : ''}</Text>
                                </Table.Td>
                                <Table.Td ta="right" style={{ whiteSpace: 'nowrap' }}><Text size="sm" ff="ui-monospace, Menlo, monospace">{x.amount ?? '—'} {x.unit}</Text></Table.Td>
                                <Table.Td>
                                  {x.experiment_id ? <Anchor component={Link} to={`/eln/${x.experiment_id}`} size="sm">{x.activity}</Anchor> : <Text size="sm">{x.activity}</Text>}
                                </Table.Td>
                                <Table.Td><Text size="xs">{[x.duration, x.conditions].filter(Boolean).join(' · ') || '—'}</Text></Table.Td>
                                <Table.Td>
                                  <Text size="xs" ff="ui-monospace, Menlo, monospace">{x.container || '—'}</Text>
                                  {x.location && <Text size="10px" c="dimmed">{x.location}</Text>}
                                </Table.Td>
                              </Table.Tr>
                            ))}
                          </Table.Tbody>
                        </Table>
                      </Table.ScrollContainer>
                    </Card>
                  </>
                )}
                <Box className="ct-printonly">
                  <Text size="xs" c="dimmed">Generated by CheMTlab on {new Date(r.generated).toLocaleString()}. Signature of the employee: ____________________ Safety officer: ____________________</Text>
                </Box>
              </>
            )}
          </Stack>
        </Grid.Col>
      </Grid>
    </Stack>
  )
}
