/** Which energy a profile shows: ΔE, ΔE + ZPE, ΔH or ΔG, with or without the quasi-harmonic
 * (GoodVibes: Grimme qRRHO entropy, Head-Gordon enthalpy) corrections. The choice is remembered
 * and shared by every profile in the studio. */
import { Group, SegmentedControl, Switch, Tooltip } from '@mantine/core'
import { useEffect, useState } from 'react'

export type EnergyRow = {
  e: number | null
  e_zpe?: number | null
  h?: number | null
  h_rrho?: number | null
  g: number | null
  g_rrho?: number | null
}
export type EnergyKind = 'e' | 'zpe' | 'h' | 'g'
export type EnergyChoice = { kind: EnergyKind; qh: boolean }

const KEY = 'chemtlab.energy'
const EVENT = 'chemtlab-energy'

/** A property with its own convention keeps its own remembered choice: BDEs are quoted as ΔH. */
export type EnergyScope = { key: string; initial: EnergyChoice }
export const BDE_ENERGY: EnergyScope = { key: 'bde', initial: { kind: 'h', qh: true } }

function read(scope?: EnergyScope): EnergyChoice {
  try {
    const v = JSON.parse(localStorage.getItem(scope ? `${KEY}.${scope.key}` : KEY) ?? '')
    if (['e', 'zpe', 'h', 'g'].includes(v.kind)) return { kind: v.kind, qh: v.qh !== false }
  } catch { /* first visit */ }
  return scope?.initial ?? { kind: 'g', qh: true }
}

export function useEnergyChoice(scope?: EnergyScope): [EnergyChoice, (c: EnergyChoice) => void] {
  const [c, setC] = useState(() => read(scope))
  const key = scope?.key
  useEffect(() => {
    const on = () => setC(read(scope))
    window.addEventListener(EVENT, on)
    return () => window.removeEventListener(EVENT, on)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  const set = (v: EnergyChoice) => {
    localStorage.setItem(scope ? `${KEY}.${scope.key}` : KEY, JSON.stringify(v))
    setC(v)
    window.dispatchEvent(new Event(EVENT))
  }
  return [c, set]
}

export function pickEnergy(r: EnergyRow | undefined | null, c: EnergyChoice): number | null {
  if (!r) return null
  if (c.kind === 'e') return r.e
  if (c.kind === 'zpe') return r.e_zpe ?? null
  if (c.kind === 'h') return (c.qh ? r.h : r.h_rrho) ?? null
  return (c.qh ? r.g : r.g_rrho) ?? null
}

export const SYMBOL: Record<EnergyKind, string> = { e: 'ΔE', zpe: 'ΔE+ZPE', h: 'ΔH', g: 'ΔG' }

export function energyLabel(c: EnergyChoice, temperature = 298.15): string {
  if (c.kind === 'e') return 'ΔE (electronic)'
  if (c.kind === 'zpe') return 'ΔE + ZPE (0 K)'
  const how = c.qh ? 'quasi-harmonic' : 'harmonic RRHO'
  return c.kind === 'h' ? `ΔH (${how}, ${temperature} K)` : `ΔG (${how}, ${temperature} K, 1 M)`
}

export const axisLabel = (c: EnergyChoice) => `${SYMBOL[c.kind]} (kcal/mol)`

/** `unavailable`: kinds greyed out (no frequencies for some species), with the reason on hover. */
export function EnergyChooser({ value, onChange, unavailable }: { value: EnergyChoice; onChange: (c: EnergyChoice) => void; unavailable?: { kinds: EnergyKind[]; reason: string } }) {
  const off = new Set(unavailable?.kinds ?? [])
  return (
    <Group gap="xs" wrap="nowrap">
      <SegmentedControl
        size="xs"
        value={value.kind}
        onChange={(k) => onChange({ ...value, kind: k as EnergyKind })}
        data={(['e', 'zpe', 'h', 'g'] as EnergyKind[]).map((k) => ({
          value: k,
          disabled: off.has(k) && value.kind !== k,
          label: off.has(k) ? <Tooltip label={unavailable?.reason || 'Needs frequencies'} multiline w={280}><span>{SYMBOL[k]}</span></Tooltip> : SYMBOL[k],
        }))}
      />
      <Tooltip label="GoodVibes quasi-harmonic corrections: low frequencies (below 100 cm⁻¹) are treated as free rotors for S (Grimme) and H (Head-Gordon)" multiline w={280}>
        <span>
          <Switch size="xs" label="quasi-harmonic" checked={value.qh} disabled={value.kind === 'e' || value.kind === 'zpe'} onChange={(e) => onChange({ ...value, qh: e.currentTarget.checked })} />
        </span>
      </Tooltip>
    </Group>
  )
}

/** The rows of a profile as a table: label, the calculations' codes, kind and every energy,
 * kcal/mol. */
export function energyTable(sp: ({ label: string; kind: string; codes?: string[] } & EnergyRow)[]): unknown[][] {
  return [
    ['species', 'calculations', 'kind', 'ΔE', 'ΔE+ZPE', 'ΔH (RRHO)', 'ΔH (quasi-harmonic)', 'ΔG (RRHO)', 'ΔG (quasi-harmonic)'],
    ...sp.map((x) => [x.label, (x.codes ?? []).join('; '), x.kind === 'ts' ? 'TS' : 'minimum', x.e, x.e_zpe, x.h_rrho, x.h, x.g_rrho, x.g]),
  ]
}
