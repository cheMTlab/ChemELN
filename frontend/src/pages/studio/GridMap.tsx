/** A 2D relaxed scan (two bonds on a grid) as an energy map: the lowest path across it, its
 * saddle points (TS guesses) and intermediates. Every cell can be tapped. */

export type Grid = { n: number; d1: number[]; d2: number[]; energy: number[][]; bonds: number[][] }
type Spot = { i: number; j: number; frame: number; energy: number; d1: number; d2: number; bond?: number; step?: number }
export type GridAnalysis = { kind: 'concerted' | 'asynchronous' | 'stepwise' | 'barrierless'; path: number[][]; saddles: Spot[]; intermediates: Spot[]; barrier: number }

export const KIND_TEXT: Record<GridAnalysis['kind'], string> = {
  concerted: 'Concerted: one TS, both bonds change together.',
  asynchronous: 'Concerted but asynchronous: one TS, one bond runs ahead of the other.',
  stepwise: 'Stepwise: an intermediate sits between two TSs. Find each TS from its saddle, or find the first and continue from the intermediate.',
  barrierless: 'No barrier along the lowest path at this level.',
}

// viridis-like ramp, low energy dark → high energy light
const STOPS = ['#440154', '#3b528b', '#21908d', '#5dc963', '#fde725']
function ramp(t: number) {
  const x = Math.min(1, Math.max(0, t)) * (STOPS.length - 1)
  const k = Math.min(STOPS.length - 2, Math.floor(x))
  const f = x - k
  const a = STOPS[k].match(/\w\w/g)!.map((h) => parseInt(h, 16))
  const b = STOPS[k + 1].match(/\w\w/g)!.map((h) => parseInt(h, 16))
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * f)).join(',')})`
}

export default function GridMap({ grid, analysis, selected, onSelect, tried = [], labels }: {
  grid: Grid; analysis?: GridAnalysis | null; selected: number; onSelect: (frame: number) => void; tried?: number[]; labels: [string, string]
}) {
  const { n, energy, d1, d2 } = grid
  const S = Math.max(22, Math.min(40, Math.floor(360 / n)))
  const L = 58, T = 10, B = 44, R = 70
  const W = L + n * S + R, H = T + n * S + B
  const flat = energy.flat()
  // clip the colour scale so a few very high corners do not wash out the rest
  const sorted = [...flat].sort((a, b) => a - b)
  const lo = sorted[0], hi = sorted[Math.floor(0.95 * (sorted.length - 1))]
  const t = (e: number) => (e - lo) / (hi - lo || 1)
  // bond 1 runs up (rows), bond 2 runs right (columns); the start is the bottom-left corner
  const cx = (j: number) => L + j * S + S / 2
  const cy = (i: number) => T + (n - 1 - i) * S + S / 2
  const path = (analysis?.path ?? []).map(([i, j], k) => `${k ? 'L' : 'M'}${cx(j)},${cy(i)}`).join(' ')
  const sel = { i: Math.floor(selected / n), j: selected % n }
  const fmt = (v: number) => v.toFixed(2)
  const stepwise = analysis?.kind === 'stepwise'
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxWidth: W, display: 'block', touchAction: 'manipulation' }} role="img" aria-label="Energy map of the 2D scan">
      {energy.map((row, i) => row.map((e, j) => (
        <rect key={`${i}-${j}`} x={L + j * S} y={T + (n - 1 - i) * S} width={S} height={S} fill={ramp(t(e))} onClick={() => onSelect(i * n + j)} style={{ cursor: 'pointer' }}>
          <title>{`${labels[0]} ${fmt(d1[i])} Å, ${labels[1]} ${fmt(d2[j])} Å: ${e.toFixed(1)} kcal/mol`}</title>
        </rect>
      )))}
      {path && <path d={path} fill="none" stroke="#fff" strokeWidth={2.4} strokeLinejoin="round" strokeDasharray="5 3" pointerEvents="none" />}
      {tried.map((f) => <circle key={`t${f}`} cx={cx(f % n)} cy={cy(Math.floor(f / n))} r={S * 0.16} fill="none" stroke="#fff" strokeWidth={1.5} pointerEvents="none" />)}
      {(analysis?.intermediates ?? []).map((m) => (
        <g key={`m${m.frame}`} pointerEvents="none">
          <circle cx={cx(m.j)} cy={cy(m.i)} r={S * 0.28} fill="#fff" stroke="#1d1d1f" strokeWidth={1.2} />
          <text x={cx(m.j)} y={cy(m.i) + 3.5} fontSize="10" fontWeight={700} textAnchor="middle" fill="#1d1d1f">I</text>
        </g>
      ))}
      {(analysis?.saddles ?? []).map((s, k) => {
        // stepwise: every saddle is a TS (TS1, TS2 in path order); otherwise the highest is the
        // TS and lower bumps on the path are drawn small, unlabelled
        const main = stepwise || k === 0
        const x = cx(s.j), y = cy(s.i), r = S * (main ? 0.34 : 0.2)
        return (
          <g key={`s${s.frame}`} pointerEvents="none">
            <path d={`M${x},${y - r} L${x + r},${y} L${x},${y + r} L${x - r},${y} Z`} fill={main ? '#ff9500' : 'none'} stroke={main ? '#fff' : '#ff9500'} strokeWidth={main ? 1.4 : 2} />
            {main && <text x={x} y={y + 3.5} fontSize="9" fontWeight={700} textAnchor="middle" fill="#fff">{stepwise ? `TS${s.step}` : 'TS'}</text>}
          </g>
        )
      })}
      <rect x={L + sel.j * S + 1} y={T + (n - 1 - sel.i) * S + 1} width={S - 2} height={S - 2} fill="none" stroke="#ff2d55" strokeWidth={2.5} pointerEvents="none" />
      {/* axes */}
      {[0, n - 1].map((k) => (
        <g key={k}>
          <text x={cx(k)} y={T + n * S + 13} fontSize="10" textAnchor="middle" fill="#86868b">{fmt(d2[k])}</text>
          <text x={L - 5} y={cy(k) + 3} fontSize="10" textAnchor="end" fill="#86868b">{fmt(d1[k])}</text>
        </g>
      ))}
      <text x={L + (n * S) / 2} y={H - 14} fontSize="11" textAnchor="middle" fill="#1d1d1f">{labels[1]} (Å) →</text>
      <text x={14} y={T + (n * S) / 2} fontSize="11" textAnchor="middle" fill="#1d1d1f" transform={`rotate(-90 14 ${T + (n * S) / 2})`}>{labels[0]} (Å) →</text>
      {/* colour key */}
      {Array.from({ length: 24 }, (_, k) => (
        <rect key={`k${k}`} x={L + n * S + 18} y={T + ((23 - k) / 24) * n * S} width={12} height={(n * S) / 24 + 0.5} fill={ramp(k / 23)} />
      ))}
      <text x={L + n * S + 34} y={T + 9} fontSize="10" fill="#86868b">{hi.toFixed(0)}</text>
      <text x={L + n * S + 34} y={T + n * S} fontSize="10" fill="#86868b">{lo.toFixed(0)}</text>
      <text x={L + n * S + 18} y={T + n * S + 13} fontSize="9" fill="#86868b">kcal/mol</text>
    </svg>
  )
}
