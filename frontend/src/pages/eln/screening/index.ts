// Screening UI of the lab book (port of abspace ScreeningVariants / ScreeningChart). Mount on a screening's page
// (experiment.kind === 'screening'), inside the "Tables" card under the products table:
//
//   <ScreeningVariants experiment={exp} editable={!locked} onChanged={() => refetch()} />
//
// ScreeningVariants props:
//   experiment  the experiment detail from GET /api/experiments/{id}/ (Experiment of api/modules.ts): reads
//               screening_columns, screening_result_label, screening_reagents, screening_increments, variants and
//               components (is_substrate, mmol_value / mass_value, molecular_weight, density, role, name, id)
//   editable    false when the page is locked (signed, trashed, not editable by the user, printing): plain text
//   onChanged   called after saves the page shows elsewhere (columns, added/deleted variants, best conditions whose
//               yield/result the server writes into the product rows): refetch the experiment
//   onUpdated?  (detail) => void, the new detail after a PATCH of the experiment / a best-variant change
//   canExport?  Excel/Word/PDF links and the chart's Excel; default: lab-book "export" permission (useElnAuth)
// Every save goes through useCellSaves().track (src/eln/cellSaves.ts) when the page provides CellSavesContext.
//
// ScreeningChart {exp, variants, outcomes, canExport?, onClose}: the "Chart…" window (also opened by the table).
// ScreeningExports {experimentId}: the "Export with the reaction: Excel Word PDF" links.
// LegacyScreening*: the read-only "Screening" letter column of old solvent / condition rows (spec §13).
// The read-only variants dialog of the dashboard already exists (VariantsDialog in labbook/ElnDashboard.tsx).
export { default as ScreeningVariants, IncrementControl, signedIncrement } from './ScreeningVariants'
export type { ScreeningVariantsProps } from './ScreeningVariants'
export { default as ScreeningChart, ChartSvg } from './ScreeningChart'
export { default as ScreeningExports } from './ScreeningExports'
export { default as ReagentPicker } from './ReagentPicker'
export { legacyScreeningColumn, LegacyScreeningCell, LegacyScreeningHead } from './LegacyScreening'
export type { LegacyColumn } from './LegacyScreening'
export * from './logic'
export * from './api'
export type * from './types'
