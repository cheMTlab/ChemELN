/** Plot: the shapes shared by import, recognition, processing, fits and drawing. */

/** What a series holds: decides the default view, axis direction and the analyses offered. */
export type Kind =
  | 'absorbance' | 'transmittance' | 'emission' | 'excitation' | 'phosphorescence'
  | 'ir' | 'raman' | 'nmr' | 'cd' | 'vcd' | 'chromatogram' | 'decay' | 'irf'
  | 'titration' | 'kinetics' | 'generic'

export const KIND_LABEL: Record<Kind, string> = {
  absorbance: 'Absorbance (UV-Vis)', transmittance: 'Transmittance', emission: 'Emission',
  excitation: 'Excitation', phosphorescence: 'Phosphorescence', ir: 'IR', raman: 'Raman',
  nmr: 'NMR', cd: 'CD (ECD)', vcd: 'VCD', chromatogram: 'Chromatogram (HPLC / GC)',
  decay: 'Lifetime decay', irf: 'IRF (instrument response)', titration: 'Titration',
  kinetics: 'Kinetics trace', generic: 'Other x–y data',
}

/** A block of numbers read from a file, before it is understood. */
export type Table = {
  /** e.g. "file.csv" or "file.xlsx › Sheet1" */
  name: string
  /** the format as read, e.g. "CSV (semicolon, decimal comma)", "JCAMP-DX", "Bruker 1r" */
  format: string
  headers: string[]
  units: string[]
  /** a row above the headers naming the samples (Cary exports) */
  names?: string[]
  columns: number[][]
  meta: Record<string, string>
  /** what the format itself says, when it says it (JCAMP data type, Bruker, FLS "Type") */
  hint?: { kind?: Kind; xLabel?: string; yLabel?: string; xUnit?: string; yUnit?: string; reverseX?: boolean }
  /** explicit x,y column pairs with a name each (formats that pair their columns) */
  pairs?: { x: number; y: number; name: string }[]
  warnings?: string[]
}

export type Step = { op: string; params: Record<string, number | string | boolean> }

export type Series = {
  id: string
  name: string
  file: string
  format: string
  kind: Kind
  /** why the kind was chosen (shown so the user can trust or change it) */
  reason: string
  x: number[]
  y: number[]
  xLabel: string
  xUnit: string
  yLabel: string
  yUnit: string
  meta: Record<string, string>
  /** processing steps applied, in order, on top of x and y */
  steps: Step[]
  hidden?: boolean
  colour?: string
}

export type Processed = { x: number[]; y: number[]; xLabel: string; xUnit: string; yLabel: string; yUnit: string; kind: Kind }
