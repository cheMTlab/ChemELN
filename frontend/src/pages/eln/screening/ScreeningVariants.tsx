// Screening (New screening): the variants of the same reaction, one row each with its code (GV-007A). Port of
// abspace ScreeningVariants.jsx, same labels, menus and messages.
// - Parameters (solvent, temperature, time…): written by hand; "↓" copies a value to the variants below and the
//   "+"/"−" under a numeric column is how much it changes in each new variant (60 °C, 65 °C…).
// - Reagents (base, catalyst, additive…): molecules from the inventory (or not) with their equivalents; mmol and mass
//   follow from the limiting reactant of the reaction table.
// - Yield and result: one pair per product when the reaction has more than one product; the best conditions write
//   theirs into the product rows (server side), so the experiment is read again when they change.
import { type ReactNode, useEffect, useRef, useState } from 'react'

import type { Experiment } from '../../../api/modules'
import { SmilesImage } from '../../../components/SmilesImage'
import { useCellSaves, useTypingCell } from '../../../eln/cellSaves'
import { formatNumber, isBlank, parseDecimal } from '../../../eln/format'
import { useElnAuth } from '../labbook/context'
import Modal from '../labbook/Modal'
import '../labbook/eln.css'
import './screening.css'
import { addVariant, deleteVariant, getExperiment, messageOf, updateExperiment, updateVariant } from './api'
import {
  amountsText, capitalize, columnKey, equivalentsRow, incrementsOf, isNumericParameter, limitingOf, outcomesOf,
  parameterPresets, REAGENT_ROLES, reagentAmounts, reagentColumnsOf, resultOf, yieldOf,
} from './logic'
import ReagentPicker from './ReagentPicker'
import ScreeningChart from './ScreeningChart'
import ScreeningExports from './ScreeningExports'
import type { ReagentCell, ScreeningComponent, ScreeningExperiment, Variant } from './types'

/** "Label ▾" with a short list of choices; closes with a click elsewhere or Escape */
function DropMenu({ label, items, onChoose, children }: {
  label: string
  items: { key: string; label: string }[]
  onChoose: (key: string) => void
  children?: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return undefined
    const outside = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('keydown', esc)
    }
  }, [open])
  return (
    <span className="rich-menu-anchor" ref={ref}>
      <button type="button" className="btn-secondary btn-small" aria-haspopup="true" aria-expanded={open}
        onClick={() => setOpen(!open)}>{label} ▾</button>
      {open && (
        <div className="rich-menu" role="menu">
          {items.map((item) => (
            <button key={item.key} type="button" role="menuitem" className="rich-menu-item"
              onClick={() => { setOpen(false); onChoose(item.key) }}>
              {item.label}
            </button>
          ))}
          {children?.(() => setOpen(false))}
        </div>
      )}
    </span>
  )
}

/** "Other…" in the parameters menu: a name written by the user */
function OtherParameter({ close, onAdd }: { close: () => void; onAdd: (name: string) => void }) {
  const [name, setName] = useState('')
  return (
    <form className="rich-menu-item other-parameter" onSubmit={(e) => {
      e.preventDefault()
      if (!name.trim()) return
      close()
      onAdd(name.trim())
    }}>
      <input type="text" value={name} maxLength={50} placeholder="Other (write it)" aria-label="Other parameter"
        onChange={(e) => setName(e.target.value)} />
      <button type="submit" className="btn-secondary btn-small" disabled={!name.trim()}>Add</button>
    </form>
  )
}

/** A text cell saved when it is left or with Enter, only if it changed; onSave rejects on error (the cell goes back) */
function Cell({ label, value, onSave, placeholder, className = 'inline-input', numeric = false }: {
  label: string
  value: string | null | undefined
  onSave: (text: string) => Promise<unknown>
  placeholder?: string
  className?: string
  numeric?: boolean
}) {
  const [text, setText] = useState(value ?? '')
  useEffect(() => setText(value ?? ''), [value])
  const setTyping = useTypingCell() // typed and not left: leaving the page asks first

  async function commit() {
    setTyping(false)
    if ((text ?? '') === (value ?? '')) return
    try {
      await onSave(text)
    } catch {
      setText(value ?? '')
    }
  }

  return (
    <input type="text" className={className} aria-label={label} value={text} placeholder={placeholder}
      inputMode={numeric ? 'decimal' : undefined}
      onChange={(e) => { setText(e.target.value); setTyping(true) }} onBlur={commit}
      onKeyDown={(e) => {
        if (e.key !== 'Enter') return
        e.preventDefault()
        e.currentTarget.blur()
      }} />
  )
}

/** "↓": the value of this cell in all the variants below */
function FillDown({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="link-button fill-down" aria-label={label} title="Copy to all the variants below"
      onClick={onClick}>↓</button>
  )
}

/** The increment saved for a size typed and the sign chosen: "+5" -> "5", "-5" stays, "5" with − -> "-5" */
export function signedIncrement(text: string, minus: boolean): string {
  const clean = text.trim().replace(/^\+/, '')
  if (!clean) return ''
  if (clean.startsWith('-')) return clean
  return minus ? `-${clean}` : clean
}

/** Under the name of a numeric parameter: how much it changes in each new variant, up (+) or down (−) */
export function IncrementControl({ column, value, onSave }: {
  column: string
  value: string
  onSave: (value: string) => Promise<unknown>
}) {
  const saved = (value ?? '').trim()
  const [negative, setNegative] = useState(saved.startsWith('-'))
  useEffect(() => { if (saved) setNegative(saved.startsWith('-')) }, [saved])
  const size = saved.replace(/^[-+]/, '')

  function flip() {
    const minus = !negative
    setNegative(minus)
    if (size) onSave(signedIncrement(size, minus)).catch(() => setNegative(!minus))
  }

  return (
    <span className="screening-step" title="How much it changes in each new variant">
      <span className="screening-signs" role="group" aria-label={`${column}: up or down in each new variant`}>
        <button type="button" className="screening-sign is-plus" aria-pressed={!negative}
          aria-label={`${column} increases in each new variant`} onClick={() => { if (negative) flip() }}>+</button>
        <button type="button" className="screening-sign is-minus" aria-pressed={negative}
          aria-label={`${column} decreases in each new variant`} onClick={() => { if (!negative) flip() }}>−</button>
      </span>
      <Cell label={`Increment of ${column}`} value={size} placeholder="0" numeric
        className="inline-input screening-increment-input"
        onSave={(text) => {
          if (text.trim().startsWith('-')) setNegative(true)
          return onSave(signedIncrement(text, negative))
        }} />
      <span className="muted screening-step-label">per variant</span>
    </span>
  )
}

/** Next to the value of "Equivalents of B": the mmol and mg (µL for a liquid) of B in that variant */
function EquivalentsAmounts({ column, value, components, limitingMmol }: {
  column: string
  value: unknown
  components: ScreeningComponent[]
  limitingMmol: number | null
}) {
  const row = equivalentsRow(column, components)
  const eq = parseDecimal(value ?? '')
  if (!row || eq === null || Number.isNaN(eq)) return null
  const density = row.density ?? row.compound?.density ?? null
  const amounts = reagentAmounts({
    equivalents: eq, molecular_weight: row.molecular_weight ? Number(row.molecular_weight) : null,
    density: density == null || density === '' ? null : Number(density),
  }, limitingMmol)
  if (!amounts) return null
  return <span className="muted screening-eq-amounts">{amountsText(amounts)}</span>
}

const asText = (value: unknown) => (isBlank(value) ? '' : String(value))

export interface ScreeningVariantsProps {
  /** the experiment detail (kind "screening"): screening_* fields, variants, components */
  experiment: Experiment | ScreeningExperiment
  /** false when signed, trashed, not the user's, printing…: every cell becomes text */
  editable: boolean
  /** something was saved that the page shows elsewhere (columns, best conditions → product rows): read it again */
  onChanged: () => void
  /** the new detail after a PATCH of the experiment (e.g. to put it in the query cache) */
  onUpdated?: (experiment: ScreeningExperiment) => void
  /** Excel / Word / PDF and the chart's Excel; default: the lab-book "export" permission of the signed-in user */
  canExport?: boolean
}

export default function ScreeningVariants({ experiment, editable, onChanged, onUpdated, canExport }: ScreeningVariantsProps) {
  const auth = useElnAuth()
  const mayExport = canExport ?? auth.can('export')
  const locked = !editable
  const [exp, setExp] = useState<ScreeningExperiment>(experiment as ScreeningExperiment)
  useEffect(() => setExp(experiment as ScreeningExperiment), [experiment])
  const propVariants = (experiment as ScreeningExperiment).variants
  const [variants, setVariants] = useState<Variant[]>(propVariants ?? [])
  useEffect(() => setVariants(propVariants ?? []), [propVariants])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [picking, setPicking] = useState<{ column: string; variant: Variant } | null>(null)
  const [charting, setCharting] = useState(false)
  const [showing, setShowing] = useState<{ title: string; name: string; smiles: string | null } | null>(null)
  const columns = exp.screening_columns ?? []
  const reagentColumns = reagentColumnsOf(exp)
  const increments = incrementsOf(exp)
  const components = exp.components ?? []
  const { limitingMmol } = limitingOf(components)
  const outcomes = outcomesOf(exp)
  const multiProduct = outcomes[0]?.product != null
  const { track } = useCellSaves()

  function replace(updated: Variant) {
    setVariants((prev) => prev.map((v) => (v.id === updated.id ? updated : v)))
  }

  // Every save of the variants and of their columns: the page waits for it (leaving it, Duplicate, Save, Print)
  async function run<T>(action: () => Promise<T>, what: string): Promise<T> {
    setError(null)
    try {
      return await track(action())
    } catch (err) {
      setError(`${what}: ${messageOf(err)}`)
      throw err
    }
  }

  async function saveExperiment(changes: Record<string, unknown>, what = 'Columns not saved') {
    const updated = await run(() => updateExperiment(exp.id, changes), what)
    setExp((prev) => ({ ...prev, ...updated }))
    onUpdated?.(updated)
    onChanged()
    return updated
  }

  // The best conditions: their yield and result are written in the product rows by the server, so the experiment
  // is read again when they are chosen or when their results change
  const saveVariant = (v: Variant, payload: Record<string, unknown>) =>
    run(() => updateVariant(exp.id, v.id, payload), 'Variant not saved').then((updated) => {
      replace(updated)
      if (updated.is_best) {
        if ('is_best' in payload) setVariants((prev) => prev.map((x) => (x.id === updated.id ? x : { ...x, is_best: false })))
        if (onUpdated) getExperiment(exp.id).then(onUpdated).catch(() => {})
        onChanged()
      }
      return updated
    })

  // A new name of a column as the server keeps it, or an error (the cell goes back): the same name (the server would
  // read the new key and the cleared old one as one and empty the column) or the name of another column
  function columnName(name: string, old: string) {
    const clean = columnKey(name)
    if (!clean) throw new Error('empty')
    if (clean === old) throw new Error('unchanged')
    const taken = [...columns, ...reagentColumns.map((c) => c.name)].filter((c) => c !== old)
    if (taken.some((c) => c.toLowerCase() === clean.toLowerCase())) {
      setError(`There is already a column “${clean}”`)
      throw new Error('duplicate')
    }
    return clean
  }

  // ---------- parameter columns ----------
  async function renameColumn(index: number, name: string) {
    const old = columns[index]
    const clean = columnName(name, old)
    const nextIncrements = { ...increments }
    if (old in nextIncrements) {
      nextIncrements[clean] = nextIncrements[old]
      delete nextIncrements[old]
    }
    await saveExperiment({ screening_columns: columns.map((c, i) => (i === index ? clean : c)), screening_increments: nextIncrements })
    // The new key last: the server applies them in order (the old one cleared, then the new one written)
    for (const v of variants) {
      if (v.parameters?.[old] != null) await saveVariant(v, { parameters: { [old]: '', [clean]: v.parameters[old] } })
    }
  }

  async function removeColumn(index: number) {
    if (!window.confirm(`Remove the column “${columns[index]}”?`)) return
    await saveExperiment({ screening_columns: columns.filter((_, i) => i !== index) }).catch(() => {})
  }

  async function addColumn(name: string) {
    const taken = new Set([...columns, ...reagentColumns.map((c) => c.name)].map((c) => c.toLowerCase()))
    if (taken.has(name.toLowerCase())) {
      setError(`There is already a column “${name}”`)
      return
    }
    try {
      await saveExperiment({ screening_columns: [...columns, name] })
    } catch {
      return // the message is shown
    }
    // "Equivalents of B": every variant starts from the equivalents of B in the reactants table
    const row = equivalentsRow(name, components)
    if (row && !isBlank(row.equivalents)) {
      for (const v of variants) {
        await saveVariant(v, { parameters: { [name]: formatNumber(row.equivalents) ?? String(row.equivalents) } }).catch(() => {})
      }
    }
  }

  const saveIncrement = (col: string, value: string) =>
    saveExperiment({ screening_increments: { ...increments, [col]: value.trim() } }, 'Increment not saved')

  async function fillDownParameter(index: number, col: string) {
    const value = variants[index].parameters?.[col] ?? ''
    for (const v of variants.slice(index + 1)) await saveVariant(v, { parameters: { [col]: value } }).catch(() => {})
  }

  // ---------- reagent columns ----------
  // "+ Add substance ▾": a reagent column of that type, named after it (Base, Base 2…)
  async function addReagentColumn(role: string) {
    const names = new Set([...columns, ...reagentColumns.map((c) => c.name)])
    let name = capitalize(role)
    for (let n = 2; names.has(name); n += 1) name = `${capitalize(role)} ${n}`
    await saveExperiment({ screening_reagents: [...reagentColumns, { name, role }] }).catch(() => {})
  }

  async function renameReagentColumn(index: number, name: string) {
    const old = reagentColumns[index]
    const clean = columnName(name, old.name)
    await saveExperiment({ screening_reagents: reagentColumns.map((c, i) => (i === index ? { ...c, name: clean } : c)) })
    // As for the parameters: the new key last
    for (const v of variants) {
      const cell = v.reagents?.[old.name]
      if (cell) await saveVariant(v, { reagents: { [old.name]: null, [clean]: cell } })
    }
  }

  async function removeReagentColumn(index: number) {
    if (!window.confirm(`Remove the reagent column “${reagentColumns[index].name}”?`)) return
    await saveExperiment({ screening_reagents: reagentColumns.filter((_, i) => i !== index) }).catch(() => {})
  }

  async function pickReagent(column: string, variant: Variant, cell: ReagentCell, below: boolean) {
    const index = variants.findIndex((v) => v.id === variant.id)
    const targets = below ? variants.slice(index) : [variant]
    for (const v of targets) await saveVariant(v, { reagents: { [column]: cell } })
  }

  async function saveEquivalents(v: Variant, column: string, text: string) {
    const eq = text.trim() === '' ? null : parseDecimal(text)
    if (eq !== null && (Number.isNaN(eq) || eq < 0)) {
      setError('Equivalents: not a number')
      throw new Error('not a number')
    }
    await saveVariant(v, { reagents: { [column]: { ...v.reagents?.[column], equivalents: eq } } })
  }

  // The label of a catalyst of a variant, shown in place of its name
  async function saveLabel(v: Variant, column: string, text: string) {
    await saveVariant(v, { reagents: { [column]: { ...v.reagents?.[column], label: text.trim() || null } } })
  }

  async function fillDownReagent(index: number, column: string) {
    const cell = variants[index].reagents?.[column] ?? null
    for (const v of variants.slice(index + 1)) await saveVariant(v, { reagents: { [column]: cell } }).catch(() => {})
  }

  // ---------- variants ----------
  async function add() {
    setBusy(true)
    try {
      const created = await run(() => addVariant(exp.id), 'Variant not added')
      setVariants((prev) => [...prev, created])
      onChanged()
    } catch {
      // the message is shown
    } finally {
      setBusy(false)
    }
  }

  async function remove(v: Variant) {
    if (!window.confirm(`Delete the variant ${v.code}?`)) return
    try {
      await run(() => deleteVariant(exp.id, v.id), 'Variant not deleted')
      setVariants((prev) => prev.filter((x) => x.id !== v.id))
      onChanged()
    } catch {
      // the message is shown
    }
  }

  function yieldSaver(v: Variant, product: ScreeningComponent | null) {
    return (value: string) => {
      const number = value.trim() === '' ? null : parseDecimal(value)
      if (number !== null && (Number.isNaN(number) || number < 0)) {
        setError('Yield: not a number')
        return Promise.reject(new Error('not a number'))
      }
      if (!product) return saveVariant(v, { yield_percent: number })
      const current = v.product_results?.[String(product.id)] ?? {}
      return saveVariant(v, { product_results: { [String(product.id)]: { ...current, yield_percent: number } } })
    }
  }

  function resultSaver(v: Variant, product: ScreeningComponent | null) {
    return (value: string) => {
      if (!product) return saveVariant(v, { result: value })
      const current = v.product_results?.[String(product.id)] ?? {}
      return saveVariant(v, { product_results: { [String(product.id)]: { ...current, result: value } } })
    }
  }

  return (
    <div className="screening-variants">
      <div className="table-block-header">
        <h4>Variants</h4>
        <div className="section-actions screening-export" role="group" aria-label="Export the screening">
          <button type="button" className="btn-secondary btn-small" onClick={() => setCharting(true)}
            disabled={variants.length === 0}>Chart…</button>
          {mayExport && <ScreeningExports experimentId={exp.id} />}
        </div>
      </div>
      {!locked && reagentColumns.length > 0 && !limitingMmol && (
        <p className="muted">Mark the limiting reactant (with its amount) in the reactants table to see the amounts of the reagents.</p>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="table-wrap">
        <table className={locked ? 'table' : 'table table-inline'} aria-label="Variants">
          <thead>
            <tr>
              <th>Code</th>
              <th className="num screening-best-head" title="The best conditions: their yield and result go into the product row and to the dashboard">
                Best conditions
              </th>
              {columns.map((col, i) => (
                <th key={`p-${col}-${i}`} className="screening-param-head">
                  {locked ? col : (
                    <>
                      <span className="screening-column">
                        <Cell label={`Name of column ${i + 1}`} value={col} className="inline-input screening-column-name"
                          onSave={(name) => renameColumn(i, name)} />
                        <button type="button" className="link-button link-secondary" aria-label={`Remove column ${col}`}
                          onClick={() => removeColumn(i)}>×</button>
                      </span>
                      {isNumericParameter(col) && (
                        <IncrementControl column={col} value={increments[col] ?? ''}
                          onSave={(value) => saveIncrement(col, value)} />
                      )}
                    </>
                  )}
                </th>
              ))}
              {reagentColumns.map((col, i) => (
                <th key={`r-${col.name}-${i}`} className="screening-reagent-head">
                  {locked ? `${col.name} (${col.role})` : (
                    <>
                      <span className="screening-column">
                        <Cell label={`Name of reagent column ${i + 1}`} value={col.name}
                          className="inline-input screening-column-name"
                          onSave={(name) => renameReagentColumn(i, name)} />
                        <button type="button" className="link-button link-secondary" aria-label={`Remove column ${col.name}`}
                          onClick={() => removeReagentColumn(i)}>×</button>
                      </span>
                      <span className="muted screening-role">{col.role} · equivalents to the limiting reactant</span>
                    </>
                  )}
                </th>
              ))}
              {outcomes.map((o, i) => (
                <th key={`y-${i}`} className="num" title={o.title ?? undefined}>{o.yieldLabel}</th>
              ))}
              {outcomes.map((o, i) => (
                <th key={`res-${i}`} title={o.title ?? undefined}>
                  {locked || multiProduct ? o.resultLabel : (
                    <Cell label="Name of the result column" value={exp.screening_result_label ?? ''}
                      placeholder="Result (ee, dr…)" className="inline-input screening-column-name"
                      onSave={(label) => saveExperiment({ screening_result_label: label.trim() || null }, 'Column not saved')} />
                  )}
                </th>
              ))}
              {!locked && <th style={{ width: '32px' }}><span className="visually-hidden">Actions</span></th>}
            </tr>
          </thead>
          <tbody>
            {variants.map((v, index) => (
              <tr key={v.id} className={v.is_best ? 'variant-best' : undefined}>
                <td className="mono nowrap"><strong>{v.code}</strong></td>
                <td className="num">
                  {locked ? (v.is_best ? '✓' : '') : (
                    <input type="radio" name={`best-${exp.id}`} checked={Boolean(v.is_best)}
                      aria-label={`Best conditions: ${v.code}`} onChange={() => { saveVariant(v, { is_best: true }).catch(() => {}) }} />
                  )}
                </td>
                {columns.map((col) => (
                  <td key={col}>
                    {locked ? (isBlank(v.parameters?.[col]) ? '—' : String(v.parameters?.[col])) : (
                      <span className="screening-cell">
                        <Cell label={`${v.code} ${col}`} value={asText(v.parameters?.[col])}
                          onSave={(value) => saveVariant(v, { parameters: { [col]: value } })} />
                        <EquivalentsAmounts column={col} value={v.parameters?.[col]} components={components}
                          limitingMmol={limitingMmol} />
                        {index < variants.length - 1 && (
                          <FillDown label={`Copy ${v.code} ${col} down`} onClick={() => fillDownParameter(index, col)} />
                        )}
                      </span>
                    )}
                  </td>
                ))}
                {reagentColumns.map((col) => {
                  const cell = v.reagents?.[col.name] ?? null
                  const amounts = reagentAmounts(cell, limitingMmol)
                  return (
                    <td key={col.name} className="screening-reagent-cell">
                      {cell ? (
                        <span className="screening-reagent">
                          {/* a click on the name (or label) shows the structure */}
                          <button type="button" className="link-button screening-reagent-name"
                            title={cell.label ? `${cell.label}: ${cell.name}` : cell.name ?? undefined}
                            onClick={() => setShowing({ title: cell.label || cell.name || '', name: cell.name ?? '', smiles: cell.smiles ?? null })}>
                            <strong>{cell.label || cell.name}</strong>
                          </button>
                          {cell.internal_code && <span className="mono muted"> · {cell.internal_code}</span>}
                          {cell.location_code && <span className="mono muted"> · {cell.location_code}</span>}
                        </span>
                      ) : (locked && '—')}
                      {cell && (
                        <span className="screening-reagent-amounts">
                          {locked ? (isBlank(cell.equivalents) ? '' : ` ${formatNumber(cell.equivalents)} eq`) : (
                            <>
                              <Cell label={`${v.code} ${col.name} equivalents`} numeric value={asText(cell.equivalents)}
                                className="inline-input screening-eq" onSave={(text) => saveEquivalents(v, col.name, text)} /> eq
                            </>
                          )}
                          {amounts && <span className="muted">{' · '}{amountsText(amounts)}</span>}
                        </span>
                      )}
                      {cell && col.role === 'catalyst' && !locked && (
                        <Cell label={`${v.code} ${col.name} label`} value={cell.label ?? ''} placeholder="Label (e.g. Pd cat.)"
                          className="inline-input screening-label" onSave={(text) => saveLabel(v, col.name, text)} />
                      )}
                      {!locked && (
                        <span className="screening-cell">
                          <button type="button" className="link-button" onClick={() => setPicking({ column: col.name, variant: v })}
                            aria-label={`Choose ${col.name} for ${v.code}`}>
                            {cell ? 'Change' : 'Choose…'}
                          </button>
                          {cell && index < variants.length - 1 && (
                            <FillDown label={`Copy ${v.code} ${col.name} down`} onClick={() => fillDownReagent(index, col.name)} />
                          )}
                        </span>
                      )}
                    </td>
                  )
                })}
                {outcomes.map((o, i) => (
                  <td key={`y-${i}`} className="num">
                    {locked ? (isBlank(yieldOf(v, o.product)) ? '—' : formatNumber(yieldOf(v, o.product), 1)) : (
                      <Cell label={`${v.code} ${o.yieldLabel}`} numeric value={asText(yieldOf(v, o.product))}
                        onSave={yieldSaver(v, o.product)} />
                    )}
                  </td>
                ))}
                {outcomes.map((o, i) => (
                  <td key={`res-${i}`}>
                    {locked ? (isBlank(resultOf(v, o.product)) ? '—' : resultOf(v, o.product)) : (
                      <Cell label={`${v.code} ${o.resultLabel}`} value={resultOf(v, o.product) ?? ''}
                        onSave={resultSaver(v, o.product)} />
                    )}
                  </td>
                ))}
                {!locked && (
                  <td>
                    <button type="button" className="link-button" style={{ color: '#ab091e' }}
                      aria-label={`Delete variant ${v.code}`} onClick={() => remove(v)}>×</button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!locked && (
        <div className="table-add-row">
          <button type="button" className="btn-secondary btn-small table-add" onClick={add} disabled={busy}>
            + Add variant
          </button>
          <DropMenu label="+ Add parameter"
            items={parameterPresets(components).filter((p) => !columns.some((c) => c.toLowerCase() === p.name.toLowerCase()))
              .map((p) => ({ key: p.name, label: p.name }))}
            onChoose={addColumn}>
            {(close) => <OtherParameter close={close} onAdd={addColumn} />}
          </DropMenu>
          <DropMenu label="+ Add substance" items={REAGENT_ROLES.map((r) => ({ key: r, label: capitalize(r) }))}
            onChoose={addReagentColumn} />
        </div>
      )}
      {showing && (
        <Modal title={showing.title} onClose={() => setShowing(null)} maxWidth="520px">
          {showing.title !== showing.name && <p className="muted" style={{ marginTop: 0 }}>{showing.name}</p>}
          {showing.smiles
            ? <div className="structure"><SmilesImage smiles={showing.smiles} width={420} height={260} /></div>
            : <p className="muted">No structure: the reagent was written by name.</p>}
        </Modal>
      )}
      {picking && (
        <ReagentPicker
          experimentId={exp.id}
          column={picking.column}
          variant={picking.variant}
          proposedEq={(() => {
            const index = variants.findIndex((x) => x.id === picking.variant.id)
            const own = picking.variant.reagents?.[picking.column]?.equivalents
            return own ?? variants[index - 1]?.reagents?.[picking.column]?.equivalents ?? null
          })()}
          onPick={(cell, below) => pickReagent(picking.column, picking.variant, cell, below)}
          onClose={() => setPicking(null)}
        />
      )}
      {charting && (
        <ScreeningChart exp={exp} variants={variants} outcomes={outcomes} canExport={mayExport} onClose={() => setCharting(false)} />
      )}
    </div>
  )
}
