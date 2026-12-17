// Stoichiometry of the table (ported from abspace modules/eln/stoichiometry.js): mmol <-> mass <-> volume of a
// reagent, equivalents from the limiting reactant, yield of a product. Same rules as the server's
// calculate_stoichiometry: mmol x MW = mg of pure substance; with the purity the mass to weigh grows; with the
// density the volume is mass / density; in solution volume (mL) = mmol / molarity.
import type { BatchItem, ComponentRow, Numeric } from './types'

const MASS_TO_MG: Record<string, number> = { mg: 1, g: 1000, kg: 1_000_000, ug: 0.001, 'µg': 0.001 }
const VOLUME_TO_ML: Record<string, number> = { 'µL': 0.001, uL: 0.001, ul: 0.001, mL: 1, L: 1000 }

export const MASS_UNITS = ['mg', 'g']
export const VOLUME_UNITS = ['µL', 'mL', 'L']

export type AmountField = 'mmol' | 'mass' | 'volume'
export interface Amounts {
  mmol_value: number | null
  mass_value: number | null
  volume_value: number | null
}
export type Concentration = { purity: number } | { molarity: number }
export type ConvertFn = (value: Numeric, from: string | null | undefined, to: string | null | undefined) => number | null

function positive(value: unknown): number | null {
  const number = Number(value)
  return value !== null && value !== undefined && value !== '' && Number.isFinite(number) && number > 0
    ? number : null
}

function finite(value: unknown): number | null {
  const number = Number(value)
  return value !== null && value !== undefined && value !== '' && Number.isFinite(number) ? number : null
}

export function toMg(value: Numeric, unit?: string | null): number | null {
  const number = finite(value)
  const factor = MASS_TO_MG[unit || 'mg']
  return number === null || !factor ? null : number * factor
}

export function fromMg(mg: number | null, unit?: string | null): number | null {
  const factor = MASS_TO_MG[unit || 'mg']
  return mg === null || !factor ? null : mg / factor
}

export function toMl(value: Numeric, unit?: string | null): number | null {
  const number = finite(value)
  const factor = VOLUME_TO_ML[unit || 'mL']
  return number === null || !factor ? null : number * factor
}

export function fromMl(ml: number | null, unit?: string | null): number | null {
  const factor = VOLUME_TO_ML[unit || 'mL']
  return ml === null || !factor ? null : ml / factor
}

/** "98 %" -> purity; "1.6 M" or "1,6 mol/L" -> molarity (mmol/mL); any other text -> null */
export function parseConcentration(text: unknown): Concentration | null {
  const match = String(text ?? '').trim().match(/^(\d+(?:[.,]\d+)?)\s*(%|M|mol\/L)$/i)
  if (!match) return null
  const value = Number(match[1].replace(',', '.'))
  if (!(value > 0)) return null
  return match[2] === '%' ? { purity: value } : { molarity: value }
}

/** Rounding to show and save: 4 decimals like the database columns */
export function round4(value: number | null | undefined): number | null {
  return value === null || value === undefined || !Number.isFinite(value) ? null : Number(value.toFixed(4))
}

/** An amount in its unit (2/12): mg with at most 2 decimals, µL with at most 1, the other units 4 */
export function roundAmount(value: number | null | undefined, unit?: string | null): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null
  const u = unit === 'uL' || unit === 'ul' ? 'µL' : unit
  return Number(value.toFixed(u === 'mg' ? 2 : u === 'µL' ? 1 : 4))
}

/**
 * New mmol, mass and volume after the user typed `changed`. row: { mmol_value, mass_value, mass_unit, volume_value,
 * volume_unit, molecular_weight, density (row or inventory), purity_or_concentration }. Values that cannot be
 * computed stay as they were.
 */
export function recalcAmounts(row: ComponentRow, changed: AmountField): Amounts {
  const mw = positive(row.molecular_weight)
  const density = positive(row.density)
  const conc = parseConcentration(row.purity_or_concentration)
  const molarity = conc && 'molarity' in conc ? conc.molarity : null
  const purity = conc && 'purity' in conc ? conc.purity : 100
  const out: Amounts = { mmol_value: finite(row.mmol_value), mass_value: finite(row.mass_value), volume_value: finite(row.volume_value) }

  let mmol: number | null = null
  let massMg: number | null = null
  if (changed === 'mmol') {
    mmol = finite(row.mmol_value)
  } else if (changed === 'mass') {
    massMg = toMg(row.mass_value, row.mass_unit)
    if (massMg !== null && mw) mmol = molarity ? massMg / mw : massMg * (purity / 100) / mw
  } else if (changed === 'volume') {
    const ml = toMl(row.volume_value, row.volume_unit)
    if (ml !== null && molarity) mmol = ml * molarity
    else if (ml !== null && density) {
      massMg = ml * density * 1000 // mL x g/mL = g -> mg
      if (mw) mmol = massMg * (purity / 100) / mw
    }
  }

  if (mmol !== null && changed !== 'mmol') out.mmol_value = round4(mmol)
  if (mmol !== null && massMg === null && mw) {
    // In solution the mass is that of the solute; pure, the one to weigh (with the purity)
    massMg = molarity ? mmol * mw : mmol * mw / (purity / 100)
  }
  if (massMg !== null && changed !== 'mass') out.mass_value = roundAmount(fromMg(massMg, row.mass_unit), row.mass_unit || 'mg')
  if (changed !== 'volume') {
    let ml: number | null = null
    if (molarity && mmol !== null) ml = mmol / molarity
    else if (!molarity && density && massMg !== null) ml = massMg / density / 1000
    if (ml !== null) out.volume_value = roundAmount(fromMl(ml, row.volume_unit), row.volume_unit || 'mL')
  }
  return out
}

/** The row with the density to use in the calculations: its own, else that of the inventory compound */
export function withDensity<T extends ComponentRow>(row: T): T {
  return { ...row, density: row.density ?? row.compound?.density ?? null }
}

/** mmol of a row: its own, else from mass or volume (needs MW, or density / molarity) */
export function rowMmol(row: ComponentRow | null | undefined): number | null {
  const own = positive(row?.mmol_value)
  if (own !== null) return own
  if (!row) return null
  const input = withDensity(row)
  return positive(recalcAmounts(input, 'mass').mmol_value) ?? positive(recalcAmounts(input, 'volume').mmol_value)
}

export type LimitingMap<T extends ComponentRow = ComponentRow> = Record<number, T>

/** The limiting reactant of each step: { [step]: row } (reactants only; the first marked of each step) */
export function limitingByStep<T extends ComponentRow>(rows: T[]): LimitingMap<T> {
  const map: LimitingMap<T> = {}
  for (const row of rows) {
    const step = row.step ?? 1
    if (row.is_substrate && row.role !== 'product' && !(step in map)) map[step] = row
  }
  return map
}

/**
 * The limiting reactant a row of a step works from (1/12): the step's own, else (a step without one, 2/12) that of
 * the closest step before it that has one, else of the first step that has one; null when the table has none.
 * Since 2/12 the solvents of a step work from it too.
 */
export function limitingForStep<T extends ComponentRow>(map: LimitingMap<T>, step: number): T | null {
  if (map[step]) return map[step]
  const steps = Object.keys(map).map(Number).sort((a, b) => a - b)
  const before = steps.filter((s) => s < step)
  if (before.length) return map[before[before.length - 1]]
  return steps.length ? map[steps[0]] : null
}

// mmol for one equivalent in the step of the limiting reactant
function mmolPerEquivalent(limiting: ComponentRow, limitingMmol: Numeric = rowMmol(limiting)): number | null {
  const lim = positive(limitingMmol)
  return lim ? lim / (positive(limiting.equivalents) ?? 1) : null
}

/** mmol of a row from its equivalents, relative to the limiting reactant */
export function mmolFromEquivalents(equivalents: Numeric, limiting: ComponentRow): number | null {
  const eq = finite(equivalents)
  const perEq = mmolPerEquivalent(limiting)
  return eq === null || !perEq ? null : round4(eq * perEq)
}

/** Equivalents of a row from its mmol, relative to the limiting reactant */
export function equivalentsFromMmol(mmol: Numeric, limiting: ComponentRow): number | null {
  const m = positive(mmol)
  const perEq = mmolPerEquivalent(limiting)
  return m === null || !perEq ? null : round4(m / perEq)
}

/**
 * Amounts of a row with `equivalents`: { mmol_value, mass_value, volume_value } (mass and volume as they were when
 * they cannot be computed), or null when the limiting reactant has no mmol
 */
export function amountsFromEquivalents(row: ComponentRow, equivalents: Numeric, limiting: ComponentRow): Amounts | null {
  const mmol = mmolFromEquivalents(equivalents, limiting)
  if (mmol === null) return null
  const out = recalcAmounts({ ...withDensity(row), mmol_value: mmol }, 'mmol')
  return { mmol_value: mmol, mass_value: out.mass_value, volume_value: out.volume_value }
}

function differs(a: unknown, b: unknown): boolean {
  const x = finite(a)
  const y = finite(b)
  return x === null || y === null ? x !== y : Math.abs(x - y) > 1e-9
}

// Only the fields that change from the row (null when nothing does)
function changedFields(row: ComponentRow, values: object | null): BatchItem | null {
  const out: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(values ?? {})) {
    if (value !== null && value !== undefined && differs(row[field], value)) out[field] = value
  }
  return Object.keys(out).length ? { component_id: row.id, ...out } : null
}

// Product: theoretical mmol = mmol per equivalent of the limiting x the product's equivalents (1 when missing),
// theoretical mass = mmol x MW (in the row's unit), yield from the obtained mass when there is one
function productAmounts(row: ComponentRow, perEq: number) {
  const mmol = round4(perEq * (positive(row.equivalents) ?? 1)) as number
  const mw = positive(row.molecular_weight)
  const mass = mw ? roundAmount(fromMg(mmol * mw, row.mass_unit || 'mg'), row.mass_unit || 'mg') : null
  const yieldPercent = yieldFromMass(row.actual_mass_value, row.actual_mass_unit, mw, mmol)
  return { mmol_value: mmol, mass_value: mass, yield_percent: yieldPercent }
}

/**
 * Batch items when the amounts of the limiting reactant change (mmol): the other rows of the step with equivalents
 * keep their equivalents (new mmol, mass and volume); the products of the step recompute theoretical mmol and mass
 * and the yield. rows: all the rows of the experiment; limiting: the limiting row (with its equivalents).
 */
export function amountsFollowLimiting(rows: ComponentRow[], limiting: ComponentRow, limitingMmol: Numeric): BatchItem[] {
  const perEq = mmolPerEquivalent(limiting, limitingMmol)
  if (!perEq) return []
  const step = limiting.step ?? 1
  const lim = { ...limiting, mmol_value: limitingMmol }
  const items: BatchItem[] = []
  for (const row of rows) {
    if (row.id === limiting.id || (row.step ?? 1) !== step) continue
    let item: BatchItem | null = null
    if (row.role === 'product') {
      item = changedFields(row, productAmounts(row, perEq))
    } else if (positive(row.equivalents) !== null) {
      item = changedFields(row, amountsFromEquivalents(row, row.equivalents, lim))
    }
    if (item) items.push(item)
  }
  return items
}

/**
 * 2/12, a multi-step reaction: the limiting reactant of the whole reaction (is_overall_limiting, of any step), or
 * null (each step its own). rows: the reactants (not the products)
 */
export function overallLimiting<T extends ComponentRow>(rows: T[]): T | null {
  return rows.find((row) => row.is_overall_limiting && row.role !== 'product') ?? null
}

/**
 * The limiting row the products work from (2/12, only the products: their theoretical mmol): the one of the whole
 * reaction when there is one, else that of their step (limitingForStep). map: limitingByStep
 */
export function limitingForCalc<T extends ComponentRow>(map: LimitingMap<T>, step: number, overall: T | null | undefined): T | null {
  return overall ?? limitingForStep(map, step)
}

/**
 * Batch items for the products (of every step) when their limiting reactant is `limiting` with `limitingMmol`
 * (2/12: the limiting reactant of the whole reaction): theoretical mmol and mass, and the yield
 */
export function productsFollow(rows: ComponentRow[], limiting: ComponentRow | null | undefined,
  limitingMmol: Numeric = rowMmol(limiting)): BatchItem[] {
  const perEq = limiting ? mmolPerEquivalent(limiting, limitingMmol) : null
  if (!perEq) return []
  return rows.filter((row) => row.role === 'product').map((row) => changedFields(row, productAmounts(row, perEq)))
    .filter((item): item is BatchItem => Boolean(item))
}

/**
 * Batch items when `chosen` becomes the limiting reactant of its step: its equivalents become 1, the previous
 * limiting one stops being it; the other rows keep their amounts and recompute the equivalents from their mmol (when
 * they have no mmol but have equivalents, the amounts are computed); the products follow the new limiting reactant.
 */
export function changeLimiting(rows: ComponentRow[], chosen: ComponentRow): BatchItem[] {
  const step = chosen.step ?? 1
  const mmol = rowMmol(chosen)
  const lim = { ...chosen, equivalents: 1, mmol_value: mmol }
  const items = new Map<unknown, BatchItem>()
  const add = (item: BatchItem | null) => {
    if (item) items.set(item.component_id, { ...items.get(item.component_id), ...item })
  }
  add({ component_id: chosen.id, is_substrate: true, equivalents: 1, ...(mmol && differs(chosen.mmol_value, mmol) ? { mmol_value: mmol } : {}) })
  for (const row of rows) {
    if (row.id === chosen.id || (row.step ?? 1) !== step) continue
    if (row.is_substrate) add({ component_id: row.id, is_substrate: false })
    if (!mmol) continue
    if (row.role === 'product') {
      add(changedFields(row, productAmounts(row, mmol)))
      continue
    }
    const own = rowMmol(row)
    if (own !== null) {
      add(changedFields(row, { equivalents: equivalentsFromMmol(own, lim) }))
    } else if (positive(row.equivalents) !== null) {
      add(changedFields(row, amountsFromEquivalents(row, row.equivalents, lim)))
    }
  }
  return [...items.values()]
}

export interface NewReactantAmounts {
  is_substrate: boolean
  equivalents: number
  mmol_value?: number
  mass_value?: number
  volume_value?: number
}

/**
 * Amounts of a new row in the step: without a limiting reactant it becomes the limiting one (1 equivalent); with
 * one it has 1 equivalent and, when the limiting reactant has mmol, its mmol, mass and volume.
 * base: { molecular_weight, density }.
 */
export function newReactantAmounts(limiting: ComponentRow | null | undefined,
  base: { molecular_weight?: Numeric; density?: Numeric }): NewReactantAmounts {
  if (!limiting) return { is_substrate: true, equivalents: 1 }
  const out: NewReactantAmounts = { is_substrate: false, equivalents: 1 }
  const amounts = amountsFromEquivalents({ ...base, mass_unit: 'mg', volume_unit: 'mL' }, 1, limiting)
  if (amounts) {
    out.mmol_value = amounts.mmol_value as number
    if (amounts.mass_value !== null) out.mass_value = amounts.mass_value
    if (amounts.volume_value !== null) out.volume_value = amounts.volume_value
  }
  return out
}

/** Yield (%) = (obtained mass / MW) / theoretical mmol x 100 */
export function yieldFromMass(actualMass: Numeric, unit: string | null | undefined, mw: Numeric, theoreticalMmol: Numeric): number | null {
  const mg = toMg(actualMass, unit)
  const weight = positive(mw)
  const theo = positive(theoreticalMmol)
  if (mg === null || !weight || !theo) return null
  return Number((mg / weight / theo * 100).toFixed(2))
}

/** Obtained mass for a yield, in the given unit */
export function massFromYield(yieldPercent: Numeric, unit: string | null | undefined, mw: Numeric, theoreticalMmol: Numeric): number | null {
  const y = finite(yieldPercent)
  const weight = positive(mw)
  const theo = positive(theoreticalMmol)
  if (y === null || !weight || !theo) return null
  return roundAmount(fromMg(y / 100 * theo * weight, unit), unit || 'mg')
}

/** The value converted when the unit changes (500 mg -> 0.5 g): the amount stays the same */
export function convertMass(value: Numeric, from: string | null | undefined, to: string | null | undefined): number | null {
  const mg = toMg(value, from)
  return mg === null ? null : roundAmount(fromMg(mg, to), to || 'mg')
}

export function convertVolume(value: Numeric, from: string | null | undefined, to: string | null | undefined): number | null {
  const ml = toMl(value, from)
  return ml === null ? null : roundAmount(fromMl(ml, to), to || 'mL')
}

// The unit that reads best (1/12): 0.004 g is 4 mg, 2500 mg is 2.5 g, 0.25 mL is 250 µL, 1500 µL is 1.5 mL,
// 0.5 L is 500 mL. Returns { value, unit }, unchanged when the value is missing or 0 or the unit unknown
type TidyRule = [own: string, limit: number, to: string, convert: ConvertFn]
const TIDY: Record<string, TidyRule[]> = {
  mass: [['g', 1, 'mg', convertMass], ['mg', 1000, 'g', convertMass]],
  volume: [['L', 1, 'mL', convertVolume], ['mL', 1, 'µL', convertVolume], ['µL', 1000, 'mL', convertVolume],
    ['mL', 1000, 'L', convertVolume]],
}
export function tidyUnit<V extends Numeric>(value: V, unit: string | null | undefined, kind: 'mass' | 'volume' | string):
  { value: V | number; unit: string | null | undefined } {
  const number = finite(value)
  if (!number || number < 0 || !TIDY[kind]) return { value, unit }
  const from = unit === 'uL' ? 'µL' : unit
  for (const [own, limit, to, convert] of TIDY[kind]) {
    if (from !== own) continue
    if ((limit === 1 && number < 1) || (limit === 1000 && number >= 1000)) {
      const converted = convert(number, own, to)
      if (converted !== null && converted !== 0) return tidyUnit(converted, to, kind)
    }
  }
  return { value: roundAmount(number, from) ?? number, unit: from }
}

/**
 * A new unit that would lose the value to the 4 decimals of the database (5 µL in L, 0.04 mg in g are 0): converted
 * back it is more than 1 % off. convert: convertMass, convertVolume or the like
 */
export function conversionLoses(value: Numeric, from: string | null | undefined, to: string | null | undefined, convert: ConvertFn): boolean {
  const number = finite(value)
  if (!number) return false
  const converted = convert(number, from, to)
  if (converted === null) return false
  const back = convert(converted, to, from)
  return back === null || Math.abs(back - number) > Math.abs(number) * 0.01
}
