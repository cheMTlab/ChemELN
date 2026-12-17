// Add a reactant (or a product) row from the inventory: text search as you type, or search by drawing; a reagent
// not in the inventory is added without a link (port of abspace ReagentSearchDialog.jsx)
import { useRef, useState } from 'react'

import { formatNumber } from '../../../eln/format'
import {
  addReagentRow, type Bottle, bottleLabel, type CompoundHit, compoundBase, locationsOf, MAX_HITS, productBase, type ProductHit,
  type ReagentBase, withBottles, withLocations,
} from '../../../eln/reagentSearch'
import { limitingByStep, limitingForStep } from '../../../eln/stoichiometry'
import Modal from '../labbook/Modal'
import { reagentApi, searchCompounds, structureProperties } from './api'
import OrderRequestDialog, { type OrderInitial } from './OrderRequestDialog'
import StructureEditor, { type StructureEditorHandle } from './StructureEditor'
import type { Row } from './types'
import { type TypedResult, useReagentSearch, withCodes } from './useReagentSearch'
import { messageOf, StructureImage } from './ui'

export default function ReagentSearchDialog({
  experimentId, experimentCode = null, group = '', components = [], newRowStep = 1, startDrawing = false, role = 'reactant',
  onAdded, onClose, onPick = null, title = null, initialSmiles = '', editorKind = 'ketcher',
}: {
  experimentId: string
  experimentCode?: string | null
  /** research group of the experiment: an order request goes to it */
  group?: string
  components?: Row[]
  newRowStep?: number
  startDrawing?: boolean
  role?: 'reactant' | 'product'
  onAdded: (row: Row) => void
  onClose: () => void
  onPick?: ((base: ReagentBase, container: { id: string | number; assign?: boolean } | null) => Promise<unknown>) | null
  title?: string | null
  initialSmiles?: string
  editorKind?: string
}) {
  const product = role === 'product'
  const what = product ? 'Product' : 'Reactant'
  const limiting = product ? null : limitingForStep(limitingByStep(components), newRowStep)
  const [query, setQuery] = useState('')
  const typed = useReagentSearch(query, experimentId, { role })
  const [drawnResult, setDrawnResult] = useState<TypedResult | null>(null)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [drawn, setDrawn] = useState<string | null>(null)
  const [assign, setAssign] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [added, setAdded] = useState<Row | null>(null)
  const [ordering, setOrdering] = useState<OrderInitial | null>(null)
  const [orderSent, setOrderSent] = useState<string | null>(null)
  const editorRef = useRef<StructureEditorHandle>(null)
  const [drawing, setDrawing] = useState(startDrawing)
  const [structureBusy, setStructureBusy] = useState(false)

  const result: TypedResult | null = query.trim() ? (typed.result ? { ...typed.result, label: null } : null) : drawnResult
  const loading = Boolean(query.trim()) && typed.loading

  function changeQuery(value: string) {
    setQuery(value)
    setDrawn(null)
    setSearchError(null)
  }

  async function handleStructureSearch() {
    if (structureBusy || !editorRef.current) return
    if (editorRef.current.isEmpty()) {
      setSearchError('Draw a structure first, or type a name.')
      return
    }
    setStructureBusy(true)
    setSearchError(null)
    setDrawn(null)
    try {
      const read = await editorRef.current.read()
      if (read.error || !read.smiles) {
        setSearchError(read.error ?? 'The drawing is empty: draw a structure.')
        return
      }
      let found = 0
      const structure = read.query ?? read.smiles
      for (const [match, label] of [['exact', 'Exact match'], ['substructure', 'Containing the structure']] as const) {
        if (match === 'exact' && read.query) continue // query atoms: no exact molecule to look for
        // a reagent: only the compounds with a usable bottle (server filter); a product: the whole inventory
        const page = await searchCompounds({ structure, match, available: !product, pageSize: MAX_HITS })
        found += page.items.length
        const usable = withCodes(product ? await withLocations(reagentApi, page.items) : await withBottles(reagentApi, page.items))
        if (usable.length) {
          setQuery('')
          setDrawnResult({ compounds: usable, products: [], found, label, typed: '' })
          if (match !== 'exact' && !read.query) setDrawn(read.smiles)
          return
        }
      }
      if (!product && !found) {
        // nothing usable: is the compound in the inventory, with no bottle to use? ("Order…" then)
        found = await searchCompounds({ structure, match: 'substructure', pageSize: 1 }).then((page) => page.total, () => 0)
      }
      setQuery('')
      setDrawnResult({ compounds: [], products: [], found, label: 'Drawn structure', typed: '' })
      if (!read.query) setDrawn(read.smiles)
    } catch (err) {
      setSearchError(`Structure search failed: ${messageOf(err)}`)
    } finally {
      setStructureBusy(false)
    }
  }

  async function addRow(base: ReagentBase, container: { id: string | number; assign?: boolean } | null = null) {
    if (busy) return
    setBusy(true)
    setError(null)
    if (onPick) {
      try {
        await onPick(base, container)
      } catch (err) {
        setError(`${what} not chosen: ${messageOf(err)}`)
      }
      setBusy(false)
      return
    }
    let outcome
    try {
      outcome = await addReagentRow(reagentApi, experimentId, { base, container, role, step: newRowStep, limiting })
    } catch (err) {
      setError(`${what} not added: ${messageOf(err)}`)
      setBusy(false)
      return
    }
    if (outcome.assignError) {
      setAdded(outcome.created as Row)
      setError(`Reactant added, but the container was not assigned to you: ${outcome.assignError}`)
      setBusy(false)
      return
    }
    setBusy(false)
    onAdded(outcome.created as Row)
  }

  const pickBottle = (hit: CompoundHit, bottle: Bottle) =>
    addRow(compoundBase(hit), { id: bottle.id, assign: Boolean(assign[String(bottle.id)]) })
  const pickProduct = (row: ProductHit) => addRow(productBase(row))
  const pickCompound = (hit: CompoundHit) => addRow(compoundBase(hit))

  async function addWithoutLink() {
    if (busy || structureBusy) return
    if (drawn) {
      setStructureBusy(true)
      setError(null)
      try {
        const info = await structureProperties(drawn)
        setStructureBusy(false)
        await addRow({ name: info.formula, smiles: info.smiles, molecular_weight: info.molecular_weight })
      } catch (err) {
        setStructureBusy(false)
        setError(`Structure not read: ${messageOf(err)}`)
      }
      return
    }
    await addRow({ name: result?.typed || query.trim() })
  }

  function openOrder() {
    setOrdering({ product_name: result?.typed || query.trim(), cas: null, notes: experimentCode ? `For the experiment ${experimentCode}` : null })
  }

  function close() {
    if (added) onAdded(added)
    else onClose()
  }

  const nothing = result && !loading && result.compounds.length === 0 && result.products.length === 0
  const typedName = result?.typed ?? ''
  const drawnUsable = Boolean(drawn) && !query.trim() && !loading
  const withoutLink = (nothing && typedName) || drawnUsable ? (
    <button type="button" className="btn-primary reagent-without-link" onClick={() => void addWithoutLink()} disabled={busy || structureBusy}>
      {drawnUsable ? 'Use the molecule without inventory link' : `Use “${typedName}” without inventory link`}
    </button>
  ) : null

  const thumb = (smiles: string | null | undefined) => (
    <span className="component-hit-thumb">{smiles ? <StructureImage smiles={smiles} size="thumb" /> : <span className="muted">—</span>}</span>
  )

  return (
    <Modal title={title ?? (product ? 'Add Product' : 'Add Reactant to Stoichiometry')} onClose={close} busy={busy} maxWidth="1180px"
      closeOnEscape={!drawing && !ordering}>
      {error && <p className="error" role="alert">{error}</p>}
      {added ? (
        <div className="modal-actions">
          <button type="button" className="btn-primary" onClick={close}>Close</button>
        </div>
      ) : (
        <>
          <div className={`component-search reagent-search${drawing ? ' with-drawing' : ''}`}>
            <div className="reagent-search-main">
              <div className="toolbar">
                <input type="search" className="search" data-autofocus aria-label="Search the inventory"
                  placeholder="Name, CAS, internal code or SMILES" value={query} onChange={(e) => changeQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !query.trim() && drawing) {
                      e.preventDefault()
                      void handleStructureSearch()
                    }
                  }} />
                {drawing ? (
                  <span className="reagent-search-actions">
                    <button type="button" className="btn-primary" onClick={() => void handleStructureSearch()} disabled={structureBusy}
                      title="Search the inventory for the molecule drawn (or press Enter in the drawing)">
                      {structureBusy ? 'Searching…' : 'Search molecule'}
                    </button>
                    {withoutLink}
                    <button type="button" className="btn-secondary" onClick={close} disabled={busy}>Cancel</button>
                  </span>
                ) : (
                  <button type="button" className="btn-secondary" onClick={() => setDrawing(true)}>Search by drawing</button>
                )}
              </div>

              {(searchError || (query.trim() && typed.error)) && <p className="error" role="alert">{searchError || typed.error}</p>}
              {loading && <p className="muted" role="status">Searching…</p>}
              {result && !loading && (
                <>
                  {result.label && <p className="muted component-hits-label">{result.label}</p>}
                  {product && result.compounds.length > 0 && (
                    <ul className="component-hits" aria-label="Inventory results">
                      {result.compounds.map((hit) => (
                        <li key={String(hit.compound.id)} className="reagent-hit">
                          {thumb(hit.compound.smiles)}
                          <span className="component-hit-main">
                            <strong>{hit.compound.name}</strong>
                            <span className="muted">
                              {[hit.compound.internal_code, (hit.locations ?? locationsOf(hit.bottles)).join(', '),
                                hit.compound.cas ? `CAS ${hit.compound.cas}` : null,
                                hit.compound.molecular_weight ? `${formatNumber(hit.compound.molecular_weight, 2)} g/mol` : null]
                                .filter(Boolean).join(' · ')}
                            </span>
                          </span>
                          <button type="button" className="btn-primary btn-small" disabled={busy}
                            aria-label={`Use ${hit.compound.name}`} onClick={() => void pickCompound(hit)}>Use</button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {!product && result.compounds.length > 0 && (
                    <ul className="component-hits" aria-label="Inventory results">
                      {result.compounds.map((hit) => (
                        <li key={String(hit.compound.id)} className="reagent-hit">
                          {thumb(hit.compound.smiles)}
                          <span className="component-hit-main">
                            <strong>{hit.compound.name}</strong>
                            <span className="muted">
                              {[hit.compound.internal_code, hit.compound.cas ? `CAS ${hit.compound.cas}` : null,
                                hit.compound.molecular_weight ? `${formatNumber(hit.compound.molecular_weight, 2)} g/mol` : null]
                                .filter(Boolean).join(' · ')}
                            </span>
                            <ul className="reagent-bottles" aria-label={`Bottles of ${hit.compound.name}`}>
                              {hit.bottles.map((bottle) => (
                                <li key={String(bottle.id)} className="reagent-bottle">
                                  <span className="reagent-bottle-info">
                                    <span className="mono">{bottleLabel(bottle)}</span>
                                    {[bottle.location_code, bottle.quantity as string | null].filter(Boolean).map((part) => ` · ${part}`)}
                                    {Boolean(bottle.held_by) && <span className="banner banner-warning banner-inline"> ⚠ In use by {String(bottle.held_by)}</span>}
                                  </span>
                                  <label>
                                    <input type="checkbox" aria-label={`Assign to me: ${bottleLabel(bottle)}`} checked={Boolean(assign[String(bottle.id)])}
                                      onChange={(e) => setAssign((prev) => ({ ...prev, [String(bottle.id)]: e.target.checked }))} />
                                    Assign to me
                                  </label>
                                  <button type="button" className="btn-primary btn-small" aria-label={`Use ${hit.compound.name} bottle ${bottleLabel(bottle)}`}
                                    disabled={busy} onClick={() => void pickBottle(hit, bottle)}>Use</button>
                                </li>
                              ))}
                            </ul>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {result.products.length > 0 && (
                    <>
                      <p className="muted component-hits-label">Products of other experiments</p>
                      <ul className="component-hits" aria-label="Products of other experiments">
                        {result.products.map((other) => (
                          <li key={String(other.component_id)} className="reagent-hit">
                            {thumb(other.smiles)}
                            <span className="component-hit-main">
                              <strong>{other.name}</strong>
                              <span className="muted">product of {other.experiment_code}</span>
                            </span>
                            <button type="button" className="btn-primary btn-small" aria-label={`Use product ${other.name} of ${other.experiment_code}`}
                              disabled={busy} onClick={() => void pickProduct(other)}>Use</button>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  {nothing && (
                    <div className="reagent-nothing muted">
                      <p style={{ margin: 0 }}>
                        {result.found > 0 && !product ? 'The inventory has this compound but no available bottle.' : 'Nothing found in the inventory.'}
                      </p>
                      <div className="button-row">
                        {typedName && !product && !onPick && group && (
                          <button type="button" className="link-button" onClick={openOrder} disabled={busy}>Order…</button>
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}
              {!result && !loading && !query.trim() && (
                <p className="muted reagent-search-hint">
                  {product
                    ? 'Type a name, a CAS or an internal code (C05-…), or draw the product: the compounds of the inventory are listed as you type.'
                    : 'Type a name, a CAS or an internal code (C05-…): the bottles you can use are listed as you type.'}
                </p>
              )}
            </div>
            {drawing && (
              <div className="structure-panel reagent-search-drawing">
                <StructureEditor ref={editorRef} mode="molecule" height={340} initial={initialSmiles || ''} editorKind={editorKind}
                  onSubmit={() => void handleStructureSearch()} />
              </div>
            )}
          </div>
          {orderSent && <p className="muted" role="status">{orderSent}</p>}
          {!drawing && (
            <div className="modal-actions">
              {withoutLink}
              <button type="button" className="btn-secondary" onClick={close} disabled={busy}>Cancel</button>
            </div>
          )}
        </>
      )}
      {ordering && (
        <OrderRequestDialog initial={ordering} group={group} onClose={() => setOrdering(null)}
          onSaved={(order) => {
            setOrdering(null)
            setOrderSent(`Order request sent: ${order.item_name} (${order.status.replace(/_/g, ' ').toLowerCase()}).`)
          }} />
      )}
    </Modal>
  )
}
