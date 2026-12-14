import { Card, Group, SimpleGrid, Stack, Text, ThemeIcon, Title } from '@mantine/core'
import { IconChevronRight } from '@tabler/icons-react'
import { Link, Navigate, useParams } from 'react-router-dom'

import { useApp } from '../components/context'
import { visibleSections } from '../components/nav'

export const SECTION_COLOR: Record<string, string> = {
  projects: 'violet',
  notebooks: 'apple',
  chemistry: 'indigo',
  biology: 'green',
  inventory: 'teal',
  lab: 'orange',
}

/** A section's own page: what it is for, and each of its pages as a button. */
export default function SectionLanding() {
  const { id } = useParams()
  const { config, me } = useApp()
  const section = visibleSections(config, me).find((s) => s.id === id)
  if (!me) return null
  if (!section) return <Navigate to="/" replace />
  const color = SECTION_COLOR[section.id] ?? 'gray'
  return (
    <Stack gap="xl">
      <Group gap="md" wrap="nowrap">
        <ThemeIcon size={52} radius="md" variant="light" color={color}>
          <section.icon size={28} stroke={1.6} />
        </ThemeIcon>
        <div>
          <Title order={1} fz={32}>{section.label}</Title>
          <Text c="dimmed">{section.hint}</Text>
        </div>
      </Group>
      <SimpleGrid cols={{ base: 1, xs: 2, md: 3, xl: 4 }} spacing="md">
        {section.pages.map((p) => (
          <Card key={p.to} component={Link} to={p.to} padding="lg" className="ct-lift" style={{ height: '100%' }}>
            <Group justify="space-between" align="start" wrap="nowrap">
              <ThemeIcon size={40} radius="md" variant="light" color={color}>
                <p.icon size={22} stroke={1.6} />
              </ThemeIcon>
              <IconChevronRight size={16} color="#aeaeb2" />
            </Group>
            <Text fw={600} mt="sm">{p.label}</Text>
            <Text size="sm" c="dimmed">{p.hint}</Text>
          </Card>
        ))}
      </SimpleGrid>
    </Stack>
  )
}
