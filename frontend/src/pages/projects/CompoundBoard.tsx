/** Project tabs Compounds and Scope: the project's molecules as boxes with their structure,
 * role, scopes and characterisation; filters; adding a compound by drawing it; a scope view
 * that only shows the compounds marked for each scope (docs/project-organizer.md §5). */
import {
  ActionIcon,
  Anchor,
  Badge,
  Box,
  Button,
  Card,
  Divider,
  Drawer,
  Group,
  Modal,
  MultiSelect,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  TextInput,
  Textarea,
  Title,
  Tooltip,
} from '@mantine/core'
import { IconPencil, IconPlus, IconSearch, IconTrash } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'

import { api, del, patch, post } from '../../api/client'
import type { OrganizerProject, ProjectCompound, Schemas } from '../../api/generated'
import { useApp } from '../../components/context'
import { notifyError, notifyOk } from '../../components/pickers'
import { SmilesImage } from '../../components/SmilesImage'
import StructureEditorModal from '../../components/StructureEditorModal'
import { AskData, CharacterisationQueue, CheckBadge } from './Compounds'

type ScopeSet = Schemas['ScopeSet']

export const ROLES = [
  { value: 'target', label: 'Target' },
  { value: 'starting', label: 'Starting material' },
  { value: 'intermediate', label: 'Intermediate' },
  { value: 'substrate', label: 'Substrate' },
  { value: 'product', label: 'Product' },
  { value: 'by_product', label: 'By-product' },
  { value: 'catalyst', label: 'Catalyst / ligand' },
  { value: 'reagent', label: 'Reagent' },
  { value: 'other', label: 'Other' },
]
const ROLE_LABEL = Object.fromEntries(ROLES.map((r) => [r.value, r.label]))
const ROLE_COLOR: Record<string, string> = {
  target: 'red',
  starting: 'gray',
  intermediate: 'yellow',
  substrate: 'cyan',
  product: 'blue',
  by_product: 'orange',
  catalyst: 'grape',
  reagent: 'teal',
  other: 'gray',
}

type Filters = { q: string; role: string[]; scope: string | null; data: string | null; isNew: string | null; sub: string }
const NO_FILTERS: Filters = { q: '', role: [], scope: null, data: null, isNew: null, sub: '' }

function query(project: string, f: Filters) {
  const p = new URLSearchParams({ project })
  if (f.q.trim()) p.set('q', f.q.trim())
  if (f.role.length) p.set('role', f.role.join(','))
  if (f.scope) p.set('scope_set', f.scope)
  if (f.data) p.set('data', f.data)
  if (f.isNew) p.set('is_new', f.isNew)
  if (f.sub.trim()) p.set('substructure', f.sub.trim())
  return `/api/organizer/compounds/?${p}`
}

export function useScopeSets(project: OrganizerProject) {
  return useQuery({
    queryKey: ['scope-sets', project.id],
    queryFn: () => api<ScopeSet[]>(`/api/organizer/scope-sets/?project=${project.id}`),
  })
}

/** One compound as a box: number, structure, name, role, scopes, data. */
function CompoundBox({ c, onOpen, extra }: { c: ProjectCompound; onOpen: () => void; extra?: React.ReactNode }) {
  return (
    <Card padding="sm" withBorder style={{ cursor: 'pointer' }} onClick={onOpen}>
      <Group justify="space-between" align="start" wrap="nowrap">
        <Text fw={800} fz={20} lh={1}>{c.number || '?'}</Text>
        <Badge size="xs" variant="light" color={ROLE_COLOR[c.role ?? 'product']}>{ROLE_LABEL[c.role ?? 'product']}</Badge>
      </Group>
      <Box my={6} style={{ display: 'flex', justifyContent: 'center' }}>
        <SmilesImage smiles={c.smiles} width={200} height={130} />
      </Box>
      <Text size="sm" fw={500} truncate>{c.display_name}</Text>
      <Text size="xs" c="dimmed">{c.formula}{c.is_new ? '' : ' · known'}</Text>
      {extra}
      <Group gap={4} mt={6}>
        <CheckBadge c={c} />
        {c.scope_set_names.map((n) => <Badge key={n} size="xs" variant="outline" color="indigo">{n}</Badge>)}
      </Group>
      {c.open_requests.length > 0 && <Text size="xs" c="blue" mt={4}>requested: {c.open_requests.join(', ')}</Text>}
    </Card>
  )
}

/** Project tab: every compound of the project, as boxes, with filters. */
export function CompoundBoard({ project }: { project: OrganizerProject }) {
  const qc = useQueryClient()
  const write = project.my_access !== 'read'
  const [f, setF] = useState<Filters>(NO_FILTERS)
  const [adding, setAdding] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [scopes, setScopes] = useState(false)
  const sets = useScopeSets(project)
  const list = useQuery({ queryKey: ['compounds', project.id, f], queryFn: () => api<ProjectCompound[]>(query(project.id, f)) })
  const rows = list.data ?? []
  const refresh = () => qc.invalidateQueries({ queryKey: ['compounds', project.id] })
  const sync = useMutation({
    mutationFn: () => post<{ added: number; linked: number }>('/api/organizer/compounds/sync/', { project: project.id }),
    onSuccess: (r) => {
      notifyOk(`${r.added} new compound${r.added === 1 ? '' : 's'}, ${r.linked} product row${r.linked === 1 ? '' : 's'} linked`)
      refresh()
    },
    onError: notifyError,
  })
  const renumber = useMutation({
    mutationFn: () => post('/api/organizer/compounds/reorder/', { project: project.id, ids: rows.map((r) => r.id), renumber: true }),
    onSuccess: refresh,
    onError: notifyError,
  })
  const filtered = JSON.stringify(f) !== JSON.stringify(NO_FILTERS)
  const complete = rows.filter((r) => r.check.ok).length
  return (
    <Stack>
      <Card padding="sm">
        <Group align="end" wrap="wrap" gap="sm">
          <TextInput label="Search" placeholder="Name, number or formula" leftSection={<IconSearch size={14} />} w={220} value={f.q} onChange={(e) => setF({ ...f, q: e.currentTarget.value })} />
          <MultiSelect label="Role" placeholder="Any" data={ROLES} w={220} value={f.role} onChange={(role) => setF({ ...f, role })} clearable />
          <Select
            label="Scope"
            placeholder="Any"
            clearable
            w={180}
            data={[{ value: 'none', label: 'In no scope' }, ...(sets.data ?? []).map((s) => ({ value: s.id, label: s.name }))]}
            value={f.scope}
            onChange={(scope) => setF({ ...f, scope })}
          />
          <Select label="Data" placeholder="Any" clearable w={150} data={[{ value: 'complete', label: 'Complete' }, { value: 'incomplete', label: 'Missing data' }]} value={f.data} onChange={(data) => setF({ ...f, data })} />
          <Select label="New / known" placeholder="Any" clearable w={130} data={[{ value: 'true', label: 'New' }, { value: 'false', label: 'Known' }]} value={f.isNew} onChange={(isNew) => setF({ ...f, isNew })} />
          <TextInput label="Substructure" placeholder="SMILES or SMARTS" w={180} value={f.sub} onChange={(e) => setF({ ...f, sub: e.currentTarget.value })} />
          {filtered && <Button variant="subtle" color="gray" onClick={() => setF(NO_FILTERS)}>Clear</Button>}
        </Group>
      </Card>
      <Group justify="space-between">
        <Text size="sm" c="dimmed">{rows.length} compound{rows.length === 1 ? '' : 's'} · {complete} complete for the journal</Text>
        {write && (
          <Group gap="xs">
            <Button variant="default" onClick={() => setScopes(true)}>Scopes…</Button>
            <Tooltip label="Numbers them 1, 2, 3… in the order shown; every number stays editable">
              <Button variant="default" onClick={() => renumber.mutate()} disabled={!rows.length || filtered} loading={renumber.isPending}>Renumber</Button>
            </Tooltip>
            <Button variant="default" onClick={() => sync.mutate()} loading={sync.isPending}>Add products from experiments</Button>
            <Button leftSection={<IconPlus size={16} />} onClick={() => setAdding(true)}>Draw a compound</Button>
          </Group>
        )}
      </Group>
      <SimpleGrid cols={{ base: 1, xs: 2, md: 3, xl: 4 }} spacing="md">
        {rows.map((c) => <CompoundBox key={c.id} c={c} onOpen={() => setOpen(c.id)} />)}
      </SimpleGrid>
      {list.isSuccess && rows.length === 0 && (
        <Text c="dimmed" ta="center" py="lg">
          {filtered ? 'No compound matches these filters.' : 'No compounds yet: draw one, or the products of the project’s experiments join by themselves.'}
        </Text>
      )}
      <Divider my="sm" />
      <CharacterisationQueue project={project} />
      {adding && <AddCompound project={project} sets={sets.data ?? []} onClose={() => setAdding(false)} onDone={refresh} />}
      {scopes && <ScopeSets project={project} onClose={() => setScopes(false)} />}
      <CompoundDrawer project={project} id={open} sets={sets.data ?? []} onClose={() => setOpen(null)} />
    </Stack>
  )
}

function AddCompound({ project, sets, onClose, onDone }: { project: OrganizerProject; sets: ScopeSet[]; onClose: () => void; onDone: () => void }) {
  const { config } = useApp()
  const [drawing, setDrawing] = useState(true)
  const [v, setV] = useState({ molfile: '', smiles: '', name: '', number: '', role: 'target', is_new: true, scope_sets: [] as string[] })
  const add = useMutation({
    mutationFn: () => post('/api/organizer/compounds/', { project: project.id, ...v }),
    onSuccess: () => {
      notifyOk('Compound added')
      onDone()
      onClose()
    },
    onError: notifyError,
  })
  const has = !!(v.molfile || v.smiles.trim())
  return (
    <Modal opened onClose={onClose} title="Add a compound" size="lg">
      <Stack>
        <Group align="end">
          <TextInput
            label="Structure"
            placeholder="Draw it, or type a SMILES"
            style={{ flex: 1 }}
            value={v.molfile ? '(drawn structure)' : v.smiles}
            readOnly={!!v.molfile}
            onChange={(e) => setV({ ...v, smiles: e.currentTarget.value })}
          />
          <Button variant="default" leftSection={<IconPencil size={14} />} onClick={() => setDrawing(true)}>Draw</Button>
          {v.molfile && <Button variant="subtle" color="gray" onClick={() => setV({ ...v, molfile: '' })}>Clear</Button>}
        </Group>
        {v.smiles && !v.molfile && <Box style={{ display: 'flex', justifyContent: 'center' }}><SmilesImage smiles={v.smiles} width={260} height={160} /></Box>}
        <Group grow>
          <TextInput label="Number" placeholder="Empty: the next one" value={v.number} onChange={(e) => setV({ ...v, number: e.currentTarget.value })} />
          <Select label="Role" data={ROLES} value={v.role} onChange={(r) => r && setV({ ...v, role: r })} />
        </Group>
        <TextInput label="Name" placeholder="Optional" value={v.name} onChange={(e) => setV({ ...v, name: e.currentTarget.value })} />
        <MultiSelect label="Scopes" placeholder="None" data={sets.map((s) => ({ value: s.id, label: s.name }))} value={v.scope_sets} onChange={(s) => setV({ ...v, scope_sets: s })} clearable />
        <Switch label="New compound (full characterisation needed)" checked={v.is_new} onChange={(e) => setV({ ...v, is_new: e.currentTarget.checked })} />
        <Button onClick={() => add.mutate()} disabled={!has} loading={add.isPending}>Add</Button>
      </Stack>
      <StructureEditorModal
        opened={drawing}
        onClose={() => setDrawing(false)}
        onSubmit={(mol) => setV({ ...v, molfile: mol, smiles: '' })}
        editorKind={config.structure_editor ?? 'ketcher'}
        initialMolfile={v.molfile || undefined}
      />
    </Modal>
  )
}

/** One compound: everything editable, its data, the experiments that made it. */
function CompoundDrawer({ project, id, sets, onClose, readOnly }: { project: OrganizerProject; id: string | null; sets: ScopeSet[]; onClose: () => void; readOnly?: boolean }) {
  const qc = useQueryClient()
  const write = project.my_access !== 'read' && !readOnly
  const [asking, setAsking] = useState(false)
  const one = useQuery({ queryKey: ['compound', id], queryFn: () => api<ProjectCompound>(`/api/organizer/compounds/${id}/`), enabled: !!id })
  const c = one.data
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['compounds', project.id] })
    qc.invalidateQueries({ queryKey: ['compound', id] })
    qc.invalidateQueries({ queryKey: ['scope-sets', project.id] })
  }
  const change = useMutation({
    mutationFn: (v: Partial<ProjectCompound>) => patch(`/api/organizer/compounds/${id}/`, v),
    onSuccess: refresh,
    onError: notifyError,
  })
  const remove = useMutation({
    mutationFn: () => del(`/api/organizer/compounds/${id}/`),
    onSuccess: () => {
      refresh()
      onClose()
    },
    onError: notifyError,
  })
  return (
    <Drawer opened={!!id} onClose={onClose} position="right" size="lg" title={c ? <Text fw={600}>{c.number} {c.display_name}</Text> : null}>
      {c && (
        <Stack>
          <Box style={{ display: 'flex', justifyContent: 'center' }}><SmilesImage smiles={c.smiles} width={360} height={220} /></Box>
          <Text size="sm" c="dimmed" ff="ui-monospace, Menlo, monospace" style={{ wordBreak: 'break-all' }}>{c.formula} · {c.smiles}</Text>
          <Group grow>
            <TextInput label="Number" disabled={!write} defaultValue={c.number} key={`n${c.number}`} onBlur={(e) => e.currentTarget.value !== c.number && change.mutate({ number: e.currentTarget.value })} />
            <Select label="Role" disabled={!write} data={ROLES} value={c.role ?? 'product'} onChange={(r) => r && change.mutate({ role: r as ProjectCompound['role'] })} />
          </Group>
          <TextInput label="Name" disabled={!write} placeholder={c.compound_name} defaultValue={c.name} key={`m${c.name}`} onBlur={(e) => e.currentTarget.value !== c.name && change.mutate({ name: e.currentTarget.value })} />
          <MultiSelect
            label="Scopes"
            description="A compound can be in several scopes; manage them with Scopes…"
            disabled={!write}
            data={sets.map((s) => ({ value: s.id, label: s.name }))}
            value={(c.scope_sets ?? []).map(String)}
            onChange={(s) => change.mutate({ scope_sets: s })}
          />
          <Group>
            <Switch label="New compound" disabled={!write} checked={c.is_new ?? true} onChange={(e) => change.mutate({ is_new: e.currentTarget.checked })} />
            <Switch label="Enantioenriched" disabled={!write} checked={c.enantioenriched ?? false} onChange={(e) => change.mutate({ enantioenriched: e.currentTarget.checked })} />
          </Group>
          {!c.is_new && <TextInput label="Reported in" disabled={!write} defaultValue={c.reference} key={`r${c.reference}`} onBlur={(e) => e.currentTarget.value !== c.reference && change.mutate({ reference: e.currentTarget.value })} />}
          <Textarea label="Notes" disabled={!write} autosize minRows={2} defaultValue={c.notes} key={`t${c.notes}`} onBlur={(e) => e.currentTarget.value !== c.notes && change.mutate({ notes: e.currentTarget.value })} />
          <Divider label="Characterisation" labelPosition="left" />
          <Group gap="xs">
            <CheckBadge c={c} />
            {c.check.hrms_ppm !== undefined && <Text size="xs" c="dimmed">HRMS {c.check.hrms_ppm > 0 ? '+' : ''}{c.check.hrms_ppm} ppm</Text>}
            {write && <Button size="compact-xs" variant="default" onClick={() => setAsking(true)}>Request data</Button>}
          </Group>
          {[...c.check.missing_labels.map((m) => `Missing: ${m}`), ...c.check.problems, ...c.check.warnings].map((t) => <Text key={t} size="xs" c="dimmed">· {t}</Text>)}
          <Text size="sm">
            {c.experiment_codes.length ? 'Made in ' : 'Not made yet in the lab book.'}
            {c.experiment_codes.join(', ')}
            {c.best.experiment && (
              <> · data from <Anchor component={Link} to={`/eln/${c.best.experiment}`} size="sm">{c.best.experiment_code}</Anchor>{c.best.yield_percent != null ? `, yield ${Math.round(c.best.yield_percent)}%` : ''}</>
            )}
          </Text>
          {write && (
            <Group justify="flex-end">
              <Button variant="subtle" color="red" leftSection={<IconTrash size={14} />} onClick={() => remove.mutate()} loading={remove.isPending}>Remove from the project</Button>
            </Group>
          )}
          {asking && <AskData project={project} compound={c} onClose={() => setAsking(false)} onDone={refresh} />}
        </Stack>
      )}
    </Drawer>
  )
}

/** Create, rename and remove the project's scopes. */
function ScopeSets({ project, onClose }: { project: OrganizerProject; onClose: () => void }) {
  const qc = useQueryClient()
  const sets = useScopeSets(project)
  const [name, setName] = useState('')
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['scope-sets', project.id] })
    qc.invalidateQueries({ queryKey: ['compounds', project.id] })
  }
  const add = useMutation({
    mutationFn: () => post('/api/organizer/scope-sets/', { project: project.id, name, position: (sets.data ?? []).length }),
    onSuccess: () => {
      setName('')
      refresh()
    },
    onError: notifyError,
  })
  const rename = useMutation({ mutationFn: ({ id, ...v }: { id: string; name?: string; description?: string }) => patch(`/api/organizer/scope-sets/${id}/`, v), onSuccess: refresh, onError: notifyError })
  const remove = useMutation({ mutationFn: (id: string) => del(`/api/organizer/scope-sets/${id}/`), onSuccess: refresh, onError: notifyError })
  return (
    <Modal opened onClose={onClose} title="Scopes of the project" size="lg">
      <Stack>
        <Text size="sm" c="dimmed">A scope groups compounds shown together (aryl bromides, heteroarenes, late-stage…). Mark the compounds from their box.</Text>
        {(sets.data ?? []).map((s) => (
          <Group key={s.id} align="end" wrap="nowrap">
            <TextInput label="Name" defaultValue={s.name} key={s.name} style={{ flex: 1 }} onBlur={(e) => e.currentTarget.value.trim() && e.currentTarget.value !== s.name && rename.mutate({ id: s.id, name: e.currentTarget.value })} />
            <TextInput label="Description" defaultValue={s.description} key={`d${s.description}`} style={{ flex: 2 }} onBlur={(e) => e.currentTarget.value !== s.description && rename.mutate({ id: s.id, description: e.currentTarget.value })} />
            <Text size="sm" c="dimmed" mb={8}>{s.compound_count}</Text>
            <ActionIcon variant="subtle" color="red" mb={4} aria-label={`Remove ${s.name}`} onClick={() => remove.mutate(s.id)}><IconTrash size={16} /></ActionIcon>
          </Group>
        ))}
        <Group align="end">
          <TextInput label="New scope" placeholder="e.g. Aryl bromides" style={{ flex: 1 }} value={name} onChange={(e) => setName(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && name.trim() && add.mutate()} />
          <Button onClick={() => add.mutate()} disabled={!name.trim()} loading={add.isPending}>Add</Button>
        </Group>
      </Stack>
    </Modal>
  )
}

/** Project tab Scope: only a view of the compounds marked for each scope. */
export function ScopeView({ project }: { project: OrganizerProject }) {
  const sets = useScopeSets(project)
  const list = useQuery({ queryKey: ['compounds', project.id, 'in-scope'], queryFn: () => api<ProjectCompound[]>(`/api/organizer/compounds/?project=${project.id}`) })
  const [open, setOpen] = useState<string | null>(null)
  const all = list.data ?? []
  if (sets.isSuccess && !sets.data.length) {
    return <Text c="dimmed">No scope yet: create one under Compounds → Scopes…, then mark compounds for it. This tab only shows them.</Text>
  }
  return (
    <Stack gap="xl">
      {(sets.data ?? []).map((s) => {
        const rows = all.filter((c) => (c.scope_sets ?? []).map(String).includes(s.id))
        return (
          <Stack key={s.id} gap="xs">
            <div>
              <Title order={4}>{s.name} <Text span c="dimmed" fz="sm">({rows.length})</Text></Title>
              {s.description && <Text size="sm" c="dimmed">{s.description}</Text>}
            </div>
            <SimpleGrid cols={{ base: 2, sm: 3, md: 4, xl: 6 }} spacing="sm">
              {rows.map((c) => (
                <CompoundBox
                  key={c.id}
                  c={c}
                  onOpen={() => setOpen(c.id)}
                  extra={
                    (c.best.yield_percent != null || c.best.ee) && (
                      <Text size="sm" fw={600} mt={4}>
                        {c.best.yield_percent != null ? `${Math.round(c.best.yield_percent)}%` : ''}
                        {c.best.ee ? `${c.best.yield_percent != null ? ', ' : ''}${c.best.ee}${/%|ee/.test(c.best.ee) ? '' : '% ee'}` : ''}
                      </Text>
                    )
                  }
                />
              ))}
            </SimpleGrid>
            {rows.length === 0 && <Text size="sm" c="dimmed">No compound marked for this scope yet.</Text>}
          </Stack>
        )
      })}
      <CompoundDrawer project={project} id={open} sets={sets.data ?? []} onClose={() => setOpen(null)} readOnly />
    </Stack>
  )
}
