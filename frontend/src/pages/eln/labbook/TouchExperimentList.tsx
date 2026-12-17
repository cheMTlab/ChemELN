// Phone and tablet: the experiments the user sees, searched by text, with Mine (the user's own, default for who
// writes experiments) or All; the most recent first (the server's order). A tap opens the experiment.
// (port of abspace TouchExperimentList.jsx)
import { IconBook2 } from '@tabler/icons-react'
import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'

import type { ExperimentSummary } from '../../../api/modules'
import { formatDate } from '../../../eln/format'
import { statusLabel } from '../../../eln/labels'
import { experimentIdOf } from '../../../eln/views'
import { messageOf, searchExperiments } from './api'
import { useElnAuth } from './context'

const PAGE_SIZE = 30
const STATE_KEY = 'eln.touchList' // search and Mine/All of this tab, kept between the list and an experiment

interface ListState {
  q: string
  mine: boolean
}

function readState(canMine: boolean, userId: string | undefined): ListState {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STATE_KEY) ?? 'null')
    if (saved && saved.user === userId) return { q: saved.q ?? '', mine: canMine && Boolean(saved.mine) }
  } catch {
    // storage unavailable or damaged: start again
  }
  return { q: '', mine: canMine }
}

function saveState(state: ListState & { user?: string }) {
  try {
    sessionStorage.setItem(STATE_KEY, JSON.stringify(state))
  } catch {
    // the choice lasts as long as the page
  }
}

export default function TouchExperimentList() {
  const { can, user } = useElnAuth()
  const canMine = can('edit_eln')
  const [state, setState] = useState(() => readState(canMine, user?.id))
  const [text, setText] = useState(state.q)
  const [items, setItems] = useState<ExperimentSummary[] | null>(null)
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [attempt, setAttempt] = useState(0) // Show more again after a failure: the same page once more
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const currentId = experimentIdOf(useLocation().pathname)

  useEffect(() => saveState({ ...state, user: user?.id }), [state, user?.id])

  useEffect(() => {
    if (text === state.q) return undefined
    const timer = setTimeout(() => setState((prev) => ({ ...prev, q: text })), 300)
    return () => clearTimeout(timer)
  }, [text, state.q])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    searchExperiments({ q: state.q, mine: state.mine, page, pageSize: PAGE_SIZE }, { signal: controller.signal })
      .then((result) => {
        setItems((prev) => (page === 1 || !prev ? result.items
          : [...prev, ...result.items.filter((e) => !prev.some((p) => p.id === e.id))]))
        setTotal(result.total)
        setLoading(false)
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        setLoading(false)
        setError(`Experiments not loaded: ${messageOf(err)}`)
      })
    return () => controller.abort()
  }, [state.q, state.mine, page, attempt])

  function choose(changes: Partial<ListState>) {
    setPage(1)
    setState((prev) => ({ ...prev, ...changes }))
  }

  return (
    <section className="touch-experiments" aria-label="Experiments">
      <h1 className="title-with-icon touch-title"><IconBook2 size={24} />Lab Book</h1>
      <form className="touch-search" role="search" onSubmit={(e) => {
        e.preventDefault()
        choose({ q: text })
        e.currentTarget.querySelector('input')?.blur()
      }}>
        <input type="search" aria-label="Search experiments" placeholder="Code, title, reagent, text…" value={text}
          enterKeyHint="search" autoComplete="off" autoCapitalize="none" onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="btn-primary touch-btn">Search</button>
      </form>
      {canMine && (
        <div className="segmented touch-segmented" role="group" aria-label="Whose experiments">
          <button type="button" className="touch-btn" aria-pressed={state.mine} onClick={() => choose({ mine: true })}>Mine</button>
          <button type="button" className="touch-btn" aria-pressed={!state.mine} onClick={() => choose({ mine: false })}>All</button>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {items === null && !error && <p className="muted">Loading…</p>}
      {items !== null && (
        <p className="muted" aria-live="polite">
          {loading && page === 1 ? 'Searching…' : `${total} ${total === 1 ? 'experiment' : 'experiments'}`}
        </p>
      )}
      {items !== null && (
        <ul className="touch-results">
          {items.map((e) => (
            <li key={e.id}>
              <Link to={`/eln/${e.id}`} className="touch-result touch-experiment"
                aria-current={String(e.id) === currentId ? 'page' : undefined}>
                <span className="touch-result-text">
                  <span className="touch-result-badges">
                    <strong>{e.code}</strong>
                    <span className={`badge badge-status-${e.status}`}>{statusLabel(e.status)}</span>
                    {e.signed && <span className="badge badge-signed">✓ Signed</span>}
                  </span>
                  <span>{e.title}</span>
                  <span className="muted">
                    {[e.created_by_name, e.started_on && formatDate(e.started_on)].filter(Boolean).join(' · ')}
                  </span>
                  {e.short_note && <span className="muted">{e.short_note}</span>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {items !== null && items.length < total && (
        <button type="button" className="btn-secondary touch-btn touch-more" disabled={loading}
          onClick={() => {
            setPage(Math.floor(items.length / PAGE_SIZE) + 1)
            setAttempt((n) => n + 1)
          }}>
          {loading ? 'Loading…' : 'Show more'}
        </button>
      )}
    </section>
  )
}
