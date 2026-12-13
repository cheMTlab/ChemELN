/** Project tabs for organic chemists: synthetic route, substrate scope, literature,
 * milestones and samples sent out (docs/project-organizer.md §7). */
import { ActionIcon, Anchor, Badge, Box, Button, Card, Group, Loader, NumberInput, Progress, Select, SimpleGrid, Stack, Table, Text, TextInput, Title } from '@mantine/core'
import { IconTrash } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'

import { api, del, patch, post } from '../../api/client'
import type { OrganizerProject, Schemas } from '../../api/generated'
import { useApp } from '../../components/context'
import { fmtDate, notifyError } from '../../components/pickers'
import { SmilesImage } from '../../components/SmilesImage'
import { cleanDois } from './ideaRules'

type Route = Schemas['RouteNode']
type Scope = Schemas['ScopeEntry']
type Paper = Schemas['Paper']
type DoiData = Schemas['DoiLookup']
type Milestone = Schemas['Milestone']
type Sample = Schemas['ExternalSample']
type Collaborator = Schemas['Collaborator']

function useRows<T>(kind: string, project: OrganizerProject) {
  const qc = useQueryClient()
  const key = [kind, project.id]
  const q = useQuery({ queryKey: key, queryFn: () => api<T[]>(`/api/organizer/${kind}/?project=${project.id}`) })
  const refresh = () => {
    qc.invalidateQueries({ queryKey: key })
    qc.invalidateQueries({ queryKey: ['organizer-project', project.id] })
  }
  const add = useMutation({ mutationFn: (v: Record<string, unknown>) => post(`/api/organizer/${kind}/`, { project: project.id, ...v }), onSuccess: refresh, onError: notifyError })
  const change = useMutation({ mutationFn: ({ id, ...v }: { id: string } & Record<string, unknown>) => patch(`/api/organizer/${kind}/${id}/`, v), onSuccess: refresh, onError: notifyError })
  const remove = useMutation({ mutationFn: (id: string) => del(`/api/organizer/${kind}/${id}/`), onSuccess: refresh, onError: notifyError })
  return { rows: q.data ?? [], add, change, remove, refresh }
}

const ROUTE_STATUS = [
  { value: 'to_try', label: 'To try', color: 'gray' },
  { value: 'tried', label: 'Tried', color: 'orange' },
  { value: 'works', label: 'Works', color: 'teal' },
  { value: 'optimised', label: 'Optimised', color: 'blue' },
  { value: 'scaled', label: 'Scaled up', color: 'grape' },
]

/** The route as a retrosynthetic tree: target on top, precursors indented below. */
export function RoutePanel({ project }: { project: OrganizerProject }) {
  const { rows, add, change, remove } = useRows<Route>('route', project)
  const write = project.my_access !== 'read'
  const [v, setV] = useState({ label: '', smiles: '', parent: null as string | null })
  const children = (id: string | null) => rows.filter((r) => (r.parent ?? null) === id)
  const node = (r: Route, depth: number): React.ReactNode => (
    <Box key={r.id}>
      <Group gap="sm" pl={depth * 28} py={6} wrap="nowrap" style={{ borderLeft: depth ? '2px solid var(--mantine-color-gray-3)' : undefined }}>
        {r.smiles && <SmilesImage smiles={r.smiles} width={110} height={70} />}
        <Box style={{ flex: 1, minWidth: 0 }}>
          <Text fw={600} size="sm">{depth ? '⟸ ' : ''}{r.label}</Text>
          <Text size="xs" c="dimmed">
            {r.best_yield != null ? `best yield ${Math.round(r.best_yield)}%` : 'no yield yet'}
            {r.experiment_codes.length ? ` · ${r.experiment_codes.join(', ')}` : ''}
          </Text>
        </Box>
        <Select size="xs" w={130} disabled={!write} data={ROUTE_STATUS} value={r.status ?? 'to_try'} onChange={(s) => s && change.mutate({ id: r.id, status: s })} />
        {write && <ActionIcon variant="subtle" color="red" aria-label="Remove step" onClick={() => remove.mutate(r.id)}><IconTrash size={14} /></ActionIcon>}
      </Group>
      {children(r.id).map((c) => node(c, depth + 1))}
    </Box>
  )
  const done = rows.filter((r) => ['works', 'optimised', 'scaled'].includes(r.status ?? '')).length
  return (
    <Stack>
      <Card padding="md">
        <Group justify="space-between" mb="xs">
          <Title order={4}>Synthetic route</Title>
          <Text size="sm" c="dimmed">{done} of {rows.length} steps work</Text>
        </Group>
        {rows.length ? children(null).map((r) => node(r, 0)) : <Text size="sm" c="dimmed">Start from the target, then add the steps that make it.</Text>}
      </Card>
      {write && (
        <Card padding="md">
          <Group align="end" wrap="wrap">
            <TextInput label="Step / compound" placeholder="e.g. Aldehyde 5" value={v.label} onChange={(e) => setV({ ...v, label: e.currentTarget.value })} style={{ flex: 1, minWidth: 180 }} />
            <TextInput label="SMILES" value={v.smiles} onChange={(e) => setV({ ...v, smiles: e.currentTarget.value })} w={220} />
            <Select label="Precursor of" placeholder="(target)" clearable data={rows.map((r) => ({ value: r.id, label: r.label }))} value={v.parent} onChange={(x) => setV({ ...v, parent: x })} w={200} />
            <Button onClick={() => add.mutate(v, { onSuccess: () => setV({ label: '', smiles: '', parent: v.parent }) })} disabled={!v.label.trim()}>Add</Button>
          </Group>
        </Card>
      )}
    </Stack>
  )
}

/** Substrate-scope table: each empty cell becomes a task or an idea in one click. */
export function ScopePanel({ project }: { project: OrganizerProject }) {
  const { rows, add, change, remove, refresh } = useRows<Scope>('scope', project)
  const write = project.my_access !== 'read'
  const [v, setV] = useState({ label: '', substrate_smiles: '' })
  const work = useMutation({ mutationFn: ({ id, as }: { id: string; as: 'task' | 'idea' }) => post(`/api/organizer/scope/${id}/work/`, { as }), onSuccess: refresh, onError: notifyError })
  const num = (id: string, k: 'yield_percent' | 'ee', x: string | number) => change.mutate({ id, [k]: x === '' ? null : Number(x) })
  return (
    <Stack>
      <Card padding={0}>
        <Table.ScrollContainer minWidth={820}>
          <Table verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Entry</Table.Th><Table.Th>Substrate</Table.Th><Table.Th>Yield %</Table.Th><Table.Th>ee %</Table.Th><Table.Th>dr</Table.Th><Table.Th>Status</Table.Th><Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((r) => (
                <Table.Tr key={r.id}>
                  <Table.Td><Text fw={700}>{r.label}</Text>{r.compound_number && <Text size="xs" c="dimmed">cpd {r.compound_number}</Text>}</Table.Td>
                  <Table.Td>{r.substrate_smiles ? <SmilesImage smiles={r.substrate_smiles} width={100} height={60} /> : <Text size="xs" c="dimmed">—</Text>}</Table.Td>
                  <Table.Td><NumberInput size="xs" w={80} min={0} max={100} disabled={!write} defaultValue={r.yield_percent ?? ''} onBlur={(e) => num(r.id, 'yield_percent', e.currentTarget.value)} /></Table.Td>
                  <Table.Td><NumberInput size="xs" w={80} min={-100} max={100} disabled={!write} defaultValue={r.ee ?? ''} onBlur={(e) => num(r.id, 'ee', e.currentTarget.value)} /></Table.Td>
                  <Table.Td><TextInput size="xs" w={80} disabled={!write} defaultValue={r.dr ?? ''} onBlur={(e) => change.mutate({ id: r.id, dr: e.currentTarget.value })} /></Table.Td>
                  <Table.Td>
                    <Select size="xs" w={110} disabled={!write} data={['planned', 'running', 'done', 'failed']} value={r.status ?? 'planned'} onChange={(s) => s && change.mutate({ id: r.id, status: s })} />
                  </Table.Td>
                  <Table.Td>
                    {write && (
                      <Group gap={4} wrap="nowrap">
                        {!r.task && !r.idea && r.status === 'planned' && (
                          <>
                            <Button size="compact-xs" variant="default" onClick={() => work.mutate({ id: r.id, as: 'task' })}>→ task</Button>
                            <Button size="compact-xs" variant="default" onClick={() => work.mutate({ id: r.id, as: 'idea' })}>→ idea</Button>
                          </>
                        )}
                        {r.task && <Badge size="xs" variant="light">task {r.task_status}</Badge>}
                        {r.idea && <Anchor component={Link} to={`/projects/${project.id}?tab=ideas&idea=${r.idea}`} size="xs">idea</Anchor>}
                        <ActionIcon variant="subtle" color="red" aria-label="Remove entry" onClick={() => remove.mutate(r.id)}><IconTrash size={14} /></ActionIcon>
                      </Group>
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        {rows.length === 0 && <Text size="sm" c="dimmed" ta="center" py="md">No substrates yet.</Text>}
      </Card>
      {write && (
        <Group align="end">
          <TextInput label="Entry" placeholder="2a" w={90} value={v.label} onChange={(e) => setV({ ...v, label: e.currentTarget.value })} />
          <TextInput label="Substrate SMILES" style={{ flex: 1 }} value={v.substrate_smiles} onChange={(e) => setV({ ...v, substrate_smiles: e.currentTarget.value })} />
          <Button onClick={() => add.mutate({ ...v, position: rows.length }, { onSuccess: () => setV({ label: '', substrate_smiles: '' }) })} disabled={!v.label.trim()}>Add</Button>
        </Group>
      )}
    </Stack>
  )
}

const PAPER_STATUS = [{ value: 'to_read', label: 'To read' }, { value: 'read', label: 'Read' }, { value: 'key', label: 'Key paper' }]

export function LiteraturePanel({ project }: { project: OrganizerProject }) {
  const { rows, add, change, remove } = useRows<Paper>('papers', project)
  const write = project.my_access !== 'read'
  const { config } = useApp()
  const [v, setV] = useState({ doi: '', title: '', authors: '', journal: '', year: '' as number | '' })
  const [looked, setLooked] = useState('')
  const save = () => add.mutate({ ...v, doi: cleanDois([v.doi])[0] ?? '', year: v.year || null }, { onSuccess: () => setV({ doi: '', title: '', authors: '', journal: '', year: '' }) })
  // with external lookups on, a DOI fills in the rest from Crossref (only the DOI is sent)
  const lookup = useMutation({
    mutationFn: (doi: string) => api<DoiData>(`/api/organizer/papers/lookup/?doi=${encodeURIComponent(doi)}`),
    onSuccess: (d) =>
      setV((now) => ({
        ...now,
        title: now.title || d.title,
        authors: now.authors || d.authors,
        journal: now.journal || d.journal,
        year: now.year || (d.year ?? ''),
      })),
    onError: notifyError,
  })
  const fill = (raw: string) => {
    const doi = cleanDois([raw])[0]
    if (!config.external_lookups || !doi || doi === looked) return
    setLooked(doi)
    lookup.mutate(doi)
  }
  const read = rows.filter((p) => p.status !== 'to_read').length
  return (
    <Stack>
      <Card padding="md">
        <Group justify="space-between" mb="xs">
          <Title order={4}>Literature</Title>
          <Text size="sm" c="dimmed">{read} of {rows.length} read</Text>
        </Group>
        <Stack gap={6}>
          {rows.map((p) => (
            <Group key={p.id} justify="space-between" wrap="nowrap">
              <Box style={{ minWidth: 0 }}>
                {p.doi ? <Anchor href={`https://doi.org/${p.doi}`} target="_blank" rel="noreferrer" size="sm">{p.title || `doi:${p.doi}`}</Anchor> : <Text size="sm">{p.title}</Text>}
                <Text size="xs" c="dimmed">{[p.authors, p.journal, p.year].filter(Boolean).join(' · ')}</Text>
              </Box>
              <Group gap={4} wrap="nowrap">
                <Select size="xs" w={120} disabled={!write} data={PAPER_STATUS} value={p.status ?? 'to_read'} onChange={(s) => s && change.mutate({ id: p.id, status: s })} />
                {write && <ActionIcon variant="subtle" color="red" aria-label="Remove paper" onClick={() => remove.mutate(p.id)}><IconTrash size={14} /></ActionIcon>}
              </Group>
            </Group>
          ))}
          {rows.length === 0 && <Text size="sm" c="dimmed">No papers yet.</Text>}
        </Stack>
      </Card>
      {write && (
        <Card padding="md">
          <Group align="end" wrap="wrap">
            <TextInput
              label="DOI"
              placeholder="10.1021/…"
              w={220}
              value={v.doi}
              rightSection={lookup.isPending ? <Loader size="xs" /> : null}
              onChange={(e) => setV({ ...v, doi: e.currentTarget.value })}
              onBlur={(e) => fill(e.currentTarget.value)}
              onPaste={(e) => fill(e.clipboardData.getData('text'))}
              onKeyDown={(e) => e.key === 'Enter' && fill(e.currentTarget.value)}
            />
            <TextInput label="Title" style={{ flex: 1, minWidth: 200 }} value={v.title} onChange={(e) => setV({ ...v, title: e.currentTarget.value })} />
            <TextInput label="Authors" w={160} value={v.authors} onChange={(e) => setV({ ...v, authors: e.currentTarget.value })} />
            <TextInput label="Journal" w={140} value={v.journal} onChange={(e) => setV({ ...v, journal: e.currentTarget.value })} />
            <NumberInput label="Year" w={90} value={v.year} onChange={(n) => setV({ ...v, year: n === '' ? '' : Number(n) })} />
            <Button onClick={save} disabled={!v.doi.trim() && !v.title.trim()}>Add</Button>
          </Group>
          <Text size="xs" c="dimmed" mt={6}>
            {config.external_lookups
              ? 'Paste a DOI: title, authors, journal and year are filled in from Crossref (only the DOI is sent).'
              : 'Details are typed in: looking DOIs up online is off on this server (an administrator turns it on with CHEMTLAB_ALLOW_EXTERNAL_LOOKUPS).'}
          </Text>
        </Card>
      )}
    </Stack>
  )
}

export function MilestonesPanel({ project }: { project: OrganizerProject }) {
  const ms = useRows<Milestone>('milestones', project)
  const samples = useRows<Sample>('samples', project)
  const collabs = useQuery({ queryKey: ['collaborators'], queryFn: () => api<Collaborator[]>('/api/organizer/collaborators/') })
  const manage = project.my_access === 'manage'
  const write = project.my_access !== 'read'
  const [m, setM] = useState({ title: '', due: '', weight: 1 as number | '', is_manuscript: false })
  const [s, setS] = useState({ what: '', purpose: '', collaborator: null as string | null, sent_on: new Date().toISOString().slice(0, 10), remind_on: '' })
  const [newCollab, setNewCollab] = useState('')
  const qc = useQueryClient()
  const addCollab = useMutation({
    mutationFn: () => post<Collaborator>('/api/organizer/collaborators/', { group: project.group, name: newCollab }),
    onSuccess: (c) => {
      qc.invalidateQueries({ queryKey: ['collaborators'] })
      setS({ ...s, collaborator: c.id })
      setNewCollab('')
    },
    onError: notifyError,
  })
  return (
    <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg">
      <Card padding="md">
        <Title order={4} mb="xs">Milestones</Title>
        <Stack gap={8}>
          {ms.rows.map((x) => (
            <Group key={x.id} justify="space-between" wrap="nowrap">
              <Box>
                <Text size="sm" td={x.done_at ? 'line-through' : undefined}>{x.title}</Text>
                <Text size="xs" c="dimmed">{x.due ? `due ${fmtDate(x.due)}` : 'no date'} · weight {x.weight}{x.done_at ? ` · done ${fmtDate(x.done_at)}` : ''}</Text>
                {x.is_manuscript && x.si_ready_percent != null && (
                  <Group gap={6}><Progress value={x.si_ready_percent} w={120} size="sm" /><Text size="xs">SI data {x.si_ready_percent}% ready</Text></Group>
                )}
              </Box>
              {manage && (
                <Group gap={4} wrap="nowrap">
                  <Button size="compact-xs" variant="default" onClick={() => ms.change.mutate({ id: x.id, done_at: x.done_at ? null : new Date().toISOString().slice(0, 10) })}>{x.done_at ? 'Reopen' : 'Done'}</Button>
                  <ActionIcon variant="subtle" color="red" aria-label="Remove milestone" onClick={() => ms.remove.mutate(x.id)}><IconTrash size={14} /></ActionIcon>
                </Group>
              )}
            </Group>
          ))}
          {ms.rows.length === 0 && <Text size="sm" c="dimmed">No milestones.</Text>}
        </Stack>
        {manage && (
          <Group mt="md" align="end" wrap="wrap">
            <TextInput label="Milestone" style={{ flex: 1, minWidth: 160 }} value={m.title} onChange={(e) => setM({ ...m, title: e.currentTarget.value })} />
            <TextInput label="Due" type="date" w={150} value={m.due} onChange={(e) => setM({ ...m, due: e.currentTarget.value })} />
            <NumberInput label="Weight" w={80} min={0} value={m.weight} onChange={(n) => setM({ ...m, weight: n === '' ? '' : Number(n) })} />
            <Select label="Kind" w={140} data={[{ value: 'no', label: 'Milestone' }, { value: 'yes', label: 'Manuscript' }]} value={m.is_manuscript ? 'yes' : 'no'} onChange={(k) => setM({ ...m, is_manuscript: k === 'yes' })} />
            <Button onClick={() => ms.add.mutate({ ...m, due: m.due || null, weight: m.weight || 1 }, { onSuccess: () => setM({ title: '', due: '', weight: 1, is_manuscript: false }) })} disabled={!m.title.trim()}>Add</Button>
          </Group>
        )}
      </Card>
      <Card padding="md">
        <Title order={4} mb="xs">Samples sent out</Title>
        <Stack gap={8}>
          {samples.rows.map((x) => (
            <Group key={x.id} justify="space-between" wrap="nowrap">
              <Box>
                <Text size="sm">{x.what}{x.compound_number ? ` (cpd ${x.compound_number})` : ''}</Text>
                <Text size="xs" c="dimmed">to {x.collaborator_name || '—'} · {x.purpose} · sent {fmtDate(x.sent_on)}{x.remind_on ? ` · remind ${fmtDate(x.remind_on)}` : ''}</Text>
              </Box>
              <Select size="xs" w={150} disabled={!write} data={[{ value: 'sent', label: 'Sent, waiting' }, { value: 'received', label: 'Results in' }, { value: 'lost', label: 'Lost' }]} value={x.status ?? 'sent'} onChange={(st) => st && samples.change.mutate({ id: x.id, status: st })} />
            </Group>
          ))}
          {samples.rows.length === 0 && <Text size="sm" c="dimmed">Nothing sent out.</Text>}
        </Stack>
        {write && (
          <Stack mt="md" gap="xs">
            <Group grow>
              <TextInput label="What" placeholder="5 mg of 3" value={s.what} onChange={(e) => setS({ ...s, what: e.currentTarget.value })} />
              <TextInput label="For" placeholder="X-ray" value={s.purpose} onChange={(e) => setS({ ...s, purpose: e.currentTarget.value })} />
            </Group>
            <Group align="end" grow>
              <Select label="To" clearable searchable data={(collabs.data ?? []).map((c) => ({ value: c.id, label: c.name }))} value={s.collaborator} onChange={(c) => setS({ ...s, collaborator: c })} />
              <TextInput label="Sent" type="date" value={s.sent_on} onChange={(e) => setS({ ...s, sent_on: e.currentTarget.value })} />
              <TextInput label="Remind me" type="date" value={s.remind_on} onChange={(e) => setS({ ...s, remind_on: e.currentTarget.value })} />
            </Group>
            <Group align="end">
              <TextInput placeholder="New collaborator" value={newCollab} onChange={(e) => setNewCollab(e.currentTarget.value)} style={{ flex: 1 }} />
              <Button variant="default" onClick={() => addCollab.mutate()} disabled={!newCollab.trim()}>Add collaborator</Button>
              <Button onClick={() => samples.add.mutate({ ...s, remind_on: s.remind_on || null }, { onSuccess: () => setS({ ...s, what: '', purpose: '' }) })} disabled={!s.what.trim()}>Log sample</Button>
            </Group>
          </Stack>
        )}
      </Card>
    </SimpleGrid>
  )
}
