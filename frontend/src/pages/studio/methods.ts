/** The method registry (backend methods.py): xtb's levels, g-xTB, OMNI-P3x and any method an
 * administrator added in Settings → Methods. Pickers offer each one for the calculations it
 * can run. */
import { useQuery } from '@tanstack/react-query'

import { api } from '../../api/client'

export type MethodDetail = {
  id: string; key: string; name: string; executable: string; template: string; opt_flag: string; solvent_flag: string
  output_format: 'xtb' | 'extxyz' | 'orca'; output_file: string; capabilities: string[]; reference: string; reference_url: string
  enabled: boolean; validated: boolean; validation_log: string; validated_at: string | null
}

export type Method = {
  key: string; name: string; builtin: boolean; available: boolean; capabilities: string[]
  kinds: 'all' | string[]; reference: string; reference_url: string; ref_key: string | null
  id?: string; disabled?: boolean; detail?: MethodDetail
}

/** Until the registry loads (or if it fails): xtb's own levels, as before. */
export const XTB_METHODS: Method[] = [
  ['gfn2', 'GFN2-xTB'], ['gfn1', 'GFN1-xTB'], ['gfn0', 'GFN0-xTB'], ['gfnff', 'GFN-FF (force field)'],
].map(([key, name]) => ({ key, name, builtin: true, available: true, capabilities: ['energy', 'opt', 'hessian', 'solvent'], kinds: 'all', reference: '', reference_url: '', ref_key: key }))

export function useMethods() {
  const q = useQuery({ queryKey: ['methods'], queryFn: () => api<Method[]>('/api/chem/methods/'), staleTime: 60_000 })
  return { ...q, methods: q.data ?? XTB_METHODS }
}

/** Calculations that run at the chosen level of theory (the rest have their own method). */
export const USES_METHOD = ['xtb_sp', 'xtb_opt', 'xtb_hess', 'xtb_freq', 'xtb_ts', 'xtb_scan', 'xtb_confs', 'xtb_fukui', 'xtb_ipea', 'crest']

export const canRun = (m: Method | undefined, kind: string) => !m || m.kinds === 'all' || m.kinds.includes(kind)

/** Why a method cannot be used here, or null. */
export function methodProblem(m: Method | undefined, kind: string, opts: { solvent?: string; multiplicity?: number } = {}): string | null {
  if (!m) return null
  if (!m.available) return `${m.name} is not installed (or has not passed its test) on this server.`
  if (!canRun(m, kind)) return `${m.name} runs ${m.capabilities.filter((c) => c !== 'solvent').map((c) => (c === 'opt' ? 'optimisations' : c === 'energy' ? 'single points' : c)).join(' and ')} only.`
  if (opts.solvent && !m.capabilities.includes('solvent')) return `${m.name} has no implicit solvent: choose the gas phase.`
  if (m.key === 'omnip3x' && (opts.multiplicity ?? 1) !== 1) return 'OMNI-P3x covers closed-shell singlets only.'
  return null
}

/** Select data: every method, those that cannot run this kind greyed out. */
export function methodOptions(list: Method[], kind?: string) {
  return list.filter((m) => !m.disabled).map((m) => ({
    value: m.key,
    label: m.available ? m.name : `${m.name} (not installed)`,
    disabled: !m.available || (kind ? !canRun(m, kind) : false),
  }))
}
