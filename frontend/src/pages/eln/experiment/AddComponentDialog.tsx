// ✎ of a stoichiometry row: edit name, step, MW, equivalents, purity or molarity, density, amounts, lot and supplier,
// with the calculation from a reference reactant (port of the edit mode of abspace AddComponentDialog.jsx; rows are
// added through ReagentSearchDialog and the row ready to type, so the old add mode is not ported).
import { type FormEvent, useState } from 'react'

import { emptyToNull, formatNumber, isBlank, parseDecimal, toNumberOrNull, unitLabel } from '../../../eln/format'
import Modal from '../labbook/Modal'
import { calculateStoichiometry, updateComponent } from './api'
import OrderRequestDialog, { type OrderInitial } from './OrderRequestDialog'
import type { Row } from './types'
import { messageOf } from './ui'

interface Form {
  name: string
  is_substrate: boolean
  step: string
  molecular_weight: string
  equivalents: string
  form: 'neat' | 'solution'
  purity: string
  density: string
  molarity: string
  mmol_value: string
  mass_value: string
  mass_unit: string
  volume_value: string
  volume_unit: string
  actual_mass_value: string
  actual_mass_unit: string
  source_lot_number: string
  source_supplier: string
}

const text = (value: unknown) => (isBlank(value) ? '' : String(value))

function concentrationFields(raw: string | null | undefined): Pick<Form, 'form' | 'purity' | 'molarity'> {
  const value = (raw ?? '').trim()
  const match = value.match(/^(\d+(?:[.,]\d+)?)\s*(%|M)$/)
  if (!match) return { form: 'neat', purity: value ? '' : '100', molarity: '' }
  return match[2] === 'M' ? { form: 'solution', purity: '100', molarity: match[1] } : { form: 'neat', purity: match[1], molarity: '' }
}

function formFromComponent(c: Row): Form {
  return {
    ...concentrationFields(c.purity_or_concentration),
    name: c.name ?? '',
    is_substrate: Boolean(c.is_substrate),
    step: String(c.step ?? 1),
    molecular_weight: text(c.molecular_weight),
    equivalents: text(c.equivalents),
    density: text(c.density),
    mmol_value: text(c.mmol_value),
    mass_value: text(c.mass_value),
    mass_unit: c.mass_unit || 'mg',
    volume_value: text(c.volume_value),
    volume_unit: c.volume_unit || 'mL',
    actual_mass_value: text(c.actual_mass_value),
    actual_mass_unit: c.actual_mass_unit || 'mg',
    source_lot_number: c.source_lot_number ?? '',
    source_supplier: c.source_supplier ?? '',
  }
}

const MASS_TO_MG: Record<string, number> = { mg: 1, g: 1000, kg: 1_000_000, ug: 0.001, 'µg': 0.001 }

function massInMg(component: { mass_value?: unknown; mass_unit?: string | null }) {
  const value = Number(component.mass_value)
  const factor = MASS_TO_MG[component.mass_unit ?? 'mg']
  return value > 0 && factor ? value * factor : null
}
const hasReferenceAmount = (c: Row) => Number(c.mmol_value) > 0 || (massInMg(c) !== null && Number(c.molecular_weight) > 0)
const referenceEquivalents = (c: Row) => (Number(c.equivalents) > 0 ? Number(c.equivalents) : 1)
function referenceLabel(c: Row, showStep: boolean) {
  const amount = Number(c.mmol_value) > 0 ? `${formatNumber(c.mmol_value)} mmol` : `${formatNumber(massInMg(c))} mg`
  const parts = [c.name, amount, `${formatNumber(referenceEquivalents(c))} equiv`]
  if (c.is_substrate) parts.push('limiting')
  if (showStep) parts.push(`step ${c.step ?? 1}`)
  return parts.join(' · ')
}

function checkNumber(raw: string, label: string, { min = 0, exclusive = false }: { min?: number; exclusive?: boolean } = {}) {
  if (isBlank(raw)) return null
  const value = parseDecimal(raw)
  if (value === null || !Number.isFinite(value)) return `${label}: not a number (use a comma or a point for decimals).`
  if (exclusive ? value <= min : value < min) return `${label} must be ${exclusive ? 'greater than' : 'at least'} ${min}.`
  return null
}

export default function AddComponentDialog({ experimentId, experimentCode = null, group = '', components, component, onSaved, onClose }: {
  experimentId: string
  experimentCode?: string | null
  group?: string
  components: Row[]
  component: Row
  onSaved: (row: Row) => void
  onClose: () => void
}) {
  const [initialForm] = useState(() => formFromComponent(component))
  const [form, setForm] = useState(initialForm)
  const isProduct = component.role === 'product'
  const mwOptional = isBlank(component.molecular_weight)
  const unreadConcentration = !isBlank(component.purity_or_concentration) && initialForm.purity === ''
  const [concentrationTouched, setConcentrationTouched] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [calcLoading, setCalcLoading] = useState(false)
  const [calcError, setCalcError] = useState<string | null>(null)
  const [ordering, setOrdering] = useState<OrderInitial | null>(null)
  const [orderSent, setOrderSent] = useState<string | null>(null)

  const references = components.filter((c) => c.role === 'reactant' && hasReferenceAmount(c) && c.id !== component.id)
  const showStep = new Set(components.map((c) => c.step ?? 1)).size > 1
  const [referenceId, setReferenceId] = useState(() => {
    const preferred = references.find((c) => c.is_substrate) ?? references[0]
    return preferred ? String(preferred.id) : ''
  })
  const reference = references.find((c) => String(c.id) === referenceId)
  const isSolution = !isProduct && form.form === 'solution'

  function set(changes: Partial<Form>) {
    setForm((prev) => ({ ...prev, ...changes }))
    if (['form', 'purity', 'molarity'].some((key) => key in changes)) setConcentrationTouched(true)
  }

  function readConcentration(): { value?: number; error?: string } {
    if (isSolution) {
      const molarity = toNumberOrNull(form.molarity)
      if (!(molarity !== null && molarity > 0)) return { error: 'Enter the solution molarity (mol/L, greater than 0).' }
      return { value: molarity }
    }
    const purity = isBlank(form.purity) ? 100 : parseDecimal(form.purity)
    if (!(purity !== null && purity > 0 && purity <= 100)) return { error: 'Purity must be greater than 0 and at most 100 %.' }
    return { value: purity }
  }

  async function handleCalculate() {
    if (calcLoading) return
    setCalcError(null)
    if (!reference) {
      setCalcError('No reactant with a known amount to use as reference: enter mmol, mass and volume by hand.')
      return
    }
    const targetMw = toNumberOrNull(form.molecular_weight)
    if (!(targetMw !== null && targetMw > 0)) {
      setCalcError('Enter the molecular weight (MW) of the component.')
      return
    }
    const equivalents = isBlank(form.equivalents) ? 1 : parseDecimal(form.equivalents)
    if (!(equivalents !== null && equivalents > 0)) {
      setCalcError('Equivalents must be greater than 0.')
      return
    }
    if (!isProduct && !concentrationTouched && unreadConcentration) {
      setCalcError(`Saved purity "${component.purity_or_concentration}": enter purity or molarity to calculate.`)
      return
    }
    const concentration = isProduct ? { value: 100 } : readConcentration()
    if (concentration.error) {
      setCalcError(concentration.error)
      return
    }
    const density = isSolution || isProduct ? null : toNumberOrNull(form.density)
    if (!isSolution && !isProduct && !isBlank(form.density) && !(density !== null && density > 0)) {
      setCalcError('Density must be greater than 0.')
      return
    }
    const payload: Record<string, unknown> = { target_mw: targetMw, equivalents, limiting_equivalents: referenceEquivalents(reference) }
    if (Number(reference.mmol_value) > 0) payload.limiting_mmol = Number(reference.mmol_value)
    else {
      payload.limiting_mass_mg = massInMg(reference)
      payload.limiting_mw = Number(reference.molecular_weight)
    }
    if (isSolution) payload.molarity = concentration.value
    else {
      payload.purity_percent = concentration.value
      if (density !== null) payload.density = density
    }
    setCalcLoading(true)
    try {
      const res = await calculateStoichiometry(payload)
      set({
        mmol_value: String(res.mmol),
        mass_value: isSolution ? '' : String(res.mass_mg ?? ''),
        volume_value: !isProduct && res.volume_mL !== null && res.volume_mL !== undefined ? String(res.volume_mL) : '',
        mass_unit: 'mg',
        volume_unit: 'mL',
      })
    } catch (err) {
      setCalcError(`Calculation failed: ${messageOf(err)}`)
    } finally {
      setCalcLoading(false)
    }
  }

  const theoretical = massInMg({ mass_value: toNumberOrNull(form.mass_value), mass_unit: form.mass_unit })
  const obtainedValue = toNumberOrNull(form.actual_mass_value)
  const obtainedFactor = MASS_TO_MG[form.actual_mass_unit ?? 'mg']
  const obtained = obtainedValue !== null && obtainedValue >= 0 && obtainedFactor ? obtainedValue * obtainedFactor : null
  const massesChanged = (['mass_value', 'mass_unit', 'actual_mass_value', 'actual_mass_unit'] as const).some((key) => form[key] !== initialForm[key])
  const yieldPercent = !isProduct ? null
    : !massesChanged ? (isBlank(component.yield_percent) ? null : Number(component.yield_percent))
      : theoretical !== null && obtained !== null ? Math.round((obtained / theoretical) * 1000) / 10 : null

  function validate() {
    if (!form.name.trim()) return isProduct ? 'Enter the product name.' : 'Enter the reactant name.'
    const step = Number(form.step)
    if (!Number.isInteger(step) || step < 1) return 'Step must be an integer greater than or equal to 1.'
    const mw = parseDecimal(form.molecular_weight)
    if (!(mwOptional && isBlank(form.molecular_weight)) && !(mw !== null && mw > 0)) return 'Molecular weight must be a number greater than 0.'
    return checkNumber(form.equivalents, 'Equivalents')
      || checkNumber(form.mmol_value, 'Amount (mmol)')
      || checkNumber(form.mass_value, isProduct ? 'Theoretical mass' : 'Mass')
      || (isProduct ? checkNumber(form.actual_mass_value, 'Obtained mass') : checkNumber(form.volume_value, 'Volume'))
      || (isSolution || isProduct ? null : checkNumber(form.density, 'Density', { exclusive: true }))
      || (isProduct || !concentrationTouched ? null : readConcentration().error)
      || null
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (submitting) return
    const problem = validate()
    if (problem) {
      setError(problem)
      return
    }
    const common = {
      is_substrate: !isProduct && Boolean(form.is_substrate),
      step: Number(form.step),
      name: form.name.trim(),
      molecular_weight: toNumberOrNull(form.molecular_weight),
    }
    const payload: Record<string, unknown> = isProduct ? {
      ...common,
      equivalents: toNumberOrNull(form.equivalents),
      mmol_value: toNumberOrNull(form.mmol_value),
      mass_value: toNumberOrNull(form.mass_value),
      mass_unit: form.mass_unit,
      actual_mass_value: toNumberOrNull(form.actual_mass_value),
      actual_mass_unit: form.actual_mass_unit,
      yield_percent: yieldPercent,
    } : {
      ...common,
      density: isSolution ? null : toNumberOrNull(form.density),
      purity_or_concentration: isSolution ? `${formatNumber(readConcentration().value)} M` : `${formatNumber(readConcentration().value)} %`,
      equivalents: toNumberOrNull(form.equivalents),
      mmol_value: toNumberOrNull(form.mmol_value),
      mass_value: toNumberOrNull(form.mass_value),
      mass_unit: form.mass_unit,
      volume_value: toNumberOrNull(form.volume_value),
      volume_unit: form.volume_unit,
      source_lot_number: emptyToNull(form.source_lot_number),
      source_supplier: emptyToNull(form.source_supplier),
    }
    for (const key of ['mass_unit', 'volume_unit', 'actual_mass_unit'] as const) {
      if (isBlank(component[key]) && payload[key] === initialForm[key]) delete payload[key]
    }
    if (!concentrationTouched) {
      delete payload.purity_or_concentration
      if (isSolution) delete payload.density
    }
    setSubmitting(true)
    setError(null)
    try {
      onSaved(await updateComponent(experimentId, component.id, payload))
    } catch (err) {
      setError(`Row not saved: ${messageOf(err)}`)
    } finally {
      setSubmitting(false)
    }
  }

  function openOrder() {
    const name = form.name.trim()
    if (!name) {
      setError('Enter the reactant name, or choose it from the inventory, to order it.')
      return
    }
    setError(null)
    setOrdering({ product_name: component.compound?.name ?? name, notes: experimentCode ? `For the experiment ${experimentCode}` : null })
  }

  const massUnit = unitLabel(form.mass_unit)
  return (
    <Modal title={`Edit ${component.name}`} onClose={onClose} busy={submitting} maxWidth="720px" closeOnEscape={!ordering}>
      {error && <p className="error" role="alert">{error}</p>}
      <form onSubmit={handleSubmit} noValidate className="labbook-form component-form">
        <p className="muted" style={{ marginTop: 0 }}>
          The role is changed from the scheme editor, the inventory link from the table.
          {!concentrationTouched && component.purity_or_concentration && !isProduct && (
            <> Saved purity: <strong>{component.purity_or_concentration}</strong> (kept if you do not change it).</>
          )}
        </p>
        <div className="form-row">
          <label>
            {isProduct ? 'Product name:' : 'Reactant name:'}
            <input type="text" required value={form.name} onChange={(e) => set({ name: e.target.value })} maxLength={300}
              placeholder={isProduct ? 'e.g. 4-Bromoanisole' : 'e.g. Sodium hydride, Bromobenzene...'} />
          </label>
          <label style={{ flex: '0 1 6rem' }}>
            Step:
            <input type="number" min="1" step="1" value={form.step} onChange={(e) => set({ step: e.target.value })} />
          </label>
          {!isProduct && (
            <label className="checkbox">
              <input type="checkbox" checked={form.is_substrate} onChange={(e) => set({ is_substrate: e.target.checked })} />
              Limiting substrate
            </label>
          )}
        </div>
        <div className="form-row">
          <label>
            Molecular weight (g/mol):
            <input type="text" inputMode="decimal" required={!mwOptional} value={form.molecular_weight}
              onChange={(e) => set({ molecular_weight: e.target.value })} placeholder="e.g. 156.2" />
          </label>
          <label>
            Equivalents (equiv):
            <input type="text" inputMode="decimal" value={form.equivalents} onChange={(e) => set({ equivalents: e.target.value })} />
          </label>
        </div>
        {!isProduct && (
          <div className="form-row">
            <label>
              Type:
              <select value={form.form} onChange={(e) => set({ form: e.target.value as Form['form'] })}>
                <option value="neat">Neat solid or liquid</option>
                <option value="solution">Solution (e.g. n-BuLi 1.6 M)</option>
              </select>
            </label>
            {isSolution ? (
              <label>
                Molarity (mol/L):
                <input type="text" inputMode="decimal" value={form.molarity} onChange={(e) => set({ molarity: e.target.value })} placeholder="e.g. 1.6" />
              </label>
            ) : (
              <>
                <label>
                  Purity (%):
                  <input type="text" inputMode="decimal" value={form.purity} onChange={(e) => set({ purity: e.target.value })} />
                </label>
                <label>
                  Density (g/mL, liquids):
                  <input type="text" inputMode="decimal" value={form.density} onChange={(e) => set({ density: e.target.value })} placeholder="e.g. 1.05" />
                </label>
              </>
            )}
          </div>
        )}
        <fieldset className="subform">
          <legend>{isProduct ? 'Theoretical mass from the limiting reactant' : 'Calculation from the reference reactant'}</legend>
          {references.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              No reactant with a known amount in the experiment: enter {isProduct ? 'mmol and theoretical mass' : 'mmol, mass and volume'} by hand.
            </p>
          ) : (
            <div className="form-row" style={{ alignItems: 'flex-end' }}>
              <label>
                Reference (limiting):
                <select value={referenceId} onChange={(e) => setReferenceId(e.target.value)}>
                  {references.map((c) => <option key={c.id} value={String(c.id)}>{referenceLabel(c, showStep)}</option>)}
                </select>
              </label>
              <button type="button" className="btn-secondary" onClick={() => void handleCalculate()} disabled={calcLoading}>
                {calcLoading ? 'Calculating...' : 'Calculate from Limiting'}
              </button>
            </div>
          )}
          {calcError && <p className="error" role="alert">{calcError}</p>}
        </fieldset>
        <div className="form-row">
          <label>
            {isProduct ? 'Theoretical amount (mmol):' : 'Amount (mmol):'}
            <input type="text" inputMode="decimal" value={form.mmol_value} onChange={(e) => set({ mmol_value: e.target.value })} />
          </label>
          <label>
            {isProduct ? `Theoretical mass (${massUnit}):` : `Mass (${massUnit}):`}
            <input type="text" inputMode="decimal" value={form.mass_value} onChange={(e) => set({ mass_value: e.target.value })} />
          </label>
          {isProduct ? (
            <label>
              {`Obtained mass (${unitLabel(form.actual_mass_unit)}):`}
              <input type="text" inputMode="decimal" value={form.actual_mass_value} onChange={(e) => set({ actual_mass_value: e.target.value })} />
            </label>
          ) : (
            <label>
              {`Volume (${unitLabel(form.volume_unit)}):`}
              <input type="text" inputMode="decimal" value={form.volume_value} onChange={(e) => set({ volume_value: e.target.value })} />
            </label>
          )}
        </div>
        {isProduct ? (
          <p className="muted" aria-live="polite">
            Yield: <strong>{yieldPercent === null ? '—' : `${formatNumber(yieldPercent)} %`}</strong>
            {yieldPercent === null && ' (needs the theoretical and the obtained mass)'}
          </p>
        ) : (
          <div className="form-row">
            <label>
              Inventory lot code:
              <input type="text" value={form.source_lot_number} onChange={(e) => set({ source_lot_number: e.target.value })} placeholder="e.g. C04-18" maxLength={100} />
            </label>
            <label>
              Supplier:
              <input type="text" value={form.source_supplier} onChange={(e) => set({ source_supplier: e.target.value })} placeholder="e.g. Sigma-Aldrich" maxLength={200} />
            </label>
          </div>
        )}
        {orderSent && <p className="muted" role="status">{orderSent}</p>}
        <div className="modal-actions">
          {!isProduct && group && (
            <button type="button" className="btn-secondary component-order" onClick={openOrder} disabled={submitting} aria-label="Order this reactant">
              Order…
            </button>
          )}
          <button type="button" className="btn-secondary" onClick={onClose} disabled={submitting}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={submitting}>{submitting ? 'Saving...' : 'Save changes'}</button>
        </div>
      </form>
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
