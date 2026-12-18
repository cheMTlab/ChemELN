import { BarChart, LineChart } from '@mantine/charts'
import { Alert, Badge, Group, Loader, Text } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'

import { api, errorText } from '../api/client'
import type { Spectrum } from '../api/modules'
import { useChartPalette } from './chartPalette'

export const isSpectrumFile = (name: string) => /\.(jdx|dx|jcamp|csv|xy|txt|mzml|zip)$/i.test(name)

/** Plots a JCAMP-DX, CSV, Bruker (zipped experiment) or mzML attachment (NMR/IR axes run right-to-left). */
export default function SpectrumViewer({ attachmentId }: { attachmentId: string }) {
  const q = useQuery({
    queryKey: ['spectrum', attachmentId],
    queryFn: () => api<Spectrum>(`/api/attachments/${attachmentId}/spectrum/`),
    retry: false,
    staleTime: Infinity,
  })
  const pal = useChartPalette()
  if (q.isPending) return <Loader size="sm" />
  if (q.isError) return <Alert color="gray">{errorText(q.error)}</Alert>
  const s = q.data
  return (
    <div>
      <Group justify="space-between" mb={4}>
        <Text fw={600}>{s.title || 'Spectrum'}</Text>
        <Text size="xs" c="dimmed">
          {s.data_type} · {s.n.toLocaleString()} points
        </Text>
      </Group>
      <LineChart
        h={340}
        data={s.points}
        dataKey="x"
        series={[{ name: 'y', color: pal.style(0).colour, label: s.y_units || 'intensity' }]}
        withDots={false}
        withTooltip
        curveType="linear"
        strokeWidth={1.2}
        gridAxis="x"
        xAxisLabel={s.x_units}
        xAxisProps={{
          type: 'number',
          domain: ['dataMin', 'dataMax'],
          reversed: s.reverse_x,
          tickFormatter: (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2)),
        }}
        yAxisProps={{ width: 60 }}
      />
      {s.meta && (
        <Group gap={6} mt={6}>
          {Object.entries(s.meta).filter(([, v]) => v !== '' && v !== null).map(([k, v]) => (
            <Badge key={k} variant="light" color="gray" tt="none">{k.replace(/_/g, ' ')}: {String(v)}</Badge>
          ))}
        </Group>
      )}
      {s.mass_spectrum && s.mass_spectrum.peaks.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <Group justify="space-between" mb={4}>
            <Text fw={600} size="sm">Mass spectrum at the TIC maximum ({s.mass_spectrum.retention_time.toFixed(2)} min)</Text>
            {s.mass_spectrum.base_peak !== null && <Text size="xs" c="dimmed">base peak m/z {s.mass_spectrum.base_peak.toFixed(4)}</Text>}
          </Group>
          <BarChart
            h={220}
            data={s.mass_spectrum.peaks}
            dataKey="mz"
            series={[{ name: 'intensity', color: pal.style(0).colour }]}
            xAxisProps={{ type: 'number', domain: ['dataMin - 5', 'dataMax + 5'], tickFormatter: (v: number) => v.toFixed(0) }}
            barProps={{ maxBarSize: 3 }}
            withTooltip
            xAxisLabel="m/z"
            yAxisProps={{ width: 60 }}
          />
        </div>
      )}
    </div>
  )
}
