/** Reaction type, how well it worked, and the literature it follows. */
import { ActionIcon, Anchor, Autocomplete, Button, Card, Group, Rating, Select, Stack, Text, TextInput, Tooltip } from '@mantine/core'
import { IconExternalLink, IconPlus, IconTrash } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { api } from '../../api/client'
import type { Experiment, Project, Template } from '../../api/modules'
import type { Page } from '../../api/types'

export const KINDS = [
  { value: 'synthesis', label: 'Synthesis' },
  { value: 'analysis', label: 'Analysis' },
  { value: 'biology', label: 'Biology' },
  { value: 'screening', label: 'Screening run' },
  { value: 'general', label: 'General' },
]

export const REACTION_TYPES = [
  'Suzuki–Miyaura coupling', 'Buchwald–Hartwig amination', 'Sonogashira coupling', 'Heck reaction', 'Negishi coupling',
  'Stille coupling', 'C–H activation', 'Amide coupling', 'Esterification', 'Ester hydrolysis', 'Reductive amination',
  'Nucleophilic aromatic substitution (SNAr)', 'SN2 alkylation', 'Mitsunobu reaction', 'Wittig olefination',
  'Horner–Wadsworth–Emmons', 'Aldol reaction', 'Grignard addition', 'Organolithium addition', 'Michael addition',
  'Diels–Alder', 'Click (CuAAC)', 'Olefin metathesis', 'Hydrogenation', 'Transfer hydrogenation', 'Reduction (hydride)',
  'Oxidation', 'Epoxidation', 'Dihydroxylation', 'Protection', 'Deprotection', 'Boc deprotection', 'Halogenation',
  'Nitration', 'Friedel–Crafts', 'Photoredox catalysis', 'Electrochemistry', 'Biocatalysis', 'Polymerisation',
  'Crystallisation / purification',
]

/** Kind of entry, project, template (empty entries only), reaction type and outcome: all chosen
 * here, on the page, since "New experiment" asks for nothing but the group. */
/** Labels of the fields under the title: 2.5 times the old 12 px text, easy to read at the bench. */
const FIELD_LABEL = { fz: 'calc(var(--mantine-font-size-xs) * 2.5)', fw: 600, lh: 1.2, mb: 4 } as const
const fieldProps = { size: 'lg' as const, labelProps: FIELD_LABEL }

export function TypeAndRating({ e, editable, onUpdate, onTemplate }: { e: Experiment; editable: boolean; onUpdate: (b: Partial<Experiment>) => void; onTemplate?: (id: string) => void }) {
  const [t, setT] = useState(e.reaction_type ?? '')
  useEffect(() => setT(e.reaction_type ?? ''), [e.reaction_type])
  const projects = useQuery({
    queryKey: ['projects', 'group', e.group],
    queryFn: () => api<Page<Project>>(`/api/projects/?group=${e.group}&page_size=200`),
    enabled: editable,
  })
  const empty = e.components.length === 0
  const templates = useQuery({
    queryKey: ['templates'],
    queryFn: () => api<Page<Template>>('/api/experiment-templates/'),
    enabled: editable && !!onTemplate && empty,
  })
  const tpls = templates.data?.results ?? []
  const projectOptions = (projects.data?.results ?? [])
    .filter((p) => p.status === 'active' || p.id === e.project)
    .map((p) => ({ value: p.id, label: p.name }))
  return (
    <Group gap="lg" mt={12} wrap="wrap" align="end" className="ct-noprint">
      {editable && (
        <>
          <Select {...fieldProps} w={200} label="Kind" data={KINDS} value={e.kind} allowDeselect={false}
            onChange={(k) => k && k !== e.kind && onUpdate({ kind: k })} />
          <Select {...fieldProps} w={280} label="Project" placeholder="No project" clearable data={projectOptions}
            value={e.project} onChange={(p) => p !== e.project && onUpdate({ project: p })} />
          {onTemplate && empty && tpls.length > 0 && (
            <Select {...fieldProps} w={300} label="Template" placeholder="Start from a template" value={null}
              data={tpls.map((x) => ({ value: x.id, label: x.name }))} onChange={(x) => x && onTemplate(x)} />
          )}
        </>
      )}
      {editable ? (
        <Autocomplete
          {...fieldProps}
          w={340}
          label="Reaction type"
          placeholder="e.g. Suzuki coupling"
          data={REACTION_TYPES}
          value={t}
          onChange={setT}
          onBlur={() => t !== (e.reaction_type ?? '') && onUpdate({ reaction_type: t })}
          onOptionSubmit={(v) => onUpdate({ reaction_type: v })}
          limit={12}
        />
      ) : (
        e.reaction_type && <Text size="sm" fw={500}>{e.reaction_type}</Text>
      )}
      <Tooltip label="How well did it work? (for finding the good conditions later)">
        <Group gap={8} align="center">
          <Text {...FIELD_LABEL} mb={0}>Outcome</Text>
          <Rating size="lg" value={e.rating ?? 0} readOnly={!editable} onChange={(r) => onUpdate({ rating: r || null })} />
        </Group>
      </Tooltip>
    </Group>
  )
}

export function Literature({ e, editable, onUpdate }: { e: Experiment; editable: boolean; onUpdate: (b: Partial<Experiment>) => void }) {
  const refs = e.literature ?? []
  const [doi, setDoi] = useState('')
  const [cite, setCite] = useState('')
  if (!editable && !refs.length) return null
  const add = () => {
    if (!doi.trim() && !cite.trim()) return
    onUpdate({ literature: [...refs, { doi: doi.trim(), citation: cite.trim(), note: '' }] })
    setDoi('')
    setCite('')
  }
  return (
    <Card>
      <Text className="ct-eyebrow" mb="xs">Literature</Text>
      <Stack gap={6}>
        {refs.map((r, i) => (
          <Group key={i} justify="space-between" wrap="nowrap" align="start">
            <div style={{ minWidth: 0 }}>
              {r.citation && <Text size="sm" style={{ wordBreak: 'break-word' }}>{r.citation}</Text>}
              {r.doi && (
                <Anchor size="xs" href={`https://doi.org/${r.doi}`} target="_blank" rel="noopener noreferrer" style={{ wordBreak: 'break-all' }}>
                  doi:{r.doi} <IconExternalLink size={11} />
                </Anchor>
              )}
            </div>
            {editable && (
              <ActionIcon size="sm" variant="subtle" color="gray" onClick={() => onUpdate({ literature: refs.filter((_, j) => j !== i) })} aria-label="Remove reference">
                <IconTrash size={13} />
              </ActionIcon>
            )}
          </Group>
        ))}
        {!refs.length && <Text size="xs" c="dimmed">Which procedure or paper did you follow?</Text>}
        {editable && (
          <>
            <TextInput size="xs" placeholder="DOI, e.g. 10.1021/jacs.5b00001" value={doi} onChange={(ev) => setDoi(ev.target.value)} />
            <TextInput size="xs" placeholder="Citation (optional): Smith et al., JACS 2015, 137, 123" value={cite} onChange={(ev) => setCite(ev.target.value)} onKeyDown={(ev) => ev.key === 'Enter' && add()} />
            <Button size="compact-xs" variant="light" leftSection={<IconPlus size={12} />} onClick={add} disabled={!doi.trim() && !cite.trim()}>Add reference</Button>
          </>
        )}
      </Stack>
    </Card>
  )
}
