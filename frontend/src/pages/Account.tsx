/** The person's own settings: for now, the colour of each section. */
import { Badge, Box, Button, Card, ColorInput, Group, SimpleGrid, Stack, Text, ThemeIcon, Title, UnstyledButton } from '@mantine/core'
import { IconCheck } from '@tabler/icons-react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'

import { patch, type Me } from '../api/client'
import { useApp } from '../components/context'
import { SECTIONS } from '../components/nav'
import { notifyError } from '../components/pickers'
import { DEFAULT_COLORS, PALETTES, alpha, isHex, sectionColors, type SectionColors } from '../components/sectionColors'
import ChartPaletteSelect from '../components/ChartPaletteSelect'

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
      <Card>
        <Title order={4} mb={4}>Chart colours</Title>
        <Text size="sm" c="dimmed" mb="sm">For every chart: Plot, energy profiles, scans, rotation curves and spectra. The colour-blind safe palettes keep series apart for the common colour-vision deficiencies; line styles and markers keep them apart in greyscale too.</Text>
        <Box maw={420}><ChartPaletteSelect size="sm" /></Box>
      </Card>
    </Stack>
  )
}

function SectionColoursCard() {
  const { me } = useApp()
  const qc = useQueryClient()
  const saved = useMemo(() => sectionColors(me), [me])
  const [draft, setDraft] = useState<SectionColors | null>(null)
  const colors = draft ?? saved
  const save = useMutation({
    mutationFn: (c: SectionColors) => patch<Me>('/api/me/', { preferences: { section_colors: c } }),
    onSuccess: (m) => { qc.setQueryData(['me'], m); setDraft(null) },
    onError: notifyError,
  })
  const changed = !same(colors, saved)
  const valid = Object.values(colors).every(isHex)

  return (
    <Card>
      <Title order={4} mb={4}>Section colours</Title>
      <Text size="sm" c="dimmed" mb="md">
        Each section has its own colour: its button in the top bar, its page tiles, and the buttons, tabs and selections of every page in it.
        Start from a palette, then change any section you like.
      </Text>

      <Text size="sm" fw={600} mb={6}>Palettes</Text>
      <SimpleGrid cols={{ base: 2, sm: 3 }} spacing="sm" mb="lg">
        {PALETTES.map((p) => {
          const on = same(colors, p.colors)
          return (
            <UnstyledButton
              key={p.id}
              onClick={() => setDraft({ ...p.colors })}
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
                {on && <IconCheck size={16} />}
              </Group>
              <Group gap={4} wrap="nowrap">
                {SECTIONS.map((s) => (
                  <Box key={s.id} h={22} style={{ flex: 1, borderRadius: 6, background: p.colors[s.id] }} title={s.label} />
                ))}
              </Group>
            </UnstyledButton>
          )
        })}
      </SimpleGrid>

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
        {!same(saved, DEFAULT_COLORS) && !draft && (
          <Button variant="default" onClick={() => save.mutate({ ...DEFAULT_COLORS })} loading={save.isPending}>Back to the default</Button>
        )}
        {draft && <Button variant="default" onClick={() => setDraft(null)}>Cancel</Button>}
        <Button disabled={!changed || !valid} loading={save.isPending} onClick={() => save.mutate(colors)}>Save colours</Button>
      </Group>
    </Card>
  )
}
