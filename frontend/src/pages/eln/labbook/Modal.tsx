// A plain modal window (as abspace shared/Modal.jsx): title, ×, Escape closes it unless busy; the first field with
// data-autofocus gets the focus.
import { type ReactNode, useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'

export default function Modal({ title, onClose, busy = false, maxWidth, closeOnEscape = true, children }: {
  title: string
  onClose: () => void
  busy?: boolean
  maxWidth?: string
  /** false: Escape does not close it (e.g. while a drawing is open inside) */
  closeOnEscape?: boolean
  children: ReactNode
}) {
  const titleId = useId()
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy && closeOnEscape) onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [busy, onClose, closeOnEscape])
  useEffect(() => {
    const first = box.current?.querySelector<HTMLElement>('[data-autofocus]')
    first?.focus()
  }, [])
  return createPortal(
    <div className="eln-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="eln-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} ref={box}
        style={maxWidth ? { maxWidth } : undefined}>
        <div className="eln-modal-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="eln-modal-close" aria-label="Close" onClick={onClose} disabled={busy}>×</button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  )
}
