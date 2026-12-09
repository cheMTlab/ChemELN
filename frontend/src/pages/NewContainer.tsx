/**
 * Add a container in two steps: (1) find or create the compound, (2) container details.
 * Compound sources: existing compounds, PubChem (if enabled by the admin), or a drawn structure.
 */
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Group,
  Image,
  NumberInput,
  Select,
  SimpleGrid,
  Stack,
  Stepper,
  Text,
  TextInput,
  Title,
} from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'

import { ApiError, api } from '../api/client'
import {
  type Compound,
  type Container,
  type Location,
  type Page,
  type PubChemResult,
  UNITS,
} from '../api/types'
import Hazards from '../components/Hazards'
import StructureEditorModal from '../components/StructureEditorModal'
import { useApp, writableGroups } from '../components/context'
import { looksLikeSmiles } from '../chem/smiles'

const errorText = (e: unknown) =>
  e instanceof ApiError ? Object.values(e.body as object).flat().join(' ') : String(e)

export default function NewContainer() {
  const { config, me } = useApp()
  const navigate = useNavigate()
  const [step, setStep] = useState(0)
  const [compound, setCompound] = useState<Compound | null>(null)
  const [error, setError] = useState<string | null>(null)

  // --- step 1: compound -----------------------------------------------------------------
  const [search, setSearch] = useState('')
  const [submitted, setSubmitted] = useState('')
  // a typed SMILES searches by substructure, anything else by name / CAS / formula
  const bySmiles = looksLikeSmiles(submitted)
  const existing = useQuery({
    queryKey: ['compounds', submitted],
    queryFn: () => api<Page<Compound>>(`/api/compounds/?${bySmiles ? 'substructure' : 'q'}=${encodeURIComponent(submitted)}`),
    enabled: submitted.length > 1,
  })
  const [drawn, setDrawn] = useState<{ smiles: string; svg: string } | null>(null)
  const similar = useQuery({
    queryKey: ['compounds-similar', drawn?.smiles],
    queryFn: () => api<Page<Compound>>(`/api/compounds/?similar=${encodeURIComponent(drawn!.smiles)}&threshold=0.55`),
    enabled: !!drawn?.smiles,
  })
  const [draft, setDraft] = useState<Partial<PubChemResult> & { structure?: string }>({})
  const [drawing, setDrawing] = useState(false)
  const [busy, setBusy] = useState(false)

  async function lookupPubChem(smiles?: string, molfile?: string, text?: string) {
    setError(null)
    setBusy(true)
    try {
      const q = smiles ?? (text ?? search).trim()
      const kind = smiles || looksLikeSmiles(q) ? 'smiles' : 'auto'
      const data = await api<PubChemResult>(
        `/api/compounds/lookup/?q=${encodeURIComponent(q)}&kind=${kind}`,
      )
      if (data.existing_id) {
        setCompound(await api<Compound>(`/api/compounds/${data.existing_id}/`))
        setStep(1)
      } else {
        setDraft({ ...data, structure: molfile ?? data.smiles })
      }
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  // from "Register a bottle of it" (experiment picker, structure search): look it up at once
  const [params] = useSearchParams()
  useEffect(() => {
    const q = params.get('q')?.trim()
    if (!q) return
    setSearch(q)
    setSubmitted(q)
    if (config.external_lookups) lookupPubChem(undefined, undefined, q)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  async function createCompound() {
    setError(null)
    setBusy(true)
    try {
      const created = await api<Compound>('/api/compounds/', {
        method: 'POST',
        body: JSON.stringify({
          name: draft.name,
          cas: draft.cas ?? '',
          structure: draft.structure ?? '',
          synonyms: draft.synonyms ?? [],
          ghs_pictograms: draft.ghs_pictograms ?? [],
          signal_word: draft.signal_word ?? '',
          h_statements: draft.h_statements ?? [],
          p_statements: draft.p_statements ?? [],
          pubchem_cid: draft.pubchem_cid ?? null,
          ...Object.fromEntries(
            (['mp_low', 'mp_high', 'bp', 'bp_pressure_mbar', 'refractive_index', 'flash_point', 'solubility', 'density', 'properties_source'] as const)
              .filter((k) => (draft as Record<string, unknown>)[k] != null)
              .map((k) => [k, (draft as Record<string, unknown>)[k]]),
          ),
        }),
      })
      setCompound(created)
      setStep(1)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  // --- step 2: container ----------------------------------------------------------------
  const groups = writableGroups(me)
  const [form, setForm] = useState({
    group: groups[0]?.group_id ?? '',
    location: '',
    amount: '' as number | string,
    unit: 'g',
    purity: '' as number | string,
    supplier: '',
    catalog_number: '',
    lot_number: '',
    expiry_date: '',
    copies: 1 as number | string,
  })
  const [locSearch, setLocSearch] = useState('')
  const locations = useQuery({
    queryKey: ['locations', locSearch],
    queryFn: () => api<Page<Location>>(`/api/locations/?q=${encodeURIComponent(locSearch)}`),
  })
  const [printAfter, setPrintAfter] = useState(true)
  const set = (k: keyof typeof form) => (v: unknown) => setForm((f) => ({ ...f, [k]: v }))

  async function saveContainer() {
    if (!compound) return
    setError(null)
    setBusy(true)
    try {
      const ids: string[] = []
      for (let i = 0; i < Number(form.copies || 1); i++) {
        const c = await api<Container>('/api/containers/', {
          method: 'POST',
          body: JSON.stringify({
            compound: compound.id,
            group: form.group,
            location: form.location || null,
            amount: String(form.amount),
            unit: form.unit,
            purity: form.purity === '' ? null : String(form.purity),
            supplier: form.supplier,
            catalog_number: form.catalog_number,
            lot_number: form.lot_number,
            expiry_date: form.expiry_date || null,
          }),
        })
        ids.push(c.id)
      }
      if (printAfter) window.open(`/api/containers/labels/?layout=roll-62x29&ids=${ids.join(',')}`)
      navigate(ids.length === 1 ? `/containers/${ids[0]}` : `/inventory?compound=${compound.id}`)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  if (!groups.length) {
    return <Alert>You need to be a member of a research group to add containers.</Alert>
  }

  return (
    <Stack maw={900}>
      <Title order={3}>Add container</Title>
      {error && <Alert color="red" withCloseButton onClose={() => setError(null)}>{error}</Alert>}
      <Stepper active={step} onStepClick={(s) => s < step && setStep(s)}>
        <Stepper.Step label="Compound" description={compound?.name ?? 'Find or create'}>
          <Stack mt="md">
            <Group align="flex-end">
              <TextInput flex={1} label="Name, CAS number or SMILES" placeholder="e.g. 2-bromopyridine, 109-04-6, Brc1ccccn1" value={search}
                onChange={(e) => setSearch(e.currentTarget.value)}
                onKeyDown={(e) => e.key === 'Enter' && setSubmitted(search.trim())} />
              <Button onClick={() => setSubmitted(search.trim())}>Search here</Button>
              {config.external_lookups && (
                <Button variant="light" loading={busy} onClick={() => lookupPubChem()}
                  disabled={!search.trim()}>
                  Look up in PubChem
                </Button>
              )}
              <Button variant="default" onClick={() => setDrawing(true)}>Draw structure</Button>
            </Group>

            {existing.data?.results.map((c) => (
              <Card key={c.id} withBorder padding="xs" style={{ cursor: 'pointer' }}
                onClick={() => { setCompound(c); setStep(1) }}>
                <Group>
                  {c.smiles && <Image src={`/api/compounds/${c.id}/depict/`} w={80} h={55}
                    fit="contain" alt="" />}
                  <div style={{ flex: 1 }}>
                    <Text fw={500}>{c.name}</Text>
                    <Text size="xs" c="dimmed">{[c.cas, c.formula].filter(Boolean).join(' · ')}</Text>
                  </div>
                  <Hazards pictograms={c.ghs_pictograms} signalWord={c.signal_word} />
                </Group>
              </Card>
            ))}
            {bySmiles && existing.data && existing.data.count > 0 && (
              <Text size="xs" c="dimmed">Compounds containing this substructure:</Text>
            )}
            {existing.data?.count === 0 && (
              <Text size="sm" c="dimmed">Not in this inventory yet. Create it below.</Text>
            )}

            {drawn && (
              <Card withBorder>
                <Group align="flex-start" wrap="nowrap">
                  <div style={{ width: 150, flexShrink: 0 }} dangerouslySetInnerHTML={{ __html: drawn.svg }} />
                  <Stack gap={6} style={{ flex: 1 }}>
                    <Text fw={600}>Drawn structure: not in the inventory yet</Text>
                    <Text size="xs" c="dimmed" ff="ui-monospace, Menlo, monospace" style={{ wordBreak: 'break-all' }}>{drawn.smiles}</Text>
                    {config.external_lookups && (
                      <Group gap="xs">
                        <Button size="xs" variant="light" loading={busy} onClick={() => lookupPubChem(drawn.smiles, draft.structure)}>Look up this structure in PubChem</Button>
                      </Group>
                    )}
                    {similar.data && similar.data.results.length > 0 && (
                      <>
                        <Text size="xs" fw={600} mt={4}>Similar compounds you already have (check it is not one of these):</Text>
                        <Group gap="xs">
                          {similar.data.results.slice(0, 8).map((c) => (
                            <Card key={c.id} withBorder padding={6} style={{ cursor: 'pointer', width: 150 }} onClick={() => { setCompound(c); setStep(1) }}>
                              {c.smiles && <Image src={`/api/compounds/${c.id}/depict/`} h={60} fit="contain" alt="" />}
                              <Text size="xs" fw={500} ta="center">{c.name}</Text>
                            </Card>
                          ))}
                        </Group>
                      </>
                    )}
                  </Stack>
                </Group>
              </Card>
            )}

            <Card withBorder>
              <Text fw={600} mb="xs">New compound</Text>
              <SimpleGrid cols={{ base: 1, sm: 2 }}>
                <TextInput label="Name" required value={draft.name ?? ''}
                  onChange={(e) => setDraft({ ...draft, name: e.currentTarget.value })} />
                <TextInput label="CAS number" value={draft.cas ?? ''}
                  onChange={(e) => setDraft({ ...draft, cas: e.currentTarget.value })} />
              </SimpleGrid>
              <Text size="sm" mt="xs" c="dimmed">
                {draft.structure ? 'Structure set ✓' : 'No structure (fine for mixtures)'}
                {draft.formula && ` · ${draft.formula}`}
                {busy && ' · looking it up in PubChem…'}
                {(draft as Record<string, unknown>).density != null && ` · density ${(draft as Record<string, unknown>).density} g/mL`}
                {(draft as Record<string, unknown>).bp != null && ` · bp ${(draft as Record<string, unknown>).bp} °C`}
              </Text>
              {draft.ghs_pictograms && (
                <Hazards pictograms={draft.ghs_pictograms} signalWord={draft.signal_word} />
              )}
              <Button mt="sm" onClick={createCompound} loading={busy} disabled={!draft.name}>
                Create compound and continue
              </Button>
            </Card>
          </Stack>
        </Stepper.Step>

        <Stepper.Step label="Container" description="Amount, location, supplier">
          <Stack mt="md">
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              <Select label="Group" required value={form.group} onChange={set('group')}
                data={groups.map((g) => ({ value: g.group_id, label: g.group_name }))} />
              <Select label="Location" searchable clearable value={form.location || null}
                onSearchChange={setLocSearch} onChange={(v) => set('location')(v ?? '')}
                data={(locations.data?.results ?? []).map((l) => ({ value: l.id, label: l.path }))} />
              <Group grow align="flex-end">
                <NumberInput label="Amount" required min={0} decimalScale={4}
                  value={form.amount} onChange={set('amount')} />
                <Select label="Unit" data={[...UNITS]} value={form.unit}
                  onChange={(v) => set('unit')(v ?? 'g')} />
              </Group>
              <NumberInput label="Purity (%)" min={0} max={100} value={form.purity}
                onChange={set('purity')} />
              <TextInput label="Supplier" value={form.supplier}
                onChange={(e) => set('supplier')(e.currentTarget.value)} />
              <TextInput label="Catalogue number" value={form.catalog_number}
                onChange={(e) => set('catalog_number')(e.currentTarget.value)} />
              <TextInput label="Lot number" value={form.lot_number}
                onChange={(e) => set('lot_number')(e.currentTarget.value)} />
              <TextInput label="Expiry date" type="date" value={form.expiry_date}
                onChange={(e) => set('expiry_date')(e.currentTarget.value)} />
              <NumberInput label="Number of identical containers" min={1} max={50}
                value={form.copies} onChange={set('copies')} />
            </SimpleGrid>
            <Checkbox label="Print labels after saving" checked={printAfter}
              onChange={(e) => setPrintAfter(e.currentTarget.checked)} />
            <Group>
              <Button onClick={saveContainer} loading={busy}
                disabled={!form.group || form.amount === ''}>
                Save
              </Button>
            </Group>
          </Stack>
        </Stepper.Step>
      </Stepper>

      <StructureEditorModal
        opened={drawing}
        onClose={() => setDrawing(false)}
        editorKind={config.structure_editor}
        onSubmit={async (molfile) => {
          try {
            const info = await api<{ formula: string; smiles: string; svg: string; existing_id: string | null }>(
              '/api/chem/analyse/', { method: 'POST', body: JSON.stringify({ structure: molfile }) },
            )
            if (info.existing_id) {
              setCompound(await api<Compound>(`/api/compounds/${info.existing_id}/`))
              setStep(1)
            } else {
              setDraft((d) => ({ ...d, structure: molfile, formula: info.formula }))
              setDrawn({ smiles: info.smiles, svg: info.svg })
              if (config.external_lookups) lookupPubChem(info.smiles, molfile)
            }
          } catch (e) {
            setError(errorText(e))
          }
        }}
      />
    </Stack>
  )
}
