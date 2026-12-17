// Phone and tablet: a note added at the end of Notes or Procedure with date and time (port of abspace QuickNote.jsx)
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'

import { ApiError } from '../../../api/client'
import { formatDate } from '../../../eln/format'
import { appendQuickNote, getExperiment } from './api'
import type { ElnExperiment } from './types'
import { messageOf } from './ui'

const WHERE = [['notes', 'Notes'], ['procedure', 'Procedure']] as const
type Field = 'notes' | 'procedure'

const plain = (text: string) => text.replace(/\s+/g, ' ').trim()
const romeToday = () => formatDate(new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' })) ?? ''

/** After a lost answer: the note is at the end of the field (stamp of today, same text) */
export function noteArrived(before: string | null, after: string | null | undefined, text: string, today = romeToday()) {
  if (!after || after === before || !plain(text)) return false
  const last = [...new DOMParser().parseFromString(after, 'text/html').body.querySelectorAll('p')].at(-1)
  if (!last) return false
  for (const br of last.querySelectorAll('br')) br.replaceWith(' ')
  const stamp = last.querySelector('strong')?.textContent ?? ''
  return stamp.startsWith(today) && plain(last.textContent ?? '').endsWith(plain(text))
}

export default function QuickNote({ experimentId, values, onSaved, onDirtyChange }: {
  experimentId: string
  values: { notes?: string | null; procedure?: string | null }
  onSaved: (updated: ElnExperiment, field: Field) => void
  onDirtyChange?: (dirty: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [field, setField] = useState<Field>('notes')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ids = useId()
  const box = useRef<HTMLTextAreaElement>(null)
  const dirtyChange = useRef(onDirtyChange)
  dirtyChange.current = onDirtyChange
  const typed = Boolean(text.trim())
  useEffect(() => { dirtyChange.current?.(typed) }, [typed])
  useEffect(() => () => dirtyChange.current?.(false), [])
  useEffect(() => { if (open) box.current?.focus() }, [open])

  function added(updated: ElnExperiment) {
    setText('')
    setOpen(false)
    setBusy(false)
    onSaved(updated, field)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (!typed) {
      setError('Write the note first.')
      return
    }
    setBusy(true)
    setError(null)
    const before = values?.[field] ?? null
    try {
      added(await appendQuickNote(experimentId, text, field))
    } catch (err) {
      if (!(err instanceof ApiError)) {
        try {
          const current = await getExperiment(experimentId)
          if (noteArrived(before, current[field], text)) {
            added(current)
            return
          }
        } catch {
          // still offline: the text stays
        }
      }
      setError(`Note not added: ${messageOf(err)}`)
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <button type="button" className="btn-secondary touch-btn touch-note-open" onClick={() => setOpen(true)}>
        ✎ Add note{typed && ' (not added yet)'}
      </button>
    )
  }
  return (
    <form className="touch-quick-note" onSubmit={submit} aria-label="Quick note">
      <label htmlFor={`${ids}-text`}>Note (date and time are added)</label>
      <textarea id={`${ids}-text`} ref={box} rows={4} value={text} disabled={busy} onChange={(e) => setText(e.target.value)} />
      <fieldset className="touch-note-where">
        <legend>Add it at the end of</legend>
        {WHERE.map(([value, label]) => (
          <label key={value} className="touch-btn">
            <input type="radio" name={`${ids}-field`} value={value} checked={field === value} disabled={busy} onChange={() => setField(value)} />
            {label}
          </label>
        ))}
      </fieldset>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="touch-photo-actions">
        <button type="button" className="btn-secondary touch-btn" disabled={busy} onClick={() => setOpen(false)}>Close</button>
        <button type="submit" className="btn-primary touch-btn" disabled={busy}>{busy ? 'Adding…' : 'Add note'}</button>
      </div>
    </form>
  )
}
