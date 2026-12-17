// Title, goal, project, type, author, start and end dates of an experiment (port of abspace
// ExperimentHeaderFields.jsx). ChemELN: the project is a project of the Project Organizer (or none, or "exploratory":
// an idea test without a project yet), linked beside; it stays editable after signing, as the exploratory flag.
import { useQuery } from '@tanstack/react-query'
import { useEffect, useId, useState } from 'react'
import { Link } from 'react-router-dom'

import type { Project } from '../../../api/modules'
import { formatDate } from '../../../eln/format'
import { listProjects } from '../labbook/api'
import { PROJECTS_KEY } from '../labbook/lists'
import { experimentFieldValues } from './api'
import BlurField from './BlurField'
import type { ElnExperiment } from './types'

function useTypeValues(enabled: boolean) {
  const [types, setTypes] = useState<string[]>([])
  useEffect(() => {
    if (!enabled) return undefined
    const controller = new AbortController()
    experimentFieldValues({ signal: controller.signal })
      .then((v) => setTypes(v?.types ?? []))
      .catch(() => {}) // only suggestions
    return () => controller.abort()
  }, [enabled])
  return types
}

// The project: one of the Project Organizer projects of the experiment's group (the server checks who may link it),
// none, or Exploratory. Shown as text where it cannot be changed.
export function ProjectField({ exp, editable, onSave, id }: {
  exp: ElnExperiment
  editable: boolean
  onSave: (changes: Record<string, unknown>) => Promise<boolean>
  id?: string
}) {
  const projects = useQuery({
    queryKey: [PROJECTS_KEY],
    queryFn: ({ signal }) => listProjects({ signal }),
    enabled: editable,
    staleTime: 30_000,
  })
  const [busy, setBusy] = useState(false)
  if (!editable) {
    return (
      <>
        {exp.project_name || (exp.exploratory ? <span className="badge badge-exploratory">Exploratory</span> : 'General')}{' '}
        <ProjectLink exp={exp} />
      </>
    )
  }
  const options: Pick<Project, 'id' | 'name' | 'status'>[] = (projects.data ?? [])
    .filter((p) => p.group === exp.group && (p.status !== 'archived' || p.id === exp.project))
  if (exp.project && !options.some((p) => p.id === exp.project)) {
    options.unshift({ id: exp.project, name: exp.project_name ?? 'Project', status: 'active' })
  }
  async function save(changes: Record<string, unknown>) {
    setBusy(true)
    await onSave(changes)
    setBusy(false)
  }
  return (
    <span className="project-field">
      <select id={id} aria-label="Project" value={exp.project ?? ''} disabled={busy}
        title={exp.signed ? 'The project can be changed also after signing: it is not part of the signed record' : undefined}
        onChange={(e) => void save(e.target.value ? { project: e.target.value } : { project: null })}>
        <option value="">No project</option>
        {options.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>{' '}
      <label className="checkbox-inline" title="Test reactions for an idea that has no project yet; later you can assign a project">
        <input type="checkbox" checked={Boolean(exp.exploratory)} disabled={busy || Boolean(exp.project)}
          onChange={(e) => void save({ exploratory: e.target.checked })} />
        {' '}Exploratory (idea test, no project yet)
      </label>{' '}
      <ProjectLink exp={exp} />
    </span>
  )
}

function ProjectLink({ exp }: { exp: ElnExperiment }) {
  if (!exp.project) return null
  return (
    <Link to={`/projects/${exp.project}`} className="project-link no-print" title="The project of the Project Organizer this experiment belongs to">
      Open project ↗
    </Link>
  )
}

export default function ExperimentHeaderFields({ exp, locked, projectEditable = !locked, onSave }: {
  exp: ElnExperiment
  locked: boolean
  /** the project and the exploratory flag: editable also when signed (by who may edit the experiment) */
  projectEditable?: boolean
  onSave: (changes: Record<string, unknown>) => Promise<boolean>
}) {
  const ids = useId()
  const types = useTypeValues(!locked)
  const save = (field: string) => (value: string | null) => onSave({ [field]: value })

  if (locked) {
    return (
      <div className="experiment-fields">
        <dl>
          <dt>Title:</dt>
          <dd className="field-wide">{exp.title}</dd>
          {exp.goal && (
            <>
              <dt>Goal:</dt>
              <dd className="pre-wrap field-wide">{exp.goal}</dd>
            </>
          )}
          <dt>{projectEditable ? <label htmlFor={`${ids}-project`}>Project:</label> : 'Project:'}</dt>
          <dd><ProjectField id={`${ids}-project`} exp={exp} editable={projectEditable} onSave={onSave} /></dd>
          <dt className="field-next">Type:</dt>
          <dd>{exp.experiment_type || '—'}</dd>
          <dt>Author:</dt>
          <dd className="field-wide">{exp.created_by_name ?? '—'}</dd>
        </dl>
        <p className="experiment-started">Started on: {formatDate(exp.started_on) ?? 'Not specified'}</p>
        {exp.finished_on && <p className="experiment-started">Finished on: {formatDate(exp.finished_on)}</p>}
      </div>
    )
  }

  return (
    <div className="experiment-fields">
      <dl className="experiment-fields-edit">
        <dt><label htmlFor={`${ids}-title`}>Title:</label></dt>
        <dd className="field-wide">
          <BlurField id={`${ids}-title`} label="Title" value={exp.title} required maxLength={300} placeholder="Title" onSave={save('title')} />
        </dd>
        <dt><label htmlFor={`${ids}-goal`}>Goal:</label></dt>
        <dd className="field-wide">
          <BlurField id={`${ids}-goal`} label="Goal" value={exp.goal} multiline rows={3} placeholder="Goal" onSave={save('goal')} />
        </dd>
        <dt><label htmlFor={`${ids}-project`}>Project:</label></dt>
        <dd><ProjectField id={`${ids}-project`} exp={exp} editable={projectEditable} onSave={onSave} /></dd>
        <dt className="field-next"><label htmlFor={`${ids}-type`}>Type:</label></dt>
        <dd>
          <BlurField id={`${ids}-type`} label="Type" value={exp.experiment_type} list={`${ids}-types`} maxLength={100}
            placeholder="Choose or type a new one" onSave={save('experiment_type')} />
        </dd>
        <dt>Author:</dt>
        <dd className="field-wide field-text">{exp.created_by_name ?? '—'}</dd>
      </dl>
      {exp.status === 'draft' ? (
        <p className="experiment-started">
          <label htmlFor={`${ids}-started`}>Started on:</label>{' '}
          <input id={`${ids}-started`} type="date" value={exp.started_on ?? ''} title="Set by itself when the experiment leaves Draft"
            onChange={(e) => void onSave({ started_on: e.target.value || null })} />
        </p>
      ) : (
        <p className="experiment-started" title="The day the experiment left Draft: it cannot be changed">
          Started on: {formatDate(exp.started_on) ?? 'Not specified'}
        </p>
      )}
      {exp.finished_on && (
        <p className="experiment-started" title="The day the experiment was completed or discarded">Finished on: {formatDate(exp.finished_on)}</p>
      )}
      <datalist id={`${ids}-types`}>{types.map((value) => <option key={value} value={value} />)}</datalist>
    </div>
  )
}
