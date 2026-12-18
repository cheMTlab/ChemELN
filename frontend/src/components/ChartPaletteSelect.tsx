/** The one chart-colours setting: a palette (with its swatches) and line patterns + markers.
 * Used by Plot's style panel, the Studio and the account page; saved with the account. */
import { Box, Group, Select, Stack, Switch, Text } from '@mantine/core'

import { PALETTE_IDS, PALETTES, type PaletteId, useChartPalette } from './chartPalette'

const GROUPS: { label: string; kind: (typeof PALETTES)[PaletteId]['kind'] }[] = [
  { label: 'Colour-blind safe', kind: 'qualitative' },
  { label: 'Sequential (series in order)', kind: 'sequential' },
  { label: 'Print', kind: 'print' },
]

export function Swatches({ id, n = 8, size = 10 }: { id: PaletteId; n?: number; size?: number }) {
  const p = PALETTES[id]
  const cs = p.kind === 'sequential' ? Array.from({ length: 6 }, (_, i) => p.colours[Math.round((i * (p.colours.length - 1) * 0.85) / 5)]) : p.colours.slice(0, n)
  return (
    <Group gap={2} wrap="nowrap" aria-hidden>
      {cs.map((c, i) => <Box key={i} w={size} h={size} style={{ background: c, borderRadius: 2, flex: 'none' }} />)}
    </Group>
  )
}

export default function ChartPaletteSelect({ size = 'xs', describe = false }: { size?: 'xs' | 'sm'; describe?: boolean }) {
  const chart = useChartPalette()
  const data = GROUPS.map((g) => ({
    group: g.label,
    items: PALETTE_IDS.filter((id) => PALETTES[id].kind === g.kind && (g.kind !== 'qualitative' || PALETTES[id].safe)).map((id) => ({ value: id, label: PALETTES[id].label })),
  })).concat([{ group: 'Other', items: [{ value: 'classic', label: PALETTES.classic.label }] }])
  const p = PALETTES[chart.palette]
  return (
    <Stack gap={6}>
      <Select size={size} label="Chart colours" value={chart.palette} allowDeselect={false} data={data}
        onChange={(v) => v && chart.setPalette(v as PaletteId)}
        renderOption={({ option }) => (
          <Group gap="xs" wrap="nowrap">
            <Swatches id={option.value as PaletteId} size={9} />
            <Text size="xs">{option.label}</Text>
          </Group>
        )}
        description={describe ? `${p.note}. Used by every chart: Plot, energy profiles, scans and spectra.` : p.note} />
      <Swatches id={chart.palette} size={12} />
      <Switch size={size} label="Line styles and markers, so series differ without colour" checked={chart.shapes || p.kind === 'print'} disabled={p.kind === 'print'}
        onChange={(e) => chart.setShapes(e.currentTarget.checked)} />
    </Stack>
  )
}
