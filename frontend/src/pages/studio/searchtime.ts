/** Rough wall time of a TS search, from the 115-reaction benchmark (GFN2-xTB, a few cores). */

export type Depth = 'quick' | 'thorough'

/** A typical run and a slow one (retries, rescue), in seconds. */
export function estimateSeconds(nAtoms: number, opts: { grid?: number | null; depth: Depth; direct?: boolean }) {
  let typical = 10 + 1.5 * nAtoms
  if (opts.direct) typical *= 0.6
  if (opts.grid) typical *= 1.3 * (opts.grid / 8) ** 2
  if (opts.depth === 'quick' && !opts.grid) typical *= 0.6
  const slow = typical * (opts.depth === 'quick' ? 1.5 : 4)
  return { typical, slow }
}

export function formatDuration(s: number) {
  if (s < 50) return `${Math.max(10, Math.round(s / 10) * 10)} s`
  const m = Math.round(s / 60)
  return m <= 1 ? 'about a minute' : `${m} min`
}
