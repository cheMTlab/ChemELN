// Choosing the molecule of a reagent cell of a variant (abspace ReagentPicker + ReagentSearchDialog in onPick mode):
// 1. the search window: text (name, CAS, code, SMILES) listing the usable bottles and the products of other
//    experiments, or a drawn molecule (exact structure first, then those containing it); "Use … without inventory
//    link" when nothing fits;
// 2. its equivalents (those of the variant above are proposed), optionally for all the variants below.
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { SmilesImage } from '../../../components/SmilesImage'
import StructureEditorModal from '../../../components/StructureEditorModal'
import { useApp } from '../../../components/context'
import { formatNumber, parseDecimal } from '../../../eln/format'
import Modal from '../labbook/Modal'
import { analyseStructure, type BottleHit, MAX_HITS, messageOf, type ProductHit, searchBottles, searchProducts } from './api'
import type { ReagentCell, Variant } from './types'

const SEARCH_DELAY = 200

interface CompoundGroup {
  id: string
  name: string
  cas?: string
  mw?: number | null
  smiles?: string
  density?: number | null
  bottles: BottleHit[]
}

/** Bottles grouped under their compound, at most MAX_HITS compounds */
export function groupBottles(bottles: BottleHit[]): CompoundGroup[] {
  const groups = new Map<string, CompoundGroup>()
  for (const b of bottles) {
    const c = b.compound_detail
    if (!c) continue
    if (!groups.has(c.id)) groups.set(c.id, { ...c, bottles: [] })
    groups.get(c.id)!.bottles.push(b)
  }
  return [...groups.values()].slice(0, MAX_HITS)
}

/** A cell without the empty fields */
const cleanCell = (cell: Record<string, unknown>): ReagentCell =>
  Object.fromEntries(Object.entries(cell).filter(([, v]) => v !== null && v !== undefined && v !== '')) as ReagentCell

export const bottleCell = (group: CompoundGroup, bottle: BottleHit): ReagentCell => cleanCell({
  compound_id: group.id, container_id: bottle.id, name: group.name, internal_code: bottle.label_code,
  smiles: group.smiles, molecular_weight: group.mw, density: group.density,
})

export const productCell = (p: ProductHit): ReagentCell => cleanCell({
  name: p.name, internal_code: p.experiment_code, smiles: p.smiles, molecular_weight: p.molecular_weight,
})

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}

interface SearchResult {
  groups: CompoundGroup[]
  products: ProductHit[]
  label: string | null
  error: string | null
}

function ReagentSearch({ experimentId, title, initialSmiles, onPick, onClose }: {
  experimentId: string | number
  title: string
  initialSmiles: string
  onPick: (cell: ReagentCell) => void
  onClose: () => void
}) {
  const app = useApp() as ReturnType<typeof useApp> | undefined
  const editorKind = app?.config?.structure_editor ?? 'ketcher'
  const [query, setQuery] = useState('')
  const q = useDebounced(query.trim(), SEARCH_DELAY)
  const typed = useQuery({
    queryKey: ['screening-reagent-search', experimentId, q],
    enabled: q.length > 0,
    retry: false,
    queryFn: async ({ signal }): Promise<SearchResult> => {
      const [bottles, products] = await Promise.allSettled([
        searchBottles({ q }, { signal }), searchProducts(q, experimentId, { signal }),
      ])
      return {
        groups: bottles.status === 'fulfilled' ? groupBottles(bottles.value) : [],
        products: products.status === 'fulfilled' ? products.value.slice(0, MAX_HITS) : [],
        label: null,
        error: bottles.status === 'rejected' && products.status === 'rejected'
          ? `Search failed: ${messageOf(bottles.reason)}` : null,
      }
    },
  })
  const [drawnResult, setDrawnResult] = useState<SearchResult | null>(null)
  const [drawn, setDrawn] = useState<{ smiles: string; formula: string; mw: number | null } | null>(null)
  const [drawing, setDrawing] = useState(false)
  const [structureBusy, setStructureBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // What is typed wins over the last drawing searched
  const result = query.trim() ? (q === query.trim() ? typed.data ?? null : null) : drawnResult
  const loading = Boolean(query.trim()) && (typed.isFetching || q !== query.trim())

  // A drawing: exact structure first, then substructure
  async function searchDrawing(molfile: string) {
    setDrawing(false)
    setStructureBusy(true)
    setError(null)
    setDrawn(null)
    try {
      const info = await analyseStructure(molfile)
      for (const [params, label] of [
        [{ similar: info.smiles, threshold: '1' }, 'Exact match'],
        [{ substructure: info.smiles }, 'Containing the structure'],
      ] as [Record<string, string>, string][]) {
        const groups = groupBottles(await searchBottles(params))
        if (groups.length) {
          setQuery('')
          setDrawnResult({ groups, products: [], label, error: null })
          if (label !== 'Exact match') setDrawn(info)
          return
        }
      }
      setQuery('')
      setDrawnResult({ groups: [], products: [], label: 'Drawn structure', error: null })
      setDrawn(info)
    } catch (err) {
      setError(`Structure search failed: ${messageOf(err)}`)
    } finally {
      setStructureBusy(false)
    }
  }

  const nothing = result && !loading && result.groups.length === 0 && result.products.length === 0
  const typedName = query.trim()
  const drawnUsable = Boolean(drawn) && !typedName && !loading
  const withoutLink = (nothing && typedName) || drawnUsable ? (
    <button type="button" className="btn-primary reagent-without-link" disabled={structureBusy}
      onClick={() => onPick(drawnUsable && drawn
        ? cleanCell({ name: drawn.formula, smiles: drawn.smiles, molecular_weight: drawn.mw })
        : { name: typedName })}>
      {drawnUsable ? 'Use the molecule without inventory link' : `Use “${typedName}” without inventory link`}
    </button>
  ) : null

  return (
    <Modal title={title} onClose={onClose} maxWidth="900px">
      {(error || (query.trim() && result?.error)) && <p className="error" role="alert">{error || result?.error}</p>}
      <div className="toolbar reagent-search-toolbar">
        <input type="search" className="search" data-autofocus aria-label="Search the inventory"
          placeholder="Name, CAS, internal code or SMILES" value={query}
          onChange={(e) => { setQuery(e.target.value); setDrawn(null); setError(null) }} />
        <button type="button" className="btn-secondary" onClick={() => setDrawing(true)} disabled={structureBusy}
          title="Search the inventory for a molecule you draw">
          {structureBusy ? 'Searching…' : initialSmiles ? 'Edit the structure' : 'Search by drawing'}
        </button>
      </div>
      {loading && <p className="muted" role="status">Searching…</p>}
      {result && !loading && (
        <>
          {result.label && <p className="muted component-hits-label">{result.label}</p>}
          {result.groups.length > 0 && (
            <ul className="component-hits" aria-label="Inventory results">
              {result.groups.map((group) => (
                <li key={group.id} className="reagent-hit">
                  <span className="component-hit-thumb">
                    {group.smiles ? <SmilesImage smiles={group.smiles} width={72} height={52} /> : <span className="muted">—</span>}
                  </span>
                  <span className="component-hit-main">
                    <strong>{group.name}</strong>
                    <span className="muted">
                      {[group.cas && `CAS ${group.cas}`, group.mw && `${formatNumber(group.mw, 2)} g/mol`].filter(Boolean).join(' · ')}
                    </span>
                    <ul className="reagent-bottles" aria-label={`Bottles of ${group.name}`}>
                      {group.bottles.map((bottle) => {
                        const label = bottle.barcode || bottle.label_code || `#${bottle.id}`
                        return (
                          <li key={bottle.id} className="reagent-bottle">
                            <span className="reagent-bottle-info">
                              <span className="mono">{label}</span>
                              {[bottle.label_code !== label ? bottle.label_code : null, bottle.location_path,
                                bottle.amount != null && bottle.amount !== '' ? `${formatNumber(bottle.amount, 2)} ${bottle.unit ?? ''}`.trim() : null]
                                .filter(Boolean).map((part) => ` · ${part}`)}
                              {bottle.in_use_by_name && <span className="muted"> ⚠ In use by {bottle.in_use_by_name}</span>}
                            </span>
                            <button type="button" className="btn-primary btn-small"
                              aria-label={`Use ${group.name} bottle ${label}`} onClick={() => onPick(bottleCell(group, bottle))}>
                              Use
                            </button>
                          </li>
                        )
                      })}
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
                  <li key={other.component_id} className="reagent-hit">
                    <span className="component-hit-thumb">
                      {other.smiles ? <SmilesImage smiles={other.smiles} width={72} height={52} /> : <span className="muted">—</span>}
                    </span>
                    <span className="component-hit-main">
                      <strong>{other.name}</strong>
                      <span className="muted">product of {other.experiment_code}</span>
                    </span>
                    <button type="button" className="btn-primary btn-small"
                      aria-label={`Use product ${other.name} of ${other.experiment_code}`} onClick={() => onPick(productCell(other))}>
                      Use
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {nothing && <p className="muted reagent-nothing">Nothing found in the inventory.</p>}
        </>
      )}
      {!result && !loading && !query.trim() && (
        <p className="muted reagent-search-hint">
          Type a name, a CAS or an internal code: the bottles you can use are listed as you type.
        </p>
      )}
      <div className="modal-actions">
        {withoutLink}
        <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
      </div>
      {drawing && (
        <StructureEditorModal opened onClose={() => setDrawing(false)} onSubmit={searchDrawing} editorKind={editorKind}
          initialMolfile={initialSmiles || undefined} title="Search molecule" submitLabel="Search molecule" />
      )}
    </Modal>
  )
}

export interface ReagentPickerProps {
  experimentId: string | number
  column: string
  variant: Variant
  /** the equivalents proposed: the cell's own, else those of the variant above (null: 1) */
  proposedEq: number | null | undefined
  onPick: (cell: ReagentCell, below: boolean) => Promise<unknown>
  onClose: () => void
}

export default function ReagentPicker({ experimentId, column, variant, proposedEq, onPick, onClose }: ReagentPickerProps) {
  const [chosen, setChosen] = useState<ReagentCell | null>(null)
  const current = variant.reagents?.[column] ?? null
  // Change: the drawing starts from the structure of the cell (its own; the server stores the compound's SMILES)
  const startSmiles = current?.smiles || ''
  const [eq, setEq] = useState(proposedEq == null ? '1' : String(proposedEq))
  const [below, setBelow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const title = `${column} for ${variant.code}`

  async function use() {
    const equivalents = parseDecimal(eq)
    if (equivalents === null || Number.isNaN(equivalents) || equivalents < 0) {
      setError('Equivalents: not a number')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await onPick({ ...chosen, equivalents }, below)
      onClose()
    } catch (err) {
      setError(messageOf(err))
      setBusy(false)
    }
  }

  if (!chosen) {
    return <ReagentSearch experimentId={experimentId} title={title} initialSmiles={startSmiles} onPick={setChosen} onClose={onClose} />
  }
  return (
    <Modal title={title} onClose={onClose} busy={busy}>
      <form onSubmit={(e) => { e.preventDefault(); use() }}>
        <p>
          <strong>{chosen.name}</strong>
          {chosen.internal_code && <span className="mono muted"> · {chosen.internal_code}</span>}
          {' '}<button type="button" className="link-button" onClick={() => setChosen(null)}>Change</button>
        </p>
        {chosen.smiles && <div className="structure"><SmilesImage smiles={chosen.smiles} width={280} height={180} /></div>}
        <div className="form-group">
          <label>
            Equivalents (to the limiting reactant):
            <input type="text" inputMode="decimal" value={eq} data-autofocus onChange={(e) => setEq(e.target.value)} />
          </label>
        </div>
        <label className="check-line">
          <input type="checkbox" checked={below} onChange={(e) => setBelow(e.target.checked)} />
          Also in all the variants below
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy}>Use</button>
        </div>
      </form>
    </Modal>
  )
}
