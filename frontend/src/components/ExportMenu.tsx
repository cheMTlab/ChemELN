/** One small "Export" menu for any chart: CSV of the numbers, PNG or SVG of the picture. */
import { Button, Menu } from '@mantine/core'
import { IconDownload } from '@tabler/icons-react'
import type { RefObject } from 'react'

import { downloadCsv, exportChartPng, exportChartSvg } from './exporting'

export default function ExportMenu({ target, name, csv }: { target: RefObject<HTMLElement | null>; name: string; csv?: () => unknown[][] }) {
  const file = name.replace(/[^\w.-]+/g, '_').slice(0, 80) || 'chart'
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <Button size="compact-xs" variant="subtle" leftSection={<IconDownload size={12} />}>Export</Button>
      </Menu.Target>
      <Menu.Dropdown>
        {csv && <Menu.Item onClick={() => downloadCsv(file, csv())}>Data (CSV)</Menu.Item>}
        <Menu.Item onClick={() => exportChartPng(target.current, file)}>Picture (PNG)</Menu.Item>
        <Menu.Item onClick={() => exportChartSvg(target.current, file)}>Vector (SVG)</Menu.Item>
      </Menu.Dropdown>
    </Menu>
  )
}
