/** Molecule files in and out of the 3D viewers: format from the file name, a ChimeraX bundle
 * (structures + cube files + a .cxc script that opens them with the same isosurfaces). */
import { saveFile, zip } from '../../components/exporting'

export const FORMATS: Record<string, string> = {
  pdb: 'pdb', ent: 'pdb', pqr: 'pqr', cif: 'cif', mmcif: 'mcif', mcif: 'mcif', sdf: 'sdf', sd: 'sdf', mol: 'sdf',
  mol2: 'mol2', xyz: 'xyz', cube: 'cube', cub: 'cube', gro: 'gro', mmtf: 'mmtf', prmtop: 'prmtop', vasp: 'vasp',
}
export const ACCEPT = Object.keys(FORMATS).map((x) => `.${x}`).join(',')

export function formatOf(name: string): string | null {
  const ext = name.toLowerCase().split('.').pop() ?? ''
  return FORMATS[ext] ?? null
}

/** Guess the format of pasted text. */
export function sniff(text: string): string {
  const t = text.trimStart()
  if (/^(HEADER|ATOM {2}|HETATM|CRYST1|MODEL )/m.test(t.slice(0, 2000))) return 'pdb'
  if (t.startsWith('data_') || /^_atom_site/m.test(t)) return 'cif'
  if (/@<TRIPOS>MOLECULE/.test(t)) return 'mol2'
  if (/M {2}END/.test(t) || /V2000|V3000/.test(t)) return 'sdf'
  if (/^\d+\s*\n/.test(t)) return 'xyz'
  return 'xyz'
}

export const safeName = (s: string) => s.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'molecule'

const EXT: Record<string, string> = { mcif: 'cif', sdf: 'sdf', pdb: 'pdb', mol2: 'mol2', xyz: 'xyz', cube: 'cube', cif: 'cif', pqr: 'pqr', gro: 'gro' }

export type BundleModel = { name: string; data: string; format: string }
export type BundleVolume = { name: string; cube: string; iso: number; signed: boolean; colour?: string; colourNeg?: string; mesh?: boolean }

/** A zip that ChimeraX opens with one command: `open open_in_chimerax.cxc` (or drag it in). */
export function chimeraxBundle(name: string, models: BundleModel[], volumes: BundleVolume[], background = 'white'): Uint8Array {
  const files: { name: string; data: string }[] = []
  const used = new Set<string>()
  const unique = (base: string, ext: string) => {
    let n = `${safeName(base)}.${ext}`
    for (let k = 2; used.has(n); k++) n = `${safeName(base)}_${k}.${ext}`
    used.add(n)
    return n
  }
  const lines = [
    `# ${name}: exported from CheMTlab`,
    '# Open in ChimeraX: File > Open this .cxc (or "open open_in_chimerax.cxc" with the files unzipped side by side)',
    `set bgColor ${background}`,
  ]
  let id = 0
  for (const m of models) {
    const f = unique(m.name, EXT[m.format] ?? 'txt')
    files.push({ name: f, data: m.data })
    id += 1
    lines.push(`open ${f}`)
  }
  if (models.length) lines.push(`style #1-${id} ball`, `color #1-${id} byelement`)
  for (const v of volumes) {
    const f = unique(v.name, 'cube')
    files.push({ name: f, data: v.cube })
    id += 1
    lines.push(`open ${f} format cube`)
    const pos = v.colour ?? '#0071e3'
    const neg = v.colourNeg ?? '#ff3b30'
    lines.push(v.signed
      ? `volume #${id} level ${-v.iso} color ${neg} level ${v.iso} color ${pos} style ${v.mesh ? 'mesh' : 'surface'} transparency 0.2`
      : `volume #${id} level ${v.iso} color ${pos} style ${v.mesh ? 'mesh' : 'surface'} transparency 0.3`)
  }
  lines.push('view', 'lighting soft')
  files.push({ name: 'open_in_chimerax.cxc', data: lines.join('\n') + '\n' })
  return zip(files)
}

export function downloadChimerax(name: string, models: BundleModel[], volumes: BundleVolume[], background?: string) {
  saveFile(`${safeName(name)}_chimerax.zip`, chimeraxBundle(name, models, volumes, background) as BlobPart, 'application/zip')
}

export function downloadDataUrl(url: string, name: string) {
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
}

// --- 3Dmol.js ---------------------------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Lib3D = any
export type GL = any
/* eslint-enable @typescript-eslint/no-explicit-any */

let libPromise: Promise<Lib3D> | null = null
/** 3Dmol.js, loaded once on first use (it is large). */
export function load3Dmol(): Promise<Lib3D> {
  libPromise ??= import('3dmol').then((mod) => ((mod as Lib3D).createViewer ? mod : (mod as Lib3D).default))
  return libPromise
}

/** Free a viewer's WebGL context: browsers allow only ~16 at once, and pages with many small
 * viewers (results, profiles) otherwise start losing old ones, which looks like glitches. */
export function disposeViewer(v: GL | null, host: HTMLElement | null) {
  if (!v) return
  try {
    v.stopAnimate?.()
    v.spin?.(false)
    v.clear?.()
    const canvas: HTMLCanvasElement | undefined = v.getCanvas?.()
    const gl = (canvas?.getContext('webgl2') ?? canvas?.getContext('webgl')) as WebGLRenderingContext | null
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
  } catch { /* already gone */ }
  if (host) host.innerHTML = ''
}
