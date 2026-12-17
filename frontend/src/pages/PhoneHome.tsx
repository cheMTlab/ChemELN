/** The phone app's home (the installed web app opens here): what is waiting for you at the bench,
 * your experiments with their pick-up rounds, and big buttons for scanning, finding a chemical and
 * the lab map. */
import { Alert, Anchor, Badge, Box, Card, Group, Loader, SimpleGrid, Stack, Text, TextInput, ThemeIcon, Title, UnstyledButton } from '@mantine/core'
import { useDebouncedValue } from '@mantine/hooks'
import { IconBarcode, IconBell, IconChevronRight, IconClipboardList, IconMap2, IconMapPin, IconMessages, IconRoute, IconSearch } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useNavigate, useOutletContext } from 'react-router-dom'

import { api, type InstanceConfig, type Me } from '../api/client'
import { hasResearchAccess } from '../components/context'
import { TodayWidget } from './projects/DailyWork'
import type { ExperimentSummary } from '../api/modules'
import type { Container, Page } from '../api/types'
import { statusLabel } from '../eln/labels'

type Note = { id: string; kind: string; title: string; body: string; url: string; read_at: string | null; created_at: string }
const rows = <T,>(p: Page<T> | T[] | undefined): T[] => (Array.isArray(p) ? p : (p?.results ?? []))

function Tile({ to, icon, label, hint, color }: { to: string; icon: React.ReactNode; label: string; hint: string; color: string }) {
  return (
    <UnstyledButton component={Link} to={to} style={{ display: 'block' }}>
      <Card withBorder radius="lg" padding="md" h="100%">
        <ThemeIcon size={44} radius="md" color={color} variant="light">{icon}</ThemeIcon>
        <Text fw={700} mt="sm">{label}</Text>
        <Text size="xs" c="dimmed">{hint}</Text>
      </Card>
    </UnstyledButton>
  )
}

export default function PhoneHome() {
  const navigate = useNavigate()
  const { me, config } = useOutletContext<{ me?: Me; config: InstanceConfig }>()
  const [q, setQ] = useState('')
  const [dq] = useDebouncedValue(q.trim(), 300)

  const notes = useQuery({ queryKey: ['notifications', 'pick'], queryFn: () => api<Page<Note>>('/api/notifications/?unread=1') })
  const exps = useQuery({ queryKey: ['experiments', 'mine-phone'], queryFn: () => api<Page<ExperimentSummary>>('/api/experiments/?mine=1&page_size=8') })
  const found = useQuery({
    queryKey: ['containers', 'phone', dq],
    queryFn: () => api<Page<Container>>(`/api/containers/?q=${encodeURIComponent(dq)}&page_size=8`),
    enabled: dq.length >= 2,
  })

  const rounds = rows(notes.data).filter((n) => n.kind === 'pick_list' && n.url)
  const others = rows(notes.data).filter((n) => n.kind !== 'pick_list').length
  const open = rows(exps.data).filter((e) => !e.is_locked && (e.status === 'draft' || e.status === 'in_progress'))
  const maps = config.features?.lab_maps !== false
  const first = (me?.display_name ?? '').split(/\s+/)[0]

  return (
    <Box maw={560} mx="auto">
      <Title order={2}>{first ? `Hi ${first}` : 'Hello'}</Title>
      <Text c="dimmed" size="sm" mb="md">At the bench with {config.instance_name || 'CheMTlab'}.</Text>

      {hasResearchAccess(me) && (
        <Box mb="md">
          <TodayWidget compact />
        </Box>
      )}

      <TextInput size="md" radius="xl" leftSection={<IconSearch size={18} />} placeholder="Find a chemical: name, CAS, formula, code"
        value={q} onChange={(e) => setQ(e.target.value)} mb="md" aria-label="Find a chemical" />
      {dq.length >= 2 && (
        <Card withBorder radius="lg" padding="xs" mb="md">
          {found.isLoading && <Group justify="center" p="sm"><Loader size="sm" /></Group>}
          {found.data && !rows(found.data).length && <Text size="sm" c="dimmed" p="xs">No bottle found.</Text>}
          <Stack gap={0}>
            {rows(found.data).map((c) => (
              <Group key={c.id} justify="space-between" wrap="nowrap" p={8} style={{ borderBottom: '1px solid #f1f3f5' }}>
                <UnstyledButton onClick={() => navigate(`/containers/${c.id}`)} style={{ minWidth: 0, flex: 1 }}>
                  <Text fw={600} size="sm" truncate>{c.compound_detail.name}</Text>
                  <Text size="xs" c="dimmed" truncate>{c.location_path || 'no place'} · {Number(c.amount)} {c.unit}{c.label_code ? ` · ${c.label_code}` : ''}</Text>
                </UnstyledButton>
                {maps && c.location && (
                  <Anchor component={Link} to={`/labs?find=${c.location}`} size="xs" style={{ whiteSpace: 'nowrap' }}>
                    <Group gap={2} wrap="nowrap"><IconMapPin size={14} />Map</Group>
                  </Anchor>
                )}
              </Group>
            ))}
          </Stack>
        </Card>
      )}

      {rounds.length > 0 && (
        <Stack gap="xs" mb="md">
          {rounds.map((n) => (
            <UnstyledButton key={n.id} component={Link} to={n.url}>
              <Card radius="lg" padding="md" style={{ background: 'linear-gradient(135deg,#0ca678,#1c7ed6)', color: 'white' }}>
                <Group justify="space-between" wrap="nowrap">
                  <Group gap="sm" wrap="nowrap">
                    <IconRoute size={28} />
                    <Box>
                      <Text fw={700}>{n.title}</Text>
                      <Text size="xs" opacity={0.85}>{n.body || 'Sent from the computer'} · tap to start</Text>
                    </Box>
                  </Group>
                  <IconChevronRight size={22} />
                </Group>
              </Card>
            </UnstyledButton>
          ))}
        </Stack>
      )}

      <SimpleGrid cols={2} spacing="sm" mb="md">
        <Tile to="/stocktake" icon={<IconBarcode size={26} />} label="Scan" hint="A bottle's label: what and where" color="blue" />
        {maps && <Tile to="/labs" icon={<IconMap2 size={26} />} label="Lab map" hint="Where things are" color="teal" />}
        <Tile to="/stocktake?mode=stocktake" icon={<IconClipboardList size={26} />} label="Stock-take" hint="Scan a shelf, works offline" color="grape" />
        <Tile to="/messages" icon={<IconMessages size={26} />} label="Messages" hint={others ? `${others} unread notifications` : 'Your group'} color="orange" />
      </SimpleGrid>

      <Group justify="space-between" mb={6}>
        <Text fw={700}>Your experiments</Text>
        <Anchor component={Link} to="/eln" size="sm">All</Anchor>
      </Group>
      {exps.isLoading && <Loader size="sm" />}
      {exps.data && !open.length && <Alert color="gray" icon={<IconBell size={16} />}>No open experiments. Plan one on the computer, then send its pick-up round here.</Alert>}
      <Stack gap="xs">
        {open.map((e) => (
          <Card key={e.id} withBorder radius="lg" padding="sm">
            <Group justify="space-between" wrap="nowrap">
              <UnstyledButton component={Link} to={`/eln/${e.id}`} style={{ minWidth: 0, flex: 1 }}>
                <Group gap={6} wrap="nowrap">
                  <Badge variant="light" color="gray" style={{ textTransform: 'none', flexShrink: 0 }}>{e.code}</Badge>
                  <Text fw={600} size="sm" truncate>{e.title}</Text>
                </Group>
                <Text size="xs" c="dimmed">{statusLabel(e.status)}</Text>
              </UnstyledButton>
              <Anchor component={Link} to={`/pick/${e.id}`} size="sm" fw={600} style={{ whiteSpace: 'nowrap' }}>
                <Group gap={4} wrap="nowrap"><IconRoute size={16} />Pick up</Group>
              </Anchor>
            </Group>
          </Card>
        ))}
      </Stack>
    </Box>
  )
}
