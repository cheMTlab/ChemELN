/** Atoms the TS's imaginary mode should move: the optimiser follows the soft mode that moves
 * them most, so it does not slide onto a methyl rotor or another reaction. Optional, for any
 * kind of TS (bonds, several bonds, a rotation, a guess). */
import { Badge, Button, Card, Group, Switch, Text } from '@mantine/core'

import type { AtomColour } from './Viewer3D'

export const FOLLOW_COLOUR = '#ae3ec9'

/** Translucent violet spheres on the chosen atoms (the bond taps stay orange). */
export const followColours = (atoms: number[]): AtomColour[] => atoms.map((index) => ({ index, colour: FOLLOW_COLOUR, radius: 0.55 }))

export const toggleAtom = (atoms: number[], i: number) => (atoms.includes(i) ? atoms.filter((a) => a !== i) : [...atoms, i].sort((a, b) => a - b))

export function FollowAtoms({ picking, setPicking, atoms, setAtoms, label }: {
  picking: boolean; setPicking: (on: boolean) => void; atoms: number[]; setAtoms: (a: number[]) => void; label: (i: number) => string
}) {
  return (
    <Card withBorder padding="sm" radius="md" style={picking ? { borderColor: FOLLOW_COLOUR } : undefined}>
      <Group justify="space-between" wrap="nowrap" gap="xs">
        <Text size="sm" fw={600}>Atoms the imaginary mode should move <Text span size="xs" c="dimmed" fw={400}>(optional)</Text></Text>
        <Switch size="sm" checked={picking} onChange={(e) => setPicking(e.currentTarget.checked)} label="Pick" color="grape" />
      </Group>
      {atoms.length > 0 && (
        <Group gap={4} mt={6}>
          {atoms.map((a) => <Badge key={a} variant="light" color="grape" style={{ textTransform: 'none', cursor: 'pointer' }} onClick={() => setAtoms(atoms.filter((x) => x !== a))}>{label(a)} ×</Badge>)}
          <Button size="compact-xs" variant="subtle" color="gray" onClick={() => setAtoms([])}>Clear</Button>
        </Group>
      )}
      <Text size="xs" c="dimmed" mt={6}>
        {picking
          ? 'Tap atoms in 3D to add or remove them (violet). Tap “Pick” again to go back to the bonds.'
          : 'For a better TS search: the optimiser follows the mode that moves these atoms most (e.g. the migrating H and its two partners, or the two rings of a biaryl), not a methyl rotor. Every attempt uses them.'}
      </Text>
    </Card>
  )
}
