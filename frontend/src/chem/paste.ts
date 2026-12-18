/**
 * Ctrl/Cmd+V of a ChemDraw (or any) structure straight into the structure editor.
 *
 * Ketcher only understands what its own clipboard handler can parse, and ChemDraw puts CDXML,
 * a molfile, SMILES or just a picture on the clipboard depending on the version and settings.
 * While the editor is active (last click inside it, or focus in it), every paste with
 * structure-like text is taken over here and converted on the server (RDKit reads CDXML,
 * molfiles, SMILES, InChI, CAS numbers and names). A picture-only clipboard gets a clear hint.
 */

const TEXT_TYPES = ['chemical/x-cdxml', 'text/xml', 'chemical/x-mdl-molfile', 'chemical/x-mdl-molfile-v3000', 'chemical/x-daylight-smiles', 'text/plain']

export type PasteResult = { kind: 'text'; text: string } | { kind: 'picture'; types: string[] } | null

/** Ketcher's own copy (KET JSON): Ketcher pastes it itself, next to what is drawn. */
export function isKetcherCopy(dt: DataTransfer): boolean {
  if (dt.getData('chemical/x-indigo-ket')) return true
  const plain = dt.getData('text/plain').trim()
  return plain.startsWith('{') && plain.includes('"root"')
}

/** What a paste carries, best structure format first. */
export function readClipboard(dt: DataTransfer | null): PasteResult {
  if (!dt || isKetcherCopy(dt)) return null
  for (const t of TEXT_TYPES) {
    const v = dt.getData(t)
    if (v && v.trim()) return { kind: 'text', text: v }
  }
  // ChemDraw's HTML flavour can wrap CDXML; otherwise HTML alone is just a picture
  const html = dt.getData('text/html')
  const cdxml = html.match(/<CDXML[\s\S]*<\/CDXML>/i)
  if (cdxml) return { kind: 'text', text: `<?xml version="1.0" encoding="UTF-8" ?>\n${cdxml[0]}` }
  const types = Array.from(dt.types ?? [])
  if (html || types.includes('Files') || types.some((x) => x.startsWith('image/'))) return { kind: 'picture', types }
  return null
}

export const PICTURE_HINT =
  'ChemDraw put only a picture on the clipboard. In ChemDraw use Edit → Copy As → MOL Text (or CDXML Text, or SMILES), then paste again.'

/** Number of atoms in a molfile (V2000 or V3000); 0 for an empty or unreadable one. */
export function molfileAtoms(molfile: string): number {
  const v3 = molfile.match(/M {2}V30 COUNTS (\d+)/)
  if (v3) return Number(v3[1])
  const counts = molfile.replace(/\r/g, '').split('\n')[3] ?? ''
  const n = Number(counts.slice(0, 3))
  return Number.isFinite(n) ? n : 0
}

/** Minimal editor surface for pasting (see StructureEditor). */
type PasteTarget = { getMolfile(): Promise<string>; setMolfile(m: string): Promise<void>; addMolfile?(m: string): Promise<void> }

/**
 * Put a pasted structure (already converted to a molfile) into the editor *next to* what is
 * drawn, never in place of it; an empty drawing simply gets it. Returns the whole drawing.
 */
export async function addToDrawing(editor: PasteTarget, molfile: string): Promise<string> {
  const before = await editor.getMolfile().catch(() => '')
  const empty = molfileAtoms(before) === 0
  if (editor.addMolfile && !empty) await editor.addMolfile(molfile)
  else await editor.setMolfile(molfile)
  return editor.getMolfile()
}

/**
 * Take over pastes while `host` (the editor's container) is active.
 * Returns a function that removes the listeners.
 */
export function attachChemPaste(host: HTMLElement, onText: (text: string) => void, onPicture: (types: string[]) => void): () => void {
  let active = false
  const down = (e: PointerEvent) => { active = host.contains(e.target as Node) }
  const paste = (e: ClipboardEvent) => {
    const focused = document.activeElement && host.contains(document.activeElement)
    if (!active && !focused) return
    // typing in a text field inside the editor (atom label, a dialog): leave it to the field
    const el = document.activeElement as HTMLElement | null
    if (el && host.contains(el) && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && el.getAttribute('type') !== 'hidden') {
      if (!el.closest('[class*="ClipArea"], [class*="cliparea"]')) return
    }
    const got = readClipboard(e.clipboardData)
    if (!got) return
    e.preventDefault()
    e.stopImmediatePropagation()
    if (got.kind === 'text') onText(got.text)
    else onPicture(got.types)
  }
  window.addEventListener('pointerdown', down, true)
  window.addEventListener('paste', paste, true)
  return () => {
    window.removeEventListener('pointerdown', down, true)
    window.removeEventListener('paste', paste, true)
  }
}
