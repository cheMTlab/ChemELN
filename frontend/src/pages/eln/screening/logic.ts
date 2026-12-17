// Pure helpers of the screening variants and of their chart (ported from abspace ScreeningVariants.jsx and
// ScreeningChart.jsx, same names, same rules).
import { formatNumber, isBlank } from '../../../eln/format'
import { rowMmol } from '../../../eln/stoichiometry'
import type { Outcome, ReagentCell, ReagentColumn, ScreeningComponent, ScreeningExperiment, Variant } from './types'

/** Types of substance of a reagent column ("+ Add substance ▾") */
export const REAGENT_ROLES = ['reactant', 'catalyst', 'ligand', 'base', 'acid', 'additive', 'oxidant', 'reductant']
export const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

export interface ParameterPreset {
  name: string
  numeric: boolean
  row?: ScreeningComponent
}

/** The parameters offered by "+ Add parameter ▾"; numeric ones can grow in each new variant (increments) */
export const PARAMETER_PRESETS: ParameterPreset[] = [
  { name: 'Time', numeric: true },
  { name: 'Temperature (°C)', numeric: true },
  { name: 'Solvent', numeric: false },
  { name: 'Wavelength (nm)', numeric: true },
  { name: 'Concentration (M)', numeric: true },
]

const EQUIVALENTS_OF = 'Equivalents of '

/** A column name as the server keeps it: spaces collapsed, 50 characters */
export function columnKey(name: unknown): string {
  return String(name ?? '').trim().replace(/\s+/g, ' ').slice(0, 50)
}

/** The rows that can be screened by their equivalents: all reagents but the limiting one (else all but the first) */
export function equivalentRows(components: ScreeningComponent[] = []): ScreeningComponent[] {
  const reagents = components.filter((c) => c.role !== 'product' && c.role !== 'solvent')
  const limiting = reagents.find((c) => c.is_substrate) ?? reagents[0]
  return reagents.filter((c) => c !== limiting)
}

/** "+ Add parameter ▾": the presets with "Equivalents of B", "Equivalents of C"… of the reactants table */
export function parameterPresets(components: ScreeningComponent[] = []): ParameterPreset[] {
  const [time, temperature, solvent, ...rest] = PARAMETER_PRESETS
  return [time, temperature, solvent,
    ...equivalentRows(components).map((row) => ({ name: `${EQUIVALENTS_OF}${row.name}`.slice(0, 50), numeric: true, row })),
    ...rest]
}

/** The row a parameter "Equivalents of X" is about, or null */
export function equivalentsRow(column: string, components: ScreeningComponent[] = []): ScreeningComponent | null {
  if (!column.startsWith(EQUIVALENTS_OF)) return null
  return equivalentRows(components).find((row) => `${EQUIVALENTS_OF}${row.name}`.slice(0, 50) === column) ?? null
}

/** A parameter with numbers (time, temperature, wavelength…): not the solvent nor other text-only names */
export function isNumericParameter(name: string): boolean {
  const preset = PARAMETER_PRESETS.find((p) => p.name.toLowerCase() === name.toLowerCase())
  if (preset) return preset.numeric
  return !/solvent|atmosphere|light source|vessel/i.test(name)
}

export interface Amounts {
  mmol: number
  mass: number | null
  volume: number | null
}

/** mmol, mg (and µL for a liquid) of a reagent of a variant, from its equivalents and the limiting reactant */
export function reagentAmounts(cell: ReagentCell | null | undefined, limitingMmol: number | null | undefined): Amounts | null {
  if (!cell || isBlank(cell.equivalents) || !limitingMmol) return null
  const mmol = limitingMmol * Number(cell.equivalents)
  const mass = cell.molecular_weight ? mmol * Number(cell.molecular_weight) : null
  const volume = mass !== null && cell.density ? mass / Number(cell.density) : null
  return { mmol, mass, volume }
}

/** "1 mmol · 138.2 mg · 120 µL" */
export function amountsText(amounts: Amounts): string {
  const parts = [`${formatNumber(amounts.mmol, 3)} mmol`]
  if (amounts.mass !== null) parts.push(`${formatNumber(amounts.mass, 2)} mg`)
  if (amounts.volume !== null) parts.push(`${formatNumber(amounts.volume, 1)} µL`)
  return parts.join(' · ')
}

/** The limiting reactant of the reaction (first is_substrate that is not a product) and its mmol */
export function limitingOf(components: ScreeningComponent[] = []) {
  const limiting = components.find((c) => c.is_substrate && c.role !== 'product') ?? null
  return { limiting, limitingMmol: limiting ? rowMmol(limiting) : null }
}

/** The reagent columns as {name, role} (old data may hold plain names) */
export function reagentColumnsOf(exp: ScreeningExperiment): ReagentColumn[] {
  return (exp.screening_reagents ?? []).map((c) => (typeof c === 'string' ? { name: c, role: 'reactant' } : c))
}

export function incrementsOf(exp: ScreeningExperiment): Record<string, string> {
  const raw = exp.screening_increments
  return raw && !Array.isArray(raw) ? raw as Record<string, string> : {}
}

/** The outcome columns: Yield and Result, once per product when there are several */
export function outcomesOf(exp: ScreeningExperiment): Outcome[] {
  const products = (exp.components ?? []).filter((c) => c.role === 'product')
  const label = exp.screening_result_label || 'Result'
  return products.length > 1
    ? products.map((p, i) => ({ product: p, yieldLabel: `Yield P${i + 1} (%)`, resultLabel: `${label} P${i + 1}`, title: (p.name as string | null | undefined) ?? null }))
    : [{ product: null, yieldLabel: 'Yield (%)', resultLabel: label, title: null }]
}

export const yieldOf = (v: Variant, product: ScreeningComponent | null) =>
  (product ? v.product_results?.[String(product.id)]?.yield_percent : v.yield_percent)
export const resultOf = (v: Variant, product: ScreeningComponent | null) =>
  (product ? v.product_results?.[String(product.id)]?.result : v.result)

// ---------- chart ----------

/** The first number written in a cell ("65 °C" -> 65, "92:8" -> 92), or null */
export function numberIn(value: unknown): number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const match = String(value).replace(',', '.').match(/-?\d+(?:\.\d+)?/)
  return match ? Number(match[0]) : null
}

/** The number a cell starts with ("65 °C" -> 65, "-78 °C" -> -78), or null: codes and formulas are categories */
export function numberAtStart(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (value === null || value === undefined) return null
  const match = String(value).trim().replace(',', '.').match(/^[-+]?\d+(?:\.\d+)?/)
  return match ? Number(match[0]) : null
}

export interface AxisOption<T> {
  key: string
  label: string
  value: (v: Variant) => T
}

/** What can go on the axes: X any column of the table, Y the yields and the results */
export function chartOptions(exp: ScreeningExperiment, _variants: Variant[], outcomes: Outcome[],
  yieldFn: typeof yieldOf = yieldOf, resultFn: typeof resultOf = resultOf) {
  const xs: AxisOption<string | number | null>[] = [{ key: 'code', label: 'Variant (code)', value: (v) => v.code }]
  for (const col of exp.screening_columns ?? []) {
    xs.push({ key: `p:${col}`, label: col, value: (v) => v.parameters?.[col] ?? '' })
  }
  for (const col of reagentColumnsOf(exp)) {
    xs.push({ key: `r:${col.name}`, label: col.name, value: (v) => v.reagents?.[col.name]?.name ?? '' })
    xs.push({ key: `e:${col.name}`, label: `${col.name} (eq)`, value: (v) => v.reagents?.[col.name]?.equivalents ?? null })
  }
  const ys: AxisOption<number | null>[] = []
  for (const o of outcomes) {
    const suffix = o.title ? ` · ${o.title}` : ''
    ys.push({ key: `y:${o.yieldLabel}`, label: `${o.yieldLabel}${suffix}`, value: (v) => numberIn(yieldFn(v, o.product)) })
    ys.push({ key: `r:${o.resultLabel}`, label: `${o.resultLabel}${suffix}`, value: (v) => numberIn(resultFn(v, o.product)) })
  }
  return { xs, ys }
}

/** About `count` round ticks between min and max */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (min === max) return [min]
  const span = max - min
  const step = 10 ** Math.floor(Math.log10(span / count))
  const err = (count / span) * step
  const mult = err <= 0.15 ? 10 : err <= 0.35 ? 5 : err <= 0.75 ? 2 : 1
  const s = step * mult
  const ticks: number[] = []
  for (let t = Math.ceil(min / s) * s; t <= max + s * 1e-9; t += s) ticks.push(Number(t.toFixed(10)))
  return ticks
}
