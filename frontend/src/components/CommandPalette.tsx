/** The search window (top search bar, or Ctrl/Cmd+K): finds the site's functions first (every
 * page, section and in-page function, by name and by the words people use for it), then
 * content: lab books and the text of their entries, inventory, projects, screening, people and
 * lab tools. Chips (or Tab) pick one group; arrows and Enter move and open. */
import { ActionIcon, Badge, Box, Chip, Group, Modal, ScrollArea, Stack, Text, TextInput, Tooltip, UnstyledButton } from '@mantine/core'
import { useDebouncedValue, useHotkeys } from '@mantine/hooks'
import { IconBook2, IconBox, IconCalculator, IconChartDots3, IconCompass, IconHexagons, IconNotebook, IconSearch, IconTargetArrow, IconUser } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { api, post } from '../api/client'
import type { OrganizerProject } from '../api/generated'
import type { Campaign, Notebook } from '../api/modules'
import type { Compound, Container, Page } from '../api/types'
import { looksLikeSmiles } from '../chem/smiles'
import { sectionHome, SECTIONS, type Section } from './nav'
import { findFunctions } from './searchIndex'
import StructureEditorModal from './StructureEditorModal'
import { TOOLS } from '../tools'
import { statusLabel } from '../eln/labels'

export type GroupId = 'functions' | 'structure' | 'labbooks' | 'inventory' | 'projects' | 'screening' | 'people' | 'tools'
type Item = { key: string; label: string; hint?: string; group: GroupId; icon: ReactNode; to: string }
type Person = { id: string; display_name: string; email: string; job_title?: string }

export const GROUPS: { id: GroupId; label: string }[] = [
  { id: 'functions', label: 'Functions & pages' },
  { id: 'structure', label: 'Structure' },
  { id: 'labbooks', label: 'Lab books' },
  { id: 'inventory', label: 'Inventory' },
  { id: 'projects', label: 'Projects' },
  { id: 'screening', label: 'Screening' },
  { id: 'people', label: 'People' },
  { id: 'tools', label: 'Lab tools' },
]
const PER_GROUP = 5
const rows = <T,>(p: Page<T> | T[] | undefined): T[] => (Array.isArray(p) ? p : (p?.results ?? []))
const has = (q: string, ...xs: (string | null | undefined)[]) => xs.some((x) => (x ?? '').toLowerCase().includes(q))

/** The items to show: grouped in the fixed order, each group cut short unless it is the one picked. */
export function arrange(items: Item[], filter: GroupId | 'all'): Item[] {
  const out: Item[] = []
  for (const g of GROUPS) {
    if (filter !== 'all' && filter !== g.id) continue
    const mine = items.filter((i) => i.group === g.id)
    out.push(...(filter === 'all' ? mine.slice(0, PER_GROUP) : mine))
  }
  return out
}

export default function CommandPalette({ editorKind, sections = SECTIONS }: { editorKind: string; sections?: Section[] }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [dq] = useDebouncedValue(q.trim(), 200)
  const [sel, setSel] = useState(0)
  const [filter, setFilter] = useState<GroupId | 'all'>('all')
  const [drawing, setDrawing] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)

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
  useEffect(() => { if (!open) { setQ(''); setSel(0); setFilter('all') } }, [open])

  const search = open && dq.length >= 2
  const smiles = looksLikeSmiles(dq)
  const enc = encodeURIComponent(dq)
  const pageVisible = (to: string) => sections.some((s) => s.pages.some((p) => p.to === to))
  const structs = useQuery({ queryKey: ['palette-sub', dq], queryFn: () => api<Page<Compound>>(`/api/compounds/?substructure=${enc}&page_size=6`), enabled: open && smiles, retry: false })
  const exps = useQuery({ queryKey: ['palette-exp', dq], queryFn: () => api<Page<{ id: string; code: string; title: string; status: string }>>(`/api/experiments/?q=${enc}&page_size=20`), enabled: search, retry: false })
  const bottles = useQuery({ queryKey: ['palette-cont', dq], queryFn: () => api<Page<Container>>(`/api/containers/?q=${enc}&page_size=20`), enabled: search, retry: false })
  const people = useQuery({ queryKey: ['palette-people', dq], queryFn: () => api<Page<Person>>(`/api/users/?q=${enc}&page_size=20`), enabled: search, retry: false })
  // short lists, filtered here
  const camps = useQuery({ queryKey: ['palette-camp'], queryFn: () => api<Page<Campaign>>('/api/campaigns/?page_size=100'), enabled: search, staleTime: 60_000, retry: false })
  const books = useQuery({ queryKey: ['palette-books'], queryFn: () => api<Page<Notebook>>('/api/notebooks/?page_size=200'), enabled: search, staleTime: 60_000, retry: false })
  const projects = useQuery({ queryKey: ['palette-projects'], queryFn: () => api<Page<OrganizerProject>>('/api/organizer/projects/?page_size=200'), enabled: search && pageVisible('/projects'), staleTime: 60_000, retry: false })

  const items = useMemo<Item[]>(() => {
    const raw = q.trim()
    const s = raw.toLowerCase()
    const out: Item[] = []
    const fnIcon = <IconCompass size={16} />
    if (!s) {
      for (const sec of sections) out.push({ key: `section:${sec.id}`, label: sec.label, hint: sec.hint, group: 'functions', icon: fnIcon, to: sectionHome(sec) })
      return out
    }
    for (const f of findFunctions(raw, sections, 12)) out.push({ key: f.key, label: f.label, hint: f.hint, group: 'functions', icon: fnIcon, to: f.to })
    if (looksLikeSmiles(raw)) {
      const e = encodeURIComponent(raw)
      const icon = <IconHexagons size={16} />
      out.push({ key: 'sall', label: 'Search this structure everywhere', hint: 'inventory, lab books, screening, plates, calculations', group: 'structure', icon, to: `/search?structure=${e}&mode=similar` })
      out.push({ key: 'ssub', label: 'Bottles containing this substructure', hint: raw, group: 'structure', icon, to: `/inventory?substructure=${e}` })
      out.push({ key: 'ssim', label: 'Bottles with similar structures', hint: 'Tanimoto similarity', group: 'structure', icon, to: `/inventory?similar=${e}` })
      out.push({ key: 'sexp', label: 'Experiments using this substructure', hint: 'any role in the reaction', group: 'structure', icon, to: `/eln?substructure=${e}` })
      for (const c of rows(structs.data)) out.push({ key: `s${c.id}`, label: c.name, hint: [c.cas, c.formula].filter(Boolean).join(' · '), group: 'structure', icon, to: `/inventory?q=${encodeURIComponent(c.cas || c.name)}` })
    }
    const e = encodeURIComponent(raw)
    for (const b of rows(books.data).filter((b) => has(s, b.title, b.prefix, b.owner_name))) out.push({ key: `nb${b.id}`, label: b.title, hint: `Lab book · ${b.prefix ? `${b.prefix} · ` : ''}${b.owner_name} · ${b.experiment_count} entries`, group: 'labbooks', icon: <IconBook2 size={16} />, to: `/labbooks/${b.id}` })
    for (const x of rows(exps.data)) out.push({ key: `e${x.id}`, label: `${x.code} · ${x.title}`, hint: `Entry · ${statusLabel(x.status)} · matches its code, title, tags or text`, group: 'labbooks', icon: <IconNotebook size={16} />, to: `/eln/${x.id}` })
    if (dq.length >= 2) out.push({ key: 'eall', label: `Search the text of all lab-book entries for “${raw}”`, hint: 'procedures, observations, tags', group: 'labbooks', icon: <IconSearch size={16} />, to: `/eln?view=list&q=${e}` })
    for (const b of rows(bottles.data)) out.push({ key: `b${b.id}`, label: b.compound_detail.name, hint: `${b.barcode} · ${Number(b.amount)} ${b.unit}${b.location_path ? ` · ${b.location_path.split(' / ').slice(-1)[0]}` : ''}`, group: 'inventory', icon: <IconBox size={16} />, to: `/containers/${b.id}` })
    if (dq.length >= 2) out.push({ key: 'iall', label: `Search the inventory for “${raw}”`, hint: 'names, CAS numbers, barcodes', group: 'inventory', icon: <IconSearch size={16} />, to: `/inventory?q=${e}` })
    for (const p of rows(projects.data).filter((p) => has(s, p.name, p.code, p.description))) out.push({ key: `p${p.id}`, label: p.code ? `${p.code} · ${p.name}` : p.name, hint: p.group_name, group: 'projects', icon: <IconTargetArrow size={16} />, to: `/projects/${p.id}` })
    for (const c of rows(camps.data).filter((x) => has(s, x.title))) out.push({ key: `c${c.id}`, label: c.title, hint: `${c.done_count ?? 0}/${c.run_count ?? 0} runs`, group: 'screening', icon: <IconChartDots3 size={16} />, to: `/screening/${c.id}` })
    const peoplePage = pageVisible('/people')
    for (const p of rows(people.data)) out.push({ key: `u${p.id}`, label: p.display_name || p.email, hint: [p.job_title, p.email].filter(Boolean).join(' · '), group: 'people', icon: <IconUser size={16} />, to: peoplePage ? `/people?q=${encodeURIComponent(p.email)}` : `mailto:${p.email}` })
    for (const t of TOOLS.filter((t) => has(s, t.name, t.keywords, t.category))) out.push({ key: `t${t.id}`, label: t.name, hint: t.category, group: 'tools', icon: <IconCalculator size={16} />, to: `/tools?tool=${t.id}` })
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, dq, sections, exps.data, bottles.data, camps.data, structs.data, books.data, projects.data, people.data])

  const counts = useMemo(() => Object.fromEntries(GROUPS.map((g) => [g.id, items.filter((i) => i.group === g.id).length])) as Record<GroupId, number>, [items])
  const chips = GROUPS.filter((g) => counts[g.id] > 0)
  const shown = useMemo(() => arrange(items, filter), [items, filter])
  useEffect(() => setSel(0), [shown.length, filter])
  useEffect(() => { if (filter !== 'all' && !counts[filter] && !q.trim()) setFilter('all') }, [counts, filter, q])
  useEffect(() => { listRef.current?.querySelector(`[data-index="${sel}"]`)?.scrollIntoView({ block: 'nearest' }) }, [sel])

  const go = (it?: Item) => {
    if (!it) return
    setOpen(false)
    if (it.to.startsWith('mailto:')) window.location.href = it.to
    else navigate(it.to)
  }
  const cycle = (dir: 1 | -1) => {
    const order: (GroupId | 'all')[] = ['all', ...chips.map((c) => c.id)]
    const i = order.indexOf(filter)
    setFilter(order[(i + dir + order.length) % order.length])
  }
  const loading = search && [exps, bottles, people, books].some((x) => x.isFetching)

  return (
    <Modal opened={open} onClose={() => setOpen(false)} withCloseButton={false} size="lg" padding={0} yOffset="10vh" radius="lg">
      <Box p="sm" style={{ borderBottom: '1px solid var(--ct-line)' }}>
        <TextInput
          data-autofocus
          variant="unstyled"
          size="lg"
          leftSection={<IconSearch size={18} />}
          placeholder="Search functions, lab books, chemicals, people… or type a SMILES"
          aria-label="Search everything"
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
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel((i) => Math.min(shown.length - 1, i + 1)) }
            if (e.key === 'ArrowUp') { e.preventDefault(); setSel((i) => Math.max(0, i - 1)) }
            if (e.key === 'Tab' && chips.length) { e.preventDefault(); cycle(e.shiftKey ? -1 : 1) }
            if (e.key === 'Enter') { e.preventDefault(); go(shown[sel]) }
          }}
        />
        {q.trim() && chips.length > 0 && (
          <Chip.Group multiple={false} value={filter} onChange={(v) => setFilter(v as GroupId | 'all')}>
            <Group gap={6} mt={6} wrap="wrap">
              <Chip value="all" size="xs" variant="light">All</Chip>
              {chips.map((g) => (
                <Chip key={g.id} value={g.id} size="xs" variant="light">{g.label} <Text span size="xs" c="dimmed" ml={2}>{counts[g.id]}</Text></Chip>
              ))}
            </Group>
          </Chip.Group>
        )}
      </Box>
      <ScrollArea.Autosize mah="55vh">
        <Stack gap={0} p={6} ref={listRef} role="listbox" aria-label="Search results">
          {shown.map((it, i) => {
            const head = i === 0 || shown[i - 1].group !== it.group
            const g = GROUPS.find((x) => x.id === it.group)!
            const more = filter === 'all' && head && counts[it.group] > PER_GROUP
            return (
              <Box key={it.key}>
                {head && (
                  <Group justify="space-between" px="sm" pt={i ? 10 : 4} pb={2}>
                    <Text size="xs" fw={600} c="dimmed" tt="uppercase" style={{ letterSpacing: 0.4 }}>{q.trim() || it.group !== 'functions' ? g.label : 'Sections'}</Text>
                    {more && <UnstyledButton onClick={() => setFilter(it.group)}><Text size="xs" c="apple">all {counts[it.group]} →</Text></UnstyledButton>}
                  </Group>
                )}
                <UnstyledButton data-index={i} role="option" aria-selected={i === sel} onClick={() => go(it)} onMouseEnter={() => setSel(i)} px="sm" py={7} w="100%" style={{ borderRadius: 10, background: i === sel ? 'var(--mantine-color-apple-light)' : undefined }}>
                  <Group gap="sm" wrap="nowrap">
                    <Box c={i === sel ? 'apple' : 'dimmed'} style={{ display: 'flex' }}>{it.icon}</Box>
                    <Box style={{ flex: 1, minWidth: 0 }}>
                      <Text size="sm" fw={500} style={{ wordBreak: 'break-word' }}>{it.label}</Text>
                      {it.hint && <Text size="xs" c="dimmed" lineClamp={1}>{it.hint}</Text>}
                    </Box>
                    {it.group === 'functions' && q.trim() && <Badge size="xs" variant="light" color="gray">open</Badge>}
                  </Group>
                </UnstyledButton>
              </Box>
            )
          })}
          {!shown.length && <Text c="dimmed" size="sm" p="md">{loading ? 'Searching…' : `Nothing found for “${q}”.`}</Text>}
        </Stack>
      </ScrollArea.Autosize>
      <Group gap="md" px="md" py={8} style={{ borderTop: '1px solid var(--ct-line)' }}>
        <Text size="xs" c="dimmed"><span className="ct-kbd">↑</span> <span className="ct-kbd">↓</span> move</Text>
        <Text size="xs" c="dimmed"><span className="ct-kbd">Tab</span> next group</Text>
        <Text size="xs" c="dimmed"><span className="ct-kbd">Enter</span> open</Text>
        <Text size="xs" c="dimmed"><span className="ct-kbd">Esc</span> close</Text>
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
