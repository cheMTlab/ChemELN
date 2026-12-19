import {
  Alert,
  Anchor,
  Button,
  Card,
  Grid,
  Group,
  Image,
  Loader,
  NumberInput,
  Select,
  Stack,
  Table,
  Text,
  Timeline,
  Title,
} from '@mantine/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useState } from 'react'
import { Link, useParams } from 'react-router-dom'

import { ApiError, api, errorText } from '../api/client'
import { type Container, type ContainerEvent, type Location, type Page, UNITS } from '../api/types'
import { BottleStatusBadge, BottleStatusPicker, SdsLinks } from '../components/BottleStatus'
import Hazards from '../components/Hazards'
import { formatAmount } from '../components/context'
import { PhysicalProperties, WeighBottle } from '../components/PhysicalProperties'
import PriceComparisonCard from '../components/Prices'

export default function ContainerDetail() {
  const { id } = useParams()
  const qc = useQueryClient()
  const container = useQuery({
    queryKey: ['container', id],
    queryFn: () => api<Container>(`/api/containers/${id}/`),
  })
  const events = useQuery({
    queryKey: ['container-events', id],
    queryFn: () => api<ContainerEvent[]>(`/api/containers/${id}/events/`),
  })
  const [useAmount, setUseAmount] = useState<number | string>('')
  const [useUnit, setUseUnit] = useState<string | null>(null)
  const [locationSearch, setLocationSearch] = useState('')
  const locations = useQuery({
    queryKey: ['locations', locationSearch],
    queryFn: () => api<Page<Location>>(`/api/locations/?q=${encodeURIComponent(locationSearch)}`),
  })

  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body: object }) =>
      api<Container>(`/api/containers/${id}/${path}/`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    onSuccess: (data) => {
      qc.setQueryData(['container', id], data)
      qc.invalidateQueries({ queryKey: ['container-events', id] })
      qc.invalidateQueries({ queryKey: ['containers'] })
      setUseAmount('')
    },
  })

  const c = container.data
  if (container.error) {
    const gone = container.error instanceof ApiError && container.error.status === 404
    return (
      <Alert color={gone ? 'orange' : 'red'} title={gone ? 'Bottle not found' : 'Could not open this bottle'}>
        {gone ? 'This bottle does not exist, or you are not allowed to see it.' : errorText(container.error)}
      </Alert>
    )
  }
  if (!c) return <Loader />
  const comp = c.compound_detail

  return (
    <Stack>
      <Group justify="space-between">
        <div>
          <Title order={3}>{comp.name}</Title>
          <Text c="dimmed">
            {c.label_code && <b>{c.label_code} · </b>}{c.barcode} · {comp.cas && `CAS ${comp.cas} · `}{comp.formula}
          </Text>
        </div>
        <Button variant="default"
          onClick={() => window.open(`/api/containers/labels/?ids=${c.id}&layout=roll-62x29`)}>
          Print label
        </Button>
      </Group>

      {c.trashed_at && (
        <Alert color="gray" title="In the trash bin">
          {c.trash_reason} ({new Date(c.trashed_at).toLocaleDateString()}). The record and its history are kept.{' '}
          <Button size="compact-xs" variant="light" ml="xs" onClick={() => act.mutate({ path: 'restore', body: {} })}>Restore to the inventory</Button>
        </Alert>
      )}
      {c.storage_warning && <Alert color="orange">{c.storage_warning}</Alert>}
      {c.is_expired && <Alert color="red">This container expired on {c.expiry_date}.</Alert>}
      {act.isError && <Alert color="red">{errorText(act.error)}</Alert>}

      <Grid>
        <Grid.Col span={{ base: 12, md: 8 }}>
          <Card withBorder>
            <Group align="flex-start" wrap="nowrap">
              {comp.smiles && (
                <Image src={`/api/compounds/${comp.id}/depict/`} w={220} h={150} fit="contain"
                  alt={comp.name} />
              )}
              <Table.ScrollContainer minWidth={560}>
              <Table>
                <Table.Tbody>
                  <Row label="Amount" value={`${formatAmount(c.amount, c.unit)} of ${formatAmount(c.initial_amount, c.unit)}`} />
                  <Row label="Status" value={<BottleStatusBadge c={c} withNotes />} />
                  <Row label="Location" value={
                    <Group gap="xs" wrap="nowrap">
                      <span>{[c.location_path, c.compartment].filter(Boolean).join(' · ') || '—'}</span>
                      {c.location && <Anchor component={Link} to={`/labs?find=${c.location}`} size="xs" style={{ whiteSpace: 'nowrap' }}>Show on map</Anchor>}
                    </Group>
                  } />
                  <Row label="Group / owner" value={`${c.group_name} / ${c.owner_name || '—'}`} />
                  <Row label="Supplier" value={[c.supplier, c.catalog_number].filter(Boolean).join(' · ') || '—'} />
                  <Row label="Lot" value={c.lot_number || '—'} />
                  <Row label="Purity" value={c.purity ? `${Number(c.purity)} %` : '—'} />
                  <Row label="Received / opened" value={`${c.received_date} / ${c.opened_date ?? '—'}`} />
                  <Row label="Expiry" value={c.expiry_date ?? '—'} />
                  <Row label="Hazards" value={<Hazards pictograms={comp.ghs_pictograms} signalWord={comp.signal_word} />} />
                </Table.Tbody>
              </Table>
              </Table.ScrollContainer>
            </Group>
          </Card>
        </Grid.Col>

        <Grid.Col span={{ base: 12, md: 4 }}>
          <Stack>
            <PhysicalProperties compound={comp} editable onSaved={() => qc.invalidateQueries({ queryKey: ['container', id] })} />
            <WeighBottle container={c} editable />
            <Card withBorder>
              <Text fw={600} mb="xs">Use</Text>
              <Group align="flex-end" wrap="nowrap">
                <NumberInput label="Amount" value={useAmount} onChange={setUseAmount} min={0}
                  decimalScale={4} flex={1} />
                <Select label="Unit" data={[...UNITS]} value={useUnit ?? c.unit}
                  onChange={setUseUnit} w={90} />
              </Group>
              <Button mt="sm" fullWidth disabled={!useAmount} loading={act.isPending}
                onClick={() => act.mutate({
                  path: 'use', body: { amount: String(useAmount), unit: useUnit ?? c.unit },
                })}>
                Record use
              </Button>
            </Card>

            <Card withBorder>
              <Text fw={600} mb="xs">Move</Text>
              <Select
                searchable
                placeholder="Search locations or scan a location barcode"
                onSearchChange={setLocationSearch}
                data={(locations.data?.results ?? []).map((l) => ({ value: l.id, label: l.path }))}
                onChange={(loc) => loc && act.mutate({ path: 'move', body: { location: loc } })}
              />
            </Card>

            <Card withBorder>
              <Text fw={600} mb="xs">Status</Text>
              <BottleStatusPicker c={c} onChanged={(d) => { qc.setQueryData(['container', id], d); qc.invalidateQueries({ queryKey: ['container-events', id] }); qc.invalidateQueries({ queryKey: ['containers'] }) }} />
            </Card>

            <Card withBorder>
              <SdsLinks c={c} onChanged={() => qc.invalidateQueries({ queryKey: ['container', id] })} />
            </Card>
          </Stack>
        </Grid.Col>
      </Grid>

      <PriceComparisonCard compoundId={comp.id} compoundName={comp.name} />

      <Card withBorder>
        <Text fw={600} mb="sm">History</Text>
        <Timeline bulletSize={12} lineWidth={2}>
          {events.data?.map((e) => (
            <Timeline.Item key={e.id} title={`${e.kind}${e.amount_change ? ` (${Number(e.amount_change)} ${c.unit})` : ''}`}>
              <Text size="xs" c="dimmed">
                {new Date(e.created_at).toLocaleString()} · {e.user_name}
                {e.to_path && ` · → ${e.to_path}`}
                {e.note && ` · ${e.note}`}
              </Text>
            </Timeline.Item>
          ))}
        </Timeline>
      </Card>
    </Stack>
  )
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <Table.Tr>
      <Table.Td c="dimmed" w={150}>{label}</Table.Td>
      <Table.Td>{value}</Table.Td>
    </Table.Tr>
  )
}
