// Legacy per-row screening letters (A, B…) on solvent and condition rows (abspace spec §13): no button creates them
// any more; when a table has rows with a letter it shows a read-only "Screening" column. The tables of the experiment
// page use these pieces: legacyScreeningColumn(rows, kind) says whether to show the column and what its header says,
// LegacyScreeningHead renders that header and LegacyScreeningCell the letter. sortRows (src/eln/screening.ts) gives
// the order (step, then letter, then id).
import {
  CONDITION_PARAMETERS, type ScreeningParameter, type ScreeningRow, SOLVENT_PARAMETERS, varyingParameters,
} from '../../../eln/screening'

export interface LegacyColumn {
  /** some row has a letter: the column is shown */
  show: boolean
  /** the parameter that changes when exactly one does, else null */
  parameter: string | null
  /** more than one parameter changes */
  several: boolean
}

export function legacyScreeningColumn<T extends ScreeningRow>(rows: T[], kind: 'solvents' | 'conditions'): LegacyColumn {
  const show = rows.some((r) => Boolean(r.screening))
  if (!show) return { show, parameter: null, several: false }
  const parameters = (kind === 'solvents' ? SOLVENT_PARAMETERS : CONDITION_PARAMETERS) as unknown as ScreeningParameter<T>[]
  const varying = varyingParameters(rows, parameters)
  return { show, parameter: varying.length === 1 ? varying[0] : null, several: varying.length > 1 }
}

/** "Screening · temperature", or "Screening" with "more than one parameter changes" */
export function LegacyScreeningHead({ column }: { column: LegacyColumn }) {
  if (!column.show) return null
  return (
    <th className="screening-legacy-head">
      {column.parameter ? `Screening · ${column.parameter}` : 'Screening'}
      {column.several && <div className="muted">more than one parameter changes</div>}
    </th>
  )
}

export function LegacyScreeningCell({ column, letter }: { column: LegacyColumn; letter: string | null | undefined }) {
  if (!column.show) return null
  return <td className="mono screening-legacy-letter">{letter ?? ''}</td>
}
