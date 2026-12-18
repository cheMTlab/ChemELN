/** Project tab Submission: the SI generator, then the submission and each round of revision
 * with their documents (main text, SI, cover letter, reviewers' comments, response, others). */
import { ActionIcon, Anchor, Badge, Button, Card, FileButton, Group, Select, SegmentedControl, Stack, Text, TextInput, Textarea, Title } from '@mantine/core'
import { IconPlus, IconTrash, IconUpload } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api, del, patch, post } from '../../api/client'
import type { OrganizerProject, Schemas } from '../../api/generated'
import { fmtDate, notifyError } from '../../components/pickers'
import { SiPanel } from './Compounds'

type Round = Schemas['SubmissionRound']
type Doc = Schemas['SubmissionDocument']

const KINDS = [
  { value: 'main', label: 'Main text' },
  { value: 'si', label: 'Supporting Information' },
  { value: 'cover', label: 'Cover letter' },
  { value: 'reviews', label: "Reviewers' comments" },
  { value: 'response', label: 'Response to reviewers' },
  { value: 'other', label: 'Other' },
]
const DECISIONS = [
  { value: 'pending', label: 'Waiting' },
  { value: 'minor', label: 'Minor revision' },
  { value: 'major', label: 'Major revision' },
  { value: 'accepted', label: 'Accepted' },
  { value: 'rejected', label: 'Rejected' },
]
const DECISION_COLOR: Record<string, string> = { pending: 'gray', minor: 'yellow', major: 'orange', accepted: 'teal', rejected: 'red' }

function size(n: number) {
  return n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} kB`
}

export function SubmissionPanel({ project }: { project: OrganizerProject }) {
  const [part, setPart] = useState('rounds')
  return (
    <Stack>
      <SegmentedControl
        w="fit-content"
        value={part}
        onChange={setPart}
        data={[
          { value: 'rounds', label: 'Submission & revisions' },
          { value: 'si', label: 'SI generator' },
        ]}
      />
      {part === 'si' ? <SiPanel project={project} /> : <Rounds project={project} />}
    </Stack>
  )
}

function Rounds({ project }: { project: OrganizerProject }) {
  const qc = useQueryClient()
  const write = project.my_access !== 'read'
  const key = ['submission-rounds', project.id]
  const list = useQuery({ queryKey: key, queryFn: () => api<Round[]>(`/api/organizer/submission-rounds/?project=${project.id}`) })
  const refresh = () => qc.invalidateQueries({ queryKey: key })
  const next = useMutation({ mutationFn: () => post('/api/organizer/submission-rounds/', { project: project.id }), onSuccess: refresh, onError: notifyError })
  const rounds = list.data ?? []
  return (
    <Stack>
      {rounds.map((r, i) => <RoundCard key={r.id} project={project} r={r} last={i === rounds.length - 1} onChange={refresh} />)}
      {write && rounds.length > 0 && (
        <Button variant="default" leftSection={<IconPlus size={16} />} w="fit-content" onClick={() => next.mutate()} loading={next.isPending}>
          Start the {rounds.length === 1 ? 'first' : 'next'} round of revision
        </Button>
      )}
    </Stack>
  )
}

function RoundCard({ project, r, last, onChange }: { project: OrganizerProject; r: Round; last: boolean; onChange: () => void }) {
  const write = project.my_access !== 'read'
  const [kind, setKind] = useState<string>(r.number === 0 ? 'main' : 'reviews')
  const change = useMutation({ mutationFn: (v: Partial<Round>) => patch(`/api/organizer/submission-rounds/${r.id}/`, v), onSuccess: onChange, onError: notifyError })
  const remove = useMutation({ mutationFn: () => del(`/api/organizer/submission-rounds/${r.id}/`), onSuccess: onChange, onError: notifyError })
  const upload = useMutation({
    mutationFn: (files: File[]) =>
      Promise.all(
        files.map((f) => {
          const body = new FormData()
          body.append('round', r.id)
          body.append('kind', kind)
          body.append('file', f)
          return api('/api/organizer/submission-documents/', { method: 'POST', body })
        }),
      ),
    onSuccess: onChange,
    onError: notifyError,
  })
  const drop = useMutation({ mutationFn: (id: string) => del(`/api/organizer/submission-documents/${id}/`), onSuccess: onChange, onError: notifyError })
  const docs = (r.documents ?? []) as Doc[]
  return (
    <Card padding="lg">
      <Group justify="space-between" mb="sm">
        <Group gap="sm">
          <Title order={4}>{r.title}</Title>
          <Badge variant="light" color={DECISION_COLOR[r.decision ?? 'pending']}>{DECISIONS.find((d) => d.value === r.decision)?.label}</Badge>
        </Group>
        {write && last && r.number > 0 && docs.length === 0 && (
          <ActionIcon variant="subtle" color="red" aria-label="Remove this round" onClick={() => remove.mutate()}><IconTrash size={16} /></ActionIcon>
        )}
      </Group>
      <Group grow mb="sm">
        <TextInput label="Journal" disabled={!write} defaultValue={r.journal} key={`j${r.journal}`} onBlur={(e) => e.currentTarget.value !== r.journal && change.mutate({ journal: e.currentTarget.value })} />
        <TextInput label={r.number === 0 ? 'Submitted on' : 'Resubmitted on'} type="date" disabled={!write} value={r.submitted_on ?? ''} onChange={(e) => change.mutate({ submitted_on: e.currentTarget.value || null })} />
        <Select label="Decision" disabled={!write} data={DECISIONS} value={r.decision ?? 'pending'} onChange={(d) => d && change.mutate({ decision: d as Round['decision'] })} />
      </Group>
      <Stack gap={6}>
        {KINDS.map((k) => {
          const mine = docs.filter((d) => d.kind === k.value)
          if (!mine.length) return null
          return (
            <div key={k.value}>
              <Text size="xs" c="dimmed" fw={600}>{k.label}</Text>
              {mine.map((d) => (
                <Group key={d.id} justify="space-between" wrap="nowrap">
                  <Anchor href={`/api/organizer/submission-documents/${d.id}/download/`} size="sm" truncate>{d.name}</Anchor>
                  <Group gap={6} wrap="nowrap">
                    <Text size="xs" c="dimmed">{size(d.size)} · {d.uploaded_by_name} · {fmtDate(d.created_at)}</Text>
                    {write && <ActionIcon size="sm" variant="subtle" color="red" aria-label={`Remove ${d.name}`} onClick={() => drop.mutate(d.id)}><IconTrash size={14} /></ActionIcon>}
                  </Group>
                </Group>
              ))}
            </div>
          )
        })}
        {docs.length === 0 && <Text size="sm" c="dimmed">No documents yet.</Text>}
      </Stack>
      {write && (
        <Group mt="md" align="end">
          <Select label="Document" data={KINDS} value={kind} onChange={(k) => k && setKind(k)} w={240} />
          <FileButton onChange={(files) => files.length && upload.mutate(files)} multiple>
            {(props) => <Button {...props} leftSection={<IconUpload size={16} />} loading={upload.isPending}>Upload</Button>}
          </FileButton>
        </Group>
      )}
      {(write || r.notes) && (
        <Textarea mt="sm" label="Notes" autosize minRows={1} disabled={!write} defaultValue={r.notes} key={`n${r.notes}`} onBlur={(e) => e.currentTarget.value !== r.notes && change.mutate({ notes: e.currentTarget.value })} />
      )}
    </Card>
  )
}
