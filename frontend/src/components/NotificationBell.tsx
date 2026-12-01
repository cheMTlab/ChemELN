import { ActionIcon, Box, Button, Group, Indicator, Popover, ScrollArea, Stack, Switch, Text, UnstyledButton } from '@mantine/core'
import { IconBell } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { api, patch, post, type Me } from '../api/client'
import { fmtDateTime } from './pickers'

type Note = { id: string; kind: string; title: string; body: string; url: string; read_at: string | null; created_at: string }
type Page<T> = { results: T[] } | T[]

const rows = <T,>(p: Page<T> | undefined): T[] => (Array.isArray(p) ? p : (p?.results ?? []))

export default function NotificationBell({ me }: { me?: Me }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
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

  return (
    <Popover opened={open} onChange={setOpen} position="bottom-end" shadow="lg" width={360}>
      <Popover.Target>
        <Indicator disabled={!unread} label={unread > 9 ? '9+' : unread} size={16} offset={6} color="red">
          <ActionIcon variant="subtle" color="gray" size="lg" aria-label="Notifications" onClick={() => setOpen((o) => !o)}>
            <IconBell size={20} stroke={1.6} />
          </ActionIcon>
        </Indicator>
      </Popover.Target>
      <Popover.Dropdown p={0}>
        <Group justify="space-between" px="md" py="sm">
          <Text fw={600}>Notifications</Text>
          <Button size="compact-xs" variant="subtle" disabled={!unread} onClick={() => readAll.mutate()}>
            Mark all read
          </Button>
        </Group>
        <ScrollArea.Autosize mah={360}>
          {notes.length === 0 && (
            <Text size="sm" c="dimmed" px="md" pb="md">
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
                  if (n.url) {
                    setOpen(false)
                    navigate(n.url)
                  }
                }}
              >
                <Text size="sm" fw={n.read_at ? 400 : 600}>{n.title}</Text>
                {n.body && <Text size="xs" c="dimmed" style={{ wordBreak: 'break-word' }}>{n.body}</Text>}
                <Text size="10px" c="dimmed" mt={2}>{fmtDateTime(n.created_at)}</Text>
              </UnstyledButton>
            ))}
          </Stack>
        </ScrollArea.Autosize>
        {me && (
          <Box px="md" py="sm" style={{ borderTop: '1px solid #e8e8ed' }}>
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
        )}
      </Popover.Dropdown>
    </Popover>
  )
}
