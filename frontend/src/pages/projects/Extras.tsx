/** Project tab Literature: paste a DOI or a link, the rest is filled in; each paper can be
 * marked as important and carries a note on what it is relevant for
 * (docs/project-organizer.md §7). */
import { ActionIcon, Anchor, Box, Button, Card, Group, Loader, SegmentedControl, Stack, Text, TextInput, Textarea, Title, Tooltip } from '@mantine/core'
import { IconRefresh, IconStar, IconStarFilled, IconTrash } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api, del, patch, post } from '../../api/client'
import type { OrganizerProject, Schemas } from '../../api/generated'
import { useApp } from '../../components/context'
import { notifyError } from '../../components/pickers'

type Paper = Schemas['Paper']

function citation(p: Paper) {
  return [p.authors, p.journal, p.year].filter(Boolean).join(' · ')
}

function link(p: Paper) {
  return p.doi ? `https://doi.org/${p.doi}` : p.url || ''
}

export function LiteraturePanel({ project }: { project: OrganizerProject }) {
  const { config } = useApp()
  const qc = useQueryClient()
  const write = project.my_access !== 'read'
  const [ref, setRef] = useState('')
  const [show, setShow] = useState('all')
  const key = ['papers', project.id]
  const list = useQuery({ queryKey: key, queryFn: () => api<Paper[]>(`/api/organizer/papers/?project=${project.id}`) })
  const refresh = () => qc.invalidateQueries({ queryKey: key })
  const add = useMutation({
    mutationFn: () => post<Paper>('/api/organizer/papers/', { project: project.id, ref }),
    onSuccess: () => {
      setRef('')
      refresh()
    },
    onError: notifyError,
  })
  const change = useMutation({ mutationFn: ({ id, ...v }: { id: string } & Partial<Paper>) => patch(`/api/organizer/papers/${id}/`, v), onSuccess: refresh, onError: notifyError })
  const again = useMutation({ mutationFn: (id: string) => post(`/api/organizer/papers/${id}/refresh/`), onSuccess: refresh, onError: notifyError })
  const remove = useMutation({ mutationFn: (id: string) => del(`/api/organizer/papers/${id}/`), onSuccess: refresh, onError: notifyError })
  const all = list.data ?? []
  const rows = (show === 'important' ? all.filter((p) => p.important) : all).slice().sort((a, b) => Number(!!b.important) - Number(!!a.important))
  return (
    <Stack>
      {write && (
        <Card padding="md">
          <Group align="end">
            <TextInput
              label="Add a paper"
              description={
                config.external_lookups
                  ? 'Paste its DOI or its link: title, authors, journal and year are filled in.'
                  : 'Paste its DOI or its link. Filling in the details is off on this server (CHEMTLAB_ALLOW_EXTERNAL_LOOKUPS): the paper is kept as a link.'
              }
              placeholder="10.1021/jacs.… or https://…"
              style={{ flex: 1 }}
              value={ref}
              onChange={(e) => setRef(e.currentTarget.value)}
              onKeyDown={(e) => e.key === 'Enter' && ref.trim() && add.mutate()}
              rightSection={add.isPending ? <Loader size="xs" /> : null}
            />
            <Button onClick={() => add.mutate()} disabled={!ref.trim()} loading={add.isPending}>Add</Button>
          </Group>
        </Card>
      )}
      <Group justify="space-between">
        <Title order={4}>Literature <Text span c="dimmed" fz="sm">({all.length}, {all.filter((p) => p.important).length} important)</Text></Title>
        <SegmentedControl size="xs" value={show} onChange={setShow} data={[{ value: 'all', label: 'All' }, { value: 'important', label: 'Important' }]} />
      </Group>
      <Stack gap="sm">
        {rows.map((p) => (
          <Card key={p.id} padding="sm" withBorder>
            <Group align="start" wrap="nowrap" gap="sm">
              <Tooltip label={p.important ? 'Important and very pertinent' : 'Mark as important'}>
                <ActionIcon variant="subtle" color="yellow" disabled={!write} aria-label="Important" onClick={() => change.mutate({ id: p.id, important: !p.important })}>
                  {p.important ? <IconStarFilled size={18} /> : <IconStar size={18} />}
                </ActionIcon>
              </Tooltip>
              <Box style={{ flex: 1, minWidth: 0 }}>
                {link(p) ? (
                  <Anchor href={link(p)} target="_blank" rel="noreferrer" fw={500} size="sm">{p.title || (p.doi ? `doi:${p.doi}` : p.url)}</Anchor>
                ) : (
                  <Text size="sm" fw={500}>{p.title}</Text>
                )}
                <Text size="xs" c="dimmed">{citation(p) || 'Details not filled in yet.'}</Text>
                <Textarea
                  mt={6}
                  size="xs"
                  autosize
                  minRows={1}
                  placeholder={write ? 'What this paper is relevant for' : ''}
                  disabled={!write}
                  defaultValue={p.notes}
                  key={`${p.id}${p.notes}`}
                  onBlur={(e) => e.currentTarget.value !== p.notes && change.mutate({ id: p.id, notes: e.currentTarget.value })}
                />
              </Box>
              {write && (
                <Group gap={2} wrap="nowrap">
                  {!p.title && config.external_lookups && (
                    <Tooltip label="Fill in the details again">
                      <ActionIcon variant="subtle" aria-label="Fill in again" onClick={() => again.mutate(p.id)} loading={again.isPending && again.variables === p.id}><IconRefresh size={16} /></ActionIcon>
                    </Tooltip>
                  )}
                  <ActionIcon variant="subtle" color="red" aria-label="Remove paper" onClick={() => remove.mutate(p.id)}><IconTrash size={16} /></ActionIcon>
                </Group>
              )}
            </Group>
          </Card>
        ))}
        {list.isSuccess && rows.length === 0 && <Text size="sm" c="dimmed">{show === 'important' ? 'No paper marked as important.' : 'No papers yet.'}</Text>}
      </Stack>
    </Stack>
  )
}
