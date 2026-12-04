/** Ctrl/Cmd+K: jump to any experiment, bottle, campaign, tool or page from anywhere. */
import { ActionIcon, Badge, Box, Group, Modal, ScrollArea, Stack, Text, TextInput, Tooltip, UnstyledButton } from '@mantine/core'
import { useDebouncedValue, useHotkeys } from '@mantine/hooks'
import { IconBox, IconCalculator, IconChartDots3, IconCompass, IconHexagons, IconNotebook, IconSearch, IconSparkles } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { api, post } from '../api/client'
import type { Campaign } from '../api/modules'
import type { Compound, Container, Page } from '../api/types'
import { looksLikeSmiles } from '../chem/smiles'
import StructureEditorModal from './StructureEditorModal'
import { TOOLS } from '../tools'
import { askAssistant, looksLikeQuestion } from './assistantBus'

type Item = { key: string; label: string; hint?: string; kind: string; icon: ReactNode; to?: string; run?: () => void }

const PAGES: [string, string, string][] = [
  ['Home', '/', 'dashboard'],
  ['Lab books', '/labbooks', 'notebooks students'],
  ['All experiments', '/eln', 'eln experiments reactions'],
  ['New experiment', '/eln?new=1', 'create reaction'],
  ['Reaction screening', '/screening', 'campaigns hte doe optimisation'],
  ['Comp-chem studio', '/studio', 'structure chemdraw smiles xyz orca gaussian xtb crest rotational barrier dihedral atropisomer'],
  ['Lab tools', '/tools', 'calculators dilution molarity'],
  ['Inventory', '/inventory', 'chemicals bottles stock'],
  ['Add a bottle', '/inventory/new', 'new container'],
  ['Orders', '/orders', 'purchase buy reagents'],
  ['Scan & stock-take', '/stocktake', 'barcode scanner'],
  ['Locations', '/locations', 'rooms cabinets'],
  ['Plasmids, enzymes, strains', '/bio', 'biology registry'],
  ['Plates & assays', '/plates', 'wells ic50'],
  ['Instrument inbox', '/instruments', 'nmr files spectra'],
  ['People & permissions', '/people', 'users groups roles'],
  ['CMR exposure record', '/safety/cmr', 'carcinogen mutagen reprotoxic safety'],
  ['Partner network', '/network', 'federation share borrow'],
]

export default function CommandPalette({ editorKind }: { editorKind: string }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [dq] = useDebouncedValue(q.trim(), 200)
  const [sel, setSel] = useState(0)
  const [drawing, setDrawing] = useState(false)

  const navigate = useNavigate()
  useHotkeys([['mod+K', () => setOpen((o) => !o)]])
  useEffect(() => {
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<{ q?: string; draw?: boolean } | null>).detail
      setOpen(true)
      if (d?.q) setQ(d.q)
      if (d?.draw) setDrawing(true)
    }
    window.addEventListener('ct-open-palette', onOpen)
    return () => window.removeEventListener('ct-open-palette', onOpen)
  }, [])
  useEffect(() => { if (!open) { setQ(''); setSel(0) } }, [open])

  const search = dq.length >= 2
  const smiles = looksLikeSmiles(dq)
  const structs = useQuery({
    queryKey: ['palette-sub', dq],
    queryFn: () => api<Page<Compound>>(`/api/compounds/?substructure=${encodeURIComponent(dq)}&page_size=6`),
    enabled: open && smiles,
    retry: false,
  })
  const exps = useQuery({
    queryKey: ['palette-exp', dq],
    queryFn: () => api<Page<{ id: string; code: string; title: string; status: string }>>(`/api/experiments/?q=${encodeURIComponent(dq)}&page_size=6`),
    enabled: open && search,
  })
  const bottles = useQuery({
    queryKey: ['palette-cont', dq],
    queryFn: () => api<Page<Container>>(`/api/containers/?q=${encodeURIComponent(dq)}&page_size=6`),
    enabled: open && search,
  })
  const camps = useQuery({
    queryKey: ['palette-camp'],
    queryFn: () => api<Page<Campaign>>('/api/campaigns/?page_size=100'),
    enabled: open && search,
    staleTime: 60_000,
  })

  const items = useMemo<Item[]>(() => {
    const s = q.trim().toLowerCase()
    const pages = PAGES.filter(([l, , k]) => !s || `${l} ${k}`.toLowerCase().includes(s)).slice(0, s ? 5 : 8)
      .map(([l, to]) => ({ key: `p${to}`, label: l, kind: 'Page', icon: <IconCompass size={16} />, to }))
    if (!s) return pages
    const out: Item[] = []
    if (looksLikeSmiles(q.trim())) {
      const enc = encodeURIComponent(q.trim())
      const icon = <IconHexagons size={16} />
      out.push({ key: 'sall', label: 'Search this structure everywhere', hint: 'inventory, lab books, screening, plates, calculations', kind: 'Structure', icon, to: `/search?structure=${enc}&mode=similar` })
      out.push({ key: 'ssub', label: 'Bottles containing this substructure', hint: q.trim(), kind: 'Structure', icon, to: `/inventory?substructure=${enc}` })
      out.push({ key: 'ssim', label: 'Bottles with similar structures', hint: 'Tanimoto similarity', kind: 'Structure', icon, to: `/inventory?similar=${enc}` })
      out.push({ key: 'sexp', label: 'Experiments using this substructure', hint: 'any role in the reaction', kind: 'Structure', icon, to: `/eln?substructure=${enc}` })
      for (const c of structs.data?.results ?? []) out.push({ key: `s${c.id}`, label: c.name, hint: [c.cas, c.formula].filter(Boolean).join(' · '), kind: 'Compound', icon, to: `/inventory?q=${encodeURIComponent(c.cas || c.name)}` })
    }
    for (const e of exps.data?.results ?? []) out.push({ key: `e${e.id}`, label: `${e.code} · ${e.title}`, hint: e.status.replace('_', ' '), kind: 'Experiment', icon: <IconNotebook size={16} />, to: `/eln/${e.id}` })
    for (const c of camps.data?.results.filter((x) => x.title.toLowerCase().includes(s)).slice(0, 4) ?? []) out.push({ key: `c${c.id}`, label: c.title, hint: `${c.done_count ?? 0}/${c.run_count ?? 0} runs`, kind: 'Screening', icon: <IconChartDots3 size={16} />, to: `/screening/${c.id}` })
    for (const b of bottles.data?.results ?? []) out.push({ key: `b${b.id}`, label: `${b.compound_detail.name}`, hint: `${b.barcode} · ${Number(b.amount)} ${b.unit}${b.location_path ? ` · ${b.location_path.split(' / ').slice(-1)[0]}` : ''}`, kind: 'Bottle', icon: <IconBox size={16} />, to: `/containers/${b.id}` })
    for (const t of TOOLS.filter((t) => `${t.name} ${t.keywords ?? ''}`.toLowerCase().includes(s)).slice(0, 5)) out.push({ key: `t${t.id}`, label: t.name, hint: t.category, kind: 'Tool', icon: <IconCalculator size={16} />, to: `/tools?tool=${t.id}` })
    const ask: Item = { key: 'ask', label: `Ask the lab assistant: “${q.trim()}”`, hint: 'looks up your notebooks, stock, orders, prices and structures', kind: 'Assistant', icon: <IconSparkles size={16} />, run: () => askAssistant(q.trim()) }
    if (s.length < 3 || looksLikeSmiles(q.trim())) return [...out, ...pages]
    return looksLikeQuestion(q) ? [ask, ...out, ...pages] : [...out, ...pages, ask]
  }, [q, exps.data, bottles.data, camps.data, structs.data])

  useEffect(() => setSel(0), [items.length])
  const go = (it?: Item) => {
    if (!it) return
    setOpen(false)
    if (it.run) it.run()
    else if (it.to) navigate(it.to)
  }

  return (
    <Modal opened={open} onClose={() => setOpen(false)} withCloseButton={false} size="lg" padding={0} yOffset="12vh" radius="lg">
      <Box p="sm" style={{ borderBottom: '1px solid var(--ct-line)' }}>
        <TextInput
          data-autofocus
          variant="unstyled"
          size="lg"
          leftSection={<IconSearch size={18} />}
          placeholder="Search anything, type a SMILES, or ask a question…"
          rightSectionWidth={44}
          rightSection={
            <Tooltip label="Search by structure: draw it">
              <ActionIcon variant="subtle" size="lg" onClick={() => setDrawing(true)} aria-label="Draw a structure to search">
                <IconHexagons size={20} />
              </ActionIcon>
            </Tooltip>
          }
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel((i) => Math.min(items.length - 1, i + 1)) }
            if (e.key === 'ArrowUp') { e.preventDefault(); setSel((i) => Math.max(0, i - 1)) }
            if (e.key === 'Enter') go(items[sel])
          }}
        />
      </Box>
      <ScrollArea.Autosize mah="55vh">
        <Stack gap={0} p={6}>
          {items.map((it, i) => (
            <UnstyledButton key={it.key} onClick={() => go(it)} onMouseEnter={() => setSel(i)} px="sm" py={8} style={{ borderRadius: 10, background: i === sel ? 'var(--mantine-color-apple-light)' : undefined }}>
              <Group gap="sm" wrap="nowrap">
                <Box c={i === sel ? 'apple' : 'dimmed'} style={{ display: 'flex' }}>{it.icon}</Box>
                <Box style={{ flex: 1, minWidth: 0 }}>
                  <Text size="sm" fw={500} style={{ wordBreak: 'break-word' }}>{it.label}</Text>
                  {it.hint && <Text size="xs" c="dimmed">{it.hint}</Text>}
                </Box>
                <Badge size="xs" variant="light" color="gray">{it.kind}</Badge>
              </Group>
            </UnstyledButton>
          ))}
          {!items.length && <Text c="dimmed" size="sm" p="md">Nothing found for “{q}”.</Text>}
        </Stack>
      </ScrollArea.Autosize>
      <Group gap="md" px="md" py={8} style={{ borderTop: '1px solid var(--ct-line)' }}>
        <Text size="xs" c="dimmed"><span className="ct-kbd">↑</span> <span className="ct-kbd">↓</span> move</Text>
        <Text size="xs" c="dimmed"><span className="ct-kbd">Enter</span> open</Text>
        <Text size="xs" c="dimmed"><span className="ct-kbd">Esc</span> close</Text>
        <Text size="xs" c="dimmed" ml="auto">SMILES or a drawing → structure search · a question → the assistant</Text>
      </Group>
      <StructureEditorModal
        opened={drawing}
        onClose={() => setDrawing(false)}
        editorKind={editorKind}
        title="Search by structure"
        submitLabel="Search"
        onSubmit={async (molfile) => {
          setDrawing(false)
          try {
            const r = await post<{ smiles: string }>('/api/chem/analyse/', { structure: molfile })
            setQ(r.smiles)
          } catch {
            /* nothing drawn */
          }
        }}
      />
    </Modal>
  )
}
