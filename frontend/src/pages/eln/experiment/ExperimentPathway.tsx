// The synthetic pathway: previous and next steps of an experiment, + Next step, and the page with the whole pathway
// (port of abspace ExperimentPathway.jsx)
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'

import { formatNumber } from '../../../eln/format'
import { statusLabel } from '../../../eln/labels'
import { useElnAuth } from '../labbook/context'
import { createNextStep, experimentSchemeUrl, getPathway, setPreviousStep } from './api'
import type { ElnExperiment } from './types'
import { messageOf } from './ui'

export function PathwayBar({ exp, locked, onUpdated }: { exp: ElnExperiment; locked: boolean; onUpdated: (e: ElnExperiment) => void }) {
  const { can } = useElnAuth()
  const navigate = useNavigate()
  const [code, setCode] = useState('')
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const previous = exp.previous_step
  const following = exp.next_steps ?? []
  const inPathway = Boolean(previous) || following.length > 0

  async function link(value: string | null) {
    setBusy(true)
    setError(null)
    try {
      onUpdated(await setPreviousStep(exp.id, value === null ? null : value.trim()))
      setEditing(false)
      setCode('')
    } catch (err) {
      setError(`Previous step not saved: ${messageOf(err)}`)
    } finally {
      setBusy(false)
    }
  }

  async function nextStep() {
    setBusy(true)
    setError(null)
    try {
      const created = await createNextStep(exp.id)
      navigate(`/eln/${created.id}`)
    } catch (err) {
      setError(`Next step not created: ${messageOf(err)}`)
      setBusy(false)
    }
  }

  if (!inPathway && locked && !can('edit_eln')) return null
  return (
    <div className="pathway-bar no-print" aria-label="Synthetic pathway">
      <span className="pathway-label">Synthetic pathway:</span>
      {previous && <Link to={`/eln/${previous.id}`} className="mono">{previous.code}</Link>}
      {previous && <span aria-hidden="true">→</span>}
      <strong className="mono">{exp.code}</strong>
      {following.length > 0 && <span aria-hidden="true">→</span>}
      {following.map((step, i) => (
        <span key={step.id}>
          {i > 0 && ', '}
          <Link to={`/eln/${step.id}`} className="mono">{step.code}</Link>
        </span>
      ))}
      {inPathway && <Link to={`/eln/pathway/${exp.id}`} className="pathway-view">View whole pathway</Link>}
      {can('edit_eln') && (
        <button type="button" className="link-button" disabled={busy} onClick={() => void nextStep()}
          title="A new experiment that continues this one: its products become the reactants">
          + Next step
        </button>
      )}
      {!locked && !editing && (
        <button type="button" className="link-button" disabled={busy} onClick={() => setEditing(true)}>
          {previous ? 'Change previous step' : 'Link previous step'}
        </button>
      )}
      {!locked && previous && !editing && (
        <button type="button" className="link-button link-secondary" disabled={busy} onClick={() => void link(null)}>Unlink</button>
      )}
      {editing && (
        <form className="pathway-link" onSubmit={(e) => { e.preventDefault(); if (code.trim()) void link(code) }}>
          <input type="text" value={code} maxLength={64} placeholder="Code, e.g. ABS-184" autoFocus
            aria-label="Code of the previous step" onChange={(e) => setCode(e.target.value)} />
          <button type="submit" className="btn-secondary btn-small" disabled={busy || !code.trim()}>Link</button>
          <button type="button" className="link-button" onClick={() => setEditing(false)}>Cancel</button>
        </form>
      )}
      {error && <span className="error" role="alert">{error}</span>}
    </div>
  )
}

export default function PathwayPage() {
  const { id = '' } = useParams()
  const [steps, setSteps] = useState<(ElnExperiment & { depth: number })[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setSteps(null)
    setError(null)
    getPathway(id, { signal: controller.signal })
      .then((result) => setSteps(result.steps))
      .catch((err) => {
        if ((err as Error).name !== 'AbortError') setError(`Pathway not available: ${messageOf(err)}`)
      })
    return () => controller.abort()
  }, [id])

  const levels: (ElnExperiment & { depth: number })[][] = []
  for (const step of steps ?? []) (levels[step.depth] ??= []).push(step)

  return (
    <section className="pathway-page experiment-detail">
      <h1>Synthetic pathway</h1>
      {error && <p className="error">{error}</p>}
      {!steps && !error && <p className="muted">Loading…</p>}
      {levels.map((level, depth) => (
        <div key={depth} className="pathway-level">
          {depth > 0 && <div className="pathway-arrow" aria-hidden="true">↓</div>}
          <h2 className="pathway-step-title">Step {depth + 1}</h2>
          <div className="pathway-row">
            {level.map((exp) => {
              const scheme = experimentSchemeUrl(exp, { width: 640, height: 170 })
              return (
                <article key={exp.id} className={String(exp.id) === String(id) ? 'pathway-card current' : 'pathway-card'} aria-label={exp.code}>
                  <Link to={`/eln/${exp.id}`} className="pathway-card-code">{exp.code}</Link>
                  <span className={`badge badge-status-${exp.status}`}>{statusLabel(exp.status)}</span>
                  {exp.signed && <span className="badge badge-signed">✓ Signed</span>}
                  {exp.title && <p className="pathway-card-title">{exp.title}</p>}
                  <div className="pathway-card-scheme">
                    {scheme ? <img src={scheme} alt={`Scheme of ${exp.code}`} loading="lazy" /> : <span className="muted">No scheme</span>}
                  </div>
                  {exp.yield_percent != null && <p className="muted">Yield {formatNumber(exp.yield_percent, 1)} %</p>}
                </article>
              )
            })}
          </div>
        </div>
      ))}
    </section>
  )
}
