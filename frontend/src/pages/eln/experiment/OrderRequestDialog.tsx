// "Order…" of the reagent search: a purchase request for a reagent the inventory does not have (abspace
// OrderRequestDialog, on ChemELN's orders: POST /api/orders/, sent to the group's approval as the Orders page does)
import { type FormEvent, useState } from 'react'

import { post } from '../../../api/client'
import Modal from '../labbook/Modal'
import { messageOf } from './ui'

export interface OrderInitial {
  product_name: string
  cas?: string | null
  notes?: string | null
}

export default function OrderRequestDialog({ initial, group, onClose, onSaved }: {
  initial: OrderInitial
  group: string
  onClose: () => void
  onSaved: (order: { item_name: string; status: string }) => void
}) {
  const [name, setName] = useState(initial.product_name)
  const [cas, setCas] = useState(initial.cas ?? '')
  const [notes, setNotes] = useState(initial.notes ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!name.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      const order = await post<{ id: string; item_name: string; status: string }>('/api/orders/', {
        group, item_name: name.trim(), cas: cas.trim(), justification: notes.trim(), quantity: 1,
      })
      try {
        const sent = await post<{ status: string }>(`/api/orders/${order.id}/transition/`, { action: 'submit' })
        order.status = sent.status
      } catch {
        // kept as a draft request: it can be sent from Orders
      }
      onSaved(order)
    } catch (err) {
      setError(messageOf(err))
      setBusy(false)
    }
  }

  return (
    <Modal title={`Order: ${name || initial.product_name}`} onClose={onClose} busy={busy}>
      {error && <p className="error" role="alert">{error}</p>}
      <form onSubmit={submit} className="labbook-form">
        <div className="form-group"><label>Product<input type="text" value={name} onChange={(e) => setName(e.target.value)} required data-autofocus /></label></div>
        <div className="form-group"><label>CAS<input type="text" value={cas} onChange={(e) => setCas(e.target.value)} /></label></div>
        <div className="form-group"><label>Notes<input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} /></label></div>
        <div className="modal-actions">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy || !name.trim()}>{busy ? 'Sending…' : 'Send request'}</button>
        </div>
      </form>
    </Modal>
  )
}
