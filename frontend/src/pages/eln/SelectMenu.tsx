/** Tick experiments by what they are (concluded, running, starred, signed…) instead of one by
 * one; manual ticks still work on top. Acts on the experiments shown. */
import { Button, Menu } from '@mantine/core'
import { IconChecks, IconChevronDown } from '@tabler/icons-react'

import type { ExperimentSummary } from '../../api/modules'
import { StatusDot } from './status'

type Row = ExperimentSummary & { rating?: number | null }

export const SELECTIONS: { id: string; label: string; test: (e: Row, mine: boolean) => boolean; dot?: { status: string; signed_at?: string } }[] = [
  { id: 'all', label: 'Everything shown', test: () => true },
  { id: 'planned', label: 'Planned', test: (e) => e.status === 'planned', dot: { status: 'planned' } },
  { id: 'running', label: 'Running', test: (e) => e.status === 'in_progress', dot: { status: 'in_progress' } },
  { id: 'concluded', label: 'Concluded (completed or failed)', test: (e) => e.status === 'completed' || e.status === 'failed' },
  { id: 'completed', label: 'Completed', test: (e) => e.status === 'completed', dot: { status: 'completed' } },
  { id: 'failed', label: 'Failed', test: (e) => e.status === 'failed', dot: { status: 'failed' } },
  { id: 'signed', label: 'Signed', test: (e) => !!e.signed_at, dot: { status: 'completed', signed_at: 'x' } },
  { id: 'unsigned', label: 'Not signed yet', test: (e) => !e.signed_at },
  { id: 'starred', label: 'Starred (any outcome rating)', test: (e) => !!e.rating },
  { id: 'good', label: 'Rated ★★★★ or better', test: (e) => (e.rating ?? 0) >= 4 },
  { id: 'mine', label: 'Mine', test: (_e, mine) => mine },
  { id: 'my-planned', label: 'My planned (can be deleted)', test: (e, mine) => mine && e.status === 'planned' && !e.is_locked },
]

export function SelectMenu({ rows, isMine, onPick }: { rows: Row[]; isMine: (e: Row) => boolean; onPick: (ids: string[]) => void }) {
  return (
    <Menu position="bottom-start" shadow="md" width={280}>
      <Menu.Target>
        <Button size="xs" variant="default" leftSection={<IconChecks size={14} />} rightSection={<IconChevronDown size={12} />} disabled={!rows.length}>
          Select
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>Tick the experiments shown that are…</Menu.Label>
        {SELECTIONS.map((s) => {
          const n = rows.filter((e) => s.test(e, isMine(e))).length
          return (
            <Menu.Item key={s.id} disabled={!n} leftSection={s.dot ? <StatusDot e={s.dot} size="xs" label={false} /> : null} rightSection={<span style={{ color: 'var(--mantine-color-dimmed)', fontSize: 12 }}>{n}</span>}
              onClick={() => onPick(rows.filter((e) => s.test(e, isMine(e))).map((e) => e.id))}>
              {s.label}
            </Menu.Item>
          )
        })}
        <Menu.Divider />
        <Menu.Item onClick={() => onPick([])}>Untick all</Menu.Item>
      </Menu.Dropdown>
    </Menu>
  )
}
