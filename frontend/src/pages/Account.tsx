/** The person's own settings: for now, the colour of each section. */
import { Badge, Box, Button, Card, ColorInput, Group, SimpleGrid, Stack, Switch, Text, ThemeIcon, Title, UnstyledButton } from '@mantine/core'
import { IconCheck } from '@tabler/icons-react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'

import { patch, type Me } from '../api/client'
import { useApp } from '../components/context'
import { SECTIONS } from '../components/nav'
import { notifyError } from '../components/pickers'
import { DEFAULT_COLORS, PALETTES, alpha, isHex, paletteOf, sectionColors, type Palette, type SectionColors } from '../components/sectionColors'
import { useChartPalette } from '../components/chartPalette'

const same = (a: SectionColors, b: SectionColors) => Object.keys(DEFAULT_COLORS).every((k) => a[k]?.toLowerCase() === b[k]?.toLowerCase())

export default function Account() {
  const { me } = useApp()
  return (
    <Stack gap="lg" maw={980}>
      <div>
        <Title order={1} fz={32}>Account settings</Title>
        <Text c="dimmed">{me?.display_name ? `${me.display_name}: how` : 'How'} CheMTlab looks for you. Only you see these choices.</Text>
      </div>
      <SectionColoursCard />
    </Stack>
  )
}

function SectionColoursCard() {
  const { me } = useApp()
  const qc = useQueryClient()
  const saved = useMemo(() => sectionColors(me), [me])
  const [draft, setDraft] = useState<SectionColors | null>(null)
  // which palette: its series, status tones and map scale go everywhere (charts, badges, dots)
  const savedPalette = paletteOf(me).id
  const [draftPalette, setDraftPalette] = useState<string | null>(null)
  const chosen = draftPalette ?? savedPalette
  const colors = draft ?? saved
  const chart = useChartPalette()
  const save = useMutation({
    mutationFn: ({ c, palette }: { c: SectionColors; palette: string }) => patch<Me>('/api/me/', { preferences: { section_colors: c, palette } }),
    onSuccess: (m) => { qc.setQueryData(['me'], m); setDraft(null); setDraftPalette(null) },
    onError: notifyError,
  })
  const changed = !same(colors, saved) || chosen !== savedPalette
  const valid = Object.values(colors).every(isHex)

  return (
    <Card>
      <Title order={4} mb={4}>Section colours</Title>
      <Text size="sm" c="dimmed" mb="md">
        Each section has its own colour: its button in the top bar, its page tiles, and the buttons, tabs and selections of every page in it.
        Start from a palette, then change any section you like. The palette also colours every chart, the statuses and
        what means success, warning or danger; the colour-blind safe ones keep all of these apart, and statuses carry icons too.
      </Text>

      {([['Palettes', PALETTES.filter((p) => !p.safe)], ['Colour-blind safe and high contrast', PALETTES.filter((p) => p.safe)]] as [string, Palette[]][]).map(([title, list]) => (
        <Box key={title} mb="lg">
          <Text size="sm" fw={600} mb={6}>{title}</Text>
          <SimpleGrid cols={{ base: 1, xs: 2, sm: 3 }} spacing="sm">
            {list.map((p) => {
              const on = chosen === p.id
              return (
                <UnstyledButton
                  key={p.id}
                  onClick={() => { setDraft({ ...p.colors }); setDraftPalette(p.id) }}
                  aria-pressed={on}
                  style={{
                    padding: 10,
                    borderRadius: 12,
                    background: '#fff',
                    boxShadow: on ? '0 0 0 2px var(--mantine-color-dark-4)' : '0 0 0 1px rgba(0,0,0,0.08)',
                  }}
                >
                  <Group justify="space-between" mb={8} wrap="nowrap">
                    <Text size="sm" fw={600}>{p.label}</Text>
                    {on && <IconCheck size={16} aria-label="chosen" />}
                  </Group>
                  <Group gap={4} wrap="nowrap" mb={4}>
                    {SECTIONS.map((s) => (
                      <Box key={s.id} h={18} style={{ flex: 1, borderRadius: 5, background: p.colors[s.id] }} title={s.label} />
                    ))}
                  </Group>
                  <Group gap={3} wrap="nowrap" title="Chart series">
                    {p.series.slice(0, 8).map((c, i) => <Box key={i} h={8} style={{ flex: 1, borderRadius: 2, background: c }} />)}
                  </Group>
                  {p.safe && <Text size="xs" c="dimmed" mt={6} lh={1.3}>{p.safe}</Text>}
                </UnstyledButton>
              )
            })}
          </SimpleGrid>
        </Box>
      ))}
      <Switch mb="lg" label="Line styles and markers in charts, so series differ without colour" checked={chart.shapes} disabled={!!paletteOf(me).shapes}
        description={paletteOf(me).shapes ? 'Always on with High contrast.' : 'Dashed and dotted lines, squares and triangles, as well as colours.'}
        onChange={(e) => chart.setShapes(e.currentTarget.checked)} />

      <Text size="sm" fw={600} mb={6}>Your colours</Text>
      <Stack gap="xs">
        {SECTIONS.map((s) => {
          const c = colors[s.id]
          return (
            <Group key={s.id} gap="md" wrap="nowrap">
              <ThemeIcon size={36} radius="md" style={{ background: isHex(c) ? alpha(c, 0.12) : undefined, color: isHex(c) ? c : undefined }}>
                <s.icon size={20} stroke={1.7} />
              </ThemeIcon>
              <Text size="sm" fw={500} w={140}>{s.label}</Text>
              <ColorInput
                w={180}
                value={c}
                format="hex"
                withEyeDropper={false}
                swatchesPerRow={8}
                swatches={[...new Set(PALETTES.flatMap((p) => Object.values(p.colors)))].slice(0, 24)}
                onChange={(v) => setDraft({ ...colors, [s.id]: v })}
                error={isHex(c) ? undefined : 'A colour like #0071e3'}
                aria-label={`${s.label} colour`}
              />
              {isHex(c) && (
                <Group gap={6} visibleFrom="sm" wrap="nowrap">
                  <Button size="xs" color={c}>Button</Button>
                  <Badge color={c}>Selected</Badge>
                </Group>
              )}
            </Group>
          )
        })}
      </Stack>

      <Group justify="flex-end" mt="lg" gap="xs">
        {(!same(saved, DEFAULT_COLORS) || savedPalette !== 'default') && !draft && !draftPalette && (
          <Button variant="default" onClick={() => save.mutate({ c: { ...DEFAULT_COLORS }, palette: 'default' })} loading={save.isPending}>Back to the default</Button>
        )}
        {(draft || draftPalette) && <Button variant="default" onClick={() => { setDraft(null); setDraftPalette(null) }}>Cancel</Button>}
        <Button disabled={!changed || !valid} loading={save.isPending} onClick={() => save.mutate({ c: colors, palette: chosen })}>Save colours</Button>
      </Group>
    </Card>
  )
}
