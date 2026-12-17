// Screening of solvents / reaction conditions (ported from abspace screening.js): the rows of a step are repeated as
// variants A, B, C... where only one parameter changes. Pure helpers for the tables (letters, which parameter varies).
import { convertConcentration } from './solventMaths'
import { convertVolume } from './stoichiometry'
import type { ConditionRow, Id, SolventRow } from './types'

/** Letters sort by length first (Z < AA), rows without a letter first */
export function compareLetters(a: string | null | undefined, b: string | null | undefined): number {
  const x = a ?? ''
  const y = b ?? ''
  return x.length - y.length || (x < y ? -1 : x > y ? 1 : 0)
}

/** A -> B, Z -> AA, AZ -> BA; null when the two letters of the API are used up */
export function nextLetter(letter: string | null | undefined): string | null {
  if (!letter) return 'A'
  const chars = letter.split('')
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    if (chars[i] !== 'Z') {
      chars[i] = String.fromCharCode(chars[i].charCodeAt(0) + 1)
      return chars.join('')
    }
    chars[i] = 'A'
  }
  const next = `A${chars.join('')}`
  return next.length <= 2 ? next : null
}

export interface ScreeningRow {
  id?: Id | null
  step?: number | null
  screening?: string | null
  [key: string]: unknown
}

/** Creation order: numeric ids (abspace) compared, UUIDs (ChemELN) left in the server's order (stable sort) */
function compareIds(a: Id | null | undefined, b: Id | null | undefined): number {
  return typeof a === 'number' && typeof b === 'number' ? a - b : 0
}

/** Rows sorted by step, then variant letter, then creation order */
export function sortRows<T extends ScreeningRow>(rows: T[]): T[] {
  return [...rows].sort((a, b) => (a.step ?? 1) - (b.step ?? 1)
    || compareLetters(a.screening, b.screening) || compareIds(a.id, b.id))
}

const text = (value: unknown) => String(value ?? '').trim()
const significant = (number: number | null) => (number !== null && Number.isFinite(number) ? Number(number.toPrecision(6)) : null)

/** A parameter compared between variants: its name and the value that must be equal */
export type ScreeningParameter<T> = [name: string, value: (row: T) => string]

/** What to compare between solvent variants. Volume and concentration are one parameter: they follow each other. */
export const SOLVENT_PARAMETERS: ScreeningParameter<SolventRow>[] = [
  ['solvent', (r) => text(r.name).toLowerCase()],
  ['volume / concentration', (r) => {
    const volume = r.volume_value == null ? null : convertVolume(Number(r.volume_value), r.volume_unit || 'mL', 'mL')
    const conc = r.concentration_value == null
      ? null : convertConcentration(Number(r.concentration_value), r.concentration_unit || 'M', 'M')
    return `${significant(volume)}|${significant(conc)}`
  }],
  ['ratio', (r) => text(r.ratio).toLowerCase()],
]
export const CONDITION_PARAMETERS: ScreeningParameter<ConditionRow>[] = [
  ['temperature', (r) => text(r.temperature).toLowerCase()],
  ['time', (r) => text(r.duration).toLowerCase()],
]

/**
 * Names of the parameters that are not the same in all the variants of a step (union over the screened steps).
 * Variants with a different number of rows differ in "rows".
 */
export function varyingParameters<T extends ScreeningRow>(rows: T[], parameters: ScreeningParameter<T>[]): string[] {
  const steps = new Map<number, Map<string, T[]>>()
  for (const row of rows) {
    if (!row.screening) continue
    const step = row.step ?? 1
    if (!steps.has(step)) steps.set(step, new Map())
    const variants = steps.get(step)!
    if (!variants.has(row.screening)) variants.set(row.screening, [])
    variants.get(row.screening)!.push(row)
  }
  const varying = new Set<string>()
  for (const variants of steps.values()) {
    const lists = [...variants.entries()].sort(([a], [b]) => compareLetters(a, b))
      .map(([, list]) => [...list].sort((a, b) => compareIds(a.id, b.id)))
    if (lists.length < 2) continue
    if (lists.some((list) => list.length !== lists[0].length)) varying.add('rows')
    const count = Math.min(...lists.map((list) => list.length))
    for (const [name, value] of parameters) {
      for (let i = 0; i < count; i += 1) {
        if (lists.some((list) => value(list[i]) !== value(lists[0][i]))) varying.add(name)
      }
    }
  }
  return [...varying]
}
