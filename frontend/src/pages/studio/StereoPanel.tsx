/** Radicals, charges and configuration (R/S, E/Z) of the structure, set with one tap instead of
 * hunting for them in the editor; undefined stereo is flagged before anything is computed. */
import { Alert, Badge, Box, Button, Group, SegmentedControl, Select, Stack, Text, Tooltip } from '@mantine/core'
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'

import { post } from '../../api/client'
import type { StereoReport } from '../../api/modules'
import { notifyError } from '../../components/pickers'

type Edit = { radicals?: Record<number, number>; charges?: Record<number, number>; set_atoms?: Record<number, string>; set_bonds?: Record<number, string> }
type EditResult = { molfile: string; smiles: string; stereo: StereoReport; stereo_svg: string }

export default function StereoPanel({ molfile, report, svg, onChange }: {
  molfile: string; report: StereoReport; svg?: string; onChange: (molfile: string) => void
}) {
  const [atom, setAtom] = useState<string | null>(null)
  const edit = useMutation({
    mutationFn: (e: Edit) => post<EditResult>('/api/chem/edit-structure/', { structure: molfile, ...e }),
    onSuccess: (r) => onChange(r.molfile),
    onError: notifyError,
  })
  const a = atom != null ? report.atoms[Number(atom)] : null
  const rad = a ? (report.radicals.find((x) => x.atom === a.atom)?.electrons ?? 0) : 0
  const chg = a ? (report.charges.find((x) => x.atom === a.atom)?.charge ?? 0) : 0
  const nStereo = report.centres.length + report.double_bonds.length
  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <Text fw={600} size="sm">Stereochemistry, radicals and charges</Text>
        {report.undefined > 0
          ? <Badge color="orange" variant="light">{report.undefined} undefined</Badge>
          : nStereo > 0 ? <Badge color="teal" variant="light">all defined</Badge> : null}
      </Group>
      {svg && <Box style={{ background: '#fff', borderRadius: 8 }} dangerouslySetInnerHTML={{ __html: svg }} />}
      {report.undefined > 0 && (
        <Alert color="orange" p="xs">
          {report.undefined} stereo element{report.undefined > 1 ? 's are' : ' is'} undefined: the 3D geometry would pick one at random, and the energies would belong to that isomer. Set each one below (or draw wedges / a defined alkene).
        </Alert>
      )}
      {report.centres.map((c) => (
        <Group key={`c${c.atom}`} justify="space-between" wrap="nowrap">
          <Text size="sm">Stereocentre <b>{c.symbol}{c.atom + 1}</b></Text>
          <SegmentedControl size="xs" color={c.defined ? 'blue' : 'orange'} value={c.defined ? c.label : ''} disabled={edit.isPending}
            onChange={(v) => edit.mutate({ set_atoms: { [c.atom]: v } })}
            data={[{ value: 'R', label: 'R' }, { value: 'S', label: 'S' }]} />
        </Group>
      ))}
      {report.double_bonds.map((b) => (
        <Group key={`b${b.bond}`} justify="space-between" wrap="nowrap">
          <Text size="sm">Double bond <b>{report.atoms[b.atoms[0]].symbol}{b.atoms[0] + 1}={report.atoms[b.atoms[1]].symbol}{b.atoms[1] + 1}</b></Text>
          <SegmentedControl size="xs" color={b.defined ? 'blue' : 'orange'} value={b.defined ? b.label : ''} disabled={edit.isPending}
            onChange={(v) => edit.mutate({ set_bonds: { [b.bond]: v } })}
            data={[{ value: 'E', label: 'E' }, { value: 'Z', label: 'Z' }]} />
        </Group>
      ))}
      {nStereo === 0 && <Text size="xs" c="dimmed">No stereocentres or stereogenic double bonds.</Text>}
      {(report.radicals.length > 0 || report.charges.length > 0) && (
        <Group gap={4}>
          {report.radicals.map((r) => <Badge key={`r${r.atom}`} color="grape" variant="light" style={{ textTransform: 'none' }}>{r.symbol}{r.atom + 1} {'•'.repeat(r.electrons)} radical</Badge>)}
          {report.charges.map((q) => <Badge key={`q${q.atom}`} color="gray" variant="light" style={{ textTransform: 'none' }}>{q.symbol}{q.atom + 1} {q.charge > 0 ? '+' : '−'}{Math.abs(q.charge) > 1 ? Math.abs(q.charge) : ''}</Badge>)}
        </Group>
      )}
      <Group gap="xs" align="end" wrap="wrap">
        <Select size="xs" w={150} label="Atom (number as drawn above)" searchable placeholder="pick an atom" value={atom} onChange={setAtom}
          data={report.atoms.map((x, i) => ({ value: String(i), label: `${x.symbol}${x.atom + 1} (${x.h} H)` }))} />
        <Tooltip label="Make this atom a radical: one hydrogen fewer, one unpaired electron (multiplicity follows)">
          <Button size="xs" variant="light" color="grape" disabled={!a || edit.isPending || (a.h === 0 && rad === 0)} onClick={() => a && edit.mutate({ radicals: { [a.atom]: rad ? 0 : 1 } })}>
            {rad ? 'Remove radical' : 'Radical •'}
          </Button>
        </Tooltip>
        <Button size="xs" variant="light" disabled={!a || edit.isPending} onClick={() => a && edit.mutate({ charges: { [a.atom]: chg + 1 } })}>+</Button>
        <Button size="xs" variant="light" disabled={!a || edit.isPending} onClick={() => a && edit.mutate({ charges: { [a.atom]: chg - 1 } })}>−</Button>
        {chg !== 0 && <Button size="xs" variant="subtle" disabled={edit.isPending} onClick={() => a && edit.mutate({ charges: { [a.atom]: 0 } })}>Neutral</Button>}
      </Group>
      <Text size="xs" c="dimmed">Changes go back into the drawing; charge and multiplicity of every calculation follow. After each calculation the optimised geometry is checked against these R/S and E/Z labels.</Text>
    </Stack>
  )
}
