/** XYZ helpers and ready-to-run inputs for refining a geometry elsewhere (ORCA, Gaussian). */

export function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}

/** Coordinates only ("C  x y z" lines) from an XYZ block. */
export function coords(xyz: string): string {
  const lines = xyz.replace(/\r/g, '').split('\n')
  const n = parseInt(lines[0], 10)
  return lines.slice(2, 2 + (Number.isFinite(n) ? n : lines.length)).filter((l) => l.trim()).join('\n')
}

export function atomCount(xyz: string): number {
  return parseInt(xyz.trim().split('\n')[0], 10) || 0
}

/** Several frames as one multi-XYZ trajectory (Avogadro, VMD, Chemcraft, Molden play it). */
export function trajectory(frames: { xyz: string; energy_eh?: number | null; angle?: number }[]): string {
  return frames
    .map((f, i) => {
      const body = coords(f.xyz)
      const note = [`frame ${i}`, f.angle !== undefined ? `dihedral ${f.angle}` : '', f.energy_eh != null ? `E ${f.energy_eh} Eh` : ''].filter(Boolean).join(' | ')
      return `${atomCount(f.xyz)}\n${note}\n${body}\n`
    })
    .join('')
}

export type InputKind = 'orca-ts-xtb' | 'orca-ts-dft' | 'orca-opt-dft' | 'gaussian-ts' | 'gaussian-irc'

export const INPUTS: { value: InputKind; label: string; ext: string; help: string }[] = [
  { value: 'orca-ts-xtb', label: 'ORCA OptTS (GFN2-xTB)', ext: 'inp', help: 'fast TS refinement with an exact Hessian at the start' },
  { value: 'orca-ts-dft', label: 'ORCA OptTS (r2SCAN-3c)', ext: 'inp', help: 'DFT transition state + frequencies' },
  { value: 'orca-opt-dft', label: 'ORCA Opt Freq (r2SCAN-3c)', ext: 'inp', help: 'DFT minimum + frequencies' },
  { value: 'gaussian-ts', label: 'Gaussian opt=(ts,calcfc)', ext: 'gjf', help: 'B3LYP-D3BJ/def2-SVP transition state' },
  { value: 'gaussian-irc', label: 'Gaussian IRC', ext: 'gjf', help: 'follow the TS down to both minima' },
]

export function makeInput(kind: InputKind, xyz: string, charge: number, mult: number, title: string, solvent = ''): string {
  const c = coords(xyz)
  const cpcm = solvent ? ` CPCM(${solvent})` : ''
  const smd = solvent ? ` scrf=(smd,solvent=${solvent})` : ''
  switch (kind) {
    case 'orca-ts-xtb':
      return `# ${title}\n! XTB2 OptTS Freq${solvent ? ` ALPB(${solvent})` : ''}\n%geom\n  Calc_Hess true\n  Recalc_Hess 5\nend\n\n* xyz ${charge} ${mult}\n${c}\n*\n`
    case 'orca-ts-dft':
      return `# ${title}\n! r2SCAN-3c OptTS Freq TightSCF${cpcm}\n%pal nprocs 8 end\n%maxcore 3000\n%geom\n  Calc_Hess true\n  Recalc_Hess 5\nend\n\n* xyz ${charge} ${mult}\n${c}\n*\n`
    case 'orca-opt-dft':
      return `# ${title}\n! r2SCAN-3c Opt Freq TightSCF${cpcm}\n%pal nprocs 8 end\n%maxcore 3000\n\n* xyz ${charge} ${mult}\n${c}\n*\n`
    case 'gaussian-ts':
      return `%nprocshared=8\n%mem=16GB\n%chk=ts.chk\n# opt=(ts,calcfc,noeigentest) freq B3LYP/def2SVP EmpiricalDispersion=GD3BJ${smd}\n\n${title}\n\n${charge} ${mult}\n${c}\n\n`
    case 'gaussian-irc':
      return `%nprocshared=8\n%mem=16GB\n%chk=ts.chk\n# irc=(calcfc,maxpoints=30,stepsize=10) B3LYP/def2SVP EmpiricalDispersion=GD3BJ${smd}\n\n${title} IRC\n\n${charge} ${mult}\n${c}\n\n`
  }
}
