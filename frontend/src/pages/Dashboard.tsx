import { Anchor, Badge, Box, Button, Card, Grid, Group, Progress, SimpleGrid, Stack, Text, ThemeIcon, Title, UnstyledButton } from '@mantine/core'
import {
  IconAlertTriangle,
  IconBarcode,
  IconChartDots3,
  IconChevronRight,
  IconFlask,
  IconInbox,
  IconNotebook,
  IconShoppingCart,
  IconSignature,
  IconTruckDelivery,
  IconAtom2,
} from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'

import { api } from '../api/client'
import type { AlertKey, Alerts } from '../api/types'
import { hasResearchAccess, useApp } from '../components/context'
import { fmtDateTime, StatusBadge } from '../components/pickers'
import { ReactionScheme } from '../components/SmilesImage'
import { CampaignPreview, ExperimentPreview } from '../components/Previews'
import { MyTasks } from './Messages'
import { homeKind, RoleHome } from './projects/RoleHome'

type Brief = { id: string; code: string; title: string; status: string; owner: string; updated_at: string; reaction_smiles: string }
type Dash = {
  counts: Record<'my_open' | 'to_sign' | 'to_witness' | 'orders_to_approve' | 'deliveries' | 'my_orders_open' | 'inbox', number>
  recent: Brief[]
  to_witness: Brief[]
  to_sign: Brief[]
  campaigns: { id: string; title: string; done: number; total: number }[]
}

const ALERTS: { key: AlertKey; label: string; color: string }[] = [
  { key: 'expired', label: 'Expired', color: 'red' },
  { key: 'peroxide_retest', label: 'Peroxide re-test due', color: 'red' },
  { key: 'storage_conflicts', label: 'Storage conflicts', color: 'orange' },
  { key: 'expiring_soon', label: 'Expiring within 30 days', color: 'yellow' },
  { key: 'low_stock', label: 'Low stock', color: 'blue' },
]

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

export default function Dashboard() {
  const { me } = useApp()
  const kind = homeKind(me)
  const navigate = useNavigate()
  const d = useQuery({ queryKey: ['dashboard'], queryFn: () => api<Dash>('/api/dashboard/') })
  const alerts = useQuery({ queryKey: ['alerts'], queryFn: () => api<Alerts>('/api/containers/alerts/') })
  const c = d.data?.counts
  const alertTotal = ALERTS.reduce((n, a) => n + (alerts.data?.[a.key]?.count ?? 0), 0)

  return (
    <Stack gap={36}>
      <div>
        <Text c="dimmed" fw={500}>{new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</Text>
        <Title order={1} fz={38}>
          {greeting()}{me?.first_name ? <>, <span className="ct-gradient-text">{me.first_name}</span></> : ''}.
        </Title>
      </div>

      <SimpleGrid cols={{ base: 2, sm: 4, lg: 7 }} spacing="md">
        {kind !== 'pi' && <Quick icon={<IconNotebook />} label="New experiment" color="apple" onClick={() => navigate('/eln?new=1')} />}
        <Quick icon={<IconBarcode />} label="Scan a label" color="dark" onClick={() => navigate('/stocktake')} />
        <Quick icon={<IconFlask />} label="Add a bottle" color="teal" onClick={() => navigate('/inventory/new')} />
        <Quick icon={<IconShoppingCart />} label="Order reagents" color="orange" onClick={() => navigate('/orders?new=1')} />
        {kind !== 'pi' && kind !== 'student' && <Quick icon={<IconChartDots3 />} label="Screening campaign" color="grape" onClick={() => navigate('/screening?new=1')} />}
        {kind !== 'student' && <Quick icon={<IconInbox />} label="Instrument inbox" color="cyan" onClick={() => navigate('/instruments')} />}
        {kind !== 'pi' && kind !== 'student' && <Quick icon={<IconAtom2 />} label="Comp-chem studio" color="indigo" onClick={() => navigate('/studio')} />}
      </SimpleGrid>

      {hasResearchAccess(me) && <RoleHome />}

      <MyTasks limit={5} />

      <div>
        <Text fz={22} fw={600} mb="md">Waiting for you</Text>
        <SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }} spacing="md">
          <Waiting to="/eln?mine=1" icon={<IconSignature size={20} />} color="apple" n={c?.to_sign} label="To sign" hint="Your finished experiments" />
          <Waiting to="/eln" icon={<IconSignature size={20} />} color="teal" n={c?.to_witness} label="To witness" hint="Colleagues' signed records" />
          <Waiting to="/orders" icon={<IconShoppingCart size={20} />} color="orange" n={c?.orders_to_approve} label="Orders to approve" hint={`${c?.deliveries ?? 0} deliveries expected`} />
          <Waiting to="/instruments" icon={<IconInbox size={20} />} color="cyan" n={c?.inbox} label="Instrument files" hint="Not yet attached" />
        </SimpleGrid>
      </div>

      <Grid gutter={32}>
        <Grid.Col span={{ base: 12, lg: 8 }}>
          <Group justify="space-between" mb="md">
            <Text fz={22} fw={600}>Your recent experiments</Text>
            <Anchor component={Link} to="/eln?mine=1" size="sm">See all</Anchor>
          </Group>
          <Stack gap="sm">
            {d.data?.recent.map((e) => (
              <ExperimentPreview key={e.id} id={e.id}>
              <Card component={Link} to={`/eln/${e.id}`} padding="md" className="ct-lift">
                <Group justify="space-between" wrap="nowrap">
                  <div style={{ minWidth: 0 }}>
                    <Group gap="xs">
                      <Text size="xs" ff="ui-monospace, Menlo, monospace" c="dimmed">{e.code}</Text>
                      <StatusBadge status={e.status} />
                    </Group>
                    <Text fw={600} style={{ wordBreak: 'break-word' }}>{e.title}</Text>
                    <Text size="xs" c="dimmed">Updated {fmtDateTime(e.updated_at)}</Text>
                  </div>
                  {e.reaction_smiles && (
                    <Box visibleFrom="sm" w={300} style={{ flexShrink: 0 }}>
                      <ReactionScheme smiles={e.reaction_smiles} />
                    </Box>
                  )}
                </Group>
              </Card>
              </ExperimentPreview>
            ))}
            {d.data?.recent.length === 0 && (
              <Card>
                <Text c="dimmed">No experiments yet.</Text>
                <Button mt="sm" onClick={() => navigate('/eln?new=1')}>Start your first experiment</Button>
              </Card>
            )}
          </Stack>
        </Grid.Col>
        <Grid.Col span={{ base: 12, lg: 4 }}>
          <Stack gap="md">
            <Card>
              <Group justify="space-between" mb="xs">
                <Text fw={600}>Chemical inventory</Text>
                {alertTotal === 0 ? <Badge color="teal">All good</Badge> : <Badge color="orange">{alertTotal} alerts</Badge>}
              </Group>
              <Stack gap={8}>
                {ALERTS.map((a) => {
                  const x = alerts.data?.[a.key]
                  if (!x?.count) return null
                  return (
                    <div key={a.key}>
                      <Group justify="space-between">
                        <Group gap={6}>
                          <IconAlertTriangle size={14} color={`var(--mantine-color-${a.color}-6)`} />
                          <Text size="sm">{a.label}</Text>
                        </Group>
                        <Text size="sm" fw={600}>{x.count}</Text>
                      </Group>
                      {x.items.slice(0, 3).map((it) => (
                        <Anchor key={it.id} component={Link} to={`/containers/${it.id}`} size="xs" c="dimmed" display="block" ml={20}>
                          {it.compound_detail.name} · {it.barcode}
                        </Anchor>
                      ))}
                    </div>
                  )
                })}
                {alertTotal === 0 && <Text size="sm" c="dimmed">Nothing expired, expiring or misplaced.</Text>}
              </Stack>
            </Card>
            {(d.data?.campaigns.length ?? 0) > 0 && (
              <Card>
                <Text fw={600} mb="xs">Running campaigns</Text>
                <Stack gap="sm">
                  {d.data!.campaigns.map((k) => (
                    <CampaignPreview key={k.id} id={k.id}>
                      <UnstyledButton onClick={() => navigate(`/screening/${k.id}`)}>
                        <Text size="sm" fw={500}>{k.title}</Text>
                        <Progress value={k.total ? (100 * k.done) / k.total : 0} size="sm" mt={4} />
                        <Text size="xs" c="dimmed">{k.done} / {k.total} runs</Text>
                      </UnstyledButton>
                    </CampaignPreview>
                  ))}
                </Stack>
              </Card>
            )}
            <Card>
              <Text fw={600} mb="xs">Your groups</Text>
              {me?.memberships.map((m) => (
                <Group key={m.group_id} justify="space-between" mt={6}>
                  <Text size="sm">{m.group_name}</Text>
                  <Badge color="gray">{m.role}</Badge>
                </Group>
              ))}
              {!me?.memberships.length && <Text size="sm" c="dimmed">Not in a group yet: ask your PI.</Text>}
              <Group mt="sm" gap={6}>
                <IconTruckDelivery size={14} color="#6e6e73" />
                <Text size="xs" c="dimmed">{c?.my_orders_open ?? 0} of your orders open</Text>
              </Group>
            </Card>
          </Stack>
        </Grid.Col>
      </Grid>
    </Stack>
  )
}

function Quick({ icon, label, color, onClick }: { icon: ReactNode; label: string; color: string; onClick: () => void }) {
  return (
    <UnstyledButton onClick={onClick}>
      <Card padding="md" style={{ height: '100%' }}>
        <ThemeIcon size={40} radius="md" color={color} variant="light">{icon}</ThemeIcon>
        <Text fw={600} size="sm" mt="sm">{label}</Text>
      </Card>
    </UnstyledButton>
  )
}

function Waiting({ to, icon, color, n, label, hint }: { to: string; icon: ReactNode; color: string; n?: number; label: string; hint: string }) {
  return (
    <Card component={Link} to={to} padding="lg">
      <Group justify="space-between" align="start">
        <ThemeIcon size={36} radius="xl" color={color} variant="light">{icon}</ThemeIcon>
        <IconChevronRight size={16} color="#aeaeb2" />
      </Group>
      <Text fz={34} fw={700} mt="sm" lh={1} c={n ? undefined : 'dimmed'}>{n ?? '–'}</Text>
      <Text fw={600} mt={4}>{label}</Text>
      <Text size="xs" c="dimmed">{hint}</Text>
    </Card>
  )
}
