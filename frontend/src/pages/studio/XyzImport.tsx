/** Import a structure as XYZ: paste it or open a .xyz file. The geometry is used as it is (no
 * new 3D embedding), so a conformer, a complex or a TS guess from elsewhere keeps its shape. */
import { Button, FileButton, Group, Text, Textarea } from '@mantine/core'
import { IconFileUpload } from '@tabler/icons-react'
import { useState } from 'react'

const Z: Record<string, number> = {
  H: 1, He: 2, Li: 3, Be: 4, B: 5, C: 6, N: 7, O: 8, F: 9, Ne: 10, Na: 11, Mg: 12, Al: 13, Si: 14, P: 15, S: 16, Cl: 17, Ar: 18,
  K: 19, Ca: 20, Sc: 21, Ti: 22, V: 23, Cr: 24, Mn: 25, Fe: 26, Co: 27, Ni: 28, Cu: 29, Zn: 30, Ga: 31, Ge: 32, As: 33, Se: 34,
  Br: 35, Kr: 36, Rb: 37, Sr: 38, Y: 39, Zr: 40, Nb: 41, Mo: 42, Tc: 43, Ru: 44, Rh: 45, Pd: 46, Ag: 47, Cd: 48, In: 49, Sn: 50,
  Sb: 51, Te: 52, I: 53, Xe: 54, Cs: 55, Ba: 56, La: 57, Hf: 72, Ta: 73, W: 74, Re: 75, Os: 76, Ir: 77, Pt: 78, Au: 79, Hg: 80,
  Tl: 81, Pb: 82, Bi: 83,
}

export type ParsedXyz = { xyz: string; name: string; atoms: number; electrons: number }

/** A clean XYZ block from pasted text: with or without the count and title lines, element
 * symbols or atomic numbers, any spacing. Throws a plain-language error. */
export function parseXyz(text: string, fallbackName = 'imported structure'): ParsedXyz {
  const lines = text.replace(/\r/g, '').split('\n').map((l) => l.trim())
  while (lines.length && !lines[0]) lines.shift()
  let name = fallbackName
  let rows = lines
  if (/^\d+$/.test(lines[0] ?? '')) {
    name = lines[1] || fallbackName
    rows = lines.slice(2, 2 + Number(lines[0]))
    if (rows.filter(Boolean).length !== Number(lines[0])) throw new Error(`The first line says ${lines[0]} atoms, but ${rows.filter(Boolean).length} follow.`)
  }
  const bySymbol = Object.fromEntries(Object.entries(Z).map(([s, z]) => [z, s]))
  const atoms: string[] = []
  let electrons = 0
  for (const row of rows.filter(Boolean)) {
    const p = row.split(/[\s,]+/)
    if (p.length < 4) throw new Error(`Not an atom line: "${row}" (element, then x y z in Å).`)
    const el = /^\d+$/.test(p[0]) ? bySymbol[Number(p[0])] : p[0].charAt(0).toUpperCase() + p[0].slice(1).toLowerCase()
    const xyz = p.slice(1, 4).map(Number)
    if (!el || !(el in Z)) throw new Error(`Unknown element "${p[0]}".`)
    if (xyz.some((v) => !Number.isFinite(v))) throw new Error(`Coordinates are not numbers: "${row}".`)
    atoms.push(`${el} ${xyz.map((v) => v.toFixed(6)).join(' ')}`)
    electrons += Z[el]
  }
  if (!atoms.length) throw new Error('No atoms found.')
  return { xyz: `${atoms.length}\n${name}\n${atoms.join('\n')}\n`, name, atoms: atoms.length, electrons }
}

/** The usual multiplicity for an imported structure: singlet for an even electron count, else
 * doublet (the charge counted). */
export const guessMultiplicity = (electrons: number, charge: number) => ((electrons - charge) % 2 === 0 ? 1 : 2)

export default function XyzImport({ value, onChange, label = 'XYZ (paste it, or open a .xyz file)' }: { value: string; onChange: (p: ParsedXyz) => void; label?: string }) {
  const [text, setText] = useState(value)
  const [error, setError] = useState('')
  const [shown, setShown] = useState<ParsedXyz | null>(null)
  const take = (t: string, name?: string) => {
    setText(t)
    if (!t.trim()) { setError(''); setShown(null); return }
    try {
      const p = parseXyz(t, name)
      setError(''); setShown(p); onChange(p)
    } catch (e) {
      setError((e as Error).message); setShown(null)
    }
  }
  return (
    <div>
      <Textarea size="xs" label={label} autosize minRows={3} maxRows={8} value={text} error={error || undefined}
        placeholder={'3\nwater\nO 0.000 0.000 0.117\nH 0.000 0.757 -0.467\nH 0.000 -0.757 -0.467'}
        styles={{ input: { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 11 } }}
        onChange={(e) => take(e.currentTarget.value)} />
      <Group gap="xs" mt={4}>
        <FileButton accept=".xyz,text/plain" onChange={(f) => { if (f) f.text().then((t) => take(t, f.name.replace(/\.xyz$/i, ''))) }}>
          {(props) => <Button {...props} size="compact-xs" variant="light" leftSection={<IconFileUpload size={12} />}>Open a .xyz file</Button>}
        </FileButton>
        {shown && <Text size="xs" c="dimmed">{shown.name}: {shown.atoms} atoms, used as it is (no new 3D build)</Text>}
      </Group>
    </div>
  )
}
