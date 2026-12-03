/** The studio's one 3D geometry: built once from the drawing (R/S, E/Z and drawn s-cis/s-trans,
 * amide Z/E already in it) and sent as the same XYZ to every calculation. */
export type Locked = {
  xyz: string
  smiles: string // isomeric: the configuration every result is checked against
  charge: number
  mult: number
  keep: (number | string)[][] // [a, b, c, d, label] drawn conformations
  label: string
}

/** Request fields that make a start endpoint use the locked geometry as is. */
export function lockedBody(l: Locked | null | undefined): Record<string, unknown> {
  return l ? { input_xyz: l.xyz, smiles: l.smiles, keep_conformations: l.keep } : {}
}
