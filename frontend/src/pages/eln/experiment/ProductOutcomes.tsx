// Other results of a product beside the yield: ee, e.r., d.r., conversion… (port of abspace ProductOutcomes.jsx)
import { useId, useState } from 'react'

import { messageOf } from './ui'

export const OUTCOME_LABELS = ['ee', 'e.r.', 'd.r.', 'conversion', 'purity', 'selectivity', 'rr', 'E/Z']

export interface Outcome {
  label: string
  value: string
}
export const outcomeText = (o: Outcome) => `${o.label} ${o.value}`

export default function ProductOutcomes({ row, locked = false, onSave }: {
  row: { name: string; outcomes?: Outcome[] | null }
  locked?: boolean
  onSave?: (outcomes: Outcome[]) => Promise<unknown>
}) {
  const outcomes = row.outcomes ?? []
  const [adding, setAdding] = useState(false)
  const [label, setLabel] = useState('ee')
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const listId = useId()

  if (locked || !onSave) {
    return outcomes.length ? (
      <span className="outcome-chips">
        {outcomes.map((o, i) => <span key={i} className="outcome-chip">{outcomeText(o)}</span>)}
      </span>
    ) : <>—</>
  }
  const saveOutcomes = onSave

  async function save(next: Outcome[]) {
    setBusy(true)
    setError(null)
    try {
      await saveOutcomes(next)
      return true
    } catch (err) {
      setError(`Not saved: ${messageOf(err)}`)
      return false
    } finally {
      setBusy(false)
    }
  }

  async function add() {
    const l = label.trim()
    const v = value.trim()
    if (!l || !v) return
    if (await save([...outcomes, { label: l, value: v }])) {
      setValue('')
      setAdding(false)
    }
  }

  return (
    <span className="outcome-chips">
      {outcomes.map((o, i) => (
        <span key={i} className="outcome-chip">
          {outcomeText(o)}
          <button type="button" className="link-button" disabled={busy} aria-label={`Remove ${outcomeText(o)} of ${row.name}`}
            onClick={() => void save(outcomes.filter((_, j) => j !== i))}>×</button>
        </span>
      ))}
      {adding ? (
        <span className="outcome-form" onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); void add() }
          if (e.key === 'Escape') { e.stopPropagation(); setAdding(false) }
        }}>
          <input type="text" className="inline-input outcome-label" list={listId} maxLength={24} value={label}
            aria-label={`Result of ${row.name}`} onChange={(e) => setLabel(e.target.value)} disabled={busy} />
          <datalist id={listId}>{OUTCOME_LABELS.map((l) => <option key={l} value={l} />)}</datalist>
          <input type="text" className="inline-input outcome-value" maxLength={40} value={value}
            placeholder="92 % or 10:1" aria-label={`Value of the result of ${row.name}`}
            onChange={(e) => setValue(e.target.value)} disabled={busy} autoFocus />
          <button type="button" className="btn-primary btn-small" onClick={() => void add()} disabled={busy || !label.trim() || !value.trim()}>
            Add
          </button>
          <button type="button" className="link-button" onClick={() => setAdding(false)} disabled={busy}>Cancel</button>
        </span>
      ) : (
        <button type="button" className="link-button outcome-add" onClick={() => setAdding(true)}
          title="Another result of this product: ee, e.r., d.r., conversion…">
          + result
        </button>
      )}
      {error && <span className="inline-error" role="alert">{error}</span>}
    </span>
  )
}
