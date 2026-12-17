// "Insert reagent", "@" and Ctrl+Space in the procedure editor (ported from abspace reagentText.js): each row of the
// tables written as in a procedure, with the amounts of the table (no inventory code: mass, mmol and equivalents; a
// liquid with no mass its volume), e.g. "Pd2(dba)3 (45.8 mg, 0.05 mmol, 0.05 equiv)", "n-BuLi (0.44 mL, 1.1 mmol,
// 1.1 equiv)", "Biphenyl (95 mg, 0.62 mmol, 86.5 %)", "THF (5 mL, 0.1 M)", and the conditions: "80 °C", "12 h",
// "80 °C, 12 h". Written linked to its row, the text follows the table.
import { formatNumber, isBlank, unitLabel } from './format'
import type { ComponentRow, ConditionRow, SolventRow } from './types'

// A value and its unit, with at most `digits` decimals; nothing when the value is missing or 0 (not calculated)
function amount(value: unknown, unit: string | null | undefined, digits = 4): string | null {
  if (isBlank(value) || Number(value) === 0) return null
  const label = unitLabel(unit)
  return label ? `${formatNumber(value, digits)} ${label}` : formatNumber(value, digits)
}

function described(name: string | null | undefined, parts: (string | null | undefined | false)[]): string {
  const shown = parts.filter(Boolean)
  return shown.length ? `${name} (${shown.join(', ')})` : (name as string)
}

/** A stoichiometry row as written in a procedure */
export function componentText(row: ComponentRow): string {
  if (row.role === 'product') {
    const mass = amount(row.actual_mass_value, row.actual_mass_unit ?? 'mg', 2)
    const yieldText = isBlank(row.yield_percent) ? null : `${formatNumber(row.yield_percent, 1)} %`
    const others = (row.outcomes ?? []).map((o) => `${o.value} ${o.label}`) // "92 % ee", "10:1 d.r."
    if (mass || yieldText || others.length) return described(row.name, [mass, obtainedMmol(row), yieldText, ...others])
    return described(row.name, [amount(row.mmol_value, 'mmol', 2)])
  }
  const mass = amount(row.mass_value, row.mass_unit ?? 'mg', 2)
  return described(row.name, [
    mass ?? amount(row.volume_value, row.volume_unit ?? 'mL', 3),
    amount(row.mmol_value, 'mmol', 2),
    amount(row.equivalents, 'equiv', 2),
  ])
}

// The mmol of a product obtained: its mass over its MW
const MASS_IN_G: Record<string, number> = { g: 1, mg: 1e-3, ug: 1e-6, 'µg': 1e-6, kg: 1e3 }
function obtainedMmol(row: ComponentRow): string | null {
  const grams = Number(row.actual_mass_value) * (MASS_IN_G[row.actual_mass_unit ?? 'mg'] ?? NaN)
  const mw = Number(row.molecular_weight)
  if (!(grams > 0) || !(mw > 0)) return null
  return amount((grams / mw) * 1000, 'mmol', 2)
}

/** A solvent row as written in a procedure */
export function solventText(row: SolventRow): string {
  const volume = row.volume_text?.trim() || amount(row.volume_value, row.volume_unit ?? 'mL', 3)
  const concentration = amount(row.concentration_value, row.concentration_unit ?? 'M', 3)
    ?? (row.concentration?.trim() || null)
  return described(row.name, [volume, concentration])
}

export interface Insertable {
  key: string
  label: string
  text: string
  group?: string
}

/** The conditions of a row: its temperature, its time, both */
export function conditionInsertables(row: ConditionRow, label: string): Insertable[] {
  const temperature = row.temperature?.trim()
  const time = row.duration?.trim()
  return [
    temperature && { key: `kt${row.id}`, label: `${label}temperature ${temperature}`, text: temperature },
    time && { key: `kd${row.id}`, label: `${label}time ${time}`, text: time },
    temperature && time && { key: `k${row.id}`, label: `${label}${temperature}, ${time}`, text: `${temperature}, ${time}` },
  ].filter((entry): entry is Insertable => Boolean(entry))
}

/** Menu entries grouped as the tables are; with several steps the step goes before the name */
export function reagentInsertables({ reactants, products, solvents, conditions = [], multiStep }: {
  reactants: ComponentRow[]
  products: ComponentRow[]
  solvents: SolventRow[]
  conditions?: ConditionRow[]
  multiStep: boolean
}): Required<Insertable>[] {
  const label = (row: { step?: number | null; name?: string | null }) => (multiStep ? `Step ${row.step ?? 1} · ${row.name}` : row.name)
  const conditionLabel = (row: ConditionRow) => (multiStep ? `Step ${row.step ?? 1} · ` : '')
  const entries = [
    ...reactants.map((r) => ({ key: `c${r.id}`, group: 'Reactants', label: label(r), text: componentText(r) })),
    ...solvents.filter((s) => s.name).map((s) => (
      { key: `s${s.id}`, group: 'Solvents', label: label(s), text: solventText(s) })),
    ...products.map((p) => ({ key: `c${p.id}`, group: 'Products', label: label(p), text: componentText(p) })),
    ...conditions.filter((c) => c.id != null).flatMap((c) => conditionInsertables(c, conditionLabel(c))
      .map((entry) => ({ ...entry, group: 'Conditions' }))),
  ]
  return entries.filter((entry): entry is Required<Insertable> => Boolean(entry.label))
}
