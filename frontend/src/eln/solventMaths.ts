// Concentration <-> volume of a solvent, from the mmol of the limiting reactant of its step (ported from abspace
// solventMaths.js): concentration (mol/L = mmol/mL) = limiting mmol / volume (mL). Rounded to 4 decimals like the
// database columns.
import { fromMl, round4, roundAmount, toMl } from './stoichiometry'
import type { Numeric, SolventRow } from './types'

export const CONCENTRATION_UNITS = ['M', 'mM']
const TO_MOLAR: Record<string, number> = { M: 1, mM: 0.001 }

function positive(value: unknown): number | null {
  const number = Number(value)
  return value !== null && value !== undefined && value !== '' && Number.isFinite(number) && number > 0
    ? number : null
}

/** mmol of a limiting reactant row (stoichiometry), or null when not known */
export function limitingMmol(row: { mmol_value?: Numeric } | null | undefined): number | null {
  return positive(row?.mmol_value)
}

/** Concentration, in concUnit, of limiting mmol in a volume. null when something is missing or not positive. */
export function concentrationFromVolume(mmol: Numeric, volume: Numeric, volumeUnit?: string | null, concUnit = 'M'): number | null {
  const mmols = positive(mmol)
  const ml = positive(toMl(volume, volumeUnit))
  const factor = TO_MOLAR[concUnit]
  if (mmols === null || ml === null || !factor) return null
  return round4(mmols / ml / factor)
}

/** Volume, in volumeUnit, in which limiting mmol give that concentration. null when something is missing. */
export function volumeFromConcentration(mmol: Numeric, concentration: Numeric, concUnit = 'M', volumeUnit = 'mL'): number | null {
  const mmols = positive(mmol)
  const conc = positive(concentration)
  const factor = TO_MOLAR[concUnit]
  if (mmols === null || conc === null || !factor) return null
  const volume = positive(fromMl(mmols / (conc * factor), volumeUnit))
  return volume === null ? null : roundAmount(volume, volumeUnit)
}

/** The same concentration in another unit (0.05 M -> 50 mM) */
export function convertConcentration(value: Numeric, from: string, to: string): number | null {
  const number = Number(value)
  if (value === null || value === undefined || value === '' || !Number.isFinite(number)) return null
  if (!TO_MOLAR[from] || !TO_MOLAR[to]) return null
  return round4(number * TO_MOLAR[from] / TO_MOLAR[to])
}

// ---------- Mixtures (since 27/11): the Ratio column of the solvents ----------
// The ratio of a solvent is its parts in the mixture of its step: DCM 4 and MeOH 1 make DCM/MeOH 4:1. "4:1" typed
// in one row of a step with two solvents gives each row its part, in the order of the table. With two or more rows
// with a ratio in a step, the volume of one of them gives the others (4 mL of DCM -> 1 mL of MeOH), and the
// concentration is the limiting reactant in the volume of the whole mixture; a concentration typed in one of them
// gives the volume of the mixture, shared by the ratio.

const NUMBER = /\d+(?:[.,]\d+)?/g
const SPLIT = /^\s*\d+(?:[.,]\d+)?(?:\s*:\s*\d+(?:[.,]\d+)?)+\s*$/

/** The parts of a ratio text: "4" -> 4, "1.5" -> 1.5, "" -> null */
export function ratioParts(text: unknown): number | null {
  const match = String(text ?? '').match(NUMBER)
  return match ? positive(match[0].replace(',', '.')) : null
}

function partText(value: number): string {
  return String(Number(value.toFixed(2)))
}

/** The ratio of the rows of a step read from their volumes, smallest = 1: { [id]: "4" }; {} with fewer than two volumes */
export function ratiosFromVolumes(rows: SolventRow[]): Record<string, string> {
  const ml = rows.map((r) => [r.id, positive(toMl(r.volume_value, r.volume_unit))] as const)
    .filter((entry): entry is readonly [SolventRow['id'], number] => entry[1] !== null)
  if (ml.length < 2) return {}
  const smallest = Math.min(...ml.map(([, v]) => v))
  return Object.fromEntries(ml.map(([id, v]) => [String(id), partText(v / smallest)]))
}

const same = (a: unknown, b: unknown) => (a === null || a === undefined || a === '' ? null : Number(a))
  === (b === null || b === undefined || b === '' ? null : Number(b))

export interface MixtureUpdate {
  id: SolventRow['id']
  changes: Record<string, unknown>
}

/**
 * What else changes in a step after a solvent row was saved. rows: the rows of the step, in the order of the table,
 * with the saved row as it is now; editedId: that row; changes: what was saved in it; mmol: of the limiting reactant
 * of the step. Returns [{ id, changes }] (the edited row too, when the mixture changes its volume), only what differs.
 */
export function mixtureUpdates(rows: SolventRow[], editedId: SolventRow['id'], changes: Record<string, unknown>,
  mmol: number | null | undefined): MixtureUpdate[] {
  const out = new Map<SolventRow['id'], Record<string, unknown>>()
  const set = (row: SolventRow, key: string, value: unknown) => {
    if (same(row[key], value) && key !== 'ratio') return
    if (key === 'ratio' && String(row.ratio ?? '') === String(value ?? '')) return
    out.set(row.id, { ...(out.get(row.id) ?? {}), [key]: value })
    row[key] = value
  }
  const list = rows.map((r) => ({ ...r }))
  const edited = list.find((r) => r.id === editedId)
  if (!edited) return []
  // "4:1" in one row, as many parts as rows: each row its part
  if ('ratio' in changes && SPLIT.test(String(changes.ratio ?? ''))) {
    const parts = String(changes.ratio).match(NUMBER) as RegExpMatchArray
    if (parts.length === list.length) list.forEach((r, i) => set(r, 'ratio', parts[i].replace(',', '.')))
  }
  const mixed = list.filter((r) => ratioParts(r.ratio) !== null)
  if (mixed.length < 2 || !mixed.includes(edited)) {
    return [...out].map(([id, c]) => ({ id, changes: c }))
  }
  const partsOf = (r: SolventRow) => ratioParts(r.ratio) as number
  const sum = mixed.reduce((s, r) => s + partsOf(r), 0)
  const volumeOf = (r: SolventRow, ml: number) => roundAmount(fromMl(ml, r.volume_unit || 'mL'), r.volume_unit || 'mL')
  const conc = positive(changes.concentration_value)
  if (conc !== null && mmol !== null && mmol !== undefined) {
    // A concentration typed: the volume of the mixture, shared by the ratio
    const unit = (changes.concentration_unit as string | null | undefined) || edited.concentration_unit || 'M'
    const total = mmol / (conc * TO_MOLAR[unit])
    for (const r of mixed) set(r, 'volume_value', volumeOf(r, total * partsOf(r) / sum))
  } else {
    // A volume (or a ratio): the others follow the row with a volume, the edited one first
    const ref = [edited, ...mixed].find((r) => mixed.includes(r) && positive(toMl(r.volume_value, r.volume_unit)) !== null)
    if (ref) {
      const ml = (toMl(ref.volume_value, ref.volume_unit) as number) / partsOf(ref)
      for (const r of mixed) if (r !== ref) set(r, 'volume_value', volumeOf(r, ml * partsOf(r)))
    }
  }
  // The concentration of the mixture, the same in each of its rows
  const total = mixed.reduce((s, r) => s + (positive(toMl(r.volume_value, r.volume_unit)) ?? 0), 0)
  if (total > 0 && positive(mmol) !== null) {
    for (const r of mixed) {
      const unit = r.concentration_unit || 'M'
      set(r, 'concentration_value', round4((mmol as number) / total / TO_MOLAR[unit]))
      if (!r.concentration_unit) set(r, 'concentration_unit', unit)
    }
  }
  return [...out].map(([id, c]) => ({ id, changes: c }))
}

/** The mixture of a step as written in a scheme: "DCM/MeOH (4:1)"; null with fewer than two rows with a ratio */
export function mixtureText(rows: SolventRow[]): string | null {
  const mixed = rows.filter((r) => r.name && ratioParts(r.ratio) !== null)
  if (mixed.length < 2) return null
  return `${mixed.map((r) => r.name).join('/')} (${mixed.map((r) => partText(ratioParts(r.ratio) as number)).join(':')})`
}
