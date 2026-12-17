// ChemELN features abspace does not have, placed in the abspace layout of the experiment page: inventory (gather
// reagents, pick-up round, booking out the amounts, cost), safety assessment, characterisation of the products,
// linked calculations, discussion and the signature ledger, product registration, verification of the signatures.
import { Badge, Box, Button, Code, Group, Modal, Stack, Text, TextInput, Textarea, ThemeIcon, Timeline, UnstyledButton, Alert } from '@mantine/core'
import { IconAlertTriangle, IconCheck, IconInfoCircle, IconShieldCheck, IconSignature } from '@tabler/icons-react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { api, patch, post } from '../../../api/client'
import type { Component, SafetyReport } from '../../../api/modules'
import Hazards from '../../../components/Hazards'
import { fmt, fmtDateTime, LocationPicker, notifyError, notifyOk } from '../../../components/pickers'
import { SmilesImage } from '../../../components/SmilesImage'
import Characterisation from '../Characterisation'
import ReactionCost from '../Cost'
import GatherReagents from '../GatherReagents'
import LinkedCalculations from '../LinkedCalculations'
import type { ElnExperiment, Row } from './types'
import { SectionCard } from './ui'

/** Gather reagents (where each bottle is), pick-up round, booking out of the amounts used, cost of the reaction */
export function InventorySection({ exp, canWrite, locked, onChanged }: { exp: ElnExperiment; canWrite: boolean; locked: boolean; onChanged: () => void }) {
  const navigate = useNavigate()
  const linked = exp.components.filter((c) => c.container && c.role !== 'product')
  const pending = linked.filter((c) => !c.consumed)
  const [gathering, setGathering] = useState(localStorage.getItem('ct-gather-on') === '1')
  const deduct = useMutation({
    mutationFn: () => post(`/api/experiments/${exp.id}/deduct-inventory/`),
    onSuccess: () => { notifyOk('Amounts booked out of the inventory.'); onChanged() },
    onError: notifyError,
  })
  return (
    <SectionCard title="Inventory and cost" className="no-print" defaultOpen={linked.length > 0}>
      {linked.length > 0 ? (
        <>
          <p className="muted">{linked.length - pending.length} of {linked.length} bottle(s) booked out.</p>
          <div className="button-row">
            {canWrite && pending.length > 0 && (
              <button type="button" className="btn-secondary" disabled={deduct.isPending} onClick={() => deduct.mutate()}>Book out used amounts</button>
            )}
            <button type="button" className="btn-secondary" onClick={() => {
              const v = !gathering
              setGathering(v)
              localStorage.setItem('ct-gather-on', v ? '1' : '0')
            }}>{gathering ? 'Hide gather reagents' : 'Gather reagents'}</button>
            <button type="button" className="btn-secondary" onClick={async () => {
              try {
                await post(`/api/experiments/${exp.id}/send-pick-list/`)
                notifyOk('Sent: open CheMTlab on your phone (Phone home or the bell) to start')
              } catch (err) { notifyError(err) }
            }}>Pick-up round: send to my phone</button>
            <button type="button" className="btn-secondary" onClick={() => navigate(`/pick/${exp.id}`)}>Pick-up round: start here</button>
          </div>
          {gathering && <GatherReagents experimentId={exp.id} components={exp.components as unknown as Component[]} />}
        </>
      ) : (
        <p className="muted">{locked ? 'No bottle of the inventory linked to the rows.' : 'Link the rows to bottles of the inventory (Lot / Inventory) to gather them, book the amounts out and see the cost.'}</p>
      )}
      <Box mt="sm" maw={420}><ReactionCost experimentId={exp.id} version={`${exp.updated_at}-${exp.components.length}`} /></Box>
    </SectionCard>
  )
}

const LEVEL = {
  danger: { color: 'red', icon: <IconAlertTriangle size={14} /> },
  warning: { color: 'orange', icon: <IconAlertTriangle size={14} /> },
  info: { color: 'blue', icon: <IconInfoCircle size={14} /> },
}

/** ChemELN's safety assessment of the reaction (incompatibilities, CMR, PPE) */
export function SafetySection({ exp }: { exp: ElnExperiment }) {
  const safety = useQuery({
    queryKey: ['safety', exp.id, exp.updated_at],
    queryFn: () => api<SafetyReport>(`/api/experiments/${exp.id}/safety/`),
  })
  const [open, setOpen] = useState<number | null>(null)
  const s = safety.data
  if (!s?.warnings) return null
  return (
    <SectionCard title="Safety assessment" className="no-print">
      <Group gap="xs" mb="xs">
        {s.warnings.length === 0 && <ThemeIcon size="sm" radius="xl" color="teal" variant="light"><IconCheck size={12} /></ThemeIcon>}
        <Text size="sm">{s.summary}</Text>
      </Group>
      <Stack gap={6}>
        {s.warnings.map((w, i) => (
          <UnstyledButton key={i} onClick={() => setOpen(open === i ? null : i)}
            style={{ borderRadius: 10, padding: 8, background: `var(--mantine-color-${LEVEL[w.level].color}-light)` }}>
            <Group gap={6} wrap="nowrap" align="start">
              <ThemeIcon size={20} radius="xl" color={LEVEL[w.level].color} variant="filled">{LEVEL[w.level].icon}</ThemeIcon>
              <div>
                <Text size="sm" fw={600} lh={1.3}>{w.title}</Text>
                {open === i && (
                  <>
                    <Text size="xs" mt={2}>{w.detail}</Text>
                    {w.components.length > 0 && <Text size="xs" c="dimmed" mt={2}>{w.components.join(', ')}</Text>}
                  </>
                )}
              </div>
            </Group>
          </UnstyledButton>
        ))}
      </Stack>
      {s.pictograms.length > 0 && <Group gap={4} mt="sm"><Hazards pictograms={s.pictograms} /></Group>}
      {s.ppe.length > 0 && <Group gap={4} mt="sm">{s.ppe.map((p) => <Badge key={p} size="sm" color="gray">{p}</Badge>)}</Group>}
    </SectionCard>
  )
}

/** Characterisation data of each product (ChemELN: appearance, mp, Rf, NMR, HRMS, IR; SI text) */
export function ProductCharacterisation({ exp, editable, onSaved }: { exp: ElnExperiment; editable: boolean; onSaved: (row: Row) => void }) {
  const products = exp.components.filter((c) => c.role === 'product')
  if (!products.length) return null
  return (
    <Stack mt="md" gap="xs">
      <h4 className="characterisation-title">Characterisation of the products (SI data)</h4>
      {products.map((p) => (
        <div key={p.id} className="product-characterisation">
          <h4>{p.name}{p.synthesis_code ? ` (${p.synthesis_code.code})` : ''}</h4>
          <Characterisation p={p as unknown as Component} editable={editable} attachments={exp.attachments}
            onSave={async (characterization) => {
              try {
                onSaved(await patch<Row>(`/api/experiments/${exp.id}/components/${p.id}/`, { characterization }))
              } catch (err) {
                notifyError(err)
              }
            }} />
        </div>
      ))}
    </Stack>
  )
}

export function CalculationsSection({ exp }: { exp: ElnExperiment }) {
  return (
    <SectionCard title="Calculations" className="no-print" defaultOpen={false}>
      <p className="muted">xtb and comp-chem studio results linked to this experiment.</p>
      <LinkedCalculations experiment={exp.id} />
    </SectionCard>
  )
}

/** Comments (addenda once signed) and the signature ledger */
export function DiscussionSection({ exp, onChanged }: { exp: ElnExperiment; onChanged: () => void }) {
  const [text, setText] = useState('')
  const add = useMutation({
    mutationFn: () => post('/api/comments/', { experiment: exp.id, text }),
    onSuccess: () => { setText(''); onChanged() },
    onError: notifyError,
  })
  const signed = Boolean(exp.signed)
  return (
    <SectionCard title={signed ? 'Discussion, addenda and signatures' : 'Discussion and signatures'} defaultOpen={exp.comments.length > 0 || exp.signatures.length > 0}>
      <Stack gap="sm">
        {exp.comments.map((c) => (
          <Box key={c.id} p="sm" style={{ background: '#f5f5f7', borderRadius: 12 }}>
            <Group gap="xs">
              <Text size="sm" fw={600}>{c.author_name}</Text>
              <Text size="xs" c="dimmed">{fmtDateTime(c.created_at)}</Text>
              {c.is_addendum && <Badge size="xs" color="orange">addendum</Badge>}
            </Group>
            <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{c.text}</Text>
          </Box>
        ))}
        <div className="no-print">
          <Textarea aria-label="Comment" placeholder={signed ? 'Add an addendum (correction, extra observation)…' : 'Write a comment…'}
            value={text} onChange={(ev) => setText(ev.target.value)} autosize minRows={2} />
          <Group mt="xs"><Button size="xs" onClick={() => add.mutate()} disabled={!text.trim() || add.isPending}>Post</Button></Group>
        </div>
        {exp.signatures.length > 0 && (
          <Timeline bulletSize={22} lineWidth={2} mt="sm">
            {exp.signatures.map((s) => (
              <Timeline.Item key={s.id} bullet={<IconSignature size={12} />} title={`${s.kind === 'sign' ? 'Signed' : 'Countersigned'} by ${s.user_name}`}>
                <Text size="xs" c="dimmed">{fmtDateTime(s.created_at)} · ledger #{s.seq}</Text>
                {s.meaning && <Text size="sm" fs="italic">“{s.meaning}”</Text>}
                <Code fz={10}>{s.hash.slice(0, 32)}…</Code>
              </Timeline.Item>
            ))}
          </Timeline>
        )}
      </Stack>
    </SectionCard>
  )
}

/** The stored content compared with every signature of the hash-chain ledger */
export function VerifyDialog({ experimentId, onClose }: { experimentId: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['verify', experimentId], queryFn: () => api<{ intact: boolean | null; content_hash: string }>(`/api/experiments/${experimentId}/verify/`) })
  return (
    <Modal opened onClose={onClose} title="Signature verification">
      {q.error ? <Alert color="red">{String((q.error as Error).message)}</Alert> : !q.data ? <Text c="dimmed">Checking…</Text> : (
        <Stack>
          {q.data.intact === null ? <Text>Not signed yet.</Text> : q.data.intact ? (
            <Alert color="teal" icon={<IconShieldCheck />}>The stored content matches every signature.</Alert>
          ) : (
            <Alert color="red" icon={<IconAlertTriangle />}>The content has changed since it was signed!</Alert>
          )}
          <Text size="xs" c="dimmed">Current content hash</Text>
          <Code block>{q.data.content_hash}</Code>
        </Stack>
      )}
    </Modal>
  )
}

/** A product stored in the inventory: a new barcoded bottle whose lot is the experiment code */
export function RegisterProduct({ component, onClose, onDone }: { component: Row | null; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('')
  const [location, setLocation] = useState<string | null>(null)
  const reg = useMutation({
    mutationFn: () => post<{ barcode: string }>(`/api/reaction-components/${component!.id}/register/`, { name, location }),
    onSuccess: (c) => { notifyOk(`Product stored as ${c.barcode}`); onDone(); onClose() },
    onError: notifyError,
  })
  const mg = component?.actual_mass_mg ?? null
  return (
    <Modal opened={!!component} onClose={onClose} title="Add the product to the inventory">
      {component && (
        <Stack>
          {component.smiles && <Box style={{ display: 'grid', placeItems: 'center' }}><SmilesImage smiles={component.smiles} width={220} height={150} /></Box>}
          <Text size="sm">
            {mg != null ? `${fmt(mg, 1)} mg` : 'The product'}
            {component.yield_percent != null && ` (${fmt(Number(component.yield_percent), 1)} % yield)`} becomes a new barcoded container whose
            lot number is this experiment&apos;s code.
          </Text>
          {!component.compound && <TextInput label="Compound name" placeholder={component.name} value={name} onChange={(e) => setName(e.target.value)} />}
          <LocationPicker label="Store in" value={location} onChange={setLocation} />
          <Button onClick={() => reg.mutate()} loading={reg.isPending}>Create container</Button>
        </Stack>
      )}
    </Modal>
  )
}
