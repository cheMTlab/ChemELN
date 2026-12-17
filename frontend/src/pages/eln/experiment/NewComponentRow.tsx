// The row ready to type at the bottom of the reactants and products tables (port of NewComponentRow of abspace
// ExperimentDetailPage.jsx): what is typed is searched in the inventory as you type; a bottle (or a product of
// another experiment) chosen from the list makes the row linked to it; Enter on nothing chosen, or leaving the field,
// creates a row with that name only; "or draw it…" opens the search by structure.
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import {
  type Bottle, bottleLabel, type CompoundHit, compoundBase, productBase, type ProductHit, type ReagentBase, suggestionsPlace,
  type SuggestionsPlace,
} from '../../../eln/reagentSearch'
import { useReagentSearch } from './useReagentSearch'
import { messageOf, StructureImage } from './ui'

interface Option {
  key: string
  group: string
  hit?: CompoundHit
  bottle?: Bottle
  product?: ProductHit
  smiles: string | null | undefined
  title: string
  detail: string
}

export default function NewComponentRow({ index, columns, label, experimentId, onAdd, onPick, onDraw, role = 'reactant' }: {
  index: number
  columns: number
  label: string
  experimentId: string
  onAdd: (name: string) => Promise<unknown>
  onPick?: (base: ReagentBase, container?: { id: string | number; assign: boolean } | null) => Promise<unknown>
  onDraw?: () => void
  role?: 'reactant' | 'product'
}) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [place, setPlace] = useState<SuggestionsPlace | null>(null)
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const { result, loading } = useReagentSearch(open ? name : '', experimentId, { role })

  const options: Option[] = result && role === 'product' ? result.compounds.map((hit) => ({
    key: `c${hit.compound.id}`, group: 'Inventory', hit, smiles: hit.compound.smiles, title: hit.compound.name ?? '',
    detail: [hit.compound.internal_code, ...(hit.locations ?? [])].filter(Boolean).join(' · '),
  })) : result ? [
    ...result.compounds.flatMap((hit) => hit.bottles.map((bottle) => ({
      key: `b${bottle.id}`, group: 'Inventory', hit, bottle, smiles: hit.compound.smiles, title: hit.compound.name ?? '',
      detail: [hit.compound.internal_code, bottleLabel(bottle), bottle.location_code, bottle.quantity as string | null,
        bottle.held_by ? `in use by ${String(bottle.held_by)}` : null].filter(Boolean).join(' · '),
    }))),
    ...result.products.map((product) => ({
      key: `p${product.component_id}`, group: 'Products of other experiments', product, smiles: product.smiles,
      title: product.name ?? '', detail: `product of ${product.experiment_code}`,
    })),
  ] : []
  const shown = Boolean(open && name.trim() && (options.length > 0 || loading))

  useLayoutEffect(() => {
    if (!shown) return undefined
    function follow() {
      const next = suggestionsPlace(inputRef.current?.getBoundingClientRect(), window.innerWidth, window.innerHeight)
      setPlace((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
    }
    follow()
    window.addEventListener('scroll', follow, true)
    window.addEventListener('resize', follow)
    return () => {
      window.removeEventListener('scroll', follow, true)
      window.removeEventListener('resize', follow)
    }
  }, [shown])

  useEffect(() => {
    if (!shown || active < 0) return
    listRef.current?.querySelector(`[id="${listId}-${active}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [shown, active, listId])

  useEffect(() => {
    if (!shown) return undefined
    function outside(e: MouseEvent) {
      const t = e.target as Node
      if (!inputRef.current?.contains(t) && !listRef.current?.contains(t)) setOpen(false)
    }
    document.addEventListener('mousedown', outside)
    return () => document.removeEventListener('mousedown', outside)
  }, [shown])

  async function run(action: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await action()
      setName('')
      setOpen(false)
      setActive(-1)
    } catch (err) {
      setError(`Not added: ${messageOf(err)}`)
    } finally {
      setBusy(false)
    }
  }

  function submit() {
    const value = name.trim()
    if (!value) return undefined
    return run(() => onAdd(value))
  }

  function pick(option: Option) {
    if (!onPick) return undefined
    return run(() => (option.product
      ? onPick(productBase(option.product))
      : option.bottle && option.hit ? onPick(compoundBase(option.hit), { id: option.bottle.id, assign: false })
        : onPick(compoundBase(option.hit!), null)))
  }

  let lastGroup: string | null = null
  return (
    <tr className="new-row">
      <td className="muted">{index + 1}</td>
      <td colSpan={columns - 1}>
        <span className="new-row-search">
          <input ref={inputRef} type="text" className="inline-input new-row-input" maxLength={300} value={name} disabled={busy}
            placeholder={`New ${label}: type to search the inventory, or a name and Enter`}
            aria-label={`New ${label} name`} aria-autocomplete="list" aria-controls={shown ? listId : undefined}
            aria-activedescendant={shown && active >= 0 ? `${listId}-${active}` : undefined}
            onChange={(e) => { setName(e.target.value); setOpen(true); setActive(-1) }}
            onBlur={() => { setOpen(false); void submit() }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' && options.length) {
                e.preventDefault()
                setOpen(true)
                setActive((i) => (i + 1) % options.length)
              } else if (e.key === 'ArrowUp' && options.length) {
                e.preventDefault()
                setActive((i) => (i <= 0 ? options.length - 1 : i - 1))
              } else if (e.key === 'Escape' && shown) {
                e.stopPropagation()
                setOpen(false)
              } else if (e.key === 'Enter') {
                e.preventDefault()
                if (shown && active >= 0 && options[active]) void pick(options[active])
                else void submit()
              }
            }} />
          {shown && createPortal(
            <ul ref={listRef} className="new-row-suggestions" id={listId} role="listbox" aria-label={`Suggestions for the new ${label}`}
              onMouseDown={(e) => e.preventDefault()}
              style={place ? {
                left: `${place.left}px`, width: `${place.width}px`, maxHeight: `${place.maxHeight}px`,
                ...(place.bottom !== undefined ? { bottom: `${place.bottom}px` } : { top: `${place.top}px` }),
              } : { visibility: 'hidden' }}>
              {loading && options.length === 0 && <li className="group" role="presentation">Searching…</li>}
              {options.map((option, i) => {
                const head = option.group !== lastGroup ? option.group : null
                lastGroup = option.group
                return (
                  <Fragment key={option.key}>
                    {head && <li className="group" role="presentation">{head}</li>}
                    <li id={`${listId}-${i}`} role="option" aria-selected={i === active}
                      onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setActive(i)} onClick={() => void pick(option)}>
                      <span className="thumb">{option.smiles ? <StructureImage smiles={option.smiles} size="thumb" /> : null}</span>
                      <span className="main">
                        <strong>{option.title}</strong>
                        <span className="muted">{option.detail}</span>
                      </span>
                    </li>
                  </Fragment>
                )
              })}
            </ul>,
            document.body,
          )}
        </span>
        {onDraw && (
          <button type="button" className="link-button new-row-draw" onClick={onDraw}
            title={`Draw the structure of the ${label}: it is searched in the inventory`}>
            or draw it…
          </button>
        )}
        {error && <span className="error checkout-error" role="alert">{error}</span>}
      </td>
    </tr>
  )
}
