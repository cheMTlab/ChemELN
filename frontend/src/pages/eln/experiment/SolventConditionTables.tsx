// Solvents and Reaction Conditions tables, side by side (port of abspace SolventConditionTables.jsx): rows saved
// cell by cell; volume ↔ concentration from the mmol of the step's limiting reactant; mixtures by ratio ("4:1").
import { Fragment, type HTMLAttributes, type ReactNode, useEffect, useId, useRef, useState } from 'react'

import { useCellSaves, useTypingCell } from '../../../eln/cellSaves'
import { COMMON_SOLVENTS } from '../../../eln/commonSolvents'
import { amountDigits, formatNumber, isBlank, parseDecimal, unitLabel, withUnit } from '../../../eln/format'
import { sortRows } from '../../../eln/screening'
import { legacyScreeningColumn, LegacyScreeningHead } from '../screening'
import {
  CONCENTRATION_UNITS, concentrationFromVolume, convertConcentration, limitingMmol, mixtureUpdates, ratioParts,
  ratiosFromVolumes, volumeFromConcentration,
} from '../../../eln/solventMaths'
import { conversionLoses, convertVolume, roundAmount, tidyUnit, VOLUME_UNITS } from '../../../eln/stoichiometry'
import { useRowDrag, type RowDrag } from '../../../eln/rowDrag'
import type { ComponentRow, Id } from '../../../eln/types'
import { addCondition, addSolvent, deleteCondition, deleteSolvent, setSolventLink, updateCondition, updateSolvent } from './api'
import BlurField from './BlurField'
import InventoryCell from './InventoryCell'
import LinkInventoryDialog from './LinkInventoryDialog'
import SchemeViewMenu from './SchemeViewMenu'
import type { Condition, Solvent } from './types'
import { messageOf } from './ui'

const DELETE_STYLE = { color: '#ab091e' }
const HINT_STYLE = { display: 'block', fontSize: '0.8rem' }

type Changes = Record<string, unknown>
type AnyRow = { id: string | null; step?: number | null; screening?: string | null; key?: string; [k: string]: unknown }
type DraftRow = AnyRow & { key: string; id: null; step: number }
type Props = HTMLAttributes<HTMLElement>

function numberText(value: unknown, digits = 4) {
  return isBlank(value) ? '' : (formatNumber(value, digits) ?? String(value))
}

/** Rows added and not saved yet (a draft becomes a row with its first save) */
function useDrafts(rows: AnyRow[], newRowStep: number) {
  const [drafts, setDrafts] = useState<DraftRow[]>([])
  const counter = useRef(0)
  const keys = useRef(new Map<string, string>())

  function add(extra: Partial<DraftRow> = {}) {
    counter.current += 1
    const key = `new-${counter.current}`
    setDrafts((prev) => {
      const step = extra.step ?? newRowStep ?? prev.at(-1)?.step ?? rows.at(-1)?.step ?? 1
      const last = [...rows, ...prev].filter((r) => (r.step ?? 1) === step).at(-1)
      return [...prev, { key, id: null, step, screening: last?.screening ?? null, ...extra } as DraftRow]
    })
  }
  function saved(draft: DraftRow | undefined, row: { id: string }) {
    if (!draft) return
    keys.current.set(row.id, draft.key)
    setDrafts((prev) => prev.filter((d) => d.key !== draft.key))
  }
  function discard(draft: DraftRow | undefined) {
    if (draft) setDrafts((prev) => prev.filter((d) => d.key !== draft.key))
  }
  const setLetter = (step: number, letter: string | null) => setDrafts((prev) => prev.map((d) => (d.step === step ? { ...d, screening: letter } : d)))
  const keyOf = (row: { id: string }) => keys.current.get(row.id) ?? row.id
  return { drafts, add, saved, discard, keyOf, setLetter }
}

function stepsOf(rows: AnyRow[], newRowStep: number) {
  const last = Math.max(newRowStep ?? 1, ...rows.map((r) => r.step ?? 1))
  return Array.from({ length: last }, (_, i) => i + 1)
}

interface Item<R> {
  row: R
  key: string
  draft?: DraftRow
}

function StepGroups<R extends AnyRow>({ steps, items, multiStep, colSpan, label, onAdd, renderRow, drag = null }: {
  steps: number[]
  items: Item<R>[]
  multiStep: boolean
  colSpan: number
  label: string
  onAdd: ((step: number) => void) | null
  renderRow: (item: Item<R>) => ReactNode
  drag?: RowDrag | null
}) {
  return (
    <>
      {steps.map((step) => (
        <Fragment key={step}>
          {multiStep && (
            <tr className="step-separator" {...(drag ? drag.separatorProps(step) as Props : {})}><td colSpan={colSpan}>Step {step}</td></tr>
          )}
          {items.filter((item) => (item.row.step ?? 1) === step).map(renderRow)}
          {onAdd && (
            <tr className="step-add-row">
              <td colSpan={colSpan}>
                <button type="button" className="link-button step-add" onClick={() => onAdd(step)}>
                  + Add {label}{multiStep ? ` to step ${step}` : ''}
                </button>
              </td>
            </tr>
          )}
        </Fragment>
      ))}
    </>
  )
}

function withStepTitles<R extends { id: string; step?: number | null }>(rows: R[], multiStep: boolean, colSpan: number,
  renderRow: (row: R, idx: number) => ReactNode) {
  return rows.map((row, idx) => (
    <Fragment key={row.id}>
      {multiStep && (idx === 0 || (rows[idx - 1].step ?? 1) !== (row.step ?? 1)) && (
        <tr className="step-separator"><td colSpan={colSpan}>Step {row.step ?? 1}</td></tr>
      )}
      {renderRow(row, idx)}
    </Fragment>
  ))
}

/** An empty editable table starts with one empty row (once: removing it does not bring it back) */
function useStartingDraft(locked: boolean, rows: AnyRow[], drafts: DraftRow[], add: () => void) {
  const done = useRef(false)
  useEffect(() => {
    if (done.current || locked) return
    done.current = true
    if (rows.length === 0 && drafts.length === 0) add()
  })
}

/** The saves of a row: a draft is created by its first save (once: later saves wait for the creation) */
function useRowSaver<T extends { id: string }>(row: AnyRow, create: (changes: Changes) => Promise<T>,
  update: (id: string, changes: Changes) => Promise<T>) {
  const creating = useRef<Promise<T> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { track } = useCellSaves()

  const target = (): string | Promise<T> | null => row.id ?? creating.current

  async function idOf(found: string | Promise<T>) {
    return typeof found === 'string' ? found : (await found).id
  }
  async function savedId() {
    const found = target()
    return found == null ? null : idOf(found)
  }
  function createOnce(changes: Changes) {
    const promise = create(changes)
    creating.current = promise
    promise.catch(() => {
      if (creating.current === promise) creating.current = null
    })
    return promise
  }
  async function run(action: () => Promise<unknown>, failure = 'Not saved') {
    setError(null)
    try {
      await track(action())
      return true
    } catch (err) {
      setError(`${failure}: ${messageOf(err)}`)
      return false
    }
  }
  const save = (changes: Changes) => run(async () => {
    const found = target()
    return found == null ? createOnce(changes) : update(await idOf(found), changes)
  })
  return { error, setError, save, run, target, idOf, savedId, createOnce }
}

function CellField({ label, value, onSave, className = 'inline-input inline-text', ...props }: {
  label: string
  value: string | null | undefined
  onSave: (value: string | null) => Promise<boolean>
  className?: string
  required?: boolean
  maxLength?: number
  list?: string
  placeholder?: string
  title?: string
}) {
  return <BlurField className={className} label={label} value={value} onSave={onSave} {...props} />
}

function VolumeField({ label, row, disabled, onSave, onError, derive }: {
  label: string
  row: AnyRow
  disabled?: boolean
  onSave: (changes: Changes) => Promise<boolean>
  onError: (message: string) => void
  derive?: (value: number, unit: string) => Changes
}) {
  const unit = (row.volume_unit as string) || 'mL'
  const saved = numberText(row.volume_value, amountDigits(unit))
  const [text, setText] = useState(saved)
  useEffect(() => setText(saved), [saved])
  const setTyping = useTypingCell()

  async function commit() {
    setTyping(false)
    const value = parseDecimal(text)
    let problem: string | null = null
    if (value !== null && Number.isNaN(value)) problem = 'Volume: not a number (use a comma or a period).'
    else if (value !== null && value < 0) problem = 'Volume: the value cannot be negative.'
    else if (value === (isBlank(row.volume_value) ? null : Number(row.volume_value))) problem = ''
    if (problem !== null) {
      if (problem) onError(problem)
      setText(saved)
      return
    }
    const tidy = value === null ? { value, unit } : tidyUnit(value, unit, 'volume')
    const changes = {
      volume_value: tidy.value, ...(tidy.unit !== unit ? { volume_unit: tidy.unit } : {}),
      ...(value === null || tidy.value === null ? {} : derive?.(Number(tidy.value), tidy.unit ?? unit)),
    }
    if (!(await onSave(changes))) setText(saved)
  }

  function changeUnit(next: string) {
    const value = parseDecimal(text)
    if (value !== null && Number.isFinite(value) && conversionLoses(value, unit, next, convertVolume)) {
      onError(`Volume: ${text} ${unitLabel(unit)} in ${unitLabel(next)} would be rounded away; unit not changed.`)
      return
    }
    const converted = value !== null && Number.isFinite(value) ? convertVolume(value, unit, next) : null
    void onSave(converted === null ? { volume_unit: next } : { volume_unit: next, volume_value: converted })
  }

  return (
    <span className="inline-cell">
      <input type="text" inputMode="decimal" className="inline-input" aria-label={label} value={text} disabled={disabled}
        onChange={(e) => { setText(e.target.value); setTyping(true) }} onBlur={() => void commit()}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
      <select className="inline-unit" aria-label={`${label} unit`} value={unit} disabled={disabled} onChange={(e) => changeUnit(e.target.value)}>
        {!VOLUME_UNITS.includes(unit) && <option value={unit}>{unitLabel(unit)}</option>}
        {VOLUME_UNITS.map((u) => <option key={u} value={u}>{unitLabel(u)}</option>)}
      </select>
    </span>
  )
}

function ConcentrationField({ label, row, disabled, onSave, onError, derive }: {
  label: string
  row: AnyRow
  disabled?: boolean
  onSave: (changes: Changes) => Promise<boolean>
  onError: (message: string) => void
  derive?: (value: number, unit: string) => Changes
}) {
  const saved = numberText(row.concentration_value)
  const unit = (row.concentration_unit as string) || 'M'
  const [text, setText] = useState(saved)
  useEffect(() => setText(saved), [saved])
  const setTyping = useTypingCell()

  async function commit() {
    setTyping(false)
    const value = parseDecimal(text)
    let problem: string | null = null
    if (value !== null && Number.isNaN(value)) problem = 'Concentration: not a number (use a comma or a period).'
    else if (value !== null && value < 0) problem = 'Concentration: the value cannot be negative.'
    else if (value === (isBlank(row.concentration_value) ? null : Number(row.concentration_value))) problem = ''
    if (problem !== null) {
      if (problem) onError(problem)
      setText(saved)
      return
    }
    const changes = { concentration_value: value, concentration_unit: unit, ...(value === null ? {} : derive?.(value, unit)) }
    if (!(await onSave(changes))) setText(saved)
  }

  function changeUnit(next: string) {
    const value = parseDecimal(text)
    const convert = (v: unknown, from: string | null | undefined, to: string | null | undefined) => convertConcentration(v as number, from ?? 'M', to ?? 'M')
    if (value !== null && Number.isFinite(value) && conversionLoses(value, unit, next, convert)) {
      onError(`Concentration: ${text} ${unit} in ${next} would be rounded away; unit not changed.`)
      return
    }
    const converted = value !== null && Number.isFinite(value) ? convertConcentration(value, unit, next) : null
    void onSave(converted === null ? { concentration_unit: next } : { concentration_unit: next, concentration_value: converted })
  }

  return (
    <>
      <span className="inline-cell">
        <input type="text" inputMode="decimal" className="inline-input" aria-label={label} value={text} disabled={disabled}
          onChange={(e) => { setText(e.target.value); setTyping(true) }} onBlur={() => void commit()}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
        <select className="inline-unit" aria-label={`${label} unit`} value={unit} disabled={disabled} onChange={(e) => changeUnit(e.target.value)}>
          {CONCENTRATION_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
        </select>
      </span>
      {isBlank(row.concentration_value) && Boolean(row.concentration) && (
        <span className="muted" title="Imported text">{String(row.concentration)}</span>
      )}
    </>
  )
}

function RemoveButton({ label, onClick, eye = null }: { label: string; onClick: () => void; eye?: ReactNode }) {
  return (
    <td className="row-actions">
      {eye}
      <button type="button" className="link-button" style={DELETE_STYLE} title={label} aria-label={label} onClick={onClick}>
        <span aria-hidden="true">×</span>
      </button>
    </td>
  )
}

type SaveLink = (link: { compound_id?: string | null; container_id?: string | null }, compound: { name?: string | null } | null) => Promise<unknown>

function SolventRowView({
  row, index, showScreening, limMmol, datalistId, create, update, link, remove, onOpenLink, inMixture = false,
  ratioHint = null, rowProps = {}, handleProps = {},
}: {
  row: AnyRow
  index: number
  showScreening: boolean
  limMmol: number | null
  datalistId: string
  create: (changes: Changes) => Promise<Solvent>
  update: (id: string, changes: Changes) => Promise<Solvent>
  link: (id: string, payload: Changes) => Promise<Solvent>
  remove: (id: string | null) => Promise<unknown> | undefined
  onOpenLink: (row: AnyRow, save: SaveLink) => void
  inMixture?: boolean
  ratioHint?: string | null
  rowProps?: Props
  handleProps?: Props
}) {
  const { error, setError, save: saveNow, run, target, idOf, savedId, createOnce } = useRowSaver<Solvent>(row, create, update)
  const n = index + 1
  const isNew = row.id == null

  // Values typed in a new row before its name: they wait in the row and are sent with the name
  const pendingRef = useRef<Changes>({})
  const [pending, setPending] = useState<Changes>({})
  function keepPending(changes: Changes) {
    pendingRef.current = { ...pendingRef.current, ...changes }
    setPending(pendingRef.current)
  }
  async function withPending<T>(createWith: (waiting: Changes) => Promise<T>) {
    const waiting = pendingRef.current
    pendingRef.current = {}
    try {
      return await createWith(waiting)
    } catch (err) {
      pendingRef.current = { ...waiting, ...pendingRef.current }
      throw err
    }
  }
  async function save(changes: Changes): Promise<boolean> {
    if (target() != null) return saveNow(changes)
    if (!changes.name) {
      keepPending(changes)
      return true
    }
    return withPending(async (waiting) => {
      if (await saveNow({ ...waiting, ...changes })) return true
      if (target() == null) pendingRef.current = { ...waiting, ...pendingRef.current }
      return false
    })
  }
  const shown: AnyRow = isNew ? { ...row, ...pending } : row
  const volumeUnit = (shown.volume_unit as string) || 'mL'
  const concentrationUnit = (shown.concentration_unit as string) || 'M'

  const saveLink: SaveLink = async (payload, compound) => {
    const found = target()
    if (found != null) return link(await idOf(found), payload)
    return withPending((waiting) => createOnce({ ...waiting, name: compound?.name, ...payload }))
  }

  async function handleRemove() {
    const id = await savedId().catch(() => null)
    if (id == null) return remove(null)
    if (!window.confirm(`Remove "${row.name}" from the solvents?`)) return undefined
    return run(async () => remove(id), 'Not removed')
  }

  // When the limiting mmol change, a row with a concentration (the design parameter) recomputes its volume
  const editing = useRef(false)
  const lastLimiting = useRef(limMmol)
  useEffect(() => {
    const previous = lastLimiting.current
    lastLimiting.current = limMmol
    if (previous === limMmol || isNew || inMixture || editing.current || isBlank(row.concentration_value)) return
    const volume = volumeFromConcentration(limMmol, Number(row.concentration_value), concentrationUnit, volumeUnit)
    if (volume === null || volume === (isBlank(row.volume_value) ? null : roundAmount(Number(row.volume_value), volumeUnit))) return
    void save({ volume_value: volume })
  }, [limMmol]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <tr {...rowProps} onFocus={() => { editing.current = true }} onBlur={() => { editing.current = false }}>
      <td className="muted" {...handleProps}>{n}</td>
      {showScreening && <td className="num">{row.screening}</td>}
      <td>
        <CellField label={`Solvent ${n} name`} value={row.name as string | null} required maxLength={200} list={datalistId}
          placeholder={isNew ? 'Name' : undefined} onSave={(name) => save({ name })} />
        {isNew ? (
          <button type="button" className="link-button" onClick={() => onOpenLink(row, saveLink)}>Choose from inventory</button>
        ) : (
          <InventoryCell component={row as unknown as Solvent} locked={false} onEdit={() => onOpenLink(row, saveLink)} />
        )}
        {isNew && Object.keys(pending).length > 0 && <span className="muted" style={HINT_STYLE}>Saved when you write the name</span>}
        {error && <span className="inline-error" role="alert">{error}</span>}
      </td>
      <td className="num">
        <VolumeField label={`Solvent ${n} volume`} row={shown} onSave={save} onError={setError}
          derive={(value, unit) => {
            const conc = concentrationFromVolume(limMmol, value, unit, concentrationUnit)
            return conc === null ? {} : { concentration_value: conc, concentration_unit: concentrationUnit }
          }} />
      </td>
      <td>
        <CellField label={`Solvent ${n} ratio`} value={shown.ratio as string | null} maxLength={32} className="inline-input inline-ratio"
          placeholder={ratioHint ?? undefined}
          title="Parts of this solvent in the mixture of its step (DCM 4, MeOH 1 = 4:1); 4:1 in one row fills the others"
          onSave={(ratio) => save({ ratio })} />
      </td>
      <td className="num">
        <ConcentrationField label={`Solvent ${n} concentration`} row={shown} onSave={save} onError={setError}
          derive={(value, unit) => {
            const volume = volumeFromConcentration(limMmol, value, unit, volumeUnit)
            return volume === null ? {} : { volume_value: volume }
          }} />
      </td>
      <RemoveButton label={`Remove solvent ${n}`} onClick={() => void handleRemove()}
        eye={!isNew && <SchemeViewMenu row={row as ComponentRow} kind="solvent" onSave={(view) => save(view)} />} />
    </tr>
  )
}

function ConditionRowView({ row, index, showScreening, create, update, remove, rowProps = {}, handleProps = {} }: {
  row: AnyRow
  index: number
  showScreening: boolean
  create: (changes: Changes) => Promise<Condition>
  update: (id: string, changes: Changes) => Promise<Condition>
  remove: (id: string | null) => Promise<unknown> | undefined
  rowProps?: Props
  handleProps?: Props
}) {
  const { error, save, run, savedId } = useRowSaver<Condition>(row, create, update)
  const n = index + 1

  async function handleRemove() {
    const id = await savedId().catch(() => null)
    if (id == null) return remove(null)
    if (!window.confirm(`Remove conditions row ${n}?`)) return undefined
    return run(async () => remove(id), 'Not removed')
  }

  return (
    <tr {...rowProps}>
      <td className="muted" {...handleProps}>{n}</td>
      {showScreening && <td className="num">{row.screening}</td>}
      <td className="cond-wide">
        <CellField label={`Conditions ${n} temperature`} value={row.temperature as string | null} maxLength={100}
          onSave={(temperature) => save({ temperature })} />
        {error && <span className="inline-error" role="alert">{error}</span>}
      </td>
      <td>
        <CellField label={`Conditions ${n} time`} value={row.duration as string | null} maxLength={100} onSave={(duration) => save({ duration })} />
      </td>
      <td>
        <CellField label={`Conditions ${n} others`} value={row.info as string | null} maxLength={500}
          placeholder={row.id == null ? 'e.g. 450 nm' : undefined} onSave={(info) => save({ info })} />
      </td>
      <RemoveButton label={`Remove conditions row ${n}`} onClick={() => void handleRemove()}
        eye={row.id != null && (
          <SchemeViewMenu row={row as ComponentRow} kind="condition" name={`conditions row ${n}`} onSave={(view) => save(view)} />
        )} />
    </tr>
  )
}

/** After a removal, a step left with a single variant letter loses it */
function useLetters(all: AnyRow[], setDraftLetter: (step: number, letter: string | null) => void,
  setRowLetter: (row: AnyRow, letter: string | null) => Promise<unknown>) {
  return async (removed: AnyRow) => {
    const same = (r: AnyRow) => (removed.id != null ? r.id === removed.id : r.key === removed.key)
    const removedStep = removed.step ?? 1
    const left = all.filter((r) => !same(r) && (r.step ?? 1) === removedStep && r.screening)
    if (new Set(left.map((r) => r.screening)).size !== 1) return
    setDraftLetter(removedStep, null)
    for (const row of left.filter((r) => r.id != null)) await setRowLetter(row, null)
  }
}

type Saved = (key: 'solvents' | 'conditions', row: Solvent | Condition) => void
type Removed = (key: 'solvents' | 'conditions', id: string) => void

function SolventsTable({ experimentId, solvents, limitingByStep, newRowStep, multiStep, locked, onSaved, onRemoved }: {
  experimentId: string
  solvents: Solvent[]
  limitingByStep: Record<number, ComponentRow | null>
  newRowStep: number
  multiStep: boolean
  locked: boolean
  onSaved: Saved
  onRemoved: Removed
}) {
  const rows = sortRows(solvents)
  const { drafts, add, saved, discard, keyOf, setLetter } = useDrafts(rows, newRowStep)
  useStartingDraft(locked, rows, drafts, add)
  const [linking, setLinking] = useState<{ row: AnyRow; save: SaveLink } | null>(null)
  const datalistId = useId()

  function shown(row: Solvent) {
    onSaved('solvents', row)
    return row
  }

  const latest = useRef(rows)
  latest.current = rows
  /** After a save: the other rows of a mixture follow (ratios, shared volume, one concentration) */
  async function followMixture(savedRow: Solvent, changes: Changes) {
    const step = savedRow.step ?? 1
    const stepRows = latest.current.filter((r) => (r.step ?? 1) === step && r.id !== savedRow.id)
    const place = (r: Solvent) => {
      const at = latest.current.findIndex((x) => x.id === r.id)
      return at < 0 ? Infinity : at
    }
    const ordered = [...stepRows, savedRow].sort((a, b) => place(a) - place(b))
    const updates = mixtureUpdates(ordered, savedRow.id, changes, limitingMmol(limitingByStep?.[step]))
    let last = savedRow
    for (const { id, changes: next } of updates) {
      const updated = shown(await updateSolvent(experimentId, String(id), next))
      if (id === savedRow.id) last = updated
    }
    return last
  }
  const [moveError, setMoveError] = useState<string | null>(null)
  const drag = useRowDrag(async (id: Id, target) => {
    const row = rows.find((r) => r.id === id)
    const step = target.step ?? rows.find((r) => r.id === target.id)?.step ?? 1
    if (!row || (row.step ?? 1) === step) return
    setMoveError(null)
    try {
      shown(await updateSolvent(experimentId, String(id), { step }))
    } catch (err) {
      setMoveError(`Row not moved: ${messageOf(err)}`)
    }
  }, locked || !multiStep)
  const mixedSteps = new Set(rows.filter((r) => ratioParts(r.ratio) !== null).map((r) => r.step ?? 1)
    .filter((step, _, all) => all.filter((s) => s === step).length >= 2))
  const ratioHints: Record<string, string> = Object.assign({}, ...[...new Set(rows.map((r) => r.step ?? 1))]
    .map((step) => ratiosFromVolumes(rows.filter((r) => (r.step ?? 1) === step && r.name))))

  // the limiting mmol of a mixed step changed: the mixture is recomputed from its concentration
  const limitingKey = JSON.stringify([...mixedSteps].map((step) => [step, limitingMmol(limitingByStep?.[step])]))
  const lastLimiting = useRef(limitingKey)
  useEffect(() => {
    if (lastLimiting.current === limitingKey) return
    lastLimiting.current = limitingKey
    for (const step of mixedSteps) {
      const row = rows.find((r) => (r.step ?? 1) === step && ratioParts(r.ratio) !== null && !isBlank(r.concentration_value))
      if (!row) continue
      followMixture(row, { concentration_value: Number(row.concentration_value), concentration_unit: row.concentration_unit || 'M' })
        .catch(() => {})
    }
  }, [limitingKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const all = [...rows as AnyRow[], ...drafts]
  const afterRemove = useLetters(all, setLetter, async (row, letter) => shown(await updateSolvent(experimentId, String(row.id), { screening: letter })))
  const header = <LegacyScreeningHead column={{ ...legacyScreeningColumn(rows, 'solvents'), show: true }} />
  const showScreening = rows.some((r) => r.screening) || drafts.some((d) => d.screening)

  if (locked) {
    return (
      <div>
        <h4>Solvents</h4>
        {rows.length === 0 ? (
          <p className="muted">No solvents specified.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th style={{ width: '30px' }}>#</th>
                  {showScreening && header}
                  <th>Solvent</th>
                  <th className="num">Volume</th>
                  <th>Ratio</th>
                  <th><abbr title="Concentration">Conc.</abbr></th>
                </tr>
              </thead>
              <tbody>
                {withStepTitles(rows, multiStep, 5 + (showScreening ? 1 : 0), (s, idx) => (
                  <tr key={s.id}>
                    <td className="muted">{idx + 1}</td>
                    {showScreening && <td className="num">{s.screening}</td>}
                    <td>
                      <strong>{s.name}</strong>
                      {s.compound_id && <InventoryCell component={s} locked onEdit={() => {}} />}
                    </td>
                    <td className="num">{s.volume_text || withUnit(s.volume_value, s.volume_unit)}</td>
                    <td className="muted">{s.ratio || '—'}</td>
                    <td className={isBlank(s.concentration_value) ? 'muted' : undefined}>
                      {isBlank(s.concentration_value) ? (s.concentration || '—') : withUnit(s.concentration_value, s.concentration_unit || 'M')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    )
  }

  const items: Item<AnyRow>[] = [
    ...rows.map((row) => ({ row: row as AnyRow, key: keyOf(row) })),
    ...drafts.map((draft) => ({ row: { ...draft, name: '' } as AnyRow, key: draft.key, draft })),
  ]
  return (
    <div>
      <h4>Solvents</h4>
      <datalist id={datalistId}>
        {COMMON_SOLVENTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
      </datalist>
      {items.length === 0 ? (
        <p className="muted">No solvents specified.</p>
      ) : (
        <div className="table-wrap">
          <table className="table table-inline">
            <thead>
              <tr>
                <th style={{ width: '30px' }}>#</th>
                {showScreening && header}
                <th>Solvent</th>
                <th className="num">Volume</th>
                <th>Ratio</th>
                <th><abbr title="Concentration">Conc.</abbr></th>
                <th style={{ width: '52px' }}><span className="visually-hidden">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              <StepGroups steps={stepsOf(rows, newRowStep)} items={items} multiStep={multiStep} drag={drag}
                colSpan={6 + (showScreening ? 1 : 0)} label="Solvent" onAdd={(step) => add({ step })}
                renderRow={({ row, key, draft }) => (
                  <SolventRowView
                    key={key}
                    row={row}
                    rowProps={row.id != null ? drag.rowProps(row as { id: string }) as Props : {}}
                    handleProps={row.id != null ? drag.handleProps(row as { id: string }) as Props : {}}
                    index={items.findIndex((item) => item.key === key)}
                    showScreening={showScreening}
                    limMmol={limitingMmol(limitingByStep?.[row.step ?? 1])}
                    datalistId={datalistId}
                    inMixture={mixedSteps.has(row.step ?? 1) && ratioParts(row.ratio) !== null}
                    ratioHint={row.id != null && isBlank(row.ratio) ? ratioHints[row.id] : null}
                    create={async (changes) => {
                      const created = await addSolvent(experimentId, {
                        step: row.step ?? 1, ...(row.screening ? { screening: row.screening } : {}), ...changes,
                      })
                      saved(draft, created)
                      shown(created)
                      return followMixture(created, changes)
                    }}
                    update={async (id, changes) => followMixture(shown(await updateSolvent(experimentId, id, changes)), changes)}
                    link={async (id, payload) => shown(await setSolventLink(experimentId, id, payload))}
                    remove={async (id) => {
                      if (id == null) discard(draft)
                      else {
                        await deleteSolvent(experimentId, id)
                        onRemoved('solvents', id)
                      }
                      await afterRemove(row)
                    }}
                    onOpenLink={(target, save) => setLinking({ row: target, save })}
                  />
                )} />
            </tbody>
          </table>
        </div>
      )}
      {items.length === 0 && (
        <button type="button" className="btn-secondary btn-small table-add" onClick={() => add()}>+ Add Solvent</button>
      )}
      {moveError && <p className="error" role="alert">{moveError}</p>}
      {linking && (
        <LinkInventoryDialog experimentId={experimentId} component={linking.row as unknown as Solvent}
          saveLink={linking.save} onLinked={() => setLinking(null)} onClose={() => setLinking(null)} />
      )}
    </div>
  )
}

function ConditionsTable({ experimentId, conditions, newRowStep, multiStep, locked, onSaved, onRemoved }: {
  experimentId: string
  conditions: Condition[]
  newRowStep: number
  multiStep: boolean
  locked: boolean
  onSaved: Saved
  onRemoved: Removed
}) {
  const rows = sortRows(conditions)
  const { drafts, add, saved, discard, keyOf, setLetter } = useDrafts(rows, newRowStep)
  useStartingDraft(locked, rows, drafts, add)

  function shown(row: Condition) {
    onSaved('conditions', row)
    return row
  }

  const [moveError, setMoveError] = useState<string | null>(null)
  const drag = useRowDrag(async (id: Id, target) => {
    const row = rows.find((r) => r.id === id)
    const step = target.step ?? rows.find((r) => r.id === target.id)?.step ?? 1
    if (!row || (row.step ?? 1) === step) return
    setMoveError(null)
    try {
      shown(await updateCondition(experimentId, String(id), { step }))
    } catch (err) {
      setMoveError(`Row not moved: ${messageOf(err)}`)
    }
  }, locked || !multiStep)

  const all = [...rows as AnyRow[], ...drafts]
  const afterRemove = useLetters(all, setLetter, async (row, letter) => shown(await updateCondition(experimentId, String(row.id), { screening: letter })))
  const header = <LegacyScreeningHead column={{ ...legacyScreeningColumn(rows, 'conditions'), show: true }} />
  const showScreening = rows.some((r) => r.screening) || drafts.some((d) => d.screening)

  if (locked) {
    return (
      <div>
        <h4>Reaction Conditions</h4>
        {rows.length === 0 ? (
          <p className="muted">No temperature or time conditions specified.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th style={{ width: '30px' }}>#</th>
                  {showScreening && header}
                  <th><abbr title="Temperature">Temp.</abbr></th>
                  <th>Time</th>
                  <th>Others</th>
                </tr>
              </thead>
              <tbody>
                {withStepTitles(rows, multiStep, 4 + (showScreening ? 1 : 0), (cd, idx) => (
                  <tr key={cd.id}>
                    <td className="muted">{idx + 1}</td>
                    {showScreening && <td className="num">{cd.screening}</td>}
                    <td><strong>{cd.temperature || '—'}</strong></td>
                    <td>{cd.duration || '—'}</td>
                    <td>{cd.info || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    )
  }

  const items: Item<AnyRow>[] = [
    ...rows.map((row) => ({ row: row as AnyRow, key: keyOf(row) })),
    ...drafts.map((draft) => ({ row: draft as AnyRow, key: draft.key, draft })),
  ]
  return (
    <div>
      <h4>Reaction Conditions</h4>
      {items.length === 0 ? (
        <p className="muted">No temperature or time conditions specified.</p>
      ) : (
        <div className="table-wrap">
          <table className="table table-inline">
            <thead>
              <tr>
                <th style={{ width: '30px' }}>#</th>
                {showScreening && header}
                <th><abbr title="Temperature">Temp.</abbr></th>
                <th>Time</th>
                <th title="Anything else of the conditions: wavelength of a photochemical reaction, atmosphere, pressure…">Others</th>
                <th style={{ width: '52px' }}><span className="visually-hidden">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              <StepGroups steps={stepsOf(rows, newRowStep)} items={items} multiStep={multiStep} drag={drag}
                colSpan={5 + (showScreening ? 1 : 0)} label="Condition" onAdd={(step) => add({ step })}
                renderRow={({ row, key, draft }) => (
                  <ConditionRowView
                    key={key}
                    row={row}
                    rowProps={row.id != null ? drag.rowProps(row as { id: string }) as Props : {}}
                    handleProps={row.id != null ? drag.handleProps(row as { id: string }) as Props : {}}
                    index={items.findIndex((item) => item.key === key)}
                    showScreening={showScreening}
                    create={async (changes) => {
                      const created = await addCondition(experimentId, {
                        step: row.step ?? 1, ...(row.screening ? { screening: row.screening } : {}), ...changes,
                      })
                      saved(draft, created)
                      return shown(created)
                    }}
                    update={async (id, changes) => shown(await updateCondition(experimentId, id, changes))}
                    remove={async (id) => {
                      if (id == null) discard(draft)
                      else {
                        await deleteCondition(experimentId, id)
                        onRemoved('conditions', id)
                      }
                      await afterRemove(row)
                    }}
                  />
                )} />
            </tbody>
          </table>
        </div>
      )}
      {items.length === 0 && (
        <button type="button" className="btn-secondary btn-small table-add" onClick={() => add()}>+ Add Condition</button>
      )}
      {moveError && <p className="error" role="alert">{moveError}</p>}
    </div>
  )
}

export default function SolventConditionTables({
  experimentId, solvents, conditions, multiStep, locked, onSaved, onRemoved, limitingByStep = {}, newRowStep,
}: {
  experimentId: string
  solvents: Solvent[]
  conditions: Condition[]
  multiStep: boolean
  locked: boolean
  onSaved: Saved
  onRemoved: Removed
  limitingByStep?: Record<number, ComponentRow | null>
  newRowStep: number
}) {
  return (
    <div className="two-col-grid table-pair">
      <SolventsTable experimentId={experimentId} solvents={solvents} limitingByStep={limitingByStep} newRowStep={newRowStep}
        multiStep={multiStep} locked={locked} onSaved={onSaved} onRemoved={onRemoved} />
      <ConditionsTable experimentId={experimentId} conditions={conditions} newRowStep={newRowStep} multiStep={multiStep}
        locked={locked} onSaved={onSaved} onRemoved={onRemoved} />
    </div>
  )
}
