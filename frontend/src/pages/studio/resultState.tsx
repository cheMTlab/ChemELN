/** What a results panel shows before it has results: a loader, or the error with a retry. */
import { Alert, Button, Group, Loader, Text } from '@mantine/core'
import type { Query, UseQueryResult } from '@tanstack/react-query'

/** Poll every `ms` until the calculation says it is complete. Stop if it never loaded (React
 * Query has already retried by then): a deleted or foreign calculation must not be asked for
 * every few seconds for ever. A failed refresh of results already on screen (a server restart)
 * keeps polling. */
export const untilComplete = (ms: number) => <T extends { complete?: boolean }>(q: Query<T, Error, T, readonly unknown[]>) => {
  const d = q.state.data
  if (d?.complete) return false
  return q.state.error && d === undefined ? false : ms
}

/** The panel's body while there is nothing to show yet; null once the data is there. */
export function NoResultYet({ q, what }: { q: UseQueryResult<unknown, Error>; what: string }) {
  if (q.isError) {
    return (
      <Alert color="red" p="xs" title={`The ${what} could not be loaded`}>
        <Text size="sm">{q.error.message}</Text>
        <Button size="compact-xs" variant="light" color="red" mt={6} onClick={() => q.refetch()}>Try again</Button>
      </Alert>
    )
  }
  if (q.data === undefined) {
    return <Group gap="xs"><Loader size="xs" /><Text size="sm" c="dimmed">Loading the {what}…</Text></Group>
  }
  return null
}
