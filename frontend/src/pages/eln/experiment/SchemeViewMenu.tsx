// The eye button of a row: how (structure or text) and where (beside, above, below the arrow, or not at all) the row
// is shown in the reaction scheme (port of abspace SchemeViewMenu.jsx)
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { defaultPlace, rowSmiles, SCHEME_DISPLAYS, SCHEME_PLACES } from '../../../eln/schemeBoard'
import type { ComponentRow } from '../../../eln/types'
import { messageOf } from './ui'

export function EyeIcon() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false">
      <path d="M1.5 12s4-7 10.5-7 10.5 7 10.5 7-4 7-10.5 7S1.5 12 1.5 12z" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinejoin="round" />
      <circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  )
}

type Spot = { right: number; top: number | 'auto'; bottom: number | 'auto'; maxHeight: number }

export default function SchemeViewMenu({ row, kind = 'component', name, onSave }: {
  row: ComponentRow
  kind?: 'component' | 'solvent' | 'condition'
  name?: string
  onSave: (payload: Record<string, unknown>) => Promise<unknown>
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ref = useRef<HTMLSpanElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [spot, setSpot] = useState<Spot | null>(null)
  useLayoutEffect(() => {
    if (!open) return undefined
    function follow() {
      const box = ref.current?.getBoundingClientRect()
      if (!box) return
      const height = menuRef.current?.offsetHeight || 260
      const right = Math.max(8, window.innerWidth - box.right)
      const above = box.top - 4 >= height + 8 || box.top > window.innerHeight - box.bottom
      const room = Math.max(120, (above ? box.top : window.innerHeight - box.bottom) - 12)
      const next: Spot = above
        ? { right, top: 'auto', bottom: window.innerHeight - box.top + 4, maxHeight: room }
        : { right, top: box.bottom + 4, bottom: 'auto', maxHeight: room }
      setSpot((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
    }
    follow()
    window.addEventListener('scroll', follow, true)
    window.addEventListener('resize', follow)
    return () => {
      window.removeEventListener('scroll', follow, true)
      window.removeEventListener('resize', follow)
    }
  }, [open])
  useEffect(() => {
    if (!open) return undefined
    const outside = (e: MouseEvent) => {
      const t = e.target as Node
      if (!ref.current?.contains(t) && !menuRef.current?.contains(t)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('keydown', esc)
    }
  }, [open])

  const places = kind === 'component' ? SCHEME_PLACES : SCHEME_PLACES.filter((p) => p.value !== 'side')
  const place = row.scheme_place ?? defaultPlace(row, kind)
  const hasStructure = Boolean(rowSmiles(row))
  const display = row.scheme_display ?? (kind === 'component' && hasStructure ? 'structure' : 'text')
  const label = name ?? row.name ?? 'row'
  const custom = row.scheme_place != null || row.scheme_display != null

  async function save(payload: Record<string, unknown>) {
    setBusy(true)
    setError(null)
    try {
      await onSave(payload)
    } catch (err) {
      setError(`Not saved: ${messageOf(err)}`)
    } finally {
      setBusy(false)
    }
  }

  const style: CSSProperties = spot
    ? { right: spot.right, top: spot.top, bottom: spot.bottom, maxHeight: spot.maxHeight, overflowY: 'auto' }
    : { visibility: 'hidden', top: 0, left: 0 }
  return (
    <span className="scheme-view-anchor" ref={ref}>
      <button type="button" className={`link-button scheme-eye${custom ? ' is-custom' : ''}${place === 'hidden' ? ' is-hidden' : ''}`}
        aria-haspopup="true" aria-expanded={open} aria-label={`In the scheme: ${label}`}
        title="How and where this row is shown in the scheme" onClick={() => setOpen(!open)}>
        <EyeIcon />
      </button>
      {open && createPortal(
        <div ref={menuRef} className="eln-floating rich-menu scheme-view-menu is-floating" role="dialog"
          aria-label={`${label} in the scheme`} style={style}>
          {kind !== 'condition' && (
            <fieldset disabled={busy}>
              <legend>Show as</legend>
              {SCHEME_DISPLAYS.map((d) => (
                <label key={d.value} className="check-line">
                  <input type="radio" name={`display-${kind}-${row.id}`} checked={display === d.value}
                    disabled={d.value === 'structure' && !hasStructure} onChange={() => void save({ scheme_display: d.value })} />
                  {d.label}
                  {d.value === 'structure' && !hasStructure && <span className="muted"> (no structure)</span>}
                </label>
              ))}
            </fieldset>
          )}
          <fieldset disabled={busy}>
            <legend>Where</legend>
            {places.map((p) => (
              <label key={p.value} className="check-line">
                <input type="radio" name={`place-${kind}-${row.id}`} checked={place === p.value}
                  onChange={() => void save({ scheme_place: p.value })} />
                {p.value === 'side' ? (row.role === 'product' ? 'Right of the arrow' : 'Left of the arrow') : p.label}
              </label>
            ))}
          </fieldset>
          {custom && (
            <button type="button" className="link-button" disabled={busy} onClick={() => void save({ scheme_display: null, scheme_place: null })}>
              Automatic
            </button>
          )}
          {error && <p className="error" role="alert">{error}</p>}
        </div>,
        document.body,
      )}
    </span>
  )
}
