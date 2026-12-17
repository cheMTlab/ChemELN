// ChemELN's own lab-book tools, kept in the Lab Books view: a person's own lab book set up by their PI (creating the
// account if needed) and a lab book imported from another CheMTlab (exported with Export (JSON)).
import { Alert, Button, Code, CopyButton, FileInput, Group, Modal, NumberInput, Select, Stack, Text, TextInput } from '@mantine/core'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { api, post, type Role } from '../../../api/client'
import type { Notebook } from '../../../api/modules'
import { can, canManageMembers, contributorGroups, ROLE_LABELS } from '../../../components/context'
import { notifyError, notifyOk } from '../../../components/pickers'
import { notebookViewUrl } from '../../../eln/views'
import { useElnAuth } from './context'

/** Bring in a lab book exported from CheMTlab (this site or another one). */
export function ImportBook({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { user: me } = useElnAuth()
  const navigate = useNavigate()
  const groups = contributorGroups(me)
  const [file, setFile] = useState<File | null>(null)
  const [group, setGroup] = useState<string | null>(groups[0]?.group_id ?? null)
  const [prefix, setPrefix] = useState('')
  const run = useMutation({
    mutationFn: () => {
      const fd = new FormData()
      fd.append('file', file!)
      fd.append('group', group!)
      if (prefix) fd.append('prefix', prefix)
      return post<Notebook>('/api/notebooks/import/', fd)
    },
    onSuccess: (nb) => {
      notifyOk(`${nb.name || nb.title} imported`)
      onDone()
      onClose()
      navigate(notebookViewUrl(nb.code || nb.prefix))
    },
    onError: notifyError,
  })
  return (
    <Modal opened onClose={onClose} title="Import a lab book" size="md">
      <Stack>
        <Text size="sm" c="dimmed">A file exported with "Export (JSON)" from any CheMTlab. Entries, reactions, amounts, characterisation and comments come in; bottles and attached files do not (they belong to the other site). It becomes your lab book.</Text>
        <FileInput label="Exported file (.json)" accept="application/json,.json" value={file} onChange={setFile} />
        <Select label="Group" data={groups.map((g) => ({ value: g.group_id, label: g.group_name }))} value={group} onChange={setGroup} />
        <TextInput label="Code" description="Leave empty to keep the original one (if free here)" maxLength={8} value={prefix} onChange={(e) => setPrefix(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
        <Button disabled={!file || !group} loading={run.isPending} onClick={() => run.mutate()}>Import</Button>
      </Stack>
    </Modal>
  )
}

/** A PI (or a user manager) gives a person their own lab book, creating the account if needed. */
export function Onboard({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { user: me } = useElnAuth()
  const navigate = useNavigate()
  const groups = (me?.memberships ?? []).filter((m) => can(me, 'user_manager') || canManageMembers(me, m.group_id))
  const [v, setV] = useState<{ email: string; first_name: string; last_name: string; initials: string; group: string | null; role: string; notebook_title: string; start_number: number }>({ email: '', first_name: '', last_name: '', initials: '', group: groups[0]?.group_id ?? null, role: 'student', notebook_title: '', start_number: 1 })
  // the code must be unique: checked while typing
  const check = useQuery({
    queryKey: ['check-prefix', v.initials],
    queryFn: () => api<{ free: boolean; reason: string }>(`/api/notebooks/check-prefix/?prefix=${encodeURIComponent(v.initials)}`),
    enabled: v.initials.length > 0,
  })
  const taken = !!v.initials && check.data && !check.data.free
  const [result, setResult] = useState<Notebook | null>(null)
  const save = useMutation({
    mutationFn: () => post<Notebook>('/api/notebooks/onboard/', v),
    onSuccess: (nb) => {
      setResult(nb)
      onDone()
    },
    onError: notifyError,
  })
  const close = () => {
    onClose()
    if (result) navigate(notebookViewUrl(result.code || result.prefix))
  }
  return (
    <Modal opened onClose={close} title={result ? 'Lab book ready' : 'New lab book for a person'} size="lg">
      {result ? (
        <Stack>
          <Alert color="teal">
            <b>{result.name || result.title}</b> created for {result.owner_name} ({result.owner_email}). Its experiments will be numbered <Code>{result.code || result.prefix}-…</Code>.
          </Alert>
          {result.temporary_password ? (
            <>
              <Text size="sm">A new account was created. Give the person this temporary password; they can change it after signing in. It is shown only once.</Text>
              <Group wrap="nowrap">
                <Code block style={{ flex: 1, fontSize: 16 }}>{result.temporary_password}</Code>
                <CopyButton value={result.temporary_password}>{({ copied, copy }) => <Button variant="light" onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>}</CopyButton>
              </Group>
            </>
          ) : (
            <Text size="sm">The person already had an account; they will see the new lab book next time they sign in.</Text>
          )}
          <Button onClick={close}>Open the lab book</Button>
        </Stack>
      ) : (
        <Stack>
          <Text size="sm" c="dimmed">Creates the account if needed, adds the person to the group and gives them their own lab book.</Text>
          <TextInput label="Email" required value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} />
          <Group grow>
            <TextInput label="First name" value={v.first_name} onChange={(e) => setV({ ...v, first_name: e.target.value })} />
            <TextInput label="Last name" value={v.last_name} onChange={(e) => setV({ ...v, last_name: e.target.value })} />
            <TextInput label="Lab book code" description="Initials, in every experiment code (unique)" maxLength={8} value={v.initials} onChange={(e) => setV({ ...v, initials: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })}
              error={taken ? `${v.initials} is already used by someone else` : undefined} />
          </Group>
          <Group grow>
            <Select label="Group" data={groups.map((g) => ({ value: g.group_id, label: g.group_name }))} value={v.group} onChange={(g) => setV({ ...v, group: g })} />
            <Select label="Role in the group" data={(Object.keys(ROLE_LABELS) as Role[]).map((r) => ({ value: r, label: ROLE_LABELS[r] }))} value={v.role} onChange={(r) => r && setV({ ...v, role: r })} />
          </Group>
          <Group grow>
            <TextInput label="Lab book name" placeholder="e.g. PhD 2026–2029, Mario Rossi" value={v.notebook_title} onChange={(e) => setV({ ...v, notebook_title: e.target.value })} />
            <NumberInput label="First experiment number" description="e.g. 51 to continue a paper lab book" min={1} value={v.start_number} onChange={(x) => setV({ ...v, start_number: Number(x) || 1 })} />
          </Group>
          <Button onClick={() => save.mutate()} disabled={!v.email || !v.group || !!taken} loading={save.isPending}>Create</Button>
        </Stack>
      )}
    </Modal>
  )
}
