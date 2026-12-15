/** Where an experiment stands, as a coloured dot and a word: planned grey, running blue,
 * completed green, failed red; signed is green with a tick (witnessed says so too). */
import { Group, Text, Tooltip } from '@mantine/core'
import { IconCheck } from '@tabler/icons-react'

export const STATUS_DOT: Record<string, { color: string; label: string }> = {
  planned: { color: '#8e8e93', label: 'Planned' },
  in_progress: { color: '#0a84ff', label: 'Running' },
  completed: { color: '#30a14e', label: 'Completed' },
  failed: { color: '#e5484d', label: 'Failed' },
}
const SIGNED = '#30a14e'

export function statusWord(e: { status: string; signed_at?: string | null; witnessed_at?: string | null }) {
  if (e.witnessed_at) return 'Signed and witnessed'
  if (e.signed_at) return 'Signed'
  return STATUS_DOT[e.status]?.label ?? e.status.replace('_', ' ')
}

export function StatusDot({
  e,
  size = 'sm',
  label = true,
}: {
  e: { status: string; signed_at?: string | null; witnessed_at?: string | null }
  size?: 'xs' | 'sm' | 'md'
  label?: boolean
}) {
  const signed = !!e.signed_at
  const color = signed ? SIGNED : STATUS_DOT[e.status]?.color ?? '#8e8e93'
  const px = size === 'xs' ? 10 : size === 'md' ? 16 : 12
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
      {signed && <IconCheck size={px - 3} stroke={3.2} color="#fff" />}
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
