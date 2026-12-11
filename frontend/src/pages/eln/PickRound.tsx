/** Pick-up round on the phone: one card per bottle, in the order that walks least on the lab maps
 * (the table's order when the maps are not set up). Swipe right (or tap Picked) and scan the
 * bottle's label: only a scan of the right label marks it picked and "in use by you". Swipe left
 * when it is not there; the end lists what was not found, with other bottles of the same compound. */
import { ActionIcon, Alert, Anchor, Badge, Box, Breadcrumbs, Button, Card, Center, Group, Loader, Progress, Stack, Text, Title } from '@mantine/core'
import { useReducedMotion } from '@mantine/hooks'
import { IconArrowBackUp, IconArrowLeft, IconBarcode, IconCheck, IconMapPin, IconQuestionMark, IconRoute, IconX } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'

import { api, post } from '../../api/client'
import BarcodeScanner from '../../components/BarcodeScanner'
import { notifyError, notifyOk } from '../../components/pickers'
import { cameFrom, current, isBottle, needed, type Marks, type Mark, type PickList, type PickMap, type Stop } from './pickRoute'

const KIND_FILL: Record<string, string> = {
  storage: '#e9ecef', fume_hood: '#dbe4ff', bench: '#f1f3f5', desk: '#f8f9fa', glovebox: '#e5dbff',
  instrument: '#e3fafc', door: '#d3f9d8', room: '#f8f9fa', safety: '#fff5f5', waste: '#fff9db', gas: '#f3f0ff',
}

/** The lab plan with the cabinet to go to, and the way from where you were. */
function MiniMap({ m, target, from }: { m: PickMap; target: string | null; from: [number, number] | null }) {
  const t = m.items.find((it) => it.id === target)
  const to: [number, number] | null = t ? [t.x + t.w / 2, t.y + t.h / 2] : null
  const pad = 0.3
  return (
    <svg viewBox={`${-pad} ${-pad} ${m.width + 2 * pad} ${m.height + 2 * pad}`} style={{ width: '100%', maxHeight: 190, display: 'block' }}
      role="img" aria-label={`Plan of ${m.name}${t ? `, ${t.label || 'the cabinet'} highlighted` : ''}`}>
      <rect x={0} y={0} width={m.width} height={m.height} rx={0.15} fill="#fff" stroke="#adb5bd" strokeWidth={0.06} />
      {m.items.map((it) => (
        <rect key={it.id} x={it.x} y={it.y} width={it.w} height={it.h} rx={0.06}
          fill={it.id === target ? '#ff922b' : KIND_FILL[it.kind] ?? '#f1f3f5'}
          stroke={it.id === target ? '#e8590c' : '#ced4da'} strokeWidth={it.id === target ? 0.08 : 0.03} />
      ))}
      {from && to && (
        <line x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} stroke="#e8590c" strokeWidth={0.07} strokeDasharray="0.25 0.18" strokeLinecap="round" />
      )}
      {from && <circle cx={from[0]} cy={from[1]} r={0.22} fill="#228be6" stroke="#fff" strokeWidth={0.06} />}
      {to && <circle cx={to[0]} cy={to[1]} r={0.3} fill="none" stroke="#e8590c" strokeWidth={0.07}>
        <animate attributeName="r" values="0.3;0.7;0.3" dur="1.8s" repeatCount="indefinite" />
        <animate attributeName="opacity" values="1;0.2;1" dur="1.8s" repeatCount="indefinite" />
      </circle>}
    </svg>
  )
}

/** One bottle. Drag sideways (or use the buttons / arrow keys) to decide. */
function SwipeCard({ s, list, index, onDecide, onWantPick }: { s: Stop; list: PickList; index: number; onDecide: (m: Mark) => void; onWantPick: () => void }) {
  const [dx, setDx] = useState(0)
  const [leaving, setLeaving] = useState<Mark | null>(null)
  const [dragging, setDragging] = useState(false)
  const start = useRef<{ x: number; y: number; id: number } | null>(null)
  const still = useReducedMotion()
  const decide = useCallback((m: Mark) => {
    if (leaving) return
    setLeaving(m)
    setTimeout(() => onDecide(m), still ? 0 : 220)
  }, [leaving, onDecide, still])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return
      if (e.key === 'ArrowRight') onWantPick()
      if (e.key === 'ArrowLeft') decide('missing')
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [decide, onWantPick])

  const m = s.map ? list.maps[s.map] : null
  const x = leaving ? (leaving === 'picked' ? 600 : -600) : dx
  const lean = Math.max(-1, Math.min(1, x / 120))
  const crumbs = s.trail.length ? s.trail.map((t) => t.name) : []
  const amount = needed(s)
  const busy = s.container.status === 'in_use' && s.container.in_use_by
  return (
    <Card withBorder shadow="md" radius="lg" padding="md"
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest('button, a, input')) return
        start.current = { x: e.clientX, y: e.clientY, id: e.pointerId }
        e.currentTarget.setPointerCapture(e.pointerId)
        setDragging(true)
      }}
      onPointerMove={(e) => { if (start.current?.id === e.pointerId) setDx(e.clientX - start.current.x) }}
      onPointerUp={() => {
        if (!start.current) return
        start.current = null
        setDragging(false)
        // picked only counts with a scan of the label: the card springs back and the scanner opens
        if (dx > 110) { setDx(0); onWantPick() }
        else if (dx < -110) decide('missing')
        else setDx(0)
      }}
      onPointerCancel={() => { start.current = null; setDragging(false); setDx(0) }}
      style={{
        touchAction: 'pan-y', userSelect: 'none', cursor: 'grab', position: 'relative',
        transform: `translateX(${x}px) rotate(${lean * 8}deg)`,
        transition: dragging ? 'none' : still ? 'none' : 'transform 220ms ease-out, opacity 220ms',
        opacity: leaving ? 0 : 1,
      }}>
      {/* what the swipe will do */}
      <Badge size="xl" color="teal" variant="filled" leftSection={<IconCheck size={18} />}
        style={{ position: 'absolute', top: 16, left: 16, opacity: Math.max(0, lean), transform: 'rotate(-12deg)', zIndex: 2 }}>Scan it</Badge>
      <Badge size="xl" color="orange" variant="filled" leftSection={<IconQuestionMark size={18} />}
        style={{ position: 'absolute', top: 16, right: 16, opacity: Math.max(0, -lean), transform: 'rotate(12deg)', zIndex: 2 }}>Not found</Badge>

      <Text size="xs" c="dimmed" tt="uppercase" fw={600}>Stop {index + 1} of {list.stops.length}</Text>
      <Title order={3} mt={2} style={{ wordBreak: 'break-word' }}>{s.name || 'Unnamed reagent'}</Title>
      <Group gap={6} mt={6}>
        {amount && <Badge size="lg" variant="light" color="blue" style={{ textTransform: 'none' }}>take {amount}</Badge>}
        <Badge size="lg" variant="light" color="gray" ff="ui-monospace, Menlo, monospace" style={{ textTransform: 'none' }}>{s.container.label_code || s.container.barcode}</Badge>
        <Badge size="lg" variant="outline" color="gray" style={{ textTransform: 'none' }}>{s.container.amount} left</Badge>
      </Group>
      {busy && <Alert color="blue" p={6} mt="xs"><Text size="sm">In use by {s.container.in_use_by}: it may be on their bench.</Text></Alert>}

      <Box mt="sm">
        <Group gap={6} wrap="nowrap" align="start">
          <IconMapPin size={20} color="#e8590c" style={{ flexShrink: 0, marginTop: 2 }} />
          <Box>
            {crumbs.length > 0
              ? <Breadcrumbs separator="›" styles={{ breadcrumb: { fontSize: 14 } }}>{crumbs.map((c, i) => <Text key={i} size="sm" fw={i === crumbs.length - 1 ? 700 : 400}>{c}</Text>)}</Breadcrumbs>
              : null}
            <Text size="lg" fw={700}>
              {(s.item && m?.items.find((it) => it.id === s.item)?.label) || (crumbs.length ? '' : s.place) || (crumbs.length ? 'In this lab' : 'No place recorded for this bottle')}
            </Text>
            {s.rest && <Text size="sm" c="dimmed">{s.rest}</Text>}
            {crumbs.length > 0 && s.place && <Text size="xs" c="dimmed">{s.place}</Text>}
          </Box>
        </Group>
      </Box>
      {m && <Box mt="sm" style={{ border: '1px solid #e9ecef', borderRadius: 10, padding: 6, background: '#fcfcfd' }}>
        <MiniMap m={m} target={s.item} from={cameFrom(list, index)} />
      </Box>}
      {s.next && <Text size="sm" c="dimmed" mt="xs">Next: {s.next}</Text>}

      <Group grow mt="md">
        <Button size="lg" variant="light" color="orange" leftSection={<IconX size={20} />} onClick={() => decide('missing')}>Not found</Button>
        <Button size="lg" color="teal" leftSection={<IconBarcode size={20} />} onClick={onWantPick}>Picked: scan</Button>
      </Group>
    </Card>
  )
}

export default function PickRound() {
  const { id = '' } = useParams()
  const qc = useQueryClient()
  const key = `ct-pick-${id}`
  const q = useQuery({ queryKey: ['pick-list', id], queryFn: () => api<PickList>(`/api/experiments/${id}/pick-list/`) })
  const [marks, setMarks] = useState<Marks>(() => { try { return JSON.parse(localStorage.getItem(key) || '{}') } catch { return {} } })
  const [history, setHistory] = useState<string[]>([])
  const [scanning, setScanning] = useState(false)
  const [heard, setHeard] = useState('')
  const save = (next: Marks) => { setMarks(next); localStorage.setItem(key, JSON.stringify(next)) }

  const status = useMutation({
    mutationFn: ({ bottle, st, note }: { bottle: string; st: string; note: string }) => post(`/api/containers/${bottle}/status/`, { status: st, note }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['experiment', id] }),
    onError: notifyError,
  })
  // a bottle is assigned to you only through a scan of its own label (checked by the server too)
  const pick = useMutation({
    mutationFn: ({ s, raw }: { s: Stop; raw: string }) => post(`/api/containers/${s.container.id}/pick/`, { code: raw.trim(), note: `Picked for ${code}` }),
    onSuccess: (_, { s }) => {
      notifyOk(`${s.name}: the right bottle, now in use by you`)
      qc.invalidateQueries({ queryKey: ['experiment', id] })
      decide(s, 'picked')
    },
    onError: notifyError,
  })

  const list = q.data
  const code = list?.experiment.code ?? ''
  const decide = (s: Stop, m: Mark) => {
    save({ ...marks, [s.component]: m })
    setHistory((h) => [...h, s.component])
    setHeard('')
    if (m === 'picked') {
      setScanning(false)
      // keep the experiment's own "Gather reagents" ticks in step
      try {
        const g = JSON.parse(localStorage.getItem(`ct-gather-${id}`) || '{}')
        localStorage.setItem(`ct-gather-${id}`, JSON.stringify({ ...g, [s.component]: true }))
      } catch { /* a broken list is simply replaced next time */ }
    }
  }
  const undo = () => {
    const last = history[history.length - 1]
    if (!last) return
    // an undone pick gives the bottle back: it is no longer in your name
    const stop = marks[last] === 'picked' ? list?.stops.find((x) => x.component === last) : undefined
    if (stop) {
      post('/api/containers/release/', { ids: [stop.container.id], note: `Pick undone for ${code}` })
        .then(() => qc.invalidateQueries({ queryKey: ['experiment', id] }))
        .catch(notifyError)
      try {
        const g = JSON.parse(localStorage.getItem(`ct-gather-${id}`) || '{}')
        delete g[last]
        localStorage.setItem(`ct-gather-${id}`, JSON.stringify(g))
      } catch { /* a broken list is simply replaced next time */ }
    }
    const next = { ...marks }
    delete next[last]
    save(next)
    setHistory((h) => h.slice(0, -1))
  }

  if (q.isLoading) return <Center h={300}><Loader /></Center>
  if (q.error || !list) return <Alert color="red" m="md">Could not load the pick-up list.</Alert>

  const i = current(list.stops, marks)
  const s = i >= 0 ? list.stops[i] : null
  const done = list.stops.filter((x) => marks[x.component]).length
  const onScan = (raw: string) => {
    if (!s) return
    if (pick.isPending) return
    if (isBottle(s, raw)) { pick.mutate({ s, raw }); return }
    const other = list.stops.find((x) => isBottle(x, raw))
    setHeard(other ? `That is ${other.name} (a later stop), not ${s.name}.` : `${raw.trim()} is not a bottle in this reaction.`)
  }

  return (
    <Box maw={520} mx="auto" pb="xl">
      <Group justify="space-between" mb="xs" wrap="nowrap">
        <Anchor component={Link} to={`/eln/${id}`} size="sm"><Group gap={4}><IconArrowLeft size={14} />{code}</Group></Anchor>
        <Group gap={4}>
          <ActionIcon variant="subtle" size="lg" disabled={!history.length} onClick={undo} aria-label="Undo the last swipe"><IconArrowBackUp size={20} /></ActionIcon>
          {s && <ActionIcon variant={scanning ? 'filled' : 'subtle'} size="lg" onClick={() => { setScanning((x) => !x); setHeard('') }} aria-label="Scan the label to confirm"><IconBarcode size={20} /></ActionIcon>}
        </Group>
      </Group>
      <Title order={2} size="h3">Pick-up round</Title>
      <Text size="sm" c="dimmed" mb={6}>
        {list.routed
          ? <>Shortest way through the lab{list.walk_m ? ` (about ${list.walk_m} m)` : ''}{list.start ? `, starting from ${list.start.label}` : ''}.{!list.all_mapped && ' Bottles with no place on a lab map come last.'}</>
          : <>The lab maps are not set up for these places, so the bottles come in the order of the reaction table.</>}
      </Text>
      <Progress value={list.stops.length ? (100 * done) / list.stops.length : 0} color="teal" mb="md" aria-label={`${done} of ${list.stops.length} done`} />

      {!list.stops.length && <Alert color="gray">No bottles chosen from the inventory in this reaction yet: pick them in the reagent table first.</Alert>}

      {s && scanning && (
        <Card withBorder padding="xs" mb="sm">
          <Text size="sm" fw={600} mb={4}>Scan the QR code on the {s.name || 'bottle'} label</Text>
          <Text size="xs" c="dimmed" mb={6}>The bottle counts as picked, and is put in your name, only when its label is scanned.</Text>
          <BarcodeScanner onScan={onScan} />
          {pick.isPending && <Group gap={6} mt={6}><Loader size="xs" /><Text size="sm">Checking…</Text></Group>}
          {heard && <Text size="sm" c="orange" mt={6}>{heard}</Text>}
        </Card>
      )}

      {s && <SwipeCard key={s.component} s={s} list={list} index={i} onDecide={(m) => decide(s, m)} onWantPick={() => { setScanning(true); setHeard('') }} />}
      {s && <Text size="xs" c="dimmed" ta="center" mt="xs">Swipe right and scan the label when you have it, left when it is not there.</Text>}

      {!s && list.stops.length > 0 && <Summary list={list} marks={marks} code={code}
        onMissing={(b) => status.mutate({ bottle: b, st: 'missing', note: `Not found during the pick-up round for ${code}` }, { onSuccess: () => notifyOk('Marked missing') })}
        onRestart={() => { save({}); setHistory([]) }} />}

      {list.unlinked.length > 0 && (
        <Text size="xs" c="dimmed" mt="md">No bottle chosen for: {list.unlinked.join(', ')}.</Text>
      )}
    </Box>
  )
}

function Summary({ list, marks, code, onMissing, onRestart }: { list: PickList; marks: Marks; code: string; onMissing: (bottle: string) => void; onRestart: () => void }) {
  const missing = list.stops.filter((s) => marks[s.component] === 'missing')
  const picked = list.stops.length - missing.length
  const [flagged, setFlagged] = useState<Record<string, boolean>>({})
  return (
    <Stack>
      <Card withBorder radius="lg" padding="lg">
        <Group gap="sm">
          <IconRoute size={28} color="#12b886" />
          <Box>
            <Title order={3}>{missing.length ? `${picked} of ${list.stops.length} picked` : 'Everything picked'}</Title>
            <Text size="sm" c="dimmed">{picked ? `The bottles you scanned show "in use by you" for ${code}.` : ''}</Text>
          </Box>
        </Group>
      </Card>
      {missing.map((s) => (
        <Card key={s.component} withBorder padding="sm">
          <Group justify="space-between" wrap="nowrap" align="start">
            <Box>
              <Text fw={600}>{s.name}</Text>
              <Text size="xs" c="dimmed">{s.place || 'No place recorded'} · {s.container.label_code || s.container.barcode}</Text>
            </Box>
            <Button size="xs" variant="light" color="red" disabled={flagged[s.container.id]}
              onClick={() => { onMissing(s.container.id); setFlagged((f) => ({ ...f, [s.container.id]: true })) }}>
              {flagged[s.container.id] ? 'Marked missing' : 'Mark missing'}
            </Button>
          </Group>
          {s.others.length > 0
            ? <Stack gap={2} mt={6}>
                <Text size="xs" fw={600}>Other bottles of it</Text>
                {s.others.map((o) => (
                  <Anchor key={o.id} component={Link} to={`/containers/${o.id}`} size="sm">
                    {o.place || 'no place'} · {o.amount}{o.label_code ? ` · ${o.label_code}` : ''}
                  </Anchor>
                ))}
              </Stack>
            : <Text size="xs" c="dimmed" mt={6}>No other bottle of it in stock that you can see.</Text>}
        </Card>
      ))}
      <Group grow>
        <Button variant="default" onClick={onRestart}>Start again</Button>
        <Button component={Link} to={`/eln/${list.experiment.id}`}>Back to {code}</Button>
      </Group>
    </Stack>
  )
}
