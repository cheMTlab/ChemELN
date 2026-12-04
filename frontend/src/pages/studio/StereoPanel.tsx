/** Configuration (R/S, E/Z), drawn conformations (s-cis/s-trans, amide Z/E), radicals, radical
 * ions and charges: set with one tap instead of hunting for them in the editor. */
import { Alert, Badge, Box, Button, Divider, Group, SegmentedControl, Select, Stack, Text, Tooltip } from '@mantine/core'
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'

import { post } from '../../api/client'
import type { StereoReport } from '../../api/modules'
import { notifyError } from '../../components/pickers'
import { responsiveSvg } from '../../components/svg'

type Edit = { radicals?: Record<number, number>; charges?: Record<number, number>; set_atoms?: Record<number, string>; set_bonds?: Record<number, string>; set_conformations?: Record<number, string> }
type EditResult = { molfile: string; smiles: string; stereo: StereoReport; stereo_svg: string }
export type ElectronState = { charge: number | ''; mult: number | '' }

const KIND: Record<string, string> = { diene: 'Diene', enone: 'Enone / enal', conjugated: 'Conjugated', amide: 'Amide', ester: 'Ester' }

export default function StereoPanel({ molfile, report, svg, onChange, formalCharge, electrons, onElectrons }: {
  molfile: string; report: StereoReport; svg?: string; onChange: (molfile: string) => void
  formalCharge: number; electrons: ElectronState; onElectrons: (e: ElectronState) => void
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
  const confs = report.conformations ?? []
  const nStereo = report.centres.length + report.double_bonds.length
  const sym = (i: number) => `${report.atoms[i].symbol}${i + 1}`
  const ion = electrons.charge === '' ? null : Number(electrons.charge) - formalCharge
  const nextRad = rad === 0 ? 1 : rad === 1 && a && a.h >= 1 ? 2 : 0
  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <Text fw={600} size="sm">Stereochemistry, conformations, radicals and charges</Text>
        {report.undefined > 0
          ? <Badge color="orange" variant="light">{report.undefined} undefined</Badge>
          : nStereo > 0 ? <Badge color="teal" variant="light">all defined</Badge> : null}
      </Group>
      {svg && <Box style={{ background: '#fff', borderRadius: 8, overflow: 'hidden' }} dangerouslySetInnerHTML={{ __html: responsiveSvg(svg) }} />}
      {report.undefined > 0 && (
        <Alert color="orange" p="xs">
          {report.undefined} stereo element{report.undefined > 1 ? 's are' : ' is'} undefined: the 3D geometry would pick one at random, and the energies would belong to that isomer. Set each one below (or draw wedges / a defined alkene).
        </Alert>
      )}
      {report.centres.map((c) => (
        <Group key={`c${c.atom}`} justify="space-between" wrap="nowrap">
          <Text size="sm">Stereocentre <b>{sym(c.atom)}</b></Text>
          <SegmentedControl size="xs" color={c.defined ? 'blue' : 'orange'} value={c.defined ? c.label : ''} disabled={edit.isPending}
            onChange={(v) => edit.mutate({ set_atoms: { [c.atom]: v } })} data={['R', 'S']} />
        </Group>
      ))}
      {report.double_bonds.map((b) => (
        <Group key={`b${b.bond}`} justify="space-between" wrap="nowrap">
          <Text size="sm">Double bond <b>{sym(b.atoms[0])}={sym(b.atoms[1])}</b></Text>
          <SegmentedControl size="xs" color={b.defined ? 'blue' : 'orange'} value={b.defined ? b.label : ''} disabled={edit.isPending}
            onChange={(v) => edit.mutate({ set_bonds: { [b.bond]: v } })} data={['E', 'Z']} />
        </Group>
      ))}
      {confs.map((c) => (
        <Group key={`k${c.bond}`} justify="space-between" wrap="nowrap">
          <Tooltip multiline maw={320} label={c.kind === 'amide' || c.kind === 'ester'
            ? 'Z: C=O and the N/O substituent on the same side (the usual "trans" peptide, the s-cis ester). Kept in the 3D geometry and checked after each optimisation.'
            : 'Conformation about the single bond, read from your drawing. Kept in the 3D geometry and checked after each optimisation; a conformer search explores both.'}>
            <Text size="sm">{KIND[c.kind] ?? 'Single bond'} <b>{sym(c.atoms[1])}–{sym(c.atoms[2])}</b></Text>
          </Tooltip>
          <SegmentedControl size="xs" color="grape" value={c.label} disabled={edit.isPending}
            onChange={(v) => edit.mutate({ set_conformations: { [c.bond]: v } })} data={c.options} />
        </Group>
      ))}
      {nStereo === 0 && confs.length === 0 && <Text size="xs" c="dimmed">No stereocentres, stereogenic double bonds or conformations to keep (s-cis/s-trans, amides, esters).</Text>}

      <Divider label="Radicals and charges on an atom" labelPosition="left" />
      {(report.radicals.length > 0 || report.charges.length > 0) && (
        <Group gap={4}>
          {report.radicals.map((r) => <Badge key={`r${r.atom}`} color="grape" variant="light" style={{ textTransform: 'none' }}>{sym(r.atom)}{'•'.repeat(r.electrons)} {r.electrons === 2 ? 'carbene / nitrene' : 'radical'}</Badge>)}
          {report.charges.map((q) => <Badge key={`q${q.atom}`} color="gray" variant="light" style={{ textTransform: 'none' }}>{sym(q.atom)}{q.charge > 0 ? '+' : '−'}{Math.abs(q.charge) > 1 ? Math.abs(q.charge) : ''}</Badge>)}
        </Group>
      )}
      <Group gap="xs" align="end" wrap="wrap">
        <Select size="xs" w={150} label="Atom (number as drawn)" searchable placeholder="pick an atom" value={atom} onChange={setAtom}
          data={report.atoms.map((x, i) => ({ value: String(i), label: `${x.symbol}${x.atom + 1} (${x.h} H)` }))} />
        <Tooltip multiline maw={300} label="Homolysis at this atom: one H fewer per unpaired electron (R–H → R•). Tap again for a carbene/nitrene (two electrons, triplet by default), again to remove.">
          <Button size="xs" variant="light" color="grape" disabled={!a || edit.isPending || (rad === 0 && a.h === 0)} onClick={() => a && edit.mutate({ radicals: { [a.atom]: nextRad } })}>
            {rad === 0 ? 'Radical •' : nextRad === 2 ? 'Carbene ••' : 'Remove radical'}
          </Button>
        </Tooltip>
        <Button size="xs" variant="light" disabled={!a || edit.isPending} onClick={() => a && edit.mutate({ charges: { [a.atom]: chg + 1 } })}>+</Button>
        <Button size="xs" variant="light" disabled={!a || edit.isPending} onClick={() => a && edit.mutate({ charges: { [a.atom]: chg - 1 } })}>−</Button>
        {chg !== 0 && <Button size="xs" variant="subtle" disabled={edit.isPending} onClick={() => a && edit.mutate({ charges: { [a.atom]: 0 } })}>Neutral</Button>}
      </Group>

      <Divider label="Whole molecule: electrons added or removed (no H changed)" labelPosition="left" />
      <Group gap="xs" wrap="wrap">
        <Tooltip label="One-electron oxidation: charge +1, doublet (photoredox, SET)"><Button size="xs" variant={ion === 1 ? 'filled' : 'light'} color="red" onClick={() => onElectrons({ charge: formalCharge + 1, mult: 2 })}>Radical cation •+</Button></Tooltip>
        <Tooltip label="One-electron reduction: charge −1, doublet"><Button size="xs" variant={ion === -1 ? 'filled' : 'light'} color="blue" onClick={() => onElectrons({ charge: formalCharge - 1, mult: 2 })}>Radical anion •−</Button></Tooltip>
        <Tooltip label="Lowest triplet of the neutral molecule (T1, photosensitisers, diradicals)"><Button size="xs" variant={ion === 0 && electrons.mult === 3 ? 'filled' : 'light'} color="yellow" onClick={() => onElectrons({ charge: formalCharge, mult: 3 })}>Triplet</Button></Tooltip>
        {(electrons.charge !== '' || electrons.mult !== '') && <Button size="xs" variant="subtle" color="gray" onClick={() => onElectrons({ charge: '', mult: '' })}>Back to the drawn state</Button>}
      </Group>
      <Text size="xs" c="dimmed">An atom radical changes the structure (one H less). A radical ion or a triplet keeps every atom: only charge and multiplicity change, as in an oxidation, a reduction or an excitation. Every calculation below uses them.</Text>
    </Stack>
  )
}
