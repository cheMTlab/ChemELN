import { Alert, Badge, Button, Group, List, Modal, ScrollArea, Select, Stack, Table, Text, Textarea } from '@mantine/core'
import { useMutation } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { post } from '../../api/client'
import type { Campaign } from '../../api/modules'
import { notifyError, notifyOk } from '../../components/pickers'
import { type BulkResult, guessTargets, hasHeader, parseGrid, type Target, toRows } from './pasteResults'

const savedKey = (id: string) => `chemtlab.screening.paste-map.${id}`

function loadSaved(id: string): Record<string, Target> {
  try {
    return JSON.parse(localStorage.getItem(savedKey(id)) || '{}')
  } catch {
    return {}
  }
}

/** Paste a block copied from Excel (with a run or well column), check it, then save. */
export default function PasteDialog({ c, opened, onClose, onSaved }: { c: Campaign; opened: boolean; onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState('')
  const [override, setOverride] = useState<Record<number, Target>>({})
  const [checked, setChecked] = useState<BulkResult | null>(null)
  const grid = useMemo(() => parseGrid(text), [text])
  const header = hasHeader(grid)
  const ncols = Math.max(0, ...grid.map((r) => r.length))
  const guessed = useMemo(() => guessTargets(header ? grid[0] : null, ncols, c.responses, loadSaved(c.id)), [grid, header, ncols, c])
  const targets = guessed.map((t, i) => override[i] ?? t)
  const keyed = targets.includes('run') || targets.includes('well')
  const anyResp = targets.some((t) => t.startsWith('resp:'))
  const options = [
    { value: 'ignore', label: '— ignore —' },
    { value: 'run', label: 'Run #' },
    { value: 'well', label: 'Well' },
    { value: 'plate', label: 'Plate' },
    ...c.responses.map((r) => ({ value: `resp:${r.id}`, label: r.unit ? `${r.name} (${r.unit})` : r.name })),
  ]
  const reset = () => {
    setText('')
    setOverride({})
    setChecked(null)
  }
  const send = useMutation({
    mutationFn: (dry_run: boolean) => post<BulkResult>(`/api/campaigns/${c.id}/bulk-results/`, { rows: toRows(grid, targets, header), dry_run }),
    onSuccess: (r) => {
      if (r.dry_run) {
        setChecked(r)
        return
      }
      if (header) {
        // remember how these headers were mapped, for the next paste from the same sheet
        const saved = loadSaved(c.id)
        grid[0].forEach((h, i) => h && (saved[h.toLowerCase().replace(/\s+/g, ' ').trim()] = targets[i]))
        localStorage.setItem(savedKey(c.id), JSON.stringify(saved))
      }
      notifyOk(`${r.updated} runs updated${r.issues.length ? ` · ${r.issues.length} to check` : ''}`)
      onSaved()
      reset()
      onClose()
    },
    onError: notifyError,
  })
  const responseName = (id: string | null) => c.responses.find((r) => r.id === id)?.name ?? ''
  return (
    <Modal opened={opened} onClose={() => { reset(); onClose() }} title="Paste results from Excel" size="xl">
      <Stack>
        <Text size="sm" c="dimmed">
          Copy the cells in Excel (include the header row if you have one) and paste them here. One column must say which run it is (run number, or well for plates). Empty cells change nothing.
        </Text>
        <Textarea
          autosize
          minRows={4}
          maxRows={10}
          placeholder={'Run\tYield (%)\n1\t85.2\n2\t71'}
          value={text}
          onChange={(e) => { setText(e.currentTarget.value); setChecked(null) }}
          styles={{ input: { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 } }}
          data-autofocus
        />
        {grid.length > 0 && (
          <>
            <ScrollArea h={Math.min(320, 80 + grid.length * 30)}>
              <Table withColumnBorders fz="xs">
                <Table.Thead>
                  <Table.Tr>
                    {targets.map((t, i) => (
                      <Table.Th key={i} miw={120}>
                        <Select
                          size="xs"
                          data={options}
                          value={t}
                          allowDeselect={false}
                          onChange={(v) => { setOverride({ ...override, [i]: (v ?? 'ignore') as Target }); setChecked(null) }}
                        />
                      </Table.Th>
                    ))}
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {grid.slice(0, 50).map((row, i) => (
                    <Table.Tr key={i} fw={header && i === 0 ? 600 : undefined} c={header && i === 0 ? 'dimmed' : undefined}>
                      {targets.map((t, j) => (
                        <Table.Td key={j} opacity={t === 'ignore' ? 0.4 : 1}>{row[j] ?? ''}</Table.Td>
                      ))}
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </ScrollArea>
            <Text size="xs" c="dimmed">
              {grid.length - (header ? 1 : 0)} rows{header ? ' (first row read as the header)' : ''}{grid.length > 50 ? ', first 50 shown' : ''}.
            </Text>
          </>
        )}
        {grid.length > 0 && !keyed && <Alert color="orange">Set one column to <b>Run #</b> or <b>Well</b>, so CheMTlab knows which run each row is.</Alert>}
        {grid.length > 0 && keyed && !anyResp && <Alert color="orange">Set at least one column to a response.</Alert>}
        {checked && (
          <Alert color={checked.issues.some((i) => i.level === 'error') || checked.errors.length ? 'red' : checked.issues.length ? 'yellow' : 'teal'} title={`${checked.updated} runs would change`}>
            {checked.errors.length === 0 && checked.issues.length === 0 && <Text size="sm">No problems found.</Text>}
            <List size="sm" spacing={2}>
              {checked.errors.slice(0, 10).map((e) => (
                <List.Item key={e}>{e}</List.Item>
              ))}
              {checked.issues.slice(0, 15).map((i, k) => (
                <List.Item key={k} icon={<Badge size="xs" color={i.level === 'error' ? 'red' : 'yellow'}>{i.level === 'error' ? 'impossible' : 'check'}</Badge>}>
                  Run {i.run}: {i.message.startsWith(responseName(i.response)) ? i.message : `${responseName(i.response)} ${i.message}`}
                </List.Item>
              ))}
            </List>
            {checked.errors.length + checked.issues.length > 25 && <Text size="xs" mt={4}>…and more.</Text>}
            {checked.issues.some((i) => i.level === 'error') && (
              <Text size="xs" mt={6}>Impossible values are saved (so you can see and fix them) but left out of the models.</Text>
            )}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={() => send.mutate(true)} disabled={!keyed || !anyResp} loading={send.isPending && send.variables}>
            Check
          </Button>
          <Button onClick={() => send.mutate(false)} disabled={!keyed || !anyResp || !checked} loading={send.isPending && !send.variables}>
            Save {checked ? `${checked.updated} runs` : ''}
          </Button>
        </Group>
      </Stack>
    </Modal>
  )
}
