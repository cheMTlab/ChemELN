// Link a row to a compound (and optionally a bottle) of the inventory (port of abspace LinkInventoryDialog.jsx)
import { type FormEvent, useEffect, useState } from 'react'

import { formatNumber } from '../../../eln/format'
import type { Bottle } from '../../../eln/reagentSearch'
import Modal from '../labbook/Modal'
import { getCompound, type InventoryCompound, searchCompounds, setComponentLink } from './api'
import type { LinkedCompound, Row, Solvent } from './types'
import { messageOf } from './ui'

const MW_TOLERANCE = 0.5

type Compoundish = InventoryCompound | LinkedCompound
type Link = { compound_id?: string | null; container_id?: string | null }

function mwDiffers(compound: Compoundish, component: { molecular_weight?: unknown }) {
  const a = Number(compound.molecular_weight)
  const b = Number(component.molecular_weight)
  return a > 0 && b > 0 && Math.abs(a - b) > MW_TOLERANCE
}

const containerLabel = (ct: Bottle) =>
  [ct.barcode || `#${ct.id}`, ct.location_code, ct.quantity as string | null].filter(Boolean).join(' · ')

interface Search {
  q: string
  structure?: string
  match?: 'exact' | 'substructure'
}

export default function LinkInventoryDialog({ experimentId, component, onLinked, onClose, saveLink }: {
  experimentId: string
  component: Row | Solvent
  onLinked: (saved: Row & Solvent) => void
  onClose: () => void
  /** solvents: their own link request */
  saveLink?: (link: Link, compound: Compoundish | null) => Promise<unknown>
}) {
  const smiles = component.smiles ?? ''
  const generic = smiles.includes('*')
  const ownSmiles = smiles || component.compound?.smiles || ''
  const name = component.name ?? ''
  const [mode, setMode] = useState(ownSmiles ? 'smiles' : 'name')
  const [query, setQuery] = useState(ownSmiles && !generic ? ownSmiles : generic ? '' : name)
  const [search, setSearch] = useState<Search>(generic ? { q: '', structure: smiles, match: 'substructure' }
    : ownSmiles ? { q: '', structure: ownSmiles, match: 'exact' } : { q: name })
  const [matchLabel, setMatchLabel] = useState<string | null>(null)
  const [results, setResults] = useState<Compoundish[] | null>(null)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [selected, setSelected] = useState<Compoundish | null>(component.compound ?? null)
  const [containers, setContainers] = useState<Bottle[]>([])
  const [containerId, setContainerId] = useState(component.container_id ? String(component.container_id) : '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const source = 'source' in component ? (component as Row).source : null
  const isLinked = Boolean(component.compound_id || component.container_id || source)

  useEffect(() => {
    if (!search.q.trim() && !search.structure) {
      setResults([])
      return undefined
    }
    const controller = new AbortController()
    const signal = controller.signal
    setResults(null)
    setSearchError(null)
    setMatchLabel(null)
    const run = async () => {
      if (!search.structure) return (await searchCompounds({ q: search.q, pageSize: 20 }, { signal })).items
      if (search.match === 'exact') {
        const exact = await searchCompounds({ structure: search.structure, match: 'exact', pageSize: 20 }, { signal })
        if (exact.items.length) {
          setMatchLabel('Same structure')
          return exact.items
        }
      }
      setMatchLabel('Containing the structure')
      return (await searchCompounds({ structure: search.structure, match: 'substructure', pageSize: 20 }, { signal })).items
    }
    run()
      .then((items) => setResults(items))
      .catch((err) => {
        if ((err as Error).name === 'AbortError') return
        setSearchError(`Search failed: ${messageOf(err)}`)
        setResults([])
      })
    return () => controller.abort()
  }, [search])

  const selectedId = selected?.id
  useEffect(() => {
    setContainers([])
    if (!selectedId) return undefined
    const controller = new AbortController()
    getCompound(String(selectedId), { signal: controller.signal })
      .then((detail) => setContainers(detail.containers.filter((b) => b.status !== 'empty')))
      .catch(() => {}) // without bottles the compound is linked anyway
    return () => controller.abort()
  }, [selectedId])

  function handleSearch(e: FormEvent) {
    e.preventDefault()
    const text = query.trim()
    if (mode === 'smiles' && text) setSearch({ q: '', structure: text, match: text.includes('*') ? 'substructure' : 'exact' })
    else setSearch({ q: query })
  }

  function choose(compound: Compoundish) {
    setSelected(compound)
    setContainerId('')
  }

  async function save(link: Link) {
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      const saved = await (saveLink ? saveLink(link, selected) : setComponentLink(experimentId, component.id, link))
      onLinked(saved as Row & Solvent)
    } catch (err) {
      setError(`Link not saved: ${messageOf(err)}`)
      setSaving(false)
    }
  }

  const options = results ?? []
  const shown = selected && !options.some((c) => c.id === selected.id) ? [selected, ...options] : options

  return (
    <Modal title={`Link to inventory: ${name || 'new row'}`} onClose={onClose} busy={saving} maxWidth="680px">
      {error && <p className="error" role="alert">{error}</p>}
      <p className="muted" style={{ marginTop: 0 }}>
        {component.molecular_weight ? `Reactant MW: ${formatNumber(component.molecular_weight, 2)} g/mol. ` : ''}
        {search.structure
          ? 'Compounds of the inventory with the drawn structure (R any group, X a halogen); or search by name, CAS or internal code.'
          : 'Search by name, CAS or internal code.'}
      </p>
      <form onSubmit={handleSearch} className="toolbar">
        <select aria-label="Search by" value={mode} onChange={(e) => setMode(e.target.value)}>
          <option value="smiles">SMILES</option>
          <option value="name">Name, CAS, code</option>
        </select>
        <input type="search" className={`search${mode === 'smiles' ? ' mono' : ''}`} aria-label="Search the inventory"
          placeholder={mode === 'smiles' ? 'SMILES of the structure' : 'Name, CAS or internal code'} data-autofocus
          value={query} onChange={(e) => setQuery(e.target.value)} />
        <button type="submit" className="btn-secondary">Search</button>
      </form>
      {searchError && <p className="error" role="alert">{searchError}</p>}
      {search.structure && matchLabel && results !== null && <p className="muted component-hits-label">{matchLabel}</p>}
      {results === null ? (
        <p className="muted">Searching…</p>
      ) : shown.length === 0 ? (
        (search.q.trim() || search.structure) && <p className="muted">No compound found: try another name, the CAS or the internal code.</p>
      ) : (
        <fieldset className="subform link-results">
          <legend>Compound</legend>
          {shown.map((c) => (
            <label key={String(c.id)} className="link-option">
              <input type="radio" name="compound" checked={selected?.id === c.id} onChange={() => choose(c)} />
              <span className="mono">{c.internal_code ?? '—'}</span>
              <span className="link-option-name">{c.name}</span>
              {typeof c.cas === 'string' && c.cas && <span className="mono muted">{c.cas}</span>}
              {Boolean(c.molecular_weight) && <span className="muted">MW {formatNumber(c.molecular_weight, 2)}</span>}
              {mwDiffers(c, component as { molecular_weight?: unknown }) && <span className="badge badge-warning">Different MW</span>}
            </label>
          ))}
        </fieldset>
      )}
      {selected && containers.length > 0 && (
        <div className="form-row">
          <label>
            Container (optional):
            <select value={containerId} onChange={(e) => setContainerId(e.target.value)}>
              <option value="">No specific container</option>
              {containers.map((ct) => <option key={String(ct.id)} value={String(ct.id)}>{containerLabel(ct)}</option>)}
            </select>
          </label>
        </div>
      )}
      <div className="modal-actions">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
        {isLinked && <button type="button" className="btn-secondary" onClick={() => void save({})} disabled={saving}>Unlink</button>}
        <button type="button" className="btn-primary" disabled={saving || !selected}
          onClick={() => selected && void save({ compound_id: String(selected.id), container_id: containerId || null })}>
          {saving ? 'Saving…' : 'Link'}
        </button>
      </div>
    </Modal>
  )
}
