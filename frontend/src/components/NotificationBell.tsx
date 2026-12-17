import { Avatar, Badge, Box, Button, Collapse, Divider, Group, Indicator, NavLink, Popover, ScrollArea, Stack, Switch, Text, UnstyledButton } from '@mantine/core'
import { IconAdjustments, IconBell, IconExternalLink, IconLogout, IconMessages, IconPalette, IconSettings } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { api, patch, post, type Me } from '../api/client'
import { fmtDateTime } from './pickers'

type Note = { id: string; kind: string; title: string; body: string; url: string; read_at: string | null; created_at: string }
type Page<T> = { results: T[] } | T[]

const rows = <T,>(p: Page<T> | undefined): T[] => (Array.isArray(p) ? p : (p?.results ?? []))

export const initialsOf = (name: string | undefined) =>
  (name ?? '?')
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()

/** The person's badge at the top right: unread notifications show as a count on it, and it opens
 * one menu with the notifications and the account items (settings, sign out). */
export default function AccountMenu({ me, messages, onLogout }: { me?: Me; messages: boolean; onLogout: () => void }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [emailPrefs, setEmailPrefs] = useState(false)
  const count = useQuery({
    queryKey: ['notifications', 'count'],
    queryFn: () => api<{ unread: number }>('/api/notifications/count/'),
    refetchInterval: 60_000,
  })
  const list = useQuery({
    queryKey: ['notifications', 'list'],
    queryFn: () => api<Page<Note>>('/api/notifications/'),
    enabled: open,
  })
  const refresh = () => qc.invalidateQueries({ queryKey: ['notifications'] })
  const readOne = useMutation({ mutationFn: (id: string) => post(`/api/notifications/${id}/read/`), onSuccess: refresh })
  const readAll = useMutation({ mutationFn: () => post('/api/notifications/read-all/'), onSuccess: refresh })
  const prefs = useMutation({
    mutationFn: (body: Partial<Me>) => patch('/api/me/', body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
  })
  const unread = count.data?.unread ?? 0
  const notes = rows(list.data)
  const go = (to: string) => { setOpen(false); navigate(to) }
  const firstName = me?.first_name || me?.display_name?.split(/\s+/)[0] || ''

  return (
    <Popover opened={open} onChange={setOpen} position="bottom-end" shadow="lg" width={360}>
      <Popover.Target>
        <UnstyledButton
          className="ct-account"
          onClick={() => setOpen((o) => !o)}
          aria-label={unread ? `Account and ${unread} unread notifications` : 'Account and notifications'}
          aria-expanded={open}
        >
          <Indicator disabled={!unread} label={unread > 9 ? '9+' : unread} size={16} offset={3} color="red" withBorder>
            <Avatar radius="xl" size={30} color="apple">{initialsOf(me?.display_name)}</Avatar>
          </Indicator>
          <Text size="sm" fw={500} visibleFrom="lg" maw={120} truncate>{firstName}</Text>
        </UnstyledButton>
      </Popover.Target>
      <Popover.Dropdown p={0}>
        <Box px="md" pt="sm" pb={6}>
          <Text size="sm" fw={600}>{me?.display_name}</Text>
          <Text size="xs" c="dimmed">{me?.email}</Text>
        </Box>
        <Divider />
        <Group justify="space-between" px="md" py={8}>
          <Group gap={6}>
            <IconBell size={16} stroke={1.6} />
            <Text fw={600} size="sm">Notifications</Text>
            {unread > 0 && <Badge size="sm" color="red" circle>{unread}</Badge>}
          </Group>
          <Button size="compact-xs" variant="subtle" disabled={!unread} onClick={() => readAll.mutate()}>
            Mark all read
          </Button>
        </Group>
        <ScrollArea.Autosize mah={300}>
          {notes.length === 0 && (
            <Text size="sm" c="dimmed" px="md" pb="sm">
              {list.isLoading ? 'Loading…' : 'Nothing new. Approvals, witness requests, finished calculations and expiring stock show up here.'}
            </Text>
          )}
          <Stack gap={0}>
            {notes.map((n) => (
              <UnstyledButton
                key={n.id}
                px="md"
                py={8}
                style={{ borderTop: '1px solid #f0f0f2', background: n.read_at ? undefined : '#f2f7ff' }}
                onClick={() => {
                  if (!n.read_at) readOne.mutate(n.id)
                  if (n.url) go(n.url)
                }}
              >
                <Text size="sm" fw={n.read_at ? 400 : 600}>{n.title}</Text>
                {n.body && <Text size="xs" c="dimmed" style={{ wordBreak: 'break-word' }}>{n.body}</Text>}
                <Text size="10px" c="dimmed" mt={2}>{fmtDateTime(n.created_at)}</Text>
              </UnstyledButton>
            ))}
          </Stack>
        </ScrollArea.Autosize>
        <Divider />
        <Box p={4}>
          {messages && <NavLink label="Messages" leftSection={<IconMessages size={16} />} onClick={() => go('/messages')} />}
          {me && <NavLink label="Account settings" leftSection={<IconPalette size={16} />} onClick={() => go('/account')} />}
          {me && (
            <>
              <NavLink label="Email notifications" leftSection={<IconAdjustments size={16} />} onClick={() => setEmailPrefs((o) => !o)} opened={emailPrefs} childrenOffset={0} />
              <Collapse in={emailPrefs}>
                <Box px="md" pb="xs">
                  <Switch
                    size="xs"
                    label="Email me about things that need my action"
                    checked={me.email_notifications}
                    onChange={(e) => prefs.mutate({ email_notifications: e.currentTarget.checked })}
                  />
                  <Switch
                    size="xs"
                    mt={6}
                    label="Daily digest (expiring stock, pending approvals)"
                    checked={me.daily_digest}
                    onChange={(e) => prefs.mutate({ daily_digest: e.currentTarget.checked })}
                  />
                </Box>
              </Collapse>
            </>
          )}
          {me?.is_staff && <NavLink label="Settings" leftSection={<IconSettings size={16} />} onClick={() => go('/settings')} />}
          {me?.is_staff && (
            <NavLink component="a" href="/admin/" target="_blank" label="Django administration" leftSection={<IconExternalLink size={16} />} />
          )}
          <NavLink label="Sign out" leftSection={<IconLogout size={16} />} color="red" active={false} onClick={onLogout} c="red" />
        </Box>
      </Popover.Dropdown>
    </Popover>
  )
}
