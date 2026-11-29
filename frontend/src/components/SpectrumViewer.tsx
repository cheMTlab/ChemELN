import { LineChart } from '@mantine/charts'
import { Alert, Group, Loader, Text } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'

import { api, errorText } from '../api/client'
import type { Spectrum } from '../api/modules'

export const isSpectrumFile = (name: string) => /\.(jdx|dx|jcamp|csv|xy|txt)$/i.test(name)

/** Plots a JCAMP-DX or two-column CSV attachment (NMR/IR axes run right-to-left). */
export default function SpectrumViewer({ attachmentId }: { attachmentId: string }) {
  const q = useQuery({
    queryKey: ['spectrum', attachmentId],
    queryFn: () => api<Spectrum>(`/api/attachments/${attachmentId}/spectrum/`),
    retry: false,
    staleTime: Infinity,
  })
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
        series={[{ name: 'y', color: 'apple.6', label: s.y_units || 'intensity' }]}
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
    </div>
  )
}
