/** Where an experiment stands, as a coloured dot and a word (the lab-book statuses): draft grey, in progress blue,
 * completed green (orange when it did not work), discarded red; signed is green with a tick (countersigned says so
 * too). */
import { Group, Text, Tooltip } from '@mantine/core'
import { IconAlertTriangle, IconCheck, IconPencil, IconProgress, IconSignature, IconX } from '@tabler/icons-react'

import { STATUS_LABELS } from '../../eln/labels'

export const STATUS_DOT: Record<string, { color: string; label: string }> = {
  draft: { color: '#8e8e93', label: STATUS_LABELS.draft },
  in_progress: { color: '#0a84ff', label: STATUS_LABELS.in_progress },
  completed: { color: '#30a14e', label: STATUS_LABELS.completed },
  discarded: { color: '#e5484d', label: STATUS_LABELS.discarded },
}
const SIGNED = '#30a14e'
const DID_NOT_WORK = '#f08c00'

// The second cue of each status (the palette's STATUS_CUES), drawn in the dot when the chosen palette is
// colour-blind-safe (it sets data-status-shapes="on" on <html>)
const CUE_ICONS = { draft: IconPencil, in_progress: IconProgress, completed: IconCheck, discarded: IconX, failed: IconAlertTriangle, signed: IconSignature }
const shapesOn = () => typeof document !== 'undefined' && document.documentElement.dataset.statusShapes === 'on'

type Dotted = { status: string; outcome?: string | null; signed_at?: string | null; witnessed_at?: string | null }

export function statusWord(e: Dotted) {
  if (e.witnessed_at) return 'Signed and countersigned'
  if (e.signed_at) return 'Signed'
  const word = STATUS_DOT[e.status]?.label ?? e.status.replace('_', ' ')
  return e.outcome === 'failed' ? `${word}, did not work` : e.outcome === 'worked' ? `${word}, worked` : word
}

export function StatusDot({
  e,
  size = 'sm',
  label = true,
}: {
  e: Dotted
  size?: 'xs' | 'sm' | 'md'
  label?: boolean
}) {
  const signed = !!e.signed_at
  // the same colours as the lab book's dots: CSS variables a colour-vision palette may set (these are the defaults)
  const failed = !signed && e.outcome === 'failed' && e.status === 'completed'
  const color = signed ? `var(--ct-status-signed, ${SIGNED})`
    : failed ? `var(--ct-status-warning, ${DID_NOT_WORK})`
      : `var(--ct-status-${e.status}, ${STATUS_DOT[e.status]?.color ?? '#8e8e93'})`
  const cue = signed ? 'signed' : failed ? 'failed' : e.status
  const Cue = shapesOn() ? CUE_ICONS[cue as keyof typeof CUE_ICONS] : signed ? IconCheck : null
  const px = (size === 'xs' ? 10 : size === 'md' ? 16 : 12) + (shapesOn() ? 2 : 0)
  const word = statusWord(e)
  const dot = (
    <span
      className="ct-status-dot"
      aria-hidden
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: px,
        height: px,
        borderRadius: '50%',
        background: color,
        flexShrink: 0,
        printColorAdjust: 'exact',
        WebkitPrintColorAdjust: 'exact',
      }}
    >
      {Cue && <Cue size={px - 3} stroke={3} color="#fff" />}
    </span>
  )
  if (!label) return <Tooltip label={word}><span style={{ display: 'inline-flex' }} role="img" aria-label={word}>{dot}</span></Tooltip>
  return (
    <Group gap={6} wrap="nowrap" style={{ display: 'inline-flex' }}>
      {dot}
      <Text span size={size === 'md' ? 'sm' : 'xs'} fw={500} c="dark.6">{word}</Text>
    </Group>
  )
}
