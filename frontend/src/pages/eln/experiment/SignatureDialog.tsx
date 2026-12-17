// Sign or countersign an experiment (port of abspace SignatureDialog.jsx); the server records name and date and
// writes ChemELN's signature ledger
import { type FormEvent, useId, useState } from 'react'

import { useElnAuth } from '../labbook/context'
import Modal from '../labbook/Modal'
import { updateExperiment } from './api'
import type { ElnExperiment } from './types'
import { messageOf } from './ui'

export default function SignatureDialog({ mode, experiment, send = (request) => request(), onDone, onClose }: {
  mode: 'sign' | 'counter'
  experiment: ElnExperiment
  send?: (request: () => Promise<ElnExperiment>) => Promise<ElnExperiment>
  onDone: (updated: ElnExperiment) => void
  onClose: () => void
}) {
  const { user } = useElnAuth()
  const confirmId = useId()
  const [confirmed, setConfirmed] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const counter = mode === 'counter'

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (submitting) return
    if (!confirmed) {
      setError('Confirm that you have checked the data before signing.')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const updated = await send(() => updateExperiment(experiment.id, counter ? { counter_signed: true } : { signed: true }))
      onDone(updated)
    } catch (err) {
      setError(`${counter ? 'Countersignature' : 'Signature'} not recorded: ${messageOf(err)}`)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal title={counter ? `Countersign ${experiment.code}` : `Sign ${experiment.code}`} onClose={onClose} busy={submitting}>
      {counter ? (
        <p>
          Experiment signed by <strong>{experiment.signed_by_name || experiment.signed_by}</strong>. The countersignature must
          come from another person and cannot be removed.
        </p>
      ) : (
        <p>
          After signing, the experiment <strong>can no longer be edited</strong> (text, stoichiometry and status) and the
          signature cannot be removed.
        </p>
      )}
      <p>
        {counter ? 'Countersign' : 'Sign'} as <strong>{user?.display_name}</strong> <span className="muted">({user?.email})</span>
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      <form onSubmit={handleSubmit} noValidate>
        <div className="form-group checkbox">
          <input id={confirmId} type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />{' '}
          <label htmlFor={confirmId} style={{ display: 'inline' }}>
            {counter ? 'I have checked the data and confirm the countersignature' : 'I have checked the data and confirm the experiment signature'}
          </label>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={submitting}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={submitting || !confirmed}>
            {submitting ? 'Recording…' : counter ? 'Countersign' : 'Sign'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
