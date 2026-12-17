// The project of a screening campaign: a project of the Project Organizer (of the campaign's group), none, or
// "exploratory" (an idea test without a project yet; it ends when a project is assigned)
import { Checkbox, Group, Select } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'

import type { Project } from '../../api/modules'
import { listProjects } from '../eln/labbook/api'
import { PROJECTS_KEY } from '../eln/labbook/lists'

export function useProjects(enabled = true) {
  return useQuery({ queryKey: [PROJECTS_KEY], queryFn: ({ signal }) => listProjects({ signal }), enabled, staleTime: 30_000 })
}

export function CampaignProjectFields({ group, project, exploratory, onChange, disabled = false }: {
  /** only this group's projects (null: every project the user sees) */
  group: string | null
  project: string | null
  exploratory: boolean
  onChange: (changes: { project?: string | null; exploratory?: boolean }) => void
  disabled?: boolean
}) {
  const projects = useProjects()
  const options = (projects.data ?? []).filter((p: Project) => (!group || p.group === group) && (p.status !== 'archived' || p.id === project))
  return (
    <Group align="flex-end" gap="md">
      <Select label="Project" description="Optional: a project of the Project Organizer" placeholder="No project" clearable searchable
        data={options.map((p) => ({ value: p.id, label: p.name }))} value={project} disabled={disabled}
        onChange={(id) => onChange(id ? { project: id, exploratory: false } : { project: null })} style={{ flex: 1 }} />
      <Checkbox label="Exploratory (idea test, no project yet)" checked={exploratory} disabled={disabled || !!project}
        onChange={(e) => onChange({ exploratory: e.currentTarget.checked })} mb={6} />
    </Group>
  )
}
