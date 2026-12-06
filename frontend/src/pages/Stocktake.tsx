import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Button,
  Card,
  Checkbox,
  Grid,
  Group,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core'
import { IconCheck, IconQuestionMark, IconX } from '@tabler/icons-react'
import { useMutation } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'

import { api, post } from '../api/client'
import BarcodeScanner from '../components/BarcodeScanner'
import { LocationPicker, notifyError, notifyOk } from '../components/pickers'

type Row = { id: string; barcode: string; compound: string; location: string; status: string }
type Result = { location: string; present: Row[]; misplaced: Row[]; missing: Row[]; unknown: string[]; applied: Record<string, number> | null }

const STORE = 'chemtlab.stocktake'

/** Session survives reloads and lost connections (stored on this device until submitted). */
function load(): { location: string | null; codes: string[] } {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? '') as { location: string | null; codes: string[] }
  } catch {
    return { location: null, codes: [] }
  }
}

export default function Stocktake() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [mode, setMode] = useState(params.get('mode') === 'stocktake' ? 'stocktake' : 'lookup')
  const [input, setInput] = useState('')
  const [lookupMsg, setLookupMsg] = useState<string | null>(null)
  const saved = load()
  const [location, setLocation] = useState<string | null>(saved.location)
  const [codes, setCodes] = useState<string[]>(saved.codes)
  const [sub, setSub] = useState(false)
  const [result, setResult] = useState<Result | null>(null)
  const [online, setOnline] = useState(navigator.onLine)

  useEffect(() => localStorage.setItem(STORE, JSON.stringify({ location, codes })), [location, codes])
  useEffect(() => {
    const up = () => setOnline(true)
    const down = () => setOnline(false)
    window.addEventListener('online', up)
    window.addEventListener('offline', down)
    return () => {
      window.removeEventListener('online', up)
      window.removeEventListener('offline', down)
    }
  }, [])

  const handle = useCallback(
    async (raw: string) => {
      const code = raw.trim()
      if (!code) return
      if (mode === 'stocktake') {
        setCodes((c) => (c.includes(code.toUpperCase()) ? c : [code.toUpperCase(), ...c]))
        return
      }
      try {
        const r = await api<{ type: string | null; url?: string; label?: string }>(`/api/lookup/?code=${encodeURIComponent(code)}`)
        if (r.type && r.url) navigate(r.url)
        else setLookupMsg(`Nothing found for “${code}”.`)
      } catch (e) {
        notifyError(e)
      }
    },
    [mode, navigate],
  )

  const reconcile = useMutation({
    mutationFn: (apply: boolean) => post<Result>('/api/stocktake/', { location, barcodes: codes, include_sublocations: sub, apply }),
    onSuccess: (r) => {
      setResult(r)
      if (r.applied) {
        notifyOk(`Done: ${r.applied.moved} moved here, ${r.applied.marked_missing} marked missing, ${r.applied.restored} found again.`)
        setCodes([])
      }
    },
    onError: notifyError,
  })

  return (
    <Stack>
      <div>
        <Title order={2}>Scan & stock-take</Title>
        <Text c="dimmed">Point the camera at a label, or use a USB scanner. Works on phones as an installed app (“Add to Home Screen”).</Text>
      </div>
      <SegmentedControl
        w={{ base: '100%', sm: 420 }}
        value={mode}
        onChange={(m) => {
          setMode(m)
          setResult(null)
        }}
        data={[
          { value: 'lookup', label: 'Find anything' },
          { value: 'stocktake', label: 'Stock-take a location' },
        ]}
      />
      <Grid gutter="xl">
        <Grid.Col span={{ base: 12, md: 6 }}>
          <Card>
            <BarcodeScanner onScan={handle} />
            <form
              onSubmit={(e) => {
                e.preventDefault()
                handle(input)
                setInput('')
              }}
            >
              <TextInput mt="md" size="md" placeholder="Scan or type a barcode / notebook code" value={input} onChange={(e) => setInput(e.target.value)} autoFocus />
            </form>
            {mode === 'lookup' && lookupMsg && <Text size="sm" c="orange" mt="xs">{lookupMsg}</Text>}
          </Card>
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 6 }}>
          {mode === 'lookup' ? (
            <Card>
              <Text fw={600} mb="xs">What can I scan?</Text>
              <Stack gap={6}>
                <Text size="sm">• Chemical containers (CT…): opens the bottle, use or move it.</Text>
                <Text size="sm">• Bio samples (BCT…) and plates (PCT…).</Text>
                <Text size="sm">• Location labels: shelves, cabinets, freezers.</Text>
                <Text size="sm">• Notebook codes (AB-0042): opens the experiment.</Text>
              </Stack>
            </Card>
          ) : (
            <Card>
              {!online && <Alert color="orange" mb="sm">Offline: scans are kept on this device and can be submitted when you are back online.</Alert>}
              <LocationPicker label="Location being counted" value={location} onChange={setLocation} />
              <Checkbox mt="xs" label="Include sub-locations (e.g. all shelves of a cabinet)" checked={sub} onChange={(e) => setSub(e.currentTarget.checked)} />
              <Group justify="space-between" mt="md">
                <Text fw={600}>{codes.length} scanned</Text>
                {codes.length > 0 && <Button size="compact-sm" variant="subtle" color="gray" onClick={() => setCodes([])}>Clear</Button>}
              </Group>
              <Box mah={220} style={{ overflow: 'auto' }}>
                {codes.map((c) => (
                  <Group key={c} justify="space-between" py={2}>
                    <Text size="sm" ff="ui-monospace, Menlo, monospace">{c}</Text>
                    <ActionIcon size="sm" variant="subtle" color="gray" onClick={() => setCodes(codes.filter((x) => x !== c))}><IconX size={12} /></ActionIcon>
                  </Group>
                ))}
              </Box>
              <Group mt="md" grow>
                <Button variant="default" disabled={!location || !online} onClick={() => reconcile.mutate(false)} loading={reconcile.isPending}>Compare</Button>
                <Button disabled={!location || !online || !result} onClick={() => reconcile.mutate(true)}>Apply corrections</Button>
              </Group>
            </Card>
          )}
        </Grid.Col>
      </Grid>
      {result && mode === 'stocktake' && (
        <Stack>
          <SimpleGrid cols={{ base: 2, md: 4 }}>
            <Tile label="In place" n={result.present.length} color="teal" icon={<IconCheck size={16} />} />
            <Tile label="Misplaced (belong elsewhere)" n={result.misplaced.length} color="orange" icon={<IconQuestionMark size={16} />} />
            <Tile label="Missing" n={result.missing.length} color="red" icon={<IconX size={16} />} />
            <Tile label="Unknown codes" n={result.unknown.length} color="gray" icon={<IconQuestionMark size={16} />} />
          </SimpleGrid>
          {[
            { title: 'Misplaced: will be moved here', rows: result.misplaced, color: 'orange' },
            { title: 'Missing: will be marked missing', rows: result.missing, color: 'red' },
            { title: 'In place', rows: result.present, color: 'teal' },
          ].map((g) =>
            g.rows.length ? (
              <Card key={g.title} padding="md">
                <Text fw={600} mb="xs">{g.title}</Text>
                <Table>
                  <Table.Tbody>
                    {g.rows.map((r) => (
                      <Table.Tr key={r.id}>
                        <Table.Td ff="ui-monospace, Menlo, monospace">{r.barcode}</Table.Td>
                        <Table.Td>{r.compound}</Table.Td>
                        <Table.Td c="dimmed">{r.location}</Table.Td>
                        <Table.Td><Badge color={g.color}>{r.status}</Badge></Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Card>
            ) : null,
          )}
          {result.unknown.length > 0 && <Alert color="gray">Unknown codes: {result.unknown.join(', ')}</Alert>}
        </Stack>
      )}
    </Stack>
  )
}

function Tile({ label, n, color, icon }: { label: string; n: number; color: string; icon: React.ReactNode }) {
  return (
    <Card padding="md">
      <Group gap="xs">
        <Box c={color}>{icon}</Box>
        <Text size="xs" c="dimmed">{label}</Text>
      </Group>
      <Text fz={28} fw={700} c={n ? color : 'dimmed'}>{n}</Text>
    </Card>
  )
}
