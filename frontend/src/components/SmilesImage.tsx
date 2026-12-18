import { Box, Text } from '@mantine/core'
import { useElementSize } from '@mantine/hooks'
import { useQuery } from '@tanstack/react-query'

import { post } from '../api/client'
import { partMolecules } from '../eln/groupedReactionSmiles'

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
  | { kind: 'slot'; label: string }

const MAX_H = 150

const arrowWidth = (above?: string, below?: string) =>
  Math.min(220, Math.max(110, Math.max((above ?? '').length, (below ?? '').length) * 5.6))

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

/** Structures, plus signs and arrows always on one line (never wrapped onto a second line),
 *  scaled together so the whole reaction fits the width, like a ChemDraw scheme. */
export function Scheme({ tokens, bond = 24 }: { tokens: SchemeToken[]; bond?: number }) {
  const mols = tokens.filter((t): t is Extract<SchemeToken, { kind: 'mol' }> => t.kind === 'mol')
  const q = useDepictions(mols.map((m) => m.smiles), bond)
  const outer = useElementSize()
  const inner = useElementSize()
  const scale = outer.width && inner.width ? Math.min(1, outer.width / inner.width) : 1
  let i = 0
  const row = (
    <Box
      ref={inner.ref}
      style={{
        display: 'flex',
        flexWrap: 'nowrap',
        alignItems: 'center',
        justifyContent: 'center',
        columnGap: GAP,
        width: 'max-content',
      }}
    >
      {tokens.map((t, k) => {
        if (t.kind === 'plus') return <Text key={k} fz={20} c="dimmed" style={{ marginBottom: 22, flexShrink: 0 }}>+</Text>
        if (t.kind === 'arrow') return <Box key={k} style={{ marginBottom: 22, flexShrink: 0 }}><Arrow {...t} /></Box>
        if (t.kind === 'slot')
          return (
            <Box key={k} style={{ width: 110, height: 70, marginBottom: 22, flexShrink: 0, border: '1.5px dashed var(--mantine-color-gray-4)', borderRadius: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 6 }}>
              <Text size="11px" c="dimmed" ta="center" lh={1.25}>{t.label}</Text>
            </Box>
          )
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
    <Box ref={outer.ref} style={{ width: '100%', minWidth: 0, maxWidth: '100%', overflow: 'hidden' }}>
      <Box style={{ height: inner.height ? inner.height * scale : undefined, display: 'flex', justifyContent: 'center' }}>
        <Box style={{ transform: `scale(${scale})`, transformOrigin: 'top center', flexShrink: 0 }}>
          {row}
        </Box>
      </Box>
    </Box>
  )
}

// a salt drawn as one species, "(A.B)", stays one molecule "A.B"
const split = (s: string) => (s ? partMolecules(s) : [])

/** Reaction scheme from a reaction SMILES "A.B>C>D", with optional labels and conditions.
 *  With `slots`, an empty side shows a dashed box instead, so the arrow is always there. */
export function ReactionScheme({
  smiles,
  names = {},
  numbers = {},
  above,
  below,
  caption,
  slots,
}: {
  smiles: string
  names?: Record<string, string>
  numbers?: Record<string, number>
  above?: string
  below?: string
  caption?: string
  slots?: [string, string]
}) {
  if (!slots && (!smiles || !smiles.includes('>'))) return null
  const [left = '', , right = ''] = (smiles || '').split('>')
  const side = (s: string, slot?: string): SchemeToken[] => {
    const mols = split(s)
    if (!mols.length) return slot ? [{ kind: 'slot', label: slot }] : []
    return mols.flatMap((m, idx): SchemeToken[] => [
      ...(idx > 0 ? [{ kind: 'plus' } as const] : []),
      { kind: 'mol', smiles: m, label: names[m], number: numbers[m] },
    ])
  }
  return <Scheme tokens={[...side(left, slots?.[0]), { kind: 'arrow', above, below, caption }, ...side(right, slots?.[1])]} />
}
