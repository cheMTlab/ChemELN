/** The energy profile of one reaction (a Mechanism built by the TS finder or the A + B planner).
 * Points can be hidden, and species summed into one level (two reagents → "A + B"); the choice is
 * saved with the profile, and the picture, the table and the energy scheme follow it. */
import { Alert, Badge, Button, Chip, CloseButton, Group, Paper, Stack, Text, TextInput } from '@mantine/core'
import { IconAdjustments, IconRestore } from '@tabler/icons-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { api, post } from '../../api/client'
import { notifyError } from '../../components/pickers'
import { axisLabel, EnergyChooser, energyLabel, type EnergyRow, energyTable, pickEnergy, useEnergyChoice } from './energy'
import { energeticSpan, Profile } from './Mechanism'
import { type AbsRow, applyView, EMPTY_VIEW, isDefault, type ProfileView } from './profileView'
import RefineDft from './RefineDft'

export type ProfileRow = { id: string; label: string; kind: string } & EnergyRow

export default function ReactionProfile({ mechanism, refresh = '', name = 'reaction profile' }: { mechanism: string; refresh?: string; name?: string }) {
  const [energy, setEnergy] = useEnergyChoice()
  const qc = useQueryClient()
  const key = ['rxn-energies', mechanism, refresh]
  const q = useQuery({
    queryKey: key,
    queryFn: () => api<{ species: AbsRow[]; view?: ProfileView }>(`/api/mechanisms/${mechanism}/energies/`),
  })
  const all = q.data?.species ?? []
  const [view, setView] = useState<ProfileView>(EMPTY_VIEW)
  useEffect(() => { setView(q.data?.view ?? EMPTY_VIEW) }, [q.data?.view])
  const save = useMutation({
    mutationFn: (v: ProfileView) => post<ProfileView>(`/api/mechanisms/${mechanism}/view/`, v),
    onSuccess: (v) => qc.setQueryData(key, (old: typeof q.data) => (old ? { ...old, view: v } : old)),
    onError: notifyError,
  })
  const change = (v: ProfileView) => { setView(v); save.mutate(v) }

  const [editing, setEditing] = useState(false)
  const [picking, setPicking] = useState<string[] | null>(null) // species ticked to combine
  const [groupLabel, setGroupLabel] = useState('')
  const grouped = new Set(view.groups.flatMap((g) => g.members))
  const labelOf = (id: string) => all.find((x) => x.id === id)?.label ?? id

  const sp = applyView(all, view)
  const vals = sp.map((x) => pickEnergy(x, energy))
  const finishCombine = () => {
    if (!picking || picking.length < 2) return
    const members = all.map((x) => x.id).filter((id) => picking.includes(id)) // reaction order
    change({ hidden: view.hidden.filter((h) => !members.includes(h)), groups: [...view.groups, { label: groupLabel.trim() || members.map(labelOf).join(' + '), members }] })
    setPicking(null); setGroupLabel('')
  }
  const summary = [view.hidden.length && `${view.hidden.length} point${view.hidden.length === 1 ? '' : 's'} hidden`, view.groups.length && `${view.groups.length} combined level${view.groups.length === 1 ? '' : 's'}`].filter(Boolean).join(' · ')

  return (
    <Stack gap={6}>
      <Group justify="space-between" wrap="wrap" gap="xs">
        <Text size="xs" c="dimmed">{energyLabel(energy)} relative to the first level shown, kcal/mol</Text>
        <Group gap="xs" wrap="wrap">
          <EnergyChooser value={energy} onChange={setEnergy} />
          {all.length > 1 && (
            <Button size="compact-xs" variant={editing ? 'filled' : 'light'} leftSection={<IconAdjustments size={12} />} onClick={() => { setEditing((e) => !e); setPicking(null) }}>
              {editing ? 'Done' : 'Hide or combine points'}
            </Button>
          )}
        </Group>
      </Group>
      {!editing && summary && <Text size="xs" c="dimmed">{summary} (saved with this profile).</Text>}
      {editing && (
        <Paper withBorder radius="md" p="xs">
          <Stack gap={6}>
            <Text size="xs" c="dimmed">
              {picking
                ? 'Tick the species to add up into one level, for example two reagents or two products. A combined level should hold the same atoms as the others.'
                : 'Tap a point to hide it or show it again. Combine adds several species into one level. The picture, the table and the energy scheme follow.'}
            </Text>
            <Group gap={6} wrap="wrap">
              {all.filter((x) => !grouped.has(x.id)).map((x) => (
                picking ? (
                  <Chip key={x.id} size="xs" color="grape" checked={picking.includes(x.id)}
                    onChange={() => setPicking((p) => (p ?? []).includes(x.id) ? (p ?? []).filter((y) => y !== x.id) : [...(p ?? []), x.id])}>
                    {x.label || x.id}
                  </Chip>
                ) : (
                  <Chip key={x.id} size="xs" color={x.kind === 'ts' ? 'red' : 'blue'} checked={!view.hidden.includes(x.id)}
                    onChange={() => change({ ...view, hidden: view.hidden.includes(x.id) ? view.hidden.filter((h) => h !== x.id) : [...view.hidden, x.id] })}>
                    {x.label || x.id}
                  </Chip>
                )
              ))}
            </Group>
            {view.groups.length > 0 && (
              <Group gap={6} wrap="wrap">
                {view.groups.map((g, k) => (
                  <Badge key={k} size="lg" variant="light" color="grape" style={{ textTransform: 'none' }}
                    rightSection={<CloseButton size="xs" aria-label={`Split ${g.label}`} onClick={() => change({ ...view, groups: view.groups.filter((_, i) => i !== k) })} />}>
                    {g.label} = {g.members.map(labelOf).join(' + ')}
                  </Badge>
                ))}
              </Group>
            )}
            <Group gap="xs" wrap="wrap" align="end">
              {picking ? (
                <>
                  <TextInput size="xs" label="Name of the combined level" placeholder={picking.map(labelOf).join(' + ') || 'A + B'} value={groupLabel} onChange={(e) => setGroupLabel(e.currentTarget.value)} w={240} />
                  <Button size="compact-sm" color="grape" disabled={picking.length < 2} onClick={finishCombine}>Combine {picking.length || ''}</Button>
                  <Button size="compact-sm" variant="subtle" color="gray" onClick={() => { setPicking(null); setGroupLabel('') }}>Cancel</Button>
                </>
              ) : (
                <>
                  <Button size="compact-sm" variant="light" color="grape" disabled={all.length - grouped.size < 2} onClick={() => setPicking([])}>Combine species…</Button>
                  <Button size="compact-sm" variant="subtle" color="gray" leftSection={<IconRestore size={14} />} disabled={isDefault(view)} onClick={() => change(EMPTY_VIEW)}>Reset</Button>
                </>
              )}
            </Group>
          </Stack>
        </Paper>
      )}
      {!sp.length || vals.every((v) => v == null)
        ? <Alert color="gray" p="xs">{all.length && !sp.length ? 'Every point is hidden: show one again, or reset.' : 'Energies appear when the calculations finish.'}</Alert>
        : <Profile species={sp.map((x) => ({ id: x.id, label: x.label, kind: x.kind as 'int' | 'ts' }))} values={vals} span={energeticSpan(vals, sp.map((x) => x.kind), false)} axis={axisLabel(energy)} name={name} csv={() => energyTable(sp)} />}
      <RefineDft mechanism={mechanism} ready={!vals.some((v) => v == null)} />
    </Stack>
  )
}
