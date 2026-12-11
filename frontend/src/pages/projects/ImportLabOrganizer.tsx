import { Alert, Button, FileInput, List, Modal, Select, Stack, Text } from '@mantine/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api, ApiError } from '../../api/client'
import type { Member } from '../../api/modules'
import type { Page } from '../../api/types'
import { canContribute, isPi, ROLE_LABELS, useApp } from '../../components/context'
import { notifyError } from '../../components/pickers'

type Report = { created: Record<string, number>; skipped: Record<string, number>; warnings: string[] }

function csrf() {
  return document.cookie.split('; ').find((c) => c.startsWith('csrftoken='))?.split('=')[1] ?? ''
}

async function upload(form: FormData): Promise<Report> {
  const res = await fetch('/api/organizer/import-lab-organizer/', {
    method: 'POST',
    body: form,
    credentials: 'same-origin',
    headers: { 'X-CSRFToken': csrf() },
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, body)
  return body as Report
}

/** Bring a Lab Organizer data.json into the Organizer: report first, then import. */
export function ImportLabOrganizer({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const { me } = useApp()
  const qc = useQueryClient()
  const groups = (me?.memberships ?? []).filter((m) => canContribute(me, m.group_id))
  const [group, setGroup] = useState<string | null>(groups[0]?.group_id ?? null)
  const [file, setFile] = useState<File | null>(null)
  const [user, setUser] = useState<string | null>(null)
  const [report, setReport] = useState<{ dry: boolean; r: Report } | null>(null)
  const pi = isPi(me, group)
  const members = useQuery({
    queryKey: ['members', group],
    queryFn: () => api<Member[] | Page<Member>>(`/api/groups/${group}/members/`),
    enabled: opened && pi && !!group,
  })
  const people = (Array.isArray(members.data) ? members.data : (members.data?.results ?? [])).filter((m) => ['pi', 'postdoc', 'phd', 'student'].includes(m.role))
  const run = useMutation({
    mutationFn: (dry: boolean) => {
      const f = new FormData()
      f.append('file', file as File)
      f.append('group', group as string)
      if (user) f.append('user', user)
      f.append('dry_run', String(dry))
      return upload(f).then((r) => ({ dry, r }))
    },
    onSuccess: (x) => {
      setReport(x)
      if (!x.dry) qc.invalidateQueries({ queryKey: ['organizer-projects'] })
    },
    onError: notifyError,
  })
  const lines = (d: Record<string, number>) => Object.entries(d).map(([k, n]) => `${n} ${k}`)
  return (
    <Modal opened={opened} onClose={onClose} title="Import from Lab Organizer" size="lg">
      <Stack>
        <Text size="sm" c="dimmed">
          Choose Lab Organizer's <b>data.json</b> (from its private GitHub repository). Projects, tasks, ideas,
          compounds, papers, collaborators, the log and your working day come across; files do not. Importing
          twice adds nothing twice. {pi ? '' : 'Only the PI creates projects: they must exist already.'}
        </Text>
        {groups.length > 1 && <Select label="Group" data={groups.map((g) => ({ value: g.group_id, label: g.group_name }))} value={group} onChange={setGroup} />}
        {pi && (
          <Select
            label="For"
            placeholder="Me"
            clearable
            data={people.map((m) => ({ value: m.user.id, label: `${m.user.display_name} (${ROLE_LABELS[m.role]})` }))}
            value={user}
            onChange={setUser}
          />
        )}
        <FileInput label="data.json" accept="application/json,.json" value={file} onChange={(f) => { setFile(f); setReport(null) }} />
        {report && (
          <Alert color={report.dry ? 'blue' : 'teal'} title={report.dry ? 'This is what would be imported' : 'Imported'}>
            <List size="sm">
              {lines(report.r.created).map((l) => <List.Item key={l}>{l}</List.Item>)}
              {lines(report.r.skipped).map((l) => <List.Item key={`s${l}`}>skipped {l} (already there or incomplete)</List.Item>)}
            </List>
            {report.r.warnings.length > 0 && (
              <List size="xs" mt="xs" c="orange">
                {report.r.warnings.slice(0, 20).map((w) => <List.Item key={w}>{w}</List.Item>)}
              </List>
            )}
          </Alert>
        )}
        <Button.Group>
          <Button variant="default" onClick={() => run.mutate(true)} disabled={!file || !group} loading={run.isPending && run.variables === true}>Check (nothing is kept)</Button>
          <Button onClick={() => run.mutate(false)} disabled={!file || !group || !report?.dry} loading={run.isPending && run.variables === false}>Import</Button>
        </Button.Group>
      </Stack>
    </Modal>
  )
}
