import { ActionIcon, Badge, Button, Card, Group, Modal, ScrollArea, SimpleGrid, Stack, Text, ThemeIcon, Title, Tooltip, UnstyledButton } from '@mantine/core'
import { IconCheck, IconChevronRight, IconInbox, IconPencil, IconPlus, IconShoppingCart, IconSignature, IconTruckDelivery, IconX } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'

import { api, patch, type Me } from '../api/client'
import { hasResearchAccess, useApp } from '../components/context'
import { notifyError } from '../components/pickers'
import { MAX_QUICK, defaultQuick, place, quickCatalogue, quickSlots, remove, type QuickFn, type Slots } from './homeQuick'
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

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

export default function Dashboard() {
  const { me } = useApp()
  const kind = homeKind(me)
  const d = useQuery({ queryKey: ['dashboard'], queryFn: () => api<Dash>('/api/dashboard/') })
  const c = d.data?.counts

  return (
    <Stack gap={36}>
      <div>
        <Text c="dimmed" fw={500}>{new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</Text>
        <Title order={1} fz={38}>
          {greeting()}{me?.first_name ? <>, <span className="ct-gradient-text">{me.first_name}</span></> : ''}.
        </Title>
      </div>

      <QuickFunctions kind={kind} />

      {hasResearchAccess(me) && <RoleHome />}

      <MyTasks limit={5} />

      <div>
        <Text fz={22} fw={600} mb="md">Waiting for you</Text>
        <SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }} spacing="md">
          <Waiting to="/eln?view=list&waiting=sign" icon={<IconSignature size={20} />} color="apple" n={c?.to_sign} label="To sign" hint="Your finished experiments" />
          <Waiting to="/eln?view=list&waiting=witness" icon={<IconSignature size={20} />} color="teal" n={c?.to_witness} label="To witness" hint="Colleagues' signed records" />
          <Waiting to="/orders" icon={<IconShoppingCart size={20} />} color="orange" n={c?.orders_to_approve} label="Orders to approve" hint={`${c?.deliveries ?? 0} deliveries expected`} />
          <Waiting to="/instruments" icon={<IconInbox size={20} />} color="cyan" n={c?.inbox} label="Instrument files" hint="Not yet attached" />
        </SimpleGrid>
      </div>

      <Card maw={520}>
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
  )
}

/** The quick functions at the top of Home. Each person chooses their own (up to 12, saved with
 * their account); Edit shows an × on each and a + in each empty place. */
function QuickFunctions({ kind }: { kind: ReturnType<typeof homeKind> }) {
  const { config, me } = useApp()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const catalogue = useMemo(() => quickCatalogue(config, me), [config, me])
  const byId = useMemo(() => new Map(catalogue.map((f) => [f.id, f])), [catalogue])
  const saved = useMemo(() => quickSlots(me?.preferences?.home_quick, catalogue, defaultQuick(kind)), [me?.preferences?.home_quick, catalogue, kind])
  const [draft, setDraft] = useState<Slots | null>(null) // editing when not null
  const [picking, setPicking] = useState<number | null>(null)
  const save = useMutation({
    mutationFn: (slots: Slots) => patch<Me>('/api/me/', { preferences: { home_quick: slots } }),
    onSuccess: (m) => { qc.setQueryData(['me'], m); setDraft(null) },
    onError: notifyError,
  })
  const slots = draft ?? saved
  const shown = draft ? Array.from({ length: MAX_QUICK }, (_, i) => slots[i] ?? null) : slots.filter((x): x is string => !!x)

  return (
    <div>
      <Group justify="space-between" mb="sm">
        <Text fz={22} fw={600}>Quick functions</Text>
        {draft ? (
          <Group gap="xs">
            <Button size="xs" variant="subtle" color="gray" onClick={() => setDraft(defaultQuick(kind).filter((x) => byId.has(x)))}>Reset to defaults</Button>
            <Button size="xs" variant="default" onClick={() => setDraft(null)}>Cancel</Button>
            <Button size="xs" leftSection={<IconCheck size={14} />} loading={save.isPending} onClick={() => save.mutate(draft)}>Save</Button>
          </Group>
        ) : (
          <Button size="xs" variant="subtle" leftSection={<IconPencil size={14} />} onClick={() => setDraft([...saved])}>Edit</Button>
        )}
      </Group>
      <SimpleGrid cols={{ base: 2, xs: 3, sm: 4, lg: 6 }} spacing="md">
        {shown.map((id, i) => {
          const f = id ? byId.get(id) : undefined
          if (draft && !f) {
            return (
              <UnstyledButton key={`empty-${i}`} className="ct-quick-empty" onClick={() => setPicking(i)} aria-label={`Add a quick function in place ${i + 1}`}>
                <IconPlus size={22} stroke={1.6} />
              </UnstyledButton>
            )
          }
          if (!f) return null
          return (
            <Quick
              key={`${f.id}-${i}`}
              f={f}
              onClick={draft ? undefined : () => navigate(f.to)}
              onRemove={draft ? () => setDraft(remove(draft, i)) : undefined}
            />
          )
        })}
        {!draft && shown.length === 0 && (
          <Text size="sm" c="dimmed">No quick functions. Press Edit to choose some.</Text>
        )}
      </SimpleGrid>
      <QuickPicker
        opened={picking !== null}
        onClose={() => setPicking(null)}
        catalogue={catalogue}
        taken={new Set((draft ?? []).filter((x): x is string => !!x))}
        onPick={(id) => { if (draft && picking !== null) setDraft(place(draft, picking, id)); setPicking(null) }}
      />
    </div>
  )
}

/** Every function that can go on Home; those already there are greyed out. */
function QuickPicker({ opened, onClose, catalogue, taken, onPick }: { opened: boolean; onClose: () => void; catalogue: QuickFn[]; taken: Set<string>; onPick: (id: string) => void }) {
  const groups = [...new Set(catalogue.map((f) => f.group))]
  return (
    <Modal opened={opened} onClose={onClose} title="Add a quick function" size="md" scrollAreaComponent={ScrollArea.Autosize}>
      <Stack gap="md">
        {groups.map((g) => (
          <div key={g}>
            <Text className="ct-eyebrow" mb={6}>{g}</Text>
            <Stack gap={4}>
              {catalogue.filter((f) => f.group === g).map((f) => {
                const used = taken.has(f.id)
                return (
                  <UnstyledButton key={f.id} className="ct-quick-option" disabled={used} data-disabled={used || undefined} onClick={() => onPick(f.id)}>
                    <ThemeIcon size={30} radius="md" variant="light" color={used ? 'gray' : f.color}><f.icon size={18} /></ThemeIcon>
                    <Text size="sm" fw={500} c={used ? 'dimmed' : undefined}>{f.label}</Text>
                    {used && <Text size="xs" c="dimmed" ml="auto">already on Home</Text>}
                  </UnstyledButton>
                )
              })}
            </Stack>
          </div>
        ))}
      </Stack>
    </Modal>
  )
}

function Quick({ f, onClick, onRemove }: { f: QuickFn; onClick?: () => void; onRemove?: () => void }) {
  return (
    <Card padding="md" style={{ height: '100%', position: 'relative', cursor: onClick ? 'pointer' : undefined }} onClick={onClick} className={onClick ? 'ct-lift' : 'ct-quick-editing'}>
      {onRemove && (
        <Tooltip label="Remove from Home">
          <ActionIcon size="sm" radius="xl" color="red" variant="filled" pos="absolute" top={6} right={6} aria-label={`Remove ${f.label}`} onClick={(e) => { e.stopPropagation(); onRemove() }}>
            <IconX size={12} stroke={2.4} />
          </ActionIcon>
        </Tooltip>
      )}
      <ThemeIcon size={40} radius="md" color={f.color} variant="light"><f.icon size={22} /></ThemeIcon>
      <Text fw={600} size="sm" mt="sm">{f.label}</Text>
    </Card>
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
