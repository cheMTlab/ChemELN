// Editable rows of the stoichiometry table (port of abspace StoichiometryRows.jsx): numbers are typed in the cell,
// the linked values (mass from mmol, volume from density or molarity, equivalents from mmol, yield from the
// obtained mass) show in grey beside the fields, and everything is saved when the field is left or with Enter.
import { type HTMLAttributes, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react'

import { useTypingCell } from '../../../eln/cellSaves'
import { amountDigits, formatNumber, isBlank, parseDecimal, unitLabel, withUnit } from '../../../eln/format'
import {
  type AmountField, conversionLoses, convertMass, convertVolume, type ConvertFn, equivalentsFromMmol, MASS_UNITS, massFromYield,
  mmolFromEquivalents, recalcAmounts, tidyUnit, VOLUME_UNITS, yieldFromMass,
} from '../../../eln/stoichiometry'
import type { ComponentRow, Numeric } from '../../../eln/types'
import { rowSmiles } from '../../../eln/schemeBoard'
import ProductOutcomes from './ProductOutcomes'
import SpeciesNote from './SpeciesNote'
import type { Row } from './types'
import { messageOf } from './ui'

type Draft = Record<string, string>
type Preview = Record<string, number>
export type SaveRow = (row: Row, payload: Record<string, unknown>) => Promise<unknown>

function text(value: unknown, digits = 4): string {
  return isBlank(value) ? '' : (formatNumber(value, digits) ?? String(value))
}

/** null when empty, NaN when not a number */
const num = (value: unknown) => parseDecimal(value)

/** The values of a row as shown: the typed ones and, in grey beside them, the calculated ones */
function withPreview(draft: Draft, preview: Preview): Draft {
  return { ...draft, ...Object.fromEntries(Object.entries(preview).map(([key, value]) => [key, text(value)])) }
}

function sameNumber(a: unknown, b: unknown): boolean {
  const x = isBlank(a) ? null : Number(a)
  const y = isBlank(b) ? null : Number(b)
  if (x === null || y === null) return x === y
  return Math.abs(x - y) < 1e-9
}

/** Enter closes the field as leaving it does (its onBlur saves); without the focus (tests) it saves directly */
function commitOnEnter(commit: () => void) {
  return (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    if (document.activeElement === e.currentTarget) e.currentTarget.blur()
    else commit()
  }
}

/** Text fields with comma or point: a browser number field loses "1,5" */
function NumberInput({ label, value, onChange, onBlur, onFocus, preview, previewUnit }: {
  label: string
  value: string
  onChange: (value: string) => void
  onBlur: () => void
  onFocus: () => void
  preview?: number | null
  previewUnit?: string
}) {
  return (
    <span className="inline-cell">
      <input type="text" inputMode="decimal" className="inline-input" aria-label={label} value={value}
        onChange={(e) => onChange(e.target.value)} onBlur={onBlur} onFocus={onFocus} onKeyDown={commitOnEnter(onBlur)} />
      {preview !== undefined && preview !== null && (
        <span className="calc-preview" title="Calculated value: saved when you leave the field or press Enter">
          → {formatNumber(preview)}{previewUnit ? ` ${unitLabel(previewUnit)}` : ''}
        </span>
      )}
    </span>
  )
}

function UnitSelect({ label, value, units, onChange }: { label: string; value: string; units: string[]; onChange: (u: string) => void }) {
  return (
    <select className="inline-unit" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {!units.includes(value) && <option value={value}>{unitLabel(value)}</option>}
      {units.map((u) => <option key={u} value={u}>{unitLabel(u)}</option>)}
    </select>
  )
}

function reactantDraft(row: Row): Draft {
  return {
    molecular_weight: text(row.molecular_weight),
    equivalents: text(row.equivalents),
    mmol_value: text(row.mmol_value),
    mass_value: text(row.mass_value, amountDigits(row.mass_unit || 'mg')),
    mass_unit: row.mass_unit || 'mg',
    volume_value: text(row.volume_value, amountDigits(row.volume_unit || 'mL')),
    volume_unit: row.volume_unit || 'mL',
    purity_or_concentration: row.purity_or_concentration ?? '',
    density: text(row.density),
  }
}

const NUMBER_FIELDS: Record<string, string> = {
  molecular_weight: 'MW', equivalents: 'Equivalents', mmol_value: 'mmol', mass_value: 'Mass',
  volume_value: 'Volume', density: 'Density', actual_mass_value: 'Obtained mass', yield_percent: 'Yield',
}

const UNIT_PAIRS: [string, string, 'mass' | 'volume'][] = [['mass_value', 'mass_unit', 'mass'], ['volume_value', 'volume_unit', 'volume'],
  ['actual_mass_value', 'actual_mass_unit', 'mass']]

/** An amount saved in the unit that reads best (0.004 g → 4 mg), except a unit chosen by hand in this edit */
export function tidyAmounts(values: Record<string, unknown>, row: Record<string, unknown> = {}) {
  const out: Record<string, unknown> = { ...values }
  for (const [field, unitField, kind] of UNIT_PAIRS) {
    if (!(field in out) || !(unitField in out)) continue
    if (row[unitField] && out[unitField] !== row[unitField]) continue
    const n = num(out[field])
    if (n === null || Number.isNaN(n)) continue
    const tidy = tidyUnit(n, out[unitField] as string, kind)
    out[field] = tidy.value
    out[unitField] = tidy.unit
  }
  return out
}

/** Only the changed fields are saved; returns the error message or null */
async function saveChanges(row: Row, rawValues: Record<string, unknown>, onSave: SaveRow): Promise<string | null> {
  const values = tidyAmounts(rawValues, row)
  const payload: Record<string, unknown> = {}
  const saved = row as Record<string, unknown>
  for (const [field, value] of Object.entries(values)) {
    if (field in NUMBER_FIELDS) {
      const n = num(value)
      if (n !== null && Number.isNaN(n)) return `${NUMBER_FIELDS[field]}: not a number (use a comma or a period).`
      if (n !== null && n < 0) return `${NUMBER_FIELDS[field]}: the value cannot be negative.`
      if (n === 0 && (field === 'molecular_weight' || field === 'density')) return `${NUMBER_FIELDS[field]}: must be greater than 0.`
      if (!sameNumber(n, saved[field])) payload[field] = n
    } else {
      const v = typeof value === 'string' ? (value.trim() || null) : value
      if ((v ?? null) !== (saved[field] ?? null)) payload[field] = v
    }
  }
  if (Object.keys(payload).length === 0) return null
  try {
    await onSave(row, payload)
    return null
  } catch (err) {
    return `Not saved: ${messageOf(err)}`
  }
}

type RowProps = HTMLAttributes<HTMLTableRowElement>
type CellProps = HTMLAttributes<HTMLTableCellElement>

/**
 * A reactant (or catalyst) row. limiting: the limiting row of its step (or null). Equivalents give mmol, mass and
 * volume; mmol, mass or volume give the equivalents; everything is saved together.
 */
export function ReactantRow({
  row, index, limiting, inventory, nameCell, actions, onSave, onSetLimiting, onUnsetLimiting = null,
  rowProps = {}, handleProps = {},
}: {
  row: Row
  index: number
  limiting: ComponentRow | null
  inventory: ReactNode
  nameCell: ReactNode
  actions: ReactNode
  onSave: SaveRow
  onSetLimiting: (row: Row) => Promise<unknown>
  onUnsetLimiting?: ((row: Row) => Promise<unknown> | void) | null
  rowProps?: RowProps
  handleProps?: CellProps
}) {
  const [draft, setDraft] = useState<Draft>(() => reactantDraft(row))
  const [preview, setPreview] = useState<Preview>({})
  const [error, setError] = useState<string | null>(null)
  const [savingRole, setSavingRole] = useState(false)
  const focused = useRef<string | null>(null)
  const typedIn = useRef<string | null>(null)
  const setTyping = useTypingCell()
  const compoundDensity = (row.compound?.density ?? null) as Numeric

  // Row updated (save or batch): back to the saved values, except the field being typed in
  useEffect(() => {
    const fresh = reactantDraft(row)
    setDraft((prev) => {
      const f = focused.current
      return f && typedIn.current === f && prev[f] !== undefined ? { ...fresh, [f]: prev[f] } : fresh
    })
    setPreview({})
  }, [row])

  function amounts(values: Draft): ComponentRow {
    return {
      ...values,
      mmol_value: num(values.mmol_value),
      mass_value: num(values.mass_value),
      volume_value: num(values.volume_value),
      molecular_weight: num(values.molecular_weight),
      density: isBlank(values.density) ? compoundDensity : num(values.density),
    }
  }

  function edit(field: string, value: string) {
    typedIn.current = field
    const next = { ...draft, [field]: value }
    setDraft(next)
    setTyping(true)
    setError(null)
    let changed: AmountField = ({ mmol_value: 'mmol', mass_value: 'mass', volume_value: 'volume' } as Record<string, AmountField>)[field] ?? 'mmol'
    let base = amounts(next)
    const extra: Preview = {}
    if (field === 'equivalents' && limiting && limiting.id !== row.id) {
      const mmol = mmolFromEquivalents(num(value), limiting)
      if (mmol !== null) {
        base = { ...base, mmol_value: mmol }
        extra.mmol_value = mmol
      }
    } else if (!['mmol_value', 'mass_value', 'volume_value'].includes(field)) {
      // MW, density or purity changed: the mmol stay, mass and volume change
      if (base.mmol_value === null) changed = base.mass_value !== null ? 'mass' : 'volume'
    }
    const out: Record<string, number | null> = { ...recalcAmounts(base, changed), ...extra }
    const shown: Preview = {}
    for (const key of ['mmol_value', 'mass_value', 'volume_value']) {
      if (key === field) continue
      const v = out[key]
      if (v !== null && v !== undefined && !sameNumber(v, num(next[key]))) shown[key] = v
    }
    if (['mmol_value', 'mass_value', 'volume_value'].includes(field) && limiting && limiting.id !== row.id) {
      const eq = equivalentsFromMmol(out.mmol_value, limiting)
      if (eq !== null && !sameNumber(eq, num(next.equivalents))) shown.equivalents = eq
    }
    setPreview(shown)
  }

  async function save(values: Draft = draft, extraPreview: Preview = preview) {
    const all: Record<string, unknown> = { ...values, ...extraPreview }
    // The inventory density shown but not touched does not become the row's
    if (isBlank(all.density)) all.density = null
    setError(await saveChanges(row, all, onSave))
  }

  function blur() {
    focused.current = null
    setTyping(false)
    void save()
  }

  function changeUnit(field: string, unitField: string, unit: string, convert: ConvertFn, what: string) {
    const current = withPreview(draft, preview)
    const before = num(current[field])
    if (conversionLoses(before, current[unitField], unit, convert)) {
      setError(`${what}: ${text(before)} ${unitLabel(current[unitField])} in ${unitLabel(unit)} would be rounded away; unit not changed.`)
      return
    }
    const value = convert(before, current[unitField], unit)
    const next = { ...current, [unitField]: unit, [field]: value === null ? current[field] : text(value) }
    setDraft(next)
    setPreview({})
    void save(next, {})
  }

  const focus = (field: string) => () => {
    focused.current = field
    typedIn.current = null
  }

  async function saveFlags(payload: Record<string, unknown>) {
    setError(null)
    setSavingRole(true)
    try {
      await onSave(row, payload)
    } catch (err) {
      setError(`Not saved: ${messageOf(err)}`)
    } finally {
      setSavingRole(false)
    }
  }
  const toggleCatalyst = (checked: boolean) => saveFlags(checked
    ? { role: 'catalyst', scheme_place: 'above', scheme_display: 'text' }
    : { role: 'reactant', scheme_place: null, scheme_display: null })
  const toggleStandard = (checked: boolean) => saveFlags(checked
    ? { is_internal_standard: true, scheme_place: 'hidden' }
    : { is_internal_standard: false, scheme_place: null })
  const [label, setLabel] = useState(row.scheme_label ?? '')
  const [shownLabel, setShownLabel] = useState(row.scheme_label ?? '')
  if ((row.scheme_label ?? '') !== shownLabel) {
    setShownLabel(row.scheme_label ?? '')
    setLabel(row.scheme_label ?? '')
  }
  function saveLabel() {
    const value = label.trim()
    if (value === (row.scheme_label ?? '')) return
    void saveFlags({ scheme_label: value || null })
  }
  const catalystTitle = row.is_substrate ? 'The limiting reactant cannot be a catalyst' : undefined

  const [settingLimiting, setSettingLimiting] = useState(false)
  async function chooseLimiting() {
    setError(null)
    setSettingLimiting(true)
    try {
      await onSetLimiting(row)
    } catch (err) {
      setError(`Not saved: ${messageOf(err)}`)
    } finally {
      setSettingLimiting(false)
    }
  }

  return (
    <tr {...rowProps}>
      <td className="muted" {...handleProps}>{index + 1}</td>
      <td>
        {nameCell}
        <SpeciesNote smiles={rowSmiles(row)} />
        <div className="row-flags">
          <label className="catalyst-toggle" title={catalystTitle}>
            <input type="checkbox" aria-label={`Catalyst: ${row.name}`} checked={row.role === 'catalyst'}
              disabled={Boolean(row.is_substrate) || Boolean(row.is_internal_standard) || savingRole}
              title={row.is_internal_standard ? 'An internal standard cannot be a catalyst: untick I.S. first' : catalystTitle}
              onChange={(e) => void toggleCatalyst(e.target.checked)} />
            Catalyst
          </label>
          <label className="catalyst-toggle" title="Internal standard: not in the scheme (the eye button changes it)">
            <input type="checkbox" aria-label={`Internal standard: ${row.name}`} checked={Boolean(row.is_internal_standard)}
              disabled={savingRole || row.role === 'catalyst'}
              title={row.role === 'catalyst' ? 'A catalyst cannot be the internal standard: untick Catalyst first' : undefined}
              onChange={(e) => void toggleStandard(e.target.checked)} />
            <abbr title="Internal standard">I.S.</abbr>
          </label>
        </div>
        {row.role === 'catalyst' && (
          <input type="text" className="inline-input catalyst-label" maxLength={200} value={label}
            placeholder="Label over the arrow" aria-label={`Label over the arrow: ${row.name}`}
            title="Written over the arrow instead of the name (e.g. Pd cat., 5 mol%); empty: the name"
            onChange={(e) => setLabel(e.target.value)} onBlur={saveLabel}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
        )}
        {error && <span className="inline-error" role="alert">{error}</span>}
      </td>
      <td>{inventory}</td>
      <td className="num">
        <input type="radio" name={`limiting-step-${row.step ?? 1}`} aria-label={`Limiting: ${row.name}`}
          title={row.role === 'catalyst' ? 'A catalyst cannot be the limiting reactant'
            : 'Limiting reactant of its step (click it again to leave the step without one; the table needs one)'}
          checked={Boolean(row.is_substrate)} disabled={row.role === 'catalyst' || settingLimiting}
          onChange={() => void chooseLimiting()}
          onClick={() => { if (row.is_substrate && onUnsetLimiting && !settingLimiting) void onUnsetLimiting(row) }} />
      </td>
      <td className="num">
        <NumberInput label={`MW of ${row.name}`} value={draft.molecular_weight} onFocus={focus('molecular_weight')}
          onChange={(v) => edit('molecular_weight', v)} onBlur={blur} />
      </td>
      <td className="num" style={{ fontWeight: row.is_substrate ? 600 : 400 }}>
        <NumberInput label={`Equivalents of ${row.name}`} value={draft.equivalents} onFocus={focus('equivalents')}
          onChange={(v) => edit('equivalents', v)} onBlur={blur} preview={preview.equivalents} />
      </td>
      <td className="num">
        <NumberInput label={`mmol of ${row.name}`} value={draft.mmol_value} onFocus={focus('mmol_value')}
          onChange={(v) => edit('mmol_value', v)} onBlur={blur} preview={preview.mmol_value} previewUnit="mmol" />
      </td>
      <td className="num">
        <span className="inline-cell">
          <NumberInput label={`Mass of ${row.name}`} value={draft.mass_value} onFocus={focus('mass_value')}
            onChange={(v) => edit('mass_value', v)} onBlur={blur} preview={preview.mass_value} previewUnit={draft.mass_unit} />
          <UnitSelect label={`Mass unit of ${row.name}`} value={draft.mass_unit} units={MASS_UNITS}
            onChange={(u) => changeUnit('mass_value', 'mass_unit', u, convertMass, 'Mass')} />
        </span>
      </td>
      <td className="num">
        <span className="inline-cell">
          <NumberInput label={`Volume of ${row.name}`} value={draft.volume_value} onFocus={focus('volume_value')}
            onChange={(v) => edit('volume_value', v)} onBlur={blur} preview={preview.volume_value} previewUnit={draft.volume_unit} />
          <UnitSelect label={`Volume unit of ${row.name}`} value={draft.volume_unit} units={VOLUME_UNITS}
            onChange={(u) => changeUnit('volume_value', 'volume_unit', u, convertVolume, 'Volume')} />
        </span>
      </td>
      <td className="num">
        <span className="inline-cell">
          <input type="text" inputMode="decimal" className="inline-input" aria-label={`Density of ${row.name}`}
            placeholder={compoundDensity !== null && compoundDensity !== undefined ? formatNumber(compoundDensity) ?? '' : ''}
            value={draft.density} onFocus={focus('density')} onChange={(e) => edit('density', e.target.value)}
            onBlur={blur} onKeyDown={commitOnEnter(blur)} />
          {compoundDensity !== null && compoundDensity !== undefined && (
            <span className="info-icon" title="Density from inventory" aria-label="Density from inventory">ℹ</span>
          )}
        </span>
      </td>
      <td>
        <input type="text" className="inline-input inline-text" aria-label={`Purity or concentration of ${row.name}`}
          placeholder="98 % or 1.6 M" value={draft.purity_or_concentration} onFocus={focus('purity_or_concentration')}
          onChange={(e) => edit('purity_or_concentration', e.target.value)} onBlur={blur} onKeyDown={commitOnEnter(blur)} />
      </td>
      {actions}
    </tr>
  )
}

export function YieldBadge({ value }: { value: Numeric }) {
  return (
    <span className={`badge ${Number(value) >= 70 ? 'badge-success' : 'badge-warning'}`}>{Number(value).toFixed(1)} %</span>
  )
}

function productDraft(row: Row): Draft {
  return {
    molecular_weight: text(row.molecular_weight),
    actual_mass_value: text(row.actual_mass_value, amountDigits(row.actual_mass_unit || 'mg')),
    actual_mass_unit: row.actual_mass_unit || 'mg',
    yield_percent: isBlank(row.yield_percent) ? '' : String(Number(row.yield_percent)),
  }
}

/** A product row: MW, obtained mass and yield; the theoretical mmol are the row's, or its step's limiting ones */
export function ProductRow({
  row, index, limiting, codeCell, nameCell, inventory = null, actions, onSave, rowProps = {}, handleProps = {},
}: {
  row: Row
  index: number
  limiting: ComponentRow | null
  codeCell: ReactNode
  nameCell: ReactNode
  inventory?: ReactNode
  actions: ReactNode
  onSave: SaveRow
  rowProps?: RowProps
  handleProps?: CellProps
}) {
  const [draft, setDraft] = useState<Draft>(() => productDraft(row))
  const [preview, setPreview] = useState<Preview>({})
  const [error, setError] = useState<string | null>(null)
  const focused = useRef<string | null>(null)
  const typedIn = useRef<string | null>(null)
  const setTyping = useTypingCell()
  const theoretical = Number(row.mmol_value) > 0 ? row.mmol_value : limiting?.mmol_value ?? null

  useEffect(() => {
    const fresh = productDraft(row)
    setDraft((prev) => {
      const f = focused.current
      return f && typedIn.current === f && prev[f] !== undefined ? { ...fresh, [f]: prev[f] } : fresh
    })
    setPreview({})
  }, [row])

  function edit(field: string, value: string) {
    typedIn.current = field
    const next = { ...draft, [field]: value }
    setDraft(next)
    setTyping(true)
    setError(null)
    const mw = num(next.molecular_weight)
    if (field === 'yield_percent') {
      const mass = massFromYield(num(value), next.actual_mass_unit, mw, theoretical)
      setPreview(mass !== null && !sameNumber(mass, num(next.actual_mass_value)) ? { actual_mass_value: mass } : {})
    } else {
      const y = yieldFromMass(num(next.actual_mass_value), next.actual_mass_unit, mw, theoretical)
      setPreview(y !== null && !sameNumber(y, num(next.yield_percent)) ? { yield_percent: y } : {})
    }
  }

  async function save(values: Draft = draft, extraPreview: Preview = preview) {
    setError(await saveChanges(row, { ...values, ...extraPreview }, onSave))
  }

  function blur() {
    focused.current = null
    setTyping(false)
    void save()
  }

  function changeUnit(unit: string) {
    const current = withPreview(draft, preview)
    const before = num(current.actual_mass_value)
    if (conversionLoses(before, current.actual_mass_unit, unit, convertMass)) {
      setError(`Obtained mass: ${text(before)} ${unitLabel(current.actual_mass_unit)} in ${unitLabel(unit)} would be rounded away; unit not changed.`)
      return
    }
    const value = convertMass(before, current.actual_mass_unit, unit)
    const next = { ...current, actual_mass_unit: unit, actual_mass_value: value === null ? current.actual_mass_value : text(value) }
    setDraft(next)
    setPreview({})
    void save(next, {})
  }

  const focus = (field: string) => () => {
    focused.current = field
    typedIn.current = null
  }
  const shownYield = preview.yield_percent ?? (isBlank(draft.yield_percent) ? null : num(draft.yield_percent))

  return (
    <tr {...rowProps}>
      <td className="muted" {...handleProps}>{index + 1}</td>
      {codeCell}
      <td>
        {nameCell}
        <SpeciesNote smiles={rowSmiles(row)} />
        {error && <span className="inline-error" role="alert">{error}</span>}
      </td>
      <td>{inventory}</td>
      <td className="num">
        <NumberInput label={`MW of ${row.name}`} value={draft.molecular_weight} onFocus={focus('molecular_weight')}
          onChange={(v) => edit('molecular_weight', v)} onBlur={blur} />
      </td>
      <td className="num">{withUnit(row.mmol_value, 'mmol')}</td>
      <td className="num">{withUnit(row.mass_value, row.mass_unit || 'mg')}</td>
      <td className="num">
        <span className="inline-cell">
          <NumberInput label={`Obtained mass of ${row.name}`} value={draft.actual_mass_value}
            onFocus={focus('actual_mass_value')} onChange={(v) => edit('actual_mass_value', v)} onBlur={blur}
            preview={preview.actual_mass_value} previewUnit={draft.actual_mass_unit} />
          <UnitSelect label={`Obtained mass unit of ${row.name}`} value={draft.actual_mass_unit} units={MASS_UNITS} onChange={changeUnit} />
        </span>
      </td>
      <td className="num">
        <span className="inline-cell">
          <NumberInput label={`Yield of ${row.name}`} value={draft.yield_percent} onFocus={focus('yield_percent')}
            onChange={(v) => edit('yield_percent', v)} onBlur={blur}
            preview={preview.yield_percent !== undefined ? shownYield : undefined} previewUnit="%" />
        </span>
      </td>
      <td>
        <ProductOutcomes row={row} onSave={(outcomes) => onSave(row, { outcomes })} />
      </td>
      {actions}
    </tr>
  )
}
