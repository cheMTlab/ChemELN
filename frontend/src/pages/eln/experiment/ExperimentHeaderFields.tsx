// Title, goal, project, type, author, start and end dates of an experiment (port of abspace
// ExperimentHeaderFields.jsx). ChemELN: the Project Organizer project the experiment belongs to is linked beside.
import { useEffect, useId, useState } from 'react'
import { Link } from 'react-router-dom'

import { formatDate } from '../../../eln/format'
import { experimentFieldValues } from './api'
import BlurField from './BlurField'
import type { ElnExperiment } from './types'

function useFieldValues(enabled: boolean) {
  const [values, setValues] = useState<{ projects: string[]; types: string[] }>({ projects: [], types: [] })
  useEffect(() => {
    if (!enabled) return undefined
    const controller = new AbortController()
    experimentFieldValues({ signal: controller.signal })
      .then((v) => setValues({ projects: v?.projects ?? [], types: v?.types ?? [] }))
      .catch(() => {}) // only suggestions
    return () => controller.abort()
  }, [enabled])
  return values
}

function ProjectLink({ exp }: { exp: ElnExperiment }) {
  if (!exp.project) return null
  return (
    <Link to={`/projects/${exp.project}`} className="project-link no-print" title="The project of the Project Organizer this experiment belongs to">
      Open project ↗
    </Link>
  )
}

export default function ExperimentHeaderFields({ exp, locked, onSave }: {
  exp: ElnExperiment
  locked: boolean
  onSave: (changes: Record<string, unknown>) => Promise<boolean>
}) {
  const ids = useId()
  const { projects, types } = useFieldValues(!locked)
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
          <dt>Project:</dt>
          <dd>{exp.project_name || 'General'} <ProjectLink exp={exp} /></dd>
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
        <dd>
          <BlurField id={`${ids}-project`} label="Project" value={exp.project_name} list={`${ids}-projects`} maxLength={200}
            placeholder="Choose or type a new one" onSave={save('project_name')} />
          <ProjectLink exp={exp} />
        </dd>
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
      <datalist id={`${ids}-projects`}>{projects.map((value) => <option key={value} value={value} />)}</datalist>
      <datalist id={`${ids}-types`}>{types.map((value) => <option key={value} value={value} />)}</datalist>
    </div>
  )
}
