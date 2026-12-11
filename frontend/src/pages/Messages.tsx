/** Group message boards: @mention people (or @all) and turn a message into a task for them. */
import { ActionIcon, Anchor, Avatar, Badge, Button, Card, Checkbox, Group, Paper, Select, SegmentedControl, Stack, Text, Textarea, TextInput, Title, Tooltip, UnstyledButton } from '@mantine/core'
import { IconChecks, IconCornerDownRight, IconSearch, IconSend, IconTrash } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'

import { api, del, post } from '../api/client'
import { useApp } from '../components/context'
import { fmtDateTime, initialsOf as initials, notifyError } from '../components/pickers'

type Person = { id: string; name: string; email: string }
export type Message = {
  id: string; group: string; parent: string | null; body: string
  mention_people: { id: string; name: string }[]; everyone: boolean
  is_task: boolean; due_date: string | null; done_at: string | null; done_by_name: string
  link: string; author: string | null; author_name: string; reply_count: number; created_at: string; edited_at: string | null
}
type Page = { results: Message[]; count: number }


/** The @word being typed just before the caret, if any. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|\s)@([^\s@]{0,30})$/.exec(text.slice(0, caret))
  return m ? { start: caret - m[2].length - 1, query: m[2] } : null
}

/** People whose "@Name" is still in the text (so deleting the name drops the mention). */
export function mentionedIn(text: string, people: { id: string; name: string }[]) {
  return people.filter((p) => text.includes(`@${p.name}`))
}

function Body({ m }: { m: Message }) {
  // highlight @Name and @all, link plain URLs and in-app paths
  const names = [...m.mention_people.map((p) => p.name), 'all'].sort((a, b) => b.length - a.length)
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(@(?:${names.map(esc).join('|')})|https?://\\S+)`, 'g')
  const parts = m.body.split(re)
  return (
    <Text size="sm" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
      {parts.map((p, i): ReactNode =>
        i % 2 === 0 ? <Fragment key={i}>{p}</Fragment>
          : p.startsWith('@') ? <Text key={i} span fw={600} c="blue">{p}</Text>
            : <Anchor key={i} href={p} target="_blank" rel="noreferrer">{p}</Anchor>)}
    </Text>
  )
}

function Composer({ group, parent, onDone, compact }: { group: string; parent?: string; onDone?: () => void; compact?: boolean }) {
  const qc = useQueryClient()
  const people = useQuery({ queryKey: ['message-people', group], queryFn: () => api<Person[]>(`/api/messages/people/?group=${group}`), enabled: !!group })
  const [text, setText] = useState('')
  const [picked, setPicked] = useState<Person[]>([])
  const [isTask, setTask] = useState(false)
  const [due, setDue] = useState('')
  const [link, setLink] = useState('')
  const [at, setAt] = useState<{ start: number; query: string } | null>(null)
  const [hi, setHi] = useState(0)
  const ref = useRef<HTMLTextAreaElement>(null)
  const options = useMemo(() => {
    if (!at) return []
    const q = at.query.toLowerCase()
    const all = [{ id: 'all', name: 'all', email: 'everyone in the group' }, ...(people.data ?? [])]
    return all.filter((p) => p.name.toLowerCase().includes(q) || p.email.toLowerCase().startsWith(q)).slice(0, 8)
  }, [at, people.data])

  const send = useMutation({
    mutationFn: () => {
      const mentions = mentionedIn(text, picked).map((p) => p.id)
      const everyone = /(^|\s)@all\b/.test(text)
      return post<Message>('/api/messages/', { group, parent: parent ?? null, body: text, mentions, everyone, is_task: !parent && isTask, due_date: !parent && isTask && due ? due : null, link: link.trim() })
    },
    onSuccess: () => {
      setText(''); setPicked([]); setTask(false); setDue(''); setLink('')
      qc.invalidateQueries({ queryKey: ['messages'] })
      onDone?.()
    },
    onError: notifyError,
  })

  const choose = (p: Person) => {
    if (!at) return
    const caret = ref.current?.selectionStart ?? text.length
    const next = `${text.slice(0, at.start)}@${p.name} ${text.slice(caret)}`
    setText(next)
    if (p.id !== 'all' && !picked.some((x) => x.id === p.id)) setPicked([...picked, p])
    setAt(null)
    requestAnimationFrame(() => { const pos = at.start + p.name.length + 2; ref.current?.focus(); ref.current?.setSelectionRange(pos, pos) })
  }
  const willTask = !parent && isTask
  const nobody = willTask && !mentionedIn(text, picked).length && !/(^|\s)@all\b/.test(text)

  return (
    <div style={{ position: 'relative' }}>
      <Textarea
        ref={ref}
        autosize minRows={compact ? 1 : 2} maxRows={10}
        placeholder={parent ? 'Reply…  (@ to mention someone)' : 'Write to the group…  Type @ to mention someone, @all for everyone.'}
        value={text}
        onChange={(e) => { setText(e.target.value); setAt(mentionAt(e.target.value, e.target.selectionStart ?? e.target.value.length)); setHi(0) }}
        onKeyDown={(e) => {
          if (at && options.length) {
            if (e.key === 'ArrowDown') { e.preventDefault(); setHi((hi + 1) % options.length); return }
            if (e.key === 'ArrowUp') { e.preventDefault(); setHi((hi - 1 + options.length) % options.length); return }
            if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(options[hi]); return }
            if (e.key === 'Escape') { setAt(null); return }
          }
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && text.trim() && !nobody) send.mutate()
        }}
        onBlur={() => setTimeout(() => setAt(null), 150)}
      />
      {at && options.length > 0 && (
        <Paper withBorder shadow="md" p={4} style={{ position: 'absolute', zIndex: 20, left: 8, top: '100%', minWidth: 240 }}>
          {options.map((p, i) => (
            <UnstyledButton key={p.id} onMouseDown={(e) => { e.preventDefault(); choose(p) }} style={{ display: 'block', width: '100%', padding: '4px 8px', borderRadius: 6, background: i === hi ? 'var(--mantine-color-blue-light)' : undefined }}>
              <Group gap="xs" wrap="nowrap">
                <Avatar size="sm" radius="xl" color={p.id === 'all' ? 'orange' : 'blue'}>{p.id === 'all' ? '@' : initials(p.name)}</Avatar>
                <div><Text size="sm">{p.name}</Text><Text size="xs" c="dimmed">{p.email}</Text></div>
              </Group>
            </UnstyledButton>
          ))}
        </Paper>
      )}
      <Group mt={6} gap="sm" justify="space-between">
        <Group gap="sm">
          {!parent && <Checkbox size="xs" label="This is a task for the people mentioned" checked={isTask} onChange={(e) => setTask(e.currentTarget.checked)} />}
          {willTask && <TextInput size="xs" type="date" aria-label="Due date (optional)" value={due} onChange={(e) => setDue(e.target.value)} w={150} />}
          {!parent && !compact && <TextInput size="xs" placeholder="Link, e.g. /eln/… (optional)" value={link} onChange={(e) => setLink(e.target.value)} w={220} />}
        </Group>
        <Group gap={6}>
          {nobody && <Text size="xs" c="orange">Mention who should do it</Text>}
          <Button size="xs" leftSection={<IconSend size={14} />} disabled={!text.trim() || nobody} loading={send.isPending} onClick={() => send.mutate()}>
            {parent ? 'Reply' : willTask ? 'Assign task' : 'Send'}
          </Button>
        </Group>
      </Group>
    </div>
  )
}

function MessageCard({ m, meId, canModerate, open, onToggle }: { m: Message; meId?: string; canModerate: boolean; open: boolean; onToggle: () => void }) {
  const qc = useQueryClient()
  const replies = useQuery({ queryKey: ['messages', 'thread', m.id], queryFn: () => api<Page>(`/api/messages/?parent=${m.id}`), enabled: open })
  const done = useMutation({
    mutationFn: (v: boolean) => post(`/api/messages/${m.id}/done/`, { done: v }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['messages'] }),
    onError: notifyError,
  })
  const remove = useMutation({ mutationFn: (id: string) => del(`/api/messages/${id}/`), onSuccess: () => qc.invalidateQueries({ queryKey: ['messages'] }), onError: notifyError })
  const mine = m.mention_people.some((p) => p.id === meId) || (m.everyone && m.is_task)
  const overdue = m.is_task && !m.done_at && m.due_date && new Date(m.due_date) < new Date(new Date().toDateString())
  const line = (x: Message, small?: boolean) => (
    <Group key={x.id} gap="sm" align="flex-start" wrap="nowrap" id={`m-${x.id}`}>
      <Avatar size={small ? 'sm' : 'md'} radius="xl" color="blue">{initials(x.author_name)}</Avatar>
      <div style={{ flex: 1, minWidth: 0 }}>
        <Group gap={6}>
          <Text size="sm" fw={600}>{x.author_name}</Text>
          <Text size="xs" c="dimmed">{fmtDateTime(x.created_at)}{x.edited_at ? ' · edited' : ''}</Text>
        </Group>
        <Body m={x} />
        {x.link && <Anchor component={Link} to={x.link} size="xs">{x.link}</Anchor>}
      </div>
      {(x.author === meId || canModerate) && (
        <Tooltip label="Delete"><ActionIcon size="sm" variant="subtle" color="gray" onClick={() => remove.mutate(x.id)} aria-label="Delete message"><IconTrash size={14} /></ActionIcon></Tooltip>
      )}
    </Group>
  )
  return (
    <Card withBorder padding="sm" style={mine && m.is_task && !m.done_at ? { borderColor: 'var(--mantine-color-orange-4)' } : undefined}>
      {m.is_task && (
        <Group gap="xs" mb={6}>
          <Checkbox size="sm" checked={!!m.done_at} onChange={(e) => done.mutate(e.currentTarget.checked)} label={m.done_at ? `Done by ${m.done_by_name}` : 'Task'} />
          {m.due_date && <Badge size="sm" color={overdue ? 'red' : 'gray'} variant="light">due {m.due_date}</Badge>}
          {mine && !m.done_at && <Badge size="sm" color="orange">for you</Badge>}
        </Group>
      )}
      {line(m)}
      <Group mt={4} ml={48}>
        <Button size="compact-xs" variant="subtle" leftSection={<IconCornerDownRight size={12} />} onClick={onToggle}>
          {m.reply_count ? `${m.reply_count} repl${m.reply_count === 1 ? 'y' : 'ies'}` : 'Reply'}
        </Button>
      </Group>
      {open && (
        <Stack gap="xs" ml={48} mt={4}>
          {replies.data?.results.map((r) => line(r, true))}
          <Composer group={m.group} parent={m.id} compact />
        </Stack>
      )}
    </Card>
  )
}

export function MyTasks({ limit = 20 }: { limit?: number }) {
  const tasks = useQuery({ queryKey: ['messages', 'mine'], queryFn: () => api<Page>('/api/messages/?tasks=mine') })
  const list = tasks.data?.results ?? []
  if (!list.length) return null
  return (
    <Card withBorder padding="sm">
      <Group gap={6} mb={6}><IconChecks size={16} /><Text fw={600} size="sm">Open tasks for you ({tasks.data?.count})</Text></Group>
      <Stack gap={4}>
        {list.slice(0, limit).map((t) => (
          <Anchor key={t.id} component={Link} to={`/messages?group=${t.group}&m=${t.id}`} size="sm" lineClamp={1}>
            {t.due_date ? `[${t.due_date}] ` : ''}{t.body}
          </Anchor>
        ))}
      </Stack>
    </Card>
  )
}

export default function Messages() {
  const { me } = useApp()
  const [params, setParams] = useSearchParams()
  const groups = me?.memberships ?? []
  const group = params.get('group') ?? groups[0]?.group_id ?? ''
  const focus = params.get('m')
  const [filter, setFilter] = useState('all')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const role = groups.find((g) => g.group_id === group)?.role
  const canWrite = me?.is_staff || (!!role && ['pi', 'postdoc', 'phd', 'student'].includes(role))
  const board = useQuery({
    queryKey: ['messages', 'board', group, filter, q],
    queryFn: () => api<Page>(`/api/messages/?group=${group}${filter === 'tasks' ? '&open_tasks=1' : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
    enabled: !!group,
  })
  useEffect(() => {
    if (!focus || !board.data) return
    setOpen((o) => ({ ...o, [focus]: true }))
    requestAnimationFrame(() => document.getElementById(`m-${focus}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }))
  }, [focus, board.data])

  if (!groups.length) {
    return (
      <Stack>
        <Title order={1} fz={32}>Messages</Title>
        <Text c="dimmed">Messages are per research group. Ask your PI or an administrator to add you to a group.</Text>
      </Stack>
    )
  }
  return (
    <Stack gap="lg">
      <div>
        <Title order={1} fz={32}>Messages</Title>
        <Text c="dimmed">Your group's board. Type @ to call someone in; tick "task" to give them something to do. Mentioned people get a notification (and an email if they want one).</Text>
      </div>
      <Group gap="sm">
        <Select w={260} data={groups.map((g) => ({ value: g.group_id, label: g.group_name }))} value={group} onChange={(g) => g && setParams({ group: g })} allowDeselect={false} />
        <SegmentedControl size="xs" value={filter} onChange={setFilter} data={[{ value: 'all', label: 'Everything' }, { value: 'tasks', label: 'Open tasks' }]} />
        <TextInput size="xs" w={200} leftSection={<IconSearch size={14} />} placeholder="Search messages" value={q} onChange={(e) => setQ(e.target.value)} />
      </Group>
      <MyTasks limit={5} />
      {canWrite ? <Card withBorder padding="sm"><Composer group={group} /></Card> : <Text size="sm" c="dimmed">You can read this board (viewer role) but not write.</Text>}
      <Stack gap="sm">
        {board.data?.results.map((m) => (
          <MessageCard key={m.id} m={m} meId={me?.id} canModerate={!!me?.is_staff || role === 'pi'} open={!!open[m.id]} onToggle={() => setOpen((o) => ({ ...o, [m.id]: !o[m.id] }))} />
        ))}
        {board.data && !board.data.results.length && <Text c="dimmed" size="sm">No messages yet{filter === 'tasks' ? ' (no open tasks)' : ''}.</Text>}
      </Stack>
    </Stack>
  )
}
