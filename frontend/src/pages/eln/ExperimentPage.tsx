import {
  Alert,
  Anchor,
  Badge,
  Box,
  Button,
  Card,
  Code,
  Divider,
  Grid,
  Group,
  Menu,
  Modal,
  ScrollArea,
  SegmentedControl,
  SimpleGrid,
  Stack,
  TagsInput,
  Text,
  Textarea,
  ThemeIcon,
  Title,
  UnstyledButton,
} from '@mantine/core'
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconCheck,
  IconChevronDown,
  IconCopy,
  IconDownload,
  IconInfoCircle,
  IconFileTypePdf,
  IconPrinter,
  IconShieldCheck,
  IconSignature,
  IconTrash,
  IconMapPin,
  IconDeviceMobile,
  IconRoute,
} from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'

import { api, del, patch, post } from '../../api/client'
import type { Component, Experiment, SafetyReport } from '../../api/modules'
import { canContribute, useApp } from '../../components/context'
import Hazards from '../../components/Hazards'
import { fmt, fmtDate, fmtDateTime, notifyError, notifyOk } from '../../components/pickers'
import ReactionCost from './Cost'
import { CloneDialog, ScreenDialog } from './CloneScreen'
import { useFederationStatus, ZenodoDialog } from '../Federation'
import GatherReagents from './GatherReagents'
import LinkedCalculations from './LinkedCalculations'
import { DataFiles, Discussion, Products, RegisterProduct, Section, TextBlock } from './parts'
import ReactionSteps, { compoundNumbers, stepLabels } from './Steps'
import { Literature, TypeAndRating } from './Meta'
import PrintExperiments, { type PrintJob } from './print/PrintExperiments'
import { downloadPdf } from './print/pdf'
import { StatusDot } from './status'
import { ExperimentPreview } from '../../components/Previews'
import { TasksAbout } from '../projects/Linked'

const STATUS = [
  { value: 'planned', label: 'Planned' },
  { value: 'in_progress', label: 'Running' },
  { value: 'completed', label: 'Completed' },
  { value: 'failed', label: 'Failed' },
]

const NAV = [
  { id: 'reaction', label: 'Reaction & reagents' },
  { id: 'procedure', label: 'Procedure' },
  { id: 'results', label: 'Results' },
  { id: 'data', label: 'Data' },
  { id: 'discussion', label: 'Discussion' },
]

export default function ExperimentPage() {
  const { id } = useParams()
  const [search] = useSearchParams()
  const fresh = search.get('fresh') === '1' // just created: put the cursor in the title
  const { me, config } = useApp()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const key = ['experiment', id]
  const exp = useQuery({ queryKey: key, queryFn: () => api<Experiment>(`/api/experiments/${id}/`) })
  const safety = useQuery({
    queryKey: ['safety', id, exp.data?.updated_at],
    queryFn: () => api<SafetyReport>(`/api/experiments/${id}/safety/`),
    enabled: !!exp.data,
  })
  const refresh = () => {
    qc.invalidateQueries({ queryKey: key })
    qc.invalidateQueries({ queryKey: ['safety', id] })
  }
  const [zenodo, setZenodo] = useState(false)
  const fed = useFederationStatus()
  const [registering, setRegistering] = useState<Component | null>(null)
  const [verify, setVerify] = useState<null | { intact: boolean | null; content_hash: string }>(null)
  const [cloning, setCloning] = useState(false)
  const [screening, setScreening] = useState(false)
  const [printing, setPrinting] = useState<PrintJob | null>(null)
  const stopPrinting = useCallback(() => setPrinting(null), [])
  // 'Gather reagents' panel (handy on the phone), remembered across entries
  const [gathering, setGathering] = useState(localStorage.getItem('ct-gather-on') === '1')

  const update = useMutation({
    mutationFn: (body: Partial<Experiment>) => patch<Experiment>(`/api/experiments/${id}/`, body),
    onSuccess: (data) => {
      qc.setQueryData(key, data)
      qc.invalidateQueries({ queryKey: ['experiments'] })
    },
    onError: notifyError,
  })
  const action = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) => post<unknown>(`/api/experiments/${id}/${path}/`, body),
    onSuccess: (_d, { path }) => {
      notifyOk(
        { sign: 'Signed. The record is now locked.', witness: 'Witnessed. Thank you.', 'deduct-inventory': 'Amounts booked out of the inventory.', 'import-reaction': 'Reaction imported.', 'apply-template': 'Filled in from the template.' }[path] ?? 'Done',
      )
      refresh()
    },
    onError: notifyError,
  })
  const duplicate = useMutation({
    mutationFn: () => post<Experiment>(`/api/experiments/${id}/duplicate/`),
    onSuccess: (e) => navigate(`/eln/${e.id}`),
    onError: notifyError,
  })

  const e = exp.data
  if (!e) return null
  const canWrite = e.can_write ?? canContribute(me, e.group)
  const locked = e.is_locked
  const editable = canWrite && !locked
  const isOwner = e.owner === me?.id
  const nSteps = 1 + (e.steps?.length ?? 0)
  const limiting = e.components.find((c) => c.is_limiting && c.step === 1)
  const products = e.components.filter((c) => c.role === 'product' && c.step === nSteps)
  const numbers = compoundNumbers(e)
  const stepYields = Array.from({ length: nSteps }, (_, i) => stepLabels(e, i + 1).yield)
  const overall = stepYields.every((y) => y !== null) ? stepYields.reduce((a, y) => a * (y as number) / 100, 1) * 100 : null
  const linked = e.components.filter((c) => c.container && c.role !== 'product')
  const toggleGather = () => {
    const v = !gathering
    setGathering(v)
    localStorage.setItem('ct-gather-on', v ? '1' : '0')
    if (v) setTimeout(() => document.getElementById('gather')?.scrollIntoView({ behavior: 'smooth' }), 50)
  }
  const pendingDeduct = linked.filter((c) => !c.consumed)

  return (
    <Box>
      {/* Header */}
      <Anchor component={Link} to={e.notebook ? `/labbooks/${e.notebook}` : '/eln'} size="sm" c="dimmed" className="ct-noprint">
        <Group gap={4}><IconArrowLeft size={14} /> {e.notebook_title || 'Notebook'}{e.project_name ? ` · ${e.project_name}` : ''}</Group>
      </Anchor>
      <Group justify="space-between" align="start" mt={6} mb="md" wrap="wrap" gap="md">
        <div style={{ minWidth: 0, flex: '1 1 420px' }}>
          <Group gap="xs" mb={4}>
            <Badge size="lg" variant="light" color="gray" ff="ui-monospace, Menlo, monospace">{e.code}</Badge>
            {locked && <Badge size="lg" variant="light" color="green" leftSection={<StatusDot e={e} size="xs" label={false} />}>{e.witnessed_at ? 'Signed & witnessed' : 'Signed'}</Badge>}
            {locked && !e.witnessed_at && config.features?.witness_required && <Badge size="lg" color="orange" variant="light">Witness needed</Badge>}
          </Group>
          <EditableTitle value={e.title} disabled={!editable} autoFocus={fresh && !e.title} onSave={(title) => update.mutate({ title })} />
          <Text size="sm" c="dimmed" mt={4}>
            {e.owner_name} · {e.group_name} · created {fmtDate(e.created_at)} · last change {fmtDateTime(e.updated_at)}
            {e.parent_code && (
              <>
                {' · cloned from '}
                <ExperimentPreview id={e.parent!}><Anchor component={Link} to={`/eln/${e.parent}`} size="sm">{e.parent_code}</Anchor></ExperimentPreview>
              </>
            )}
          </Text>
          <TypeAndRating e={e} editable={canWrite && !locked} onUpdate={(b) => update.mutate(b)} onTemplate={(template) => action.mutate({ path: 'apply-template', body: { template } })} />
          {e.project && <TasksAbout experiment={e.id} />}
        </div>
        <Group gap="xs" wrap="wrap" className="ct-noprint" justify="flex-end" style={{ flex: '0 1 auto' }}>
          <Menu position="bottom-end" shadow="lg">
            <Menu.Target>
              <Button variant="default" leftSection={<StatusDot e={{ status: e.status }} size="xs" label={false} />} rightSection={<IconChevronDown size={14} />}>
                {STATUS.find((s) => s.value === e.status)?.label}
              </Button>
            </Menu.Target>
            <Menu.Dropdown>
              {STATUS.map((s) => (
                <Menu.Item key={s.value} disabled={!canWrite} leftSection={<StatusDot e={{ status: s.value }} size="xs" label={false} />} onClick={() => update.mutate({ status: s.value as Experiment['status'] })} rightSection={s.value === e.status ? <IconCheck size={14} /> : null}>
                  {s.label}
                </Menu.Item>
              ))}
            </Menu.Dropdown>
          </Menu>
          <Menu position="bottom-end" shadow="lg" width={230}>
            <Menu.Target><Button variant="default">More</Button></Menu.Target>
            <Menu.Dropdown>
              <Menu.Item leftSection={<IconCopy size={15} />} onClick={() => setCloning(true)}>Clone (as-is, with changes, series)…</Menu.Item>
              <Menu.Item leftSection={<IconCopy size={15} />} onClick={() => duplicate.mutate()}>Quick repeat</Menu.Item>
              <Menu.Label>Print or save</Menu.Label>
              <Menu.Item leftSection={<IconPrinter size={15} />} onClick={() => setPrinting({ mode: 'short', ids: [e.id] })}>Print, short (2 pages at most)</Menu.Item>
              <Menu.Item leftSection={<IconPrinter size={15} />} onClick={() => setPrinting({ mode: 'long', ids: [e.id] })}>Print, full record</Menu.Item>
              <Menu.Item leftSection={<IconFileTypePdf size={15} />} onClick={() => downloadPdf('experiments', [e.id]).catch(notifyError)}>Download PDF (full record)</Menu.Item>
              <Menu.Divider />
              <Menu.Item leftSection={<IconDownload size={15} />} component="a" href={`/api/experiments/${id}/rocrate/`}>Export RO-Crate (FAIR)</Menu.Item>
              <Menu.Item leftSection={<IconShieldCheck size={15} />} onClick={async () => { try { setVerify(await api(`/api/experiments/${id}/verify/`)) } catch (err) { notifyError(err) } }}>Verify signatures</Menu.Item>
              {!locked && isOwner && e.status === 'planned' && (
                <>
                  <Menu.Divider />
                  <Menu.Item color="red" leftSection={<IconTrash size={15} />} onClick={async () => {
                    if (!confirm('Delete this planned experiment? This cannot be undone.')) return
                    try { await del(`/api/experiments/${id}/`); navigate('/eln') } catch (err) { notifyError(err) }
                  }}>Delete experiment</Menu.Item>
                </>
              )}
            </Menu.Dropdown>
          </Menu>
          {linked.length > 0 && (
            <Button variant={gathering ? 'filled' : 'light'} color="cyan" leftSection={<IconMapPin size={16} />} onClick={toggleGather}>
              Gather reagents
            </Button>
          )}
          {linked.length > 0 && (
            <Menu position="bottom-end" shadow="md" width={250}>
              <Menu.Target>
                <Button variant="light" color="teal" leftSection={<IconRoute size={16} />} rightSection={<IconChevronDown size={14} />}>Pick-up round</Button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>{linked.length} bottles, shortest way on the lab maps</Menu.Label>
                <Menu.Item leftSection={<IconDeviceMobile size={15} />} onClick={async () => {
                  try {
                    await post(`/api/experiments/${id}/send-pick-list/`)
                    notifyOk('Sent: open CheMTlab on your phone (Phone home or the bell) to start')
                  } catch (err) { notifyError(err) }
                }}>Send to my phone</Menu.Item>
                <Menu.Item leftSection={<IconRoute size={15} />} onClick={() => navigate(`/pick/${id}`)}>Start here</Menu.Item>
              </Menu.Dropdown>
            </Menu>
          )}
          <Button variant="default" onClick={() => setCloning(true)}>Clone</Button>
          {e.reaction_smiles && canWrite && (
            <Button variant="light" onClick={() => setScreening(true)}>Screen this reaction</Button>
          )}
          {!locked && isOwner && (
            <Button leftSection={<IconSignature size={16} />} onClick={() => confirm('Sign this experiment? Its content becomes permanent; later notes are added as addenda.') && action.mutate({ path: 'sign' })}>
              Sign
            </Button>
          )}
          {locked && !e.witnessed_at && !isOwner && canWrite && (
            <Button color="teal" leftSection={<IconSignature size={16} />} onClick={() => action.mutate({ path: 'witness' })}>Witness</Button>
          )}
        </Group>
      </Group>

      {/* Section navigation */}
      <Box className="ct-noprint" mb="xl" style={{ position: 'sticky', top: 56, zIndex: 5, background: 'rgba(255,255,255,0.85)', backdropFilter: 'blur(12px)', marginInline: -8, paddingInline: 8, paddingBlock: 8 }}>
        <ScrollArea type="never">
          <SegmentedControl
            size="sm"
            value=""
            onChange={(v) => document.getElementById(v)?.scrollIntoView({ behavior: 'smooth' })}
            data={NAV.map((n) => ({ value: n.id, label: n.label }))}
          />
        </ScrollArea>
      </Box>

      <Grid gutter={32}>
        <Grid.Col span={{ base: 12, xl: 8.5 }}>
          {gathering && (
            <Section id="gather" title="Gather reagents" subtitle="Where every bottle is. Scan each label: the bottle shows 'in use by you' for everyone else.">
              <GatherReagents experimentId={e.id} components={e.components} />
            </Section>
          )}
          <Section
            id="reaction"
            title={nSteps > 1 ? `Reaction · ${nSteps} steps` : 'Reaction'}
            subtitle={limiting?.mmol ? `Scale: ${fmt(limiting.mmol, 3)} mmol of ${limiting.name}` : limiting ? `Enter the mass, volume or mmol of ${limiting.name || 'the limiting reagent'} to set the scale.` : 'Draw the reaction, or add starting materials from the inventory.'}
          >
            <ReactionSteps
              e={e}
              editable={editable}
              editorKind={config.structure_editor}
              numbers={numbers}
              onExperiment={(x) => qc.setQueryData(key, x)}
              onUpdate={(b) => update.mutate(b)}
              refresh={refresh}
            />
          </Section>

          <Section id="procedure" title="Procedure">
            <TextBlock label="Aim" value={e.aim} editable={editable} placeholder="What should this experiment achieve?" minRows={2} onSave={(aim) => update.mutate({ aim })} />
            <TextBlock label={nSteps > 1 ? 'Procedure (step 1)' : 'Procedure'} value={e.procedure} editable={editable} placeholder="Step by step, as you did it: order of addition, times, temperatures, colour changes…" minRows={6} onSave={(procedure) => update.mutate({ procedure })} />
            <TextBlock label="Work-up & purification" value={e.workup} editable={editable} placeholder="Quench, extraction, drying, chromatography (eluent, Rf)…" onSave={(workup) => update.mutate({ workup })} />
          </Section>

          <Section id="results" title="Results">
            <Products e={e} editable={editable} canWrite={canWrite} onChange={refresh} onRegister={setRegistering} numbers={numbers} />
            <Box mt="md">
              <TextBlock label="Observations" value={e.observations} editable={editable} placeholder="What did you see? TLC, colour, precipitate, gas evolution…" onSave={(observations) => update.mutate({ observations })} />
              <TextBlock label="Conclusion" value={e.conclusion} editable={editable} placeholder="Outcome and next steps." minRows={2} onSave={(conclusion) => update.mutate({ conclusion })} />
            </Box>
          </Section>

          <Section id="data" title="Data" subtitle="Spectra, chromatograms and photos. JCAMP-DX and CSV files open in the viewer.">
            <DataFiles e={e} editable={editable} onChange={refresh} />
          </Section>

          <Section id="calculations" title="Calculations" subtitle="xtb and comp-chem studio results linked to this experiment.">
            <LinkedCalculations experiment={e.id} />
          </Section>

          <Section id="discussion" title="Discussion & signatures">
            <Discussion e={e} onChange={refresh} />
          </Section>
        </Grid.Col>

        {/* Sidebar */}
        <Grid.Col span={{ base: 12, xl: 3.5 }} className="ct-noprint">
          <Stack style={{ position: 'sticky', top: 120 }} gap="md">
            <Card>
              <Text className="ct-eyebrow" mb="xs">Summary</Text>
              <SimpleGrid cols={2} spacing="xs">
                <Stat label="Scale" value={limiting?.mmol ? `${fmt(limiting.mmol, 2)} mmol` : '—'} />
                <Stat label={nSteps > 1 ? `Overall yield (${nSteps} steps)` : 'Yield'} value={nSteps > 1 ? (overall !== null ? `${fmt(overall, 1)} %` : '—') : products[0]?.yield_percent != null ? `${fmt(products[0].yield_percent, 1)} %` : '—'} accent />
                <Stat label="Isolated" value={products[0]?.actual_mass_mg ? `${fmt(products[0].actual_mass_mg, 0)} mg` : '—'} />
                <Stat label="Theoretical" value={products[0]?.mass_mg ? `${fmt(products[0].mass_mg, 0)} mg` : '—'} />
              </SimpleGrid>
              <Divider my="sm" />
              <TagsInput size="xs" placeholder="Add tag" value={e.tags} onChange={(tags) => update.mutate({ tags })} disabled={!canWrite} />
            </Card>

            <SafetyCard s={safety.data} />

            <ReactionCost experimentId={e.id} version={`${e.updated_at}-${e.components.length}`} />

            <Literature e={e} editable={editable} onUpdate={(b) => update.mutate(b)} />

            {linked.length > 0 && (
              <Card>
                <Text className="ct-eyebrow" mb="xs">Inventory</Text>
                <Text size="sm">{linked.length - pendingDeduct.length} of {linked.length} bottle(s) booked out.</Text>
                {canWrite && pendingDeduct.length > 0 && (
                  <Button fullWidth mt="sm" variant="light" onClick={() => action.mutate({ path: 'deduct-inventory' })}>Book out used amounts</Button>
                )}
              </Card>
            )}

            <Card>
              <Text className="ct-eyebrow" mb="xs">Record</Text>
              {locked ? (
                <Stack gap={4}>
                  <Text size="sm">Signed by <b>{e.signed_by_name}</b></Text>
                  <Text size="xs" c="dimmed">{fmtDateTime(e.signed_at)}</Text>
                  {e.witnessed_at ? (
                    <>
                      <Text size="sm" mt={4}>Witnessed by <b>{e.witnessed_by_name}</b></Text>
                      <Text size="xs" c="dimmed">{fmtDateTime(e.witnessed_at)}</Text>
                    </>
                  ) : (
                    <Text size="sm" c="orange" mt={4}>Waiting for a witness</Text>
                  )}
                </Stack>
              ) : (
                <Text size="sm" c="dimmed">Draft. Sign when complete to make it permanent.</Text>
              )}
              <Button fullWidth mt="sm" variant="default" leftSection={<IconDownload size={15} />} component="a" href={`/api/experiments/${id}/rocrate/`}>
                Export RO-Crate
              </Button>
              {locked && isOwner && fed.data?.publishing && (
                <Button fullWidth mt="xs" variant="light" onClick={() => setZenodo(true)}>Deposit on Zenodo (DOI)</Button>
              )}
              <ZenodoDialog experimentId={e.id} opened={zenodo} onClose={() => setZenodo(false)} />
            </Card>
          </Stack>
        </Grid.Col>
      </Grid>

      <RegisterProduct component={registering} onClose={() => setRegistering(null)} onDone={refresh} />
      <CloneDialog e={e} opened={cloning} onClose={() => setCloning(false)} />
      <ScreenDialog e={e} opened={screening} onClose={() => setScreening(false)} />
      {printing && <PrintExperiments job={printing} onDone={stopPrinting} />}
      <Modal opened={!!verify} onClose={() => setVerify(null)} title="Signature verification">
        {verify && (
          <Stack>
            {verify.intact === null ? <Text>Not signed yet.</Text> : verify.intact ? (
              <Alert color="teal" icon={<IconShieldCheck />}>The stored content matches every signature.</Alert>
            ) : (
              <Alert color="red" icon={<IconAlertTriangle />}>The content has changed since it was signed!</Alert>
            )}
            <Text size="xs" c="dimmed">Current content hash</Text>
            <Code block>{verify.content_hash}</Code>
          </Stack>
        )}
      </Modal>
    </Box>
  )
}

function EditableTitle({ value, disabled, autoFocus, onSave }: { value: string; disabled: boolean; autoFocus?: boolean; onSave: (v: string) => void }) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  if (disabled) return <Title order={1} fz={30} c={value ? undefined : 'dimmed'}>{value || 'Untitled experiment'}</Title>
  return (
    <Textarea
      variant="unstyled"
      autosize
      minRows={1}
      className="ct-inline-edit"
      placeholder="Name this experiment"
      autoFocus={autoFocus}
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v.trim() && v !== value && onSave(v.trim())}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (e.currentTarget as HTMLTextAreaElement).blur() } }}
      styles={{ input: { fontSize: 30, fontWeight: 600, letterSpacing: '-0.02em', lineHeight: 1.2, padding: '2px 4px' } }}
    />
  )
}

function Stat({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <Box p="xs" style={{ background: '#f5f5f7', borderRadius: 10 }}>
      <Text size="11px" c="dimmed">{label}</Text>
      <Text fw={600} c={accent ? 'apple' : undefined}>{value}</Text>
    </Box>
  )
}

const LEVEL = {
  danger: { color: 'red', icon: <IconAlertTriangle size={14} /> },
  warning: { color: 'orange', icon: <IconAlertTriangle size={14} /> },
  info: { color: 'blue', icon: <IconInfoCircle size={14} /> },
}

function SafetyCard({ s }: { s?: SafetyReport }) {
  const [open, setOpen] = useState<number | null>(null)
  if (!s) return null
  return (
    <Card>
      <Group justify="space-between" mb="xs">
        <Text className="ct-eyebrow">Safety check</Text>
        {s.warnings.length === 0 && <ThemeIcon size="sm" radius="xl" color="teal" variant="light"><IconCheck size={12} /></ThemeIcon>}
      </Group>
      <Text size="sm" mb="xs">{s.summary}</Text>
      <Stack gap={6}>
        {s.warnings.map((w, i) => (
          <UnstyledButton key={i} onClick={() => setOpen(open === i ? null : i)} style={{ borderRadius: 10, padding: 8, background: `var(--mantine-color-${LEVEL[w.level].color}-light)` }}>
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
      {s.pictograms.length > 0 && (
        <Group gap={4} mt="sm">
          <Hazards pictograms={s.pictograms} />
        </Group>
      )}
      <Group gap={4} mt="sm">
        {s.ppe.map((p) => <Badge key={p} size="sm" color="gray">{p}</Badge>)}
      </Group>
    </Card>
  )
}
