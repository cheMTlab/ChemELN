// The open experiments as tabs above the experiment page (port of abspace OpenExperimentTabs.jsx)
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'

import { experimentIdOf } from '../../../eln/views'
import { searchExperiments } from './api'
import type { CurrentExperiment } from './context'

// Opening a ninth experiment closes the tab used least recently
export const MAX_OPEN_TABS = 8

export interface OpenTab {
  id: string
  code: string
  title: string
  usedAt?: number
}

const storageKey = (userId: string | undefined) => `eln.openExperiments.${userId}`

function readTabs(userId: string | undefined): OpenTab[] {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey(userId)) ?? 'null')
    return Array.isArray(stored)
      ? stored.filter((tab) => (typeof tab?.id === 'string' || Number.isInteger(tab?.id)) && tab.code).map((tab) => ({ ...tab, id: String(tab.id) }))
      : []
  } catch {
    return []
  }
}

function storeTabs(userId: string | undefined, tabs: OpenTab[]) {
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(tabs))
  } catch {
    // Browser storage unavailable: the tabs last until the page is reloaded
  }
}

// The open experiments of this user on this computer: each one opened in the detail page joins the tabs
// (or refreshes its code and title), the least recently used goes beyond MAX_OPEN_TABS
export function useOpenExperiments(current: CurrentExperiment | null, userId: string | undefined) {
  const [tabs, setTabs] = useState<OpenTab[]>(() => readTabs(userId))
  const loadedFor = useRef(userId)
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs

  useEffect(() => {
    if (loadedFor.current === userId) return
    loadedFor.current = userId
    setTabs(readTabs(userId))
  }, [userId])

  const id = current?.id
  const code = current?.code
  const title = current?.title
  useEffect(() => {
    if (id == null || !code) return
    setTabs((prev) => {
      const tab = { id, code, title: title ?? '', usedAt: Date.now() }
      let next = prev.some((t) => t.id === id) ? prev.map((t) => (t.id === id ? tab : t)) : [...prev, tab]
      while (next.length > MAX_OPEN_TABS) {
        const oldest = next.filter((t) => t.id !== id).reduce((a, b) => ((a.usedAt ?? 0) <= (b.usedAt ?? 0) ? a : b))
        next = next.filter((t) => t !== oldest)
      }
      storeTabs(userId, next)
      return next
    })
  }, [id, code, title, userId])

  const close = useCallback((tabId: string) => {
    setTabs((prev) => {
      const next = prev.filter((t) => t.id !== tabId)
      storeTabs(userId, next)
      return next
    })
  }, [userId])

  // A draft deleted for good: its tab goes, and the tabs of the later drafts of its lab book take the codes the
  // server gave them (each one moved down a number)
  const draftDeleted = useCallback(async (tabId: string | null, notebookCode: string | null | undefined) => {
    if (tabId != null) close(tabId)
    if (!notebookCode || !tabsRef.current.some((t) => t.id !== tabId && t.code.startsWith(`${notebookCode}-`))) return
    let page
    try {
      page = await searchExperiments({ notebook: notebookCode, status: 'draft', pageSize: 200 })
    } catch {
      return // the codes are refreshed when the tab is opened
    }
    const fresh = new Map(page.items.map((exp) => [String(exp.id), exp]))
    setTabs((prev) => {
      const next = prev.map((t) => {
        const exp = fresh.get(t.id)
        return exp ? { ...t, code: exp.code, title: exp.title ?? '' } : t
      })
      storeTabs(userId, next)
      return next
    })
  }, [close, userId])

  return { tabs, close, draftDeleted }
}

// Strip of the open experiments above the experiment page; "+" goes to the dashboard, to choose another experiment
// to open. Closing the tab on screen moves to its neighbour (or the dashboard); the tab goes only once the page has
// changed, so a navigation stopped for unsaved changes keeps it.
export default function OpenExperimentTabs({ tabs, onClose }: { tabs: OpenTab[]; onClose: (id: string) => void }) {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const activeId = experimentIdOf(pathname)
  const closing = useRef<{ id: string; target: string | null } | null>(null)

  useEffect(() => {
    const pending = closing.current
    if (!pending) return
    closing.current = null
    if (activeId === pending.target) onClose(pending.id)
  }, [activeId]) // eslint-disable-line react-hooks/exhaustive-deps

  if (activeId == null) return null

  function close(tab: OpenTab) {
    if (tab.id !== activeId) {
      onClose(tab.id)
      return
    }
    const index = tabs.findIndex((t) => t.id === tab.id)
    const neighbour = tabs[index + 1] ?? tabs[index - 1] ?? null
    closing.current = { id: tab.id, target: neighbour?.id ?? null }
    navigate(neighbour ? `/eln/${neighbour.id}` : '/eln')
  }

  return (
    <nav className="eln-open-tabs" aria-label="Open experiments">
      <ul>
        {tabs.map((tab) => {
          const active = tab.id === activeId
          return (
            <li key={tab.id} className={active ? 'active' : undefined}>
              <Link to={`/eln/${tab.id}`} aria-current={active ? 'page' : undefined} title={tab.title || undefined}>
                {tab.code}
              </Link>
              <button type="button" className="eln-open-close" onClick={() => close(tab)}
                aria-label={`Close ${tab.code}`} title="Close">
                ×
              </button>
            </li>
          )
        })}
        <li className="eln-open-new">
          <button type="button" onClick={() => navigate('/eln')}
            aria-label="Open an experiment" title="Choose another experiment in the dashboard">
            +
          </button>
        </li>
      </ul>
    </nav>
  )
}
