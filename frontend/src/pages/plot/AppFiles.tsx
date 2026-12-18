/** Plot ↔ the rest of CheMTlab: pick files already in the app (an experiment's attachments, the
 * instrument inbox) and attach a finished plot to an experiment. */
import { Alert, Button, Checkbox, Group, Loader, Modal, ScrollArea, Stack, Tabs, Text, TextInput } from '@mantine/core'
import { useDebouncedValue } from '@mantine/hooks'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { api, ApiError } from '../../api/client'
import type { InFile } from './formats'

type Exp = { id: string; code: string; title: string; status: string }
type Att = { id: string; name: string; file: string | null; kind: string; size: number }
type Inbox = { id: string; name: string; file: string | null; instrument_name?: string; created_at: string; status: string }
type PageOf<T> = { results: T[] } | T[]
const rows = <T,>(p: PageOf<T> | undefined): T[] => (Array.isArray(p) ? p : p?.results ?? [])

/** Pick an experiment by code or title. */
export function ExperimentPicker({ value, onChange }: { value: Exp | null; onChange: (e: Exp | null) => void }) {
  const [q, setQ] = useState('')
  const [dq] = useDebouncedValue(q, 200)
  const found = useQuery({
    queryKey: ['plot-exp-search', dq],
    queryFn: () => api<PageOf<Exp>>(`/api/experiments/?q=${encodeURIComponent(dq)}&page_size=8`),
    enabled: dq.trim().length > 0,
  })
  if (value) {
    return (
      <Group justify="space-between">
        <Text size="sm"><b>{value.code}</b> {value.title}</Text>
        <Button size="xs" variant="subtle" onClick={() => onChange(null)}>Change</Button>
      </Group>
    )
  }
  return (
    <Stack gap={4}>
      <TextInput label="Experiment" placeholder="code or title" value={q} onChange={(e) => setQ(e.currentTarget.value)} />
      {found.isFetching && <Loader size="xs" />}
      {rows(found.data).map((e) => (
        <Button key={e.id} variant="light" size="xs" justify="start" onClick={() => onChange(e)}>{e.code} · {e.title || 'untitled'}</Button>
      ))}
      {dq && found.isSuccess && rows(found.data).length === 0 && <Text size="xs" c="dimmed">No experiment found.</Text>}
    </Stack>
  )
}

async function fetchFile(url: string, name: string): Promise<InFile> {
  const r = await fetch(url, { credentials: 'same-origin' })
  if (!r.ok) throw new Error(`${name}: the server answered ${r.status}`)
  return { name, data: await r.arrayBuffer() }
}

/** Files already in the app: an experiment's attachments or the instrument inbox. */
export function AppFilesModal({ opened, onClose, onFiles }: { opened: boolean; onClose: () => void; onFiles: (f: InFile[]) => void }) {
  const [exp, setExp] = useState<Exp | null>(null)
  const [picked, setPicked] = useState<Record<string, { url: string; name: string }>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const atts = useQuery({ queryKey: ['plot-atts', exp?.id], queryFn: () => api<PageOf<Att>>(`/api/attachments/?experiment=${exp!.id}&page_size=200`), enabled: !!exp })
  const inbox = useQuery({ queryKey: ['plot-inbox'], queryFn: () => api<PageOf<Inbox>>('/api/instrument-inbox/?page_size=100'), enabled: opened })
  const toggle = (id: string, url: string | null, name: string) => setPicked((p) => {
    const n = { ...p }
    if (n[id]) delete n[id]
    else if (url) n[id] = { url, name }
    return n
  })
  const load = async () => {
    setBusy(true)
    setError('')
    try {
      onFiles(await Promise.all(Object.values(picked).map((p) => fetchFile(p.url, p.name))))
      setPicked({})
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'A file could not be read.')
    } finally {
      setBusy(false)
    }
  }
  const row = (id: string, name: string, url: string | null, extra: string) => (
    <Checkbox key={id} checked={!!picked[id]} disabled={!url} onChange={() => toggle(id, url, name)}
      label={<Text size="sm">{name} <Text span size="xs" c="dimmed">{url ? extra : 'a link only, not stored here'}</Text></Text>} />
  )
  return (
    <Modal opened={opened} onClose={onClose} title="Files already in CheMTlab" size="lg">
      <Tabs defaultValue="exp">
        <Tabs.List>
          <Tabs.Tab value="exp">Experiment attachments</Tabs.Tab>
          <Tabs.Tab value="inbox">Instrument inbox</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="exp" pt="sm">
          <Stack gap="xs">
            <ExperimentPicker value={exp} onChange={setExp} />
            <ScrollArea.Autosize mah={300}>
              <Stack gap={4}>
                {rows(atts.data).map((a) => row(`a${a.id}`, a.name, a.file, a.kind))}
                {exp && atts.isSuccess && rows(atts.data).length === 0 && <Text size="sm" c="dimmed">This experiment has no attachments.</Text>}
              </Stack>
            </ScrollArea.Autosize>
          </Stack>
        </Tabs.Panel>
        <Tabs.Panel value="inbox" pt="sm">
          <ScrollArea.Autosize mah={360}>
            <Stack gap={4}>
              {inbox.isLoading && <Loader size="sm" />}
              {rows(inbox.data).map((f) => row(`i${f.id}`, f.name, f.file, `${f.instrument_name ?? ''} · ${new Date(f.created_at).toLocaleDateString()}`))}
              {inbox.isSuccess && rows(inbox.data).length === 0 && <Text size="sm" c="dimmed">The inbox is empty.</Text>}
            </Stack>
          </ScrollArea.Autosize>
        </Tabs.Panel>
      </Tabs>
      {error && <Alert color="red" mt="sm">{error}</Alert>}
      <Group justify="flex-end" mt="md">
        <Button variant="default" onClick={onClose}>Cancel</Button>
        <Button loading={busy} disabled={!Object.keys(picked).length} onClick={load}>Plot {Object.keys(picked).length || ''} file{Object.keys(picked).length === 1 ? '' : 's'}</Button>
      </Group>
    </Modal>
  )
}

export type AttachPart = { name: string; blob: () => Promise<Blob>; kind: string; label: string }

/** Attach the plot (and its data) to an experiment, as attachments. */
export function AttachModal({ opened, onClose, parts, description }: { opened: boolean; onClose: () => void; parts: AttachPart[]; description: string }) {
  const [exp, setExp] = useState<Exp | null>(null)
  const [chosen, setChosen] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const on = (p: AttachPart) => chosen[p.name] ?? p.kind === 'plot'
  const send = async () => {
    if (!exp) return
    setBusy(true)
    setMsg(null)
    try {
      for (const p of parts.filter(on)) {
        const fd = new FormData()
        fd.append('experiment', exp.id)
        fd.append('file', new File([await p.blob()], p.name))
        fd.append('kind', p.kind)
        fd.append('description', description.slice(0, 500))
        await api('/api/attachments/', { method: 'POST', body: fd })
      }
      setMsg({ ok: true, text: `Attached to ${exp.code}.` })
    } catch (e) {
      const body = e instanceof ApiError ? (e.body as { detail?: string } | null) : null
      setMsg({ ok: false, text: body?.detail ?? (e instanceof ApiError && e.status === 403 ? 'You cannot add files to this experiment (it is signed, locked or not yours).' : 'The files could not be attached.') })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal opened={opened} onClose={onClose} title="Attach to an experiment">
      <Stack gap="sm">
        <ExperimentPicker value={exp} onChange={setExp} />
        {parts.map((p) => <Checkbox key={p.name} checked={on(p)} onChange={(e) => setChosen((c) => ({ ...c, [p.name]: e.currentTarget.checked }))} label={`${p.label} (${p.name})`} />)}
        {msg && <Alert color={msg.ok ? 'teal' : 'red'}>{msg.text}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Close</Button>
          <Button loading={busy} disabled={!exp || !parts.some(on)} onClick={send}>Attach</Button>
        </Group>
      </Stack>
    </Modal>
  )
}
