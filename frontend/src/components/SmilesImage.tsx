import { Box, Text } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'
import { useElementSize } from '@mantine/hooks'
import { useQuery } from '@tanstack/react-query'

import { post } from '../api/client'

const stripSvg = (svg: string) =>
  svg
    .replace(/width='[^']*'/, "width='100%'")
    .replace(/height='[^']*'/, "height='100%'")
    .replace(/<rect[^>]*style='opacity:1.0;fill:#FFFFFF[^>]*><\/rect>/, '')

/** Depicts a SMILES string with RDKit on the server (cached per SMILES). */
export function SmilesImage({ smiles, width = 140, height = 100 }: { smiles: string; width?: number; height?: number }) {
  const q = useQuery({
    queryKey: ['depict', smiles],
    queryFn: () => post<{ svg: string }>('/api/chem/analyse/', { structure: smiles }),
    enabled: !!smiles,
    staleTime: Infinity,
    retry: false,
  })
  if (!smiles) return null
  if (!q.data) return <Box w={width} h={height} />
  // Scale the RDKit SVG to the box (it carries a viewBox), never overflowing narrow columns.
  return (
    <Box
      w={width}
      maw="100%"
      style={{ aspectRatio: `${width} / ${height}` }}
      dangerouslySetInnerHTML={{ __html: stripSvg(q.data.svg) }}
    />
  )
}

// --- schemes -------------------------------------------------------------------------------

type Drawn = { svg: string; width: number; height: number }

/** Draws many structures at one bond length so a scheme looks like it came from ChemDraw. */
function useDepictions(smiles: string[], bond = 24) {
  return useQuery({
    queryKey: ['depict-many', bond, smiles],
    queryFn: () => post<{ items: Drawn[] }>('/api/chem/depict/', { smiles, bond_length: bond }).then((r) => r.items),
    enabled: smiles.length > 0,
    staleTime: Infinity,
    retry: false,
  })
}

export type SchemeToken =
  | { kind: 'mol'; smiles: string; label?: string; number?: number | string }
  | { kind: 'plus' }
  | { kind: 'arrow'; above?: string; below?: string; caption?: string }

const MAX_H = 150

const arrowWidth = (above?: string, below?: string) =>
  Math.min(220, Math.max(80, Math.max((above ?? '').length, (below ?? '').length) * 5.6))

function Arrow({ above, below, caption }: { above?: string; below?: string; caption?: string }) {
  const w = arrowWidth(above, below)
  return (
    <Box style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: w, flexShrink: 0 }}>
      {caption && <Text size="10px" fw={700} c="apple" tt="uppercase" style={{ letterSpacing: '0.05em' }}>{caption}</Text>}
      <Text size="11px" ta="center" lh={1.3} mih={14} style={{ wordBreak: 'break-word' }}>{above}</Text>
      <svg width={w} height={12} viewBox={`0 0 ${w} 12`} style={{ display: 'block', margin: '3px 0' }} aria-hidden>
        <line x1={2} y1={6} x2={w - 9} y2={6} stroke="#1d1d1f" strokeWidth={1.4} />
        <path d={`M${w - 11} 1.5 L${w - 1} 6 L${w - 11} 10.5 Z`} fill="#1d1d1f" />
      </svg>
      <Text size="11px" c="dimmed" ta="center" lh={1.3} mih={14} style={{ wordBreak: 'break-word' }}>{below}</Text>
    </Box>
  )
}

const GAP = 12
const MIN_SCALE = 0.7

/** Structures, plus signs and arrows on one line, scaled together to fit the width
 *  (like a ChemDraw scheme). Only when it would get too small does it wrap instead. */
export function Scheme({ tokens, bond = 24 }: { tokens: SchemeToken[]; bond?: number }) {
  const mols = tokens.filter((t): t is Extract<SchemeToken, { kind: 'mol' }> => t.kind === 'mol')
  const q = useDepictions(mols.map((m) => m.smiles), bond)
  const outer = useElementSize()
  const inner = useElementSize()
  // Natural (one-line) width, measured only while laid out on one line, so switching to the
  // wrapped layout cannot feed back into the decision.
  const natural = useRef(0)
  const [wrap, setWrap] = useState(false)
  if (!wrap && inner.width) natural.current = inner.width
  const key = tokens.map((t) => (t.kind === 'mol' ? t.smiles : t.kind)).join('|')
  useEffect(() => setWrap(false), [key])
  const fit = outer.width && natural.current ? outer.width / natural.current : 1
  useEffect(() => {
    if (!outer.width || !natural.current) return
    setWrap(fit < MIN_SCALE)
  }, [fit, outer.width])
  const scale = wrap ? 1 : Math.min(1, fit)
  let i = 0
  const row = (
    <Box
      ref={inner.ref}
      style={{
        display: 'flex',
        flexWrap: wrap ? 'wrap' : 'nowrap',
        alignItems: 'center',
        justifyContent: 'center',
        columnGap: GAP,
        rowGap: 16,
        width: wrap ? '100%' : 'max-content',
      }}
    >
      {tokens.map((t, k) => {
        if (t.kind === 'plus') return <Text key={k} fz={20} c="dimmed" style={{ marginBottom: 22, flexShrink: 0 }}>+</Text>
        if (t.kind === 'arrow') return <Box key={k} style={{ marginBottom: 22, flexShrink: 0 }}><Arrow {...t} /></Box>
        const d = q.data?.[i++]
        const f = d && d.height > MAX_H ? MAX_H / d.height : 1
        const w = d ? Math.max(36, d.width * f) : 90
        const h = d ? Math.max(20, d.height * f) : 60
        return (
          <Box key={k} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: Math.max(w, 80), flexShrink: 0 }}>
            <Box style={{ minHeight: 60, display: 'flex', alignItems: 'center' }}>
              {d?.svg ? <Box w={w} h={h} dangerouslySetInnerHTML={{ __html: stripSvg(d.svg) }} /> : <Box w={w} h={h} />}
            </Box>
            {t.number !== undefined && <Text size="sm" fw={700} mt={4} lh={1}>{t.number}</Text>}
            {t.label && (
              <Text size="11px" c="dimmed" ta="center" lh={1.25} mt={2} style={{ wordBreak: 'break-word' }}>
                {t.label}
              </Text>
            )}
          </Box>
        )
      })}
    </Box>
  )
  return (
    <Box ref={outer.ref} style={{ width: '100%', overflow: 'hidden' }}>
      {/* same element tree in both modes, so the size observers keep watching the right nodes */}
      <Box style={{ height: !wrap && inner.height ? inner.height * scale : undefined, display: 'flex', justifyContent: 'center' }}>
        <Box style={{ transform: wrap ? undefined : `scale(${scale})`, transformOrigin: 'top center', flexShrink: wrap ? 1 : 0, width: wrap ? '100%' : undefined }}>
          {row}
        </Box>
      </Box>
    </Box>
  )
}

const split = (s: string) => (s ? s.split('.').filter(Boolean) : [])

/** Reaction scheme from a reaction SMILES "A.B>C>D", with optional labels and conditions. */
export function ReactionScheme({
  smiles,
  names = {},
  numbers = {},
  above,
  below,
  caption,
}: {
  smiles: string
  names?: Record<string, string>
  numbers?: Record<string, number>
  above?: string
  below?: string
  caption?: string
}) {
  if (!smiles || !smiles.includes('>')) return null
  const [left, , right] = smiles.split('>')
  const side = (s: string) =>
    split(s).flatMap((m, idx): SchemeToken[] => [
      ...(idx > 0 ? [{ kind: 'plus' } as const] : []),
      { kind: 'mol', smiles: m, label: names[m], number: numbers[m] },
    ])
  return <Scheme tokens={[...side(left), { kind: 'arrow', above, below, caption }, ...side(right)]} />
}
