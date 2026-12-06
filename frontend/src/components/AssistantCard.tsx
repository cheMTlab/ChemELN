import { Affix, Badge, Box, Button, Card, Drawer, Group, Loader, ScrollArea, Stack, Text, Textarea, Tooltip, UnstyledButton } from '@mantine/core'
import { IconSend, IconSparkles } from '@tabler/icons-react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'

import { api, errorText, post } from '../api/client'

type Status = { enabled: boolean; reachable: boolean; provider: string; model: string; model_installed?: boolean; error?: string }
type Msg = { role: 'user' | 'assistant'; content: string; trace?: { tool: string; ok: boolean }[] }

export function useAssistantStatus() {
  return useQuery({ queryKey: ['assistant-status'], queryFn: () => api<Status>('/api/assistant/status/'), staleTime: 60_000 })
}

const TOOL_LABEL: Record<string, string> = {
  search_experiments: 'searched notebooks',
  get_experiment: 'read an experiment',
  search_inventory: 'checked the inventory',
  compound_info: 'looked up a compound',
  list_orders: 'checked orders',
  screening_summary: 'read a screening campaign',
  calculate: 'calculated',
  molar_amounts: 'computed amounts',
  compare_prices: 'compared prices',
  structure_search: 'searched by structure',
  rotational_barrier: 'scanned a rotation',
  reaction_cost: 'costed a reaction',
}

function SetupHelp({ st }: { st: Status }) {
  const steps = !st.enabled
    ? ['Install Ollama on the server (ollama.com), or start the "ollama" service in docker-compose.yml.',
      `Download a model: ollama pull ${st.model || 'qwen2.5:7b-instruct'}`,
      'In .env set CHEMTLAB_AI_PROVIDER=ollama and CHEMTLAB_AI_URL (e.g. http://localhost:11434), then restart.']
    : !st.reachable
      ? ['Start Ollama on the server (it listens on port 11434).', `Check that CHEMTLAB_AI_URL points to it.${st.error ? ` Error: ${st.error}` : ''}`]
      : [`Download the model: ollama pull ${st.model}`]
  return (
    <Card withBorder bg="#fffaf0">
      <Text fw={600} size="sm" mb={4}>{!st.enabled ? 'The local assistant is switched off' : !st.reachable ? 'The local model server is not running' : 'The model is not downloaded yet'}</Text>
      <Stack gap={4}>
        {steps.map((t, i) => <Text key={i} size="xs" style={{ wordBreak: 'break-word' }}>{i + 1}. {t}</Text>)}
      </Stack>
      <Text size="xs" c="dimmed" mt={6}>Everything runs on your own server: questions and lab data never leave it.</Text>
    </Card>
  )
}

/** Quick actions for one experiment (sidebar). Hidden when the assistant is off. */
export default function AssistantCard({ experimentId }: { experimentId: string }) {
  const st = useAssistantStatus()
  const [answer, setAnswer] = useState<{ title: string; text: string } | null>(null)
  const run = useMutation({
    mutationFn: (what: string) => post<{ answer: string }>(`/api/assistant/experiments/${experimentId}/${what}/`),
    onSuccess: (r, what) => setAnswer({ title: { summary: 'Summary', procedure: 'Procedure draft', safety: 'Safety review', next: 'Next experiments' }[what] ?? what, text: r.answer }),
    onError: (e) => setAnswer({ title: 'Assistant', text: errorText(e) }),
  })
  if (!st.data?.enabled) return null
  return (
    <Card>
      <Group justify="space-between" mb="xs">
        <Text className="ct-eyebrow">Assistant</Text>
        <Badge size="xs" color={st.data.reachable ? 'teal' : 'red'}>{st.data.reachable ? 'offline model' : 'not reachable'}</Badge>
      </Group>
      <Group gap={6}>
        {[['summary', 'Summarise'], ['procedure', 'Draft procedure'], ['safety', 'Safety review'], ['next', 'Next steps']].map(([k, l]) => (
          <Button key={k} size="compact-xs" variant="light" onClick={() => run.mutate(k)} loading={run.isPending && run.variables === k}>{l}</Button>
        ))}
      </Group>
      {answer && (
        <Box mt="sm" p="sm" style={{ background: '#f5f5f7', borderRadius: 10 }}>
          <Text size="xs" fw={600} mb={4}>{answer.title}</Text>
          <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{answer.text}</Text>
          <Text size="10px" c="dimmed" mt={6}>AI draft from your data. Check it before using it.</Text>
        </Box>
      )}
    </Card>
  )
}

/** Floating chat available on every page. */
export function AssistantFab({ isStaff }: { isStaff: boolean }) {
  const st = useAssistantStatus()
  const { pathname } = useLocation()

  const [open, setOpen] = useState(false)
  const [msgs, setMsgs] = useState<Msg[]>([])
  const msgsRef = useRef<Msg[]>([])
  msgsRef.current = msgs
  const [text, setText] = useState('')
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => end.current?.scrollIntoView({ behavior: 'smooth' }), [msgs])
  // the question runs on the server in the background; we poll for its steps and answer
  const [live, setLive] = useState<{ trace: { tool: string; ok: boolean }[]; started: number } | null>(null)
  const [now, setNow] = useState(Date.now())
  useEffect(() => { if (!live) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [live])
  const send = useMutation({
    mutationFn: async (history: Msg[]) => {
      const { id } = await post<{ id: string }>('/api/assistant/ask/', {
        messages: history.map(({ role, content }) => ({ role, content })),
        context: { page: pathname },
      })
      const started = Date.now()
      setLive({ trace: [], started })
      for (;;) {
        await new Promise((r) => setTimeout(r, 1500))
        const r = await api<{ status: string; answer?: string; trace: { tool: string; ok: boolean }[]; error?: string }>(`/api/assistant/ask/${id}/`)
        setLive({ trace: r.trace ?? [], started })
        if (r.status === 'done') return { answer: r.answer ?? '', trace: r.trace }
        if (r.status === 'failed') throw new Error(r.error || 'The assistant failed.')
        if (Date.now() - started > 6 * 60_000) throw new Error('No answer after 6 minutes: is the server busy with calculations?')
      }
    },
    onSuccess: (r) => { setLive(null); setMsgs((m) => [...m, { role: 'assistant', content: r.answer, trace: r.trace }]) },
    onError: (e) => { setLive(null); setMsgs((m) => [...m, { role: 'assistant', content: `⚠ ${errorText(e)}` }]) },
  })
  const ready = !!st.data && st.data.enabled && st.data.reachable && st.data.model_installed !== false
  // load the model and its prompt cache while the user types
  useEffect(() => { if (open && ready) post('/api/assistant/warmup/').catch(() => undefined) }, [open, ready])
  useEffect(() => {
    const onAsk = (e: Event) => {
      const q = (e as CustomEvent<{ question: string }>).detail?.question?.trim()
      setOpen(true)
      if (!q) return
      if (!ready) { setText(q); return }
      // outside the state updater: React may run updaters twice
      const next = [...msgsRef.current, { role: 'user' as const, content: q }]
      setMsgs(next)
      send.mutate(next)
    }
    window.addEventListener('ct-ask-assistant', onAsk)
    return () => window.removeEventListener('ct-ask-assistant', onAsk)
  }, [ready]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!st.data || (!st.data.enabled && !isStaff)) return null
  const submit = () => {
    const t = text.trim()
    if (!t) return
    const next = [...msgs, { role: 'user' as const, content: t }]
    setMsgs(next)
    setText('')
    send.mutate(next)
  }
  return (
    <>
      <Affix position={{ bottom: 24, right: 24 }} className="ct-noprint ct-fab">
        <Tooltip label="Ask the lab assistant (runs offline)">
          <UnstyledButton onClick={() => setOpen(true)} style={{ width: 52, height: 52, borderRadius: 26, background: 'linear-gradient(135deg,#0071e3,#af52de)', display: 'grid', placeItems: 'center', boxShadow: '0 8px 24px rgba(0,113,227,0.35)' }}>
            <IconSparkles color="white" size={24} />
          </UnstyledButton>
        </Tooltip>
      </Affix>
      <Drawer opened={open} onClose={() => setOpen(false)} position="right" size="md" title={<Group gap={6}><IconSparkles size={18} color="#0071e3" /><Text fw={600}>Lab assistant</Text><Badge size="xs" color={ready ? 'teal' : 'orange'}>{ready ? st.data.model : 'not ready'}</Badge></Group>}>
        <Stack h="calc(100vh - 90px)" gap="sm">
          <ScrollArea style={{ flex: 1 }}>
            {!ready && <SetupHelp st={st.data} />}
            {!msgs.length && ready && (
              <Stack gap="xs">
                <Text size="sm" c="dimmed">Runs on your institution's server; nothing leaves it. It can look up your notebooks, inventory, orders and screens, and do calculations.</Text>
                {['Which of my experiments used Pd(PPh3)4?', 'Do we have anhydrous THF in stock?', 'How many mg is 2.5 mmol of benzoic acid?', 'Summarise the findings of my Suzuki screening', 'Where is triethylamine cheapest per gram?', 'Estimate the rotation barrier of 2,2\'-dimethylbiphenyl'].map((q) => (
                  <Button key={q} variant="light" size="xs" justify="start" onClick={() => setText(q)}>{q}</Button>
                ))}
              </Stack>
            )}
            <Stack gap="sm">
              {msgs.map((m, i) => (
                <Box key={i} style={{ alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start', maxWidth: '88%', background: m.role === 'user' ? '#0071e3' : '#f5f5f7', color: m.role === 'user' ? 'white' : undefined, borderRadius: 14, padding: '8px 12px' }}>
                  <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{m.content}</Text>
                  {m.trace && m.trace.length > 0 && (
                    <Group gap={4} mt={6}>
                      {m.trace.map((t, j) => <Badge key={j} size="xs" variant="outline" color={t.ok ? 'gray' : 'red'}>{TOOL_LABEL[t.tool] ?? t.tool}</Badge>)}
                    </Group>
                  )}
                </Box>
              ))}
              {send.isPending && (
                <Stack gap={2}>
                  <Group gap="xs"><Loader size="xs" /><Text size="xs" c="dimmed">Thinking on the local model… {live ? `${Math.round((now - live.started) / 1000)} s` : ''}</Text></Group>
                  {live?.trace.map((t, j) => <Text key={j} size="xs" c={t.ok ? 'teal' : 'red'}>✓ {TOOL_LABEL[t.tool] ?? t.tool}</Text>)}
                  {live && now - live.started > 45_000 && <Text size="10px" c="dimmed">Running on the CPU: answers take longer while calculations are running.</Text>}
                </Stack>
              )}
              <div ref={end} />
            </Stack>
          </ScrollArea>
          <Group align="end" gap="xs" wrap="nowrap">
            <Textarea style={{ flex: 1 }} autosize minRows={1} maxRows={5} placeholder="Ask about your lab…" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit() } }} />
            <Button onClick={submit} disabled={!ready || !text.trim() || send.isPending}><IconSend size={16} /></Button>
          </Group>
        </Stack>
      </Drawer>
    </>
  )
}
