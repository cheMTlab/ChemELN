export type InputSpec = {
  key: string
  label: string
  unit?: string
  default?: number | string
  type?: 'number' | 'text' | 'select'
  options?: string[]
}
export type Out = { label: string; value: number | string; unit?: string; digits?: number }
export type Vals = Record<string, number | string>

export interface CalcTool {
  kind: 'calc'
  id: string
  category: string
  name: string
  description: string
  inputs: InputSpec[]
  compute: (v: Vals) => Out[]
  keywords?: string
}
export interface FitTool {
  kind: 'fit'
  id: string
  category: string
  name: string
  description: string
  xLabel: string
  yLabel: string
  /** transform raw (x, y) pairs into the linear form */
  transform: (x: number, y: number, p: Vals) => [number, number]
  xAxis: string
  yAxis: string
  params?: InputSpec[]
  results: (slope: number, intercept: number, p: Vals) => Out[]
  example: string
  keywords?: string
}
export interface TableTool {
  kind: 'table'
  id: string
  category: string
  name: string
  description: string
  columns: string[]
  rows: (string | number)[][]
  keywords?: string
}
export type Tool = CalcTool | FitTool | TableTool

// --- tiny DSL ------------------------------------------------------------------------------
type InTuple = [string, string, string?, (number | string)?, Partial<InputSpec>?]
export const I = (t: InTuple): InputSpec => ({ key: t[0], label: t[1], unit: t[2], default: t[3], ...(t[4] ?? {}) })
export const O = (label: string, value: number | string, unit?: string, digits = 4): Out => ({ label, value, unit, digits })
export function calc(id: string, category: string, name: string, description: string, inputs: InTuple[], compute: (v: Vals) => Out[], keywords = ''): CalcTool {
  return { kind: 'calc', id, category, name, description, inputs: inputs.map(I), compute, keywords }
}
export const n = (v: Vals, k: string) => Number(v[k])
export const R = 8.314462618 // J/(mol·K)
export const NA = 6.02214076e23
export const F = 96485.33212 // C/mol
export const h = 6.62607015e-34
export const c0 = 299792458
export const kB = 1.380649e-23
export const K0 = 273.15
