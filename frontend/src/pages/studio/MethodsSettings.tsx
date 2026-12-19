/** Methods: what levels of theory this server can run, and (for an administrator) adding a
 * new one, a program with a command template and an output format, without code changes.
 * A new method is tested on water before any picker offers it. */
import { Alert, Badge, Button, Card, Checkbox, Code, Group, Paper, Select, SimpleGrid, Stack, Table, Text, TextInput } from '@mantine/core'
import { IconPlayerPlay, IconPlus, IconTrash } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api, del, post } from '../../api/client'
import { notifyError, notifyOk } from '../../components/pickers'
import type { Method, MethodDetail } from './methods'

type Settings = { can_edit: boolean; methods: Method[] }
type Draft = Omit<MethodDetail, 'id' | 'enabled' | 'validated' | 'validation_log' | 'validated_at'>

const BLANK: Draft = {
  key: '', name: '', executable: '', template: '{xyz} --chrg {charge} --uhf {uhf} {opt} {solvent}', opt_flag: '--opt',
  solvent_flag: '', output_format: 'xtb', output_file: '', capabilities: ['energy', 'opt'], reference: '', reference_url: '',
}

const WHAT: Record<string, string> = { energy: 'single points', opt: 'optimisations', hessian: 'frequencies', solvent: 'implicit solvent' }
const FORMATS = [
  { value: 'xtb', label: 'xtb style: xtbopt.xyz and "TOTAL ENERGY … Eh"' },
  { value: 'extxyz', label: 'XYZ / extended XYZ with energy=… (Eh) in the comment line' },
  { value: 'orca', label: 'ORCA style: "FINAL SINGLE POINT ENERGY", <name>.xyz' },
]

export default function MethodsSettings() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['methods', 'settings'], queryFn: () => api<Settings>('/api/chem/methods/?settings=1') })
  const [draft, setDraft] = useState<Draft | null>(null)
  const [log, setLog] = useState<{ name: string; ok: boolean; text: string } | null>(null)
  const refresh = () => { qc.invalidateQueries({ queryKey: ['methods'] }) }
  const done = (m: MethodDetail & { test_passed?: boolean }) => {
    setLog({ name: m.name, ok: !!m.validated, text: m.validation_log })
    if (m.validated) notifyOk(`${m.name} passed the water test: it is now offered in the method pickers.`)
    refresh()
  }
  const add = useMutation({
    mutationFn: (d: Draft) => post<MethodDetail & { test_passed: boolean }>('/api/chem/methods/', d),
    onSuccess: (m) => { setDraft(null); done(m) },
    onError: notifyError,
  })
  const test = useMutation({ mutationFn: (id: string) => post<MethodDetail>(`/api/chem/methods/${id}/test/`, {}), onSuccess: done, onError: notifyError })
  const remove = useMutation({ mutationFn: (id: string) => del(`/api/chem/methods/${id}/`), onSuccess: refresh, onError: notifyError })
  const set = (k: keyof Draft, v: unknown) => setDraft((d) => (d ? { ...d, [k]: v } : d))
  const rows = q.data?.methods ?? []

  return (
    <Stack>
      <Text size="sm" c="dimmed">
        Levels of theory this server can use. xtb's levels run every calculation; the others run what their capabilities say
        (single points, optimisations) and appear in the method pickers only for those.
      </Text>
      <Table.ScrollContainer minWidth={560}>
      <Table fz="sm" verticalSpacing={4}>
        <Table.Thead><Table.Tr><Table.Th>Method</Table.Th><Table.Th>Runs</Table.Th><Table.Th>Status</Table.Th><Table.Th>Cite</Table.Th>{q.data?.can_edit && <Table.Th />}</Table.Tr></Table.Thead>
        <Table.Tbody>
          {rows.map((m) => (
            <Table.Tr key={m.key}>
              <Table.Td>{m.name} {!m.builtin && <Badge size="xs" variant="light">added</Badge>}</Table.Td>
              <Table.Td>{m.kinds === 'all' ? 'everything' : m.capabilities.map((c) => WHAT[c] ?? c).join(', ')}</Table.Td>
              <Table.Td>
                <Badge size="sm" color={m.available ? 'teal' : 'gray'} variant="light">
                  {m.available ? 'available' : m.disabled ? 'switched off' : m.builtin ? 'not installed' : 'not tested / failed'}
                </Badge>
              </Table.Td>
              <Table.Td>{m.reference_url ? <a href={m.reference_url} target="_blank" rel="noreferrer">{m.reference || 'paper'}</a> : m.reference}</Table.Td>
              {q.data?.can_edit && (
                <Table.Td>
                  {!m.builtin && m.id && (
                    <Group gap={4} wrap="nowrap">
                      <Button size="compact-xs" variant="light" leftSection={<IconPlayerPlay size={12} />} loading={test.isPending && test.variables === m.id} onClick={() => test.mutate(m.id!)}>Test on water</Button>
                      <Button size="compact-xs" variant="subtle" color="red" leftSection={<IconTrash size={12} />} onClick={() => { if (window.confirm(`Remove ${m.name}? Finished calculations keep their results.`)) remove.mutate(m.id!) }}>Remove</Button>
                    </Group>
                  )}
                </Table.Td>
              )}
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      </Table.ScrollContainer>

      {log && (
        <Alert color={log.ok ? 'teal' : 'red'} title={`${log.name}: water test ${log.ok ? 'passed' : 'failed'}`} withCloseButton onClose={() => setLog(null)}>
          <Code block style={{ whiteSpace: 'pre-wrap', fontSize: 11 }}>{log.text}</Code>
        </Alert>
      )}

      {q.data?.can_edit && !draft && <Group><Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={() => setDraft(BLANK)}>Add a method</Button></Group>}
      {q.data && !q.data.can_edit && <Text size="xs" c="dimmed">An administrator can add new methods here.</Text>}

      {draft && (
        <Card withBorder>
          <Stack gap="xs">
            <Text fw={600}>Add a method</Text>
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
              <TextInput size="xs" label="Name, as shown in the pickers" placeholder="GFN3-xTB" value={draft.name} onChange={(e) => set('name', e.target.value)} />
              <TextInput size="xs" label="Short key (letters, digits, -)" placeholder="gfn3" value={draft.key} onChange={(e) => set('key', e.target.value.toLowerCase().replace(/[^a-z0-9-_]/g, ''))} />
              <TextInput size="xs" label="Program (full path, or a .cmd/.sh launcher, e.g. for WSL)" placeholder="C:\tools\gfn3\xtb.exe" value={draft.executable} onChange={(e) => set('executable', e.target.value)} />
              <Select size="xs" label="Output format" data={FORMATS} value={draft.output_format} onChange={(x) => set('output_format', x ?? 'xtb')} allowDeselect={false} />
            </SimpleGrid>
            <TextInput size="xs" label="Arguments" description="Placeholders: {xyz} (the input geometry file) {charge} {uhf} (unpaired electrons) {mult} {nprocs} {opt} {solvent}" value={draft.template} onChange={(e) => set('template', e.target.value)} ff="monospace" />
            <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="xs">
              <TextInput size="xs" label="{opt} becomes, when optimising" value={draft.opt_flag} onChange={(e) => set('opt_flag', e.target.value)} ff="monospace" />
              <TextInput size="xs" label="{solvent} becomes ({name} = solvent)" placeholder="--alpb {name}" value={draft.solvent_flag} onChange={(e) => set('solvent_flag', e.target.value)} ff="monospace" />
              <TextInput size="xs" label="Geometry file it writes (blank: the format's default)" placeholder="xtbopt.xyz" value={draft.output_file} onChange={(e) => set('output_file', e.target.value)} ff="monospace" />
            </SimpleGrid>
            <Group gap="md">
              <Text size="xs" fw={500}>It can do:</Text>
              {(['energy', 'opt', 'solvent'] as const).map((c) => (
                <Checkbox key={c} size="xs" label={WHAT[c]} checked={draft.capabilities.includes(c)} onChange={(e) => set('capabilities', e.currentTarget.checked ? [...draft.capabilities, c] : draft.capabilities.filter((x) => x !== c))} />
              ))}
            </Group>
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
              <TextInput size="xs" label="Paper to cite" placeholder="Authors, Journal Year, Volume, Page" value={draft.reference} onChange={(e) => set('reference', e.target.value)} />
              <TextInput size="xs" label="Its link (DOI)" placeholder="https://doi.org/…" value={draft.reference_url} onChange={(e) => set('reference_url', e.target.value)} />
            </SimpleGrid>
            <Paper p="xs" bg="#f5f5f7" radius="md">
              <Text size="xs">Saving runs it on water: a single point, and an optimisation if ticked. It is offered only if the energy is read back and the optimised O–H bonds are sensible; otherwise the output is shown here to fix the entry.</Text>
            </Paper>
            <Group justify="flex-end">
              <Button size="xs" variant="subtle" onClick={() => setDraft(null)}>Cancel</Button>
              <Button size="xs" loading={add.isPending} disabled={!draft.key || !draft.name || !draft.executable || !draft.template.includes('{xyz}')} onClick={() => add.mutate(draft)}>Save and test on water</Button>
            </Group>
          </Stack>
        </Card>
      )}
    </Stack>
  )
}
