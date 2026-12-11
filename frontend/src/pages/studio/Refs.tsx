/** Small buttons that open the papers behind a method (doi.org); the tooltip has the citation. */
import { Button, Group, Text, Tooltip } from '@mantine/core'
import { IconBook2 } from '@tabler/icons-react'
import { REFS, type RefKey } from './references'
import { clean } from './refsFor'

export function Refs({ ids, label = 'Cite', mt }: { ids: (RefKey | false | null | undefined)[]; label?: string; mt?: number | string }) {
  const keys = clean(ids)
  if (!keys.length) return null
  return (
    <Group gap={4} wrap="wrap" mt={mt} aria-label="References">
      <Text size="10px" c="dimmed" fw={600}>{label}:</Text>
      {keys.map((k) => {
        const r = REFS[k]
        return (
          <Tooltip
            key={k}
            multiline
            w={340}
            withArrow
            openDelay={200}
            label={<><b>{r.what}</b><br />{r.cite}<br /><i>{r.title}</i></>}
          >
            <Button
              component="a"
              href={r.url}
              target="_blank"
              rel="noopener noreferrer"
              size="compact-xs"
              radius="xl"
              variant="light"
              color="gray"
              leftSection={<IconBook2 size={11} />}
              styles={{ root: { height: 18, paddingInline: 7 }, label: { fontSize: 10, fontWeight: 500 } }}
              aria-label={`${r.what}: ${r.cite}`}
            >
              {r.what} · {r.short}
            </Button>
          </Tooltip>
        )
      })}
    </Group>
  )
}
