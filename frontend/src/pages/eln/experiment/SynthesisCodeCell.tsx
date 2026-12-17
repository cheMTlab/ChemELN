// Product ID (synthesis code) cell of the products table (port of abspace SynthesisCodeCell.jsx). "Add to inventory"
// opens ChemELN's product registration (a new barcoded bottle of the product) instead of abspace's new-compound form.
import { useState } from 'react'
import { Link } from 'react-router-dom'

import { assignSynthesisCode, updateSynthesisCode } from './api'
import type { Row } from './types'
import { messageOf } from './ui'

type Code = NonNullable<Row['synthesis_code']>

export default function SynthesisCodeCell({ product, locked, isAuthor = false, canEditInventory = false, onChanged, onRegister }: {
  product: Row
  locked: boolean
  isAuthor?: boolean
  canEditInventory?: boolean
  onChanged: (code: Code) => void
  /** ChemELN: register the product in the inventory (a bottle with the experiment code as lot) */
  onRegister?: (product: Row) => void
}) {
  const mayRegister = canEditInventory || isAuthor || !locked
  const code = product.synthesis_code
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')

  async function run(action: () => Promise<{ id: string; code: string; compound: string | null }>) {
    if (busy) return false
    setBusy(true)
    setError(null)
    try {
      const out = await action()
      onChanged({ id: out.id, code: out.code, compound_id: out.compound ?? null })
      return true
    } catch (err) {
      setError(messageOf(err))
      return false
    } finally {
      setBusy(false)
    }
  }

  async function saveCode(current: Code) {
    const value = draft.trim()
    if (!value || value === current.code) {
      setEditing(false)
      return
    }
    if (await run(() => updateSynthesisCode(current.id, { code: value }))) setEditing(false)
  }

  function unlink(current: Code) {
    if (!window.confirm(`Unlink ${current.code} from the inventory compound?`)) return
    void run(() => updateSynthesisCode(current.id, { compound: null }))
  }

  const registered = product.registered_barcode
    ? <span className="badge badge-success" title="Registered in the inventory">{product.registered_barcode}</span> : null

  if (!code) {
    return (
      <td>
        {locked ? <span className="muted">—</span> : (
          <button type="button" className="link-button" disabled={busy} onClick={() => void run(() => assignSynthesisCode(product.id))}>
            + Assign ID
          </button>
        )}
        {registered}
        {error && <span className="inline-error" role="alert">{error}</span>}
      </td>
    )
  }

  return (
    <td className="synthesis-code-cell">
      {editing ? (
        <input type="text" className="inline-input inline-text mono" aria-label={`Product ID of ${product.name}`} maxLength={64}
          value={draft} autoFocus onChange={(e) => setDraft(e.target.value)} onBlur={() => void saveCode(code)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') setEditing(false)
          }} />
      ) : code.compound_id ? (
        <Link to={`/inventory?compound=${code.compound_id}`} className="code-badge" title="Open the compound in the inventory">{code.code}</Link>
      ) : (
        <span className="code-badge">{code.code}</span>
      )}
      {!locked && !editing && (
        <button type="button" className="link-button" aria-label={`Edit product ID ${code.code}`} title="Edit product ID"
          onClick={() => { setDraft(code.code); setEditing(true) }}>
          <span aria-hidden="true">✎</span>
        </button>
      )}
      {registered}
      <span className="synthesis-code-actions">
        {!code.compound_id && !product.registered_barcode && mayRegister && onRegister && (
          <button type="button" className="link-button" disabled={busy} onClick={() => onRegister(product)}>Add to inventory</button>
        )}
        {code.compound_id && mayRegister && (
          <button type="button" className="link-button link-secondary" disabled={busy} onClick={() => unlink(code)}>Unlink</button>
        )}
      </span>
      {error && <span className="inline-error" role="alert">{error}</span>}
    </td>
  )
}
