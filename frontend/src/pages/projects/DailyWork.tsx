import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Box,
  Button,
  Card,
  Checkbox,
  Collapse,
  Group,
  Modal,
  NumberInput,
  Paper,
  Progress,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  TextInput,
  Title,
  Tooltip,
} from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import {
  IconCalendarEvent,
  IconChevronLeft,
  IconChevronRight,
  IconFlask,
  IconMoon,
  IconPin,
  IconPinnedOff,
  IconRefresh,
  IconSettings,
  IconStar,
  IconStarFilled,
  IconX,
} from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'

import { api, patch, post } from '../../api/client'
import type { DayPlan, FixedBlock, PlanItem, Reagent, Task, WorkProfile } from '../../api/generated'
import type { Page } from '../../api/types'
import { fmtDate, notifyError, notifyOk } from '../../components/pickers'
import { clock, minutesNow, progressOfDay, running, shiftDate, span, timeline, todayIso } from './dayRules'

const key = (date: string) => ['today', date]

function useDay(date: string) {
  const qc = useQueryClient()
  const set = (d: DayPlan) => qc.setQueryData(key(date), d)
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['today'] })
    qc.invalidateQueries({ queryKey: ['tasks'] })
  }
  return { set, refresh }
}

/** /projects/today: the plan of the day, from the tasks of every project. */
export default function DailyWork() {
  const [date, setDate] = useState(todayIso())
  const [settings, setSettings] = useState(false)
  const phone = useMediaQuery('(max-width: 48em)')
  const day = useQuery({ queryKey: key(date), queryFn: () => api<DayPlan>(`/api/organizer/today/?date=${date}`) })
  const { set, refresh } = useDay(date)
  const replan = useMutation({
    mutationFn: () => post<DayPlan>('/api/organizer/today/replan/', { date }),
    onSuccess: (d) => {
      set(d)
      notifyOk('Re-planned')
    },
    onError: notifyError,
  })
  const isToday = date === todayIso()
  const d = day.data
  const prog = d ? progressOfDay(d.items) : { done: 0, total: 0 }
  const now = minutesNow()
  return (
    <Stack gap="lg">
      <Group justify="space-between" align="end" wrap="wrap">
        <div>
          <Title order={1} fz={phone ? 26 : 32}>Daily work</Title>
          <Group gap={4}>
            <ActionIcon variant="subtle" aria-label="Previous day" onClick={() => setDate(shiftDate(date, -1))}><IconChevronLeft size={18} /></ActionIcon>
            <Text c="dimmed" fw={500}>{isToday ? 'Today' : fmtDate(date)}</Text>
            <ActionIcon variant="subtle" aria-label="Next day" onClick={() => setDate(shiftDate(date, 1))}><IconChevronRight size={18} /></ActionIcon>
            {!isToday && <Button size="compact-xs" variant="subtle" onClick={() => setDate(todayIso())}>Today</Button>}
          </Group>
        </div>
        <Group gap="xs">
          <Button leftSection={<IconRefresh size={16} />} onClick={() => replan.mutate()} loading={replan.isPending}>
            Re-plan{isToday ? ' from now' : ''}
          </Button>
          <ActionIcon variant="default" size="lg" aria-label="Day settings" onClick={() => setSettings(true)}>
            <IconSettings size={18} />
          </ActionIcon>
        </Group>
      </Group>

      {d && (
        <Card padding="md">
          <Group justify="space-between" mb={6}>
            <Text size="sm">
              <b>{prog.done}</b> of {prog.total} done · {d.planned_hours} h planned in {span(d.day_end - d.day_start)}
            </Text>
            <Text size="sm" c="dimmed">{clock(d.day_start)}–{clock(d.day_end)}</Text>
          </Group>
          <Progress value={prog.total ? (100 * prog.done) / prog.total : 0} size="sm" />
        </Card>
      )}

      {d && isToday && running(d.items, now).length > 0 && (
        <Alert color="grape" variant="light" icon={<IconFlask size={18} />}>
          Running now: {running(d.items, now).map((i) => `${i.task.title} (until ${clock(i.run_end)})`).join(' · ')}
        </Alert>
      )}

      <SimpleGrid cols={{ base: 1, lg: 3 }} spacing="lg">
        <Box style={{ gridColumn: phone ? undefined : 'span 2' }}>
          <Stack gap={8}>
            {d && timeline(d).map((row) =>
              row.kind === 'block' ? (
                <Paper key={`b${row.block.start}${row.block.title}`} p="sm" radius="md" bg="var(--mantine-color-gray-1)">
                  <Group gap="sm">
                    <IconCalendarEvent size={18} color="#868e96" />
                    <Text size="sm" fw={500} w={phone ? undefined : 110}>{clock(row.block.start)}–{clock(row.block.end)}</Text>
                    <Text size="sm">{row.block.title}</Text>
                  </Group>
                </Paper>
              ) : (
                <PlanRow key={row.item.task.id} item={row.item} date={date} phone={!!phone} now={isToday ? now : null} />
              ),
            )}
            {d && d.items.length === 0 && (
              <Card>
                <Text c="dimmed" ta="center" py="lg">
                  Nothing planned. Add tasks in your projects, or re-plan.
                </Text>
              </Card>
            )}
          </Stack>
        </Box>
        {d && <OffPlan plan={d} date={date} onChanged={refresh} />}
      </SimpleGrid>
      <DaySettings opened={settings} onClose={() => setSettings(false)} onSaved={refresh} />
    </Stack>
  )
}

function PlanRow({ item, date, phone, now }: { item: PlanItem; date: string; phone: boolean; now: number | null }) {
  const { set, refresh } = useDay(date)
  const [open, setOpen] = useState(false)
  const t = item.task
  const done = useMutation({
    mutationFn: () => post(`/api/organizer/tasks/${t.id}/done/`, { done: !item.done }),
    onSuccess: refresh,
    onError: notifyError,
  })
  const pin = useMutation({
    mutationFn: () => post<DayPlan>('/api/organizer/today/pin/', { task: t.id, pinned: !item.pinned, date }),
    onSuccess: set,
    onError: notifyError,
  })
  const out = useMutation({
    mutationFn: () => post<DayPlan>('/api/organizer/today/exclude/', { task: t.id, date }),
    onSuccess: set,
    onError: notifyError,
  })
  const current = now !== null && now >= item.start && now < item.end && !item.done
  const passive = item.run_end > item.end
  return (
    <Paper
      withBorder
      p="sm"
      radius="md"
      style={{
        opacity: item.done ? 0.55 : 1,
        borderLeft: `4px solid ${current ? 'var(--mantine-color-blue-6)' : passive ? 'var(--mantine-color-grape-4)' : 'var(--mantine-color-gray-3)'}`,
      }}
    >
      <Group justify="space-between" wrap="nowrap" align="start">
        <Group gap="sm" wrap="nowrap" align="start" style={{ minWidth: 0 }}>
          <Checkbox size={phone ? 'lg' : 'md'} checked={item.done} onChange={() => done.mutate()} aria-label={`Done: ${t.title}`} mt={2} />
          <Box style={{ minWidth: 0 }}>
            <Group gap={6} wrap="wrap">
              <Text size="sm" fw={600} c={current ? 'blue' : undefined}>{clock(item.start)}–{clock(item.end)}</Text>
              <Text size="sm" fw={500} td={item.done ? 'line-through' : undefined} style={{ wordBreak: 'break-word' }}>{t.title}</Text>
            </Group>
            <Group gap={6} mt={2}>
              <Anchor component={Link} to={`/projects/${t.project}?tab=tasks`} size="xs" c="dimmed">{t.project_name}</Anchor>
              {t.kind_name && <Badge size="xs" variant="light" color="gray">{t.kind_name}</Badge>}
              {passive && (
                <Badge size="xs" variant="light" color="grape" leftSection={item.overnight ? <IconMoon size={10} /> : undefined}>
                  {item.overnight ? `start for the night · ${span(item.run_end - item.end)}` : `runs until ${clock(item.run_end)}`}
                </Badge>
              )}
              {t.must_today === date && <IconStarFilled size={12} color="#fab005" />}
              {t.experiment_code && (
                <Anchor component={Link} to={`/eln/${t.experiment}`} size="xs" ff="ui-monospace, Menlo, monospace">{t.experiment_code}</Anchor>
              )}
              {t.experiment && t.kind_name === 'Synthesis' && (
                <Anchor component="button" size="xs" onClick={() => setOpen((o) => !o)}>{open ? 'hide reagents' : 'reagents'}</Anchor>
              )}
            </Group>
          </Box>
        </Group>
        <Group gap={2} wrap="nowrap">
          <Tooltip label={item.pinned ? 'Unpin: re-planning may move it' : 'Pin: keep it here when re-planning'}>
            <ActionIcon variant={item.pinned ? 'light' : 'subtle'} color="gray" size={phone ? 'lg' : 'md'} onClick={() => pin.mutate()} aria-label="Pin">
              {item.pinned ? <IconPin size={16} /> : <IconPinnedOff size={16} />}
            </ActionIcon>
          </Tooltip>
          <Tooltip label="Not today">
            <ActionIcon variant="subtle" color="gray" size={phone ? 'lg' : 'md'} onClick={() => out.mutate()} aria-label="Remove from today">
              <IconX size={16} />
            </ActionIcon>
          </Tooltip>
        </Group>
      </Group>
      <Collapse in={open}>{open && <Reagents task={t} />}</Collapse>
    </Paper>
  )
}

/** Before a synthesis: are the reagents there? Missing ones can be ordered (a draft). */
function Reagents({ task }: { task: Task }) {
  const rows = useQuery({ queryKey: ['reagents', task.id], queryFn: () => api<Reagent[]>(`/api/organizer/tasks/${task.id}/reagents/`) })
  const order = useMutation({
    mutationFn: (component: string) => post<{ number: string }>(`/api/organizer/tasks/${task.id}/draft-order/`, { component }),
    onSuccess: (o) => notifyOk(`Draft order ${o.number} created: complete and submit it on the Orders page`),
    onError: notifyError,
  })
  const color = { ok: 'teal', missing: 'red', unknown: 'gray' } as const
  return (
    <Stack gap={4} mt="sm" pl={36}>
      {rows.data?.length === 0 && <Text size="xs" c="dimmed">No reagents in the experiment yet.</Text>}
      {rows.data?.map((r) => (
        <Group key={r.component} gap={6}>
          <Badge size="xs" color={color[r.status]} variant="light">{r.status}</Badge>
          <Text size="xs">{r.name}</Text>
          <Text size="xs" c="dimmed">{r.detail}</Text>
          {r.status === 'missing' && (
            <Button size="compact-xs" variant="default" onClick={() => order.mutate(r.component)} loading={order.isPending}>
              Draft order
            </Button>
          )}
        </Group>
      ))}
    </Stack>
  )
}

/** What is not in the plan: chosen but no room, waiting for other work, taken out, the rest. */
function OffPlan({ plan, date, onChanged }: { plan: DayPlan; date: string; onChanged: () => void }) {
  const { set } = useDay(date)
  const back = useMutation({
    mutationFn: (task: string) => post<DayPlan>('/api/organizer/today/exclude/', { task, out: false, date }),
    onSuccess: set,
    onError: notifyError,
  })
  const star = useMutation({ mutationFn: (id: string) => post(`/api/organizer/tasks/${id}/star/`), onSuccess: onChanged, onError: notifyError })
  const excluded = plan.excluded.map(String)
  const all = [...plan.unplaced, ...plan.waiting, ...plan.others]
  const list = (title: string, tasks: Task[], note?: (t: Task) => string) =>
    tasks.length > 0 && (
      <Box>
        <Text size="xs" fw={600} c="dimmed" tt="uppercase" mb={4}>{title}</Text>
        <Stack gap={4}>
          {tasks.map((t) => (
            <Group key={t.id} justify="space-between" wrap="nowrap" gap={4}>
              <Box style={{ minWidth: 0 }}>
                <Text size="sm" truncate>{t.title}</Text>
                <Text size="xs" c="dimmed">
                  {t.project_name} · ~{t.estimated_hours} h{t.due ? ` · due ${fmtDate(t.due)}` : ''}
                  {note ? ` · ${note(t)}` : ''}
                </Text>
              </Box>
              <Group gap={2} wrap="nowrap">
                <ActionIcon variant="subtle" color="yellow" aria-label="Must do today" onClick={() => star.mutate(t.id)}>
                  {t.must_today === date ? <IconStarFilled size={16} /> : <IconStar size={16} />}
                </ActionIcon>
                {excluded.includes(t.id) && (
                  <Button size="compact-xs" variant="default" onClick={() => back.mutate(t.id)}>Put back</Button>
                )}
              </Group>
            </Group>
          ))}
        </Stack>
      </Box>
    )
  return (
    <Card padding="md">
      <Stack gap="md">
        <Text fw={600}>Not in the plan</Text>
        {list('No room left today', plan.unplaced)}
        {list('Waiting for other work', plan.waiting, () => 'blocked')}
        {list('Taken out today', all.filter((t) => excluded.includes(t.id)))}
        {list('Other open tasks', plan.others.filter((t) => !excluded.includes(t.id)))}
        {all.length === 0 && <Text size="sm" c="dimmed">Everything open is planned.</Text>}
        <Text size="xs" c="dimmed">★ a task to give it top priority today, then re-plan.</Text>
      </Stack>
    </Card>
  )
}

function DaySettings({ opened, onClose, onSaved }: { opened: boolean; onClose: () => void; onSaved: () => void }) {
  const profile = useQuery({ queryKey: ['work-profile'], queryFn: () => api<WorkProfile>('/api/organizer/work-profile/'), enabled: opened })
  const blocks = useQuery({ queryKey: ['blocks'], queryFn: () => api<Page<FixedBlock>>('/api/organizer/blocks/?page_size=100'), enabled: opened })
  const [p, setP] = useState<WorkProfile | null>(null)
  const [b, setB] = useState({ title: '', date: todayIso(), start: '10:00', end: '11:00', weekly: false })
  const qc = useQueryClient()
  const v = p ?? profile.data
  const save = useMutation({
    mutationFn: () => patch('/api/organizer/work-profile/', v),
    onSuccess: () => {
      onSaved()
      notifyOk('Saved: re-plan to use it')
    },
    onError: notifyError,
  })
  const add = useMutation({
    mutationFn: () => post('/api/organizer/blocks/', b),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['blocks'] })
      onSaved()
      setB({ ...b, title: '' })
    },
    onError: notifyError,
  })
  return (
    <Modal opened={opened} onClose={onClose} title="My working day">
      {v && (
        <Stack>
          <Group grow>
            <NumberInput label="Hours a day" min={1} max={16} step={0.5} value={v.day_hours} onChange={(n) => setP({ ...v, day_hours: Number(n) || 8 })} />
            <TextInput label="Starts at" type="time" value={(v.start_time ?? '09:00').slice(0, 5)} onChange={(e) => setP({ ...v, start_time: e.currentTarget.value })} />
          </Group>
          <Button onClick={() => save.mutate()} loading={save.isPending}>Save</Button>
          <Text fw={600} mt="sm">Meetings and seminars</Text>
          {blocks.data?.results.map((x) => (
            <Text key={x.id} size="sm">
              {x.title} · {x.weekly ? `every ${new Date(x.date).toLocaleDateString(undefined, { weekday: 'long' })}` : fmtDate(x.date)} · {x.start.slice(0, 5)}–{x.end.slice(0, 5)}
              {!x.mine && <Text span c="dimmed"> (group)</Text>}
            </Text>
          ))}
          <TextInput label="Add one" placeholder="e.g. Group meeting" value={b.title} onChange={(e) => setB({ ...b, title: e.currentTarget.value })} />
          <Group grow>
            <TextInput type="date" value={b.date} onChange={(e) => setB({ ...b, date: e.currentTarget.value })} />
            <TextInput type="time" value={b.start} onChange={(e) => setB({ ...b, start: e.currentTarget.value })} />
            <TextInput type="time" value={b.end} onChange={(e) => setB({ ...b, end: e.currentTarget.value })} />
          </Group>
          <Switch label="Every week" checked={b.weekly} onChange={(e) => setB({ ...b, weekly: e.currentTarget.checked })} />
          <Button variant="default" onClick={() => add.mutate()} disabled={!b.title.trim()} loading={add.isPending}>Add</Button>
        </Stack>
      )}
    </Modal>
  )
}

/** Home / phone: the next things in today's plan and what is running. */
export function TodayWidget({ compact = false }: { compact?: boolean }) {
  const date = todayIso()
  const day = useQuery({ queryKey: key(date), queryFn: () => api<DayPlan>(`/api/organizer/today/?date=${date}`) })
  const d = day.data
  if (!d) return null
  const now = minutesNow()
  const next = d.items.filter((i) => !i.done && i.end > now).slice(0, compact ? 2 : 3)
  const run = running(d.items, now)
  const prog = progressOfDay(d.items)
  return (
    <Card withBorder radius="lg" padding="md">
      <Group justify="space-between" mb={6}>
        <Text fw={600}>Today</Text>
        <Anchor component={Link} to="/projects/today" size="sm">{prog.done}/{prog.total} done · Daily work →</Anchor>
      </Group>
      <Stack gap={4}>
        {next.map((i) => (
          <Group key={i.task.id} gap="sm" wrap="nowrap">
            <Text size="sm" fw={600} w={92}>{clock(i.start)}–{clock(i.end)}</Text>
            <Text size="sm" truncate>{i.task.title}</Text>
          </Group>
        ))}
        {next.length === 0 && <Text size="sm" c="dimmed">{prog.total ? 'All done for today.' : 'Nothing planned today.'}</Text>}
        {run.map((i) => (
          <Text key={`r${i.task.id}`} size="xs" c="grape">⟳ {i.task.title} runs until {clock(i.run_end)}</Text>
        ))}
      </Stack>
    </Card>
  )
}
