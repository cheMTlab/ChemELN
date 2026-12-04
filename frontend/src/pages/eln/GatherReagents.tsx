/** Before starting a reaction (on the phone): where every bottle is, tick them off, and scan each
 * label so the bottle shows "in use by <you>" for everyone else. */
import { Alert, Badge, Button, Card, Checkbox, Group, Stack, Text, TextInput } from '@mantine/core'
import { IconBarcode, IconMapPin } from '@tabler/icons-react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'react'

import { api, post } from '../../api/client'
import type { Component } from '../../api/modules'
import type { Container, Page } from '../../api/types'
import BarcodeScanner from '../../components/BarcodeScanner'
import { notifyError, notifyOk } from '../../components/pickers'

type Row = Component & { container_place?: string; container_label_code?: string; container_status?: string; container_in_use_by?: string }

const amount = (c: Row) =>
  c.used_volume_ml ? `${Number(c.used_volume_ml.toPrecision(3))} mL` : c.used_mass_mg ? `${Number(c.used_mass_mg.toPrecision(3))} mg`
    : c.volume_ml ? `${Number(c.volume_ml.toPrecision(3))} mL` : c.mass_mg ? `${Number(c.mass_mg.toPrecision(3))} mg` : ''

export default function GatherReagents({ experimentId, components }: { experimentId: string; components: Component[] }) {
  const qc = useQueryClient()
  const rows = (components as Row[]).filter((c) => c.role !== 'product' && c.container)
  const [got, setGot] = useState<Record<string, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem(`ct-gather-${experimentId}`) || '{}') } catch { return {} }
  })
  const [scanning, setScanning] = useState(false)
  const [typed, setTyped] = useState('')
  const [last, setLast] = useState<string | null>(null)
  const mark = (id: string, v: boolean) => {
    const next = { ...got, [id]: v }
    setGot(next)
    localStorage.setItem(`ct-gather-${experimentId}`, JSON.stringify(next))
  }
  const inUse = useMutation({
    mutationFn: (containerId: string) => post<Container>(`/api/containers/${containerId}/status/`, { status: 'in_use', note: 'Scanned for a reaction' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['experiment', experimentId] }),
    onError: notifyError,
  })
  const onCode = useCallback(async (raw: string) => {
    const code = raw.trim()
    if (!code) return
    const row = rows.find((c) => c.container_barcode === code || (c.container_label_code && c.container_label_code.toUpperCase() === code.toUpperCase()))
    if (row) {
      mark(row.id, true)
      inUse.mutate(row.container!)
      setLast(`${row.name}: in use by you`)
      notifyOk(`${row.name} found: marked in use by you`)
      return
    }
    // a bottle that is not in this reaction: say which one it is
    try {
      const hit = await api<Page<Container>>(`/api/containers/?barcode=${encodeURIComponent(code)}`)
      setLast(hit.results[0] ? `${hit.results[0].compound_detail.name} (${code}) is not in this reaction` : `No bottle with the code ${code}`)
    } catch {
      setLast(`No bottle with the code ${code}`)
    }
  }, [rows]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!rows.length) {
    return <Alert color="gray" p="xs">No bottles chosen from the inventory in this reaction yet: pick them in the reagent table to see where they are.</Alert>
  }
  const done = rows.filter((r) => got[r.id]).length
  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <Text size="sm"><b>{done}/{rows.length}</b> collected</Text>
        <Button size="xs" leftSection={<IconBarcode size={14} />} variant={scanning ? 'filled' : 'light'} onClick={() => setScanning((x) => !x)}>
          {scanning ? 'Close the scanner' : 'Scan labels'}
        </Button>
      </Group>
      {scanning && (
        <Card withBorder padding="xs">
          <BarcodeScanner onScan={onCode} />
          <Group gap="xs" mt="xs" wrap="nowrap">
            <TextInput size="xs" style={{ flex: 1 }} placeholder="…or type / USB-scan the barcode or label code (C07-12)" value={typed}
              onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { onCode(typed); setTyped('') } }} />
          </Group>
          {last && <Text size="sm" mt={6}>{last}</Text>}
        </Card>
      )}
      {rows.map((c) => (
        <Card key={c.id} withBorder padding="xs" style={{ opacity: got[c.id] ? 0.6 : 1 }}>
          <Group justify="space-between" wrap="nowrap" align="start">
            <Checkbox size="md" checked={!!got[c.id]} onChange={(e) => mark(c.id, e.currentTarget.checked)}
              label={<Text fw={600} td={got[c.id] ? 'line-through' : undefined}>{c.name || c.smiles}</Text>}
              description={[amount(c) && `take ${amount(c)}`, c.container_left && `${c.container_left} left`].filter(Boolean).join(' · ')} />
            <Stack gap={2} align="end">
              <Badge variant="light" color="gray" ff="ui-monospace, Menlo, monospace" style={{ textTransform: 'none' }}>{c.container_label_code || c.container_barcode}</Badge>
              {c.container_status === 'in_use' && <Badge size="xs" color="blue" variant="light" style={{ textTransform: 'none' }}>in use by {c.container_in_use_by}</Badge>}
            </Stack>
          </Group>
          <Group gap={4} mt={4} wrap="nowrap">
            <IconMapPin size={14} color="#86868b" />
            <Text size="sm" c={c.container_place ? undefined : 'dimmed'}>{c.container_place || 'No location recorded for this bottle'}</Text>
          </Group>
        </Card>
      ))}
    </Stack>
  )
}
