/**
 * Pluggable structure editor.
 *
 * Every editor (Ketcher by default; Marvin JS for institutions with a ChemAxon licence) is
 * wrapped in the same small interface, so the rest of CheMTlab never depends on a vendor API.
 * Concrete adapters are registered in M1 (inventory) when the editor is first needed.
 */

export interface StructureEditor {
  /** MDL Molfile (V2000/V3000) of the current drawing. */
  getMolfile(): Promise<string>
  setMolfile(molfile: string): Promise<void>
  /** Add a structure (molfile) to the drawing, next to what is there (a paste) */
  addMolfile?(molfile: string): Promise<void>
  getSmiles(): Promise<string>
  /** Reaction drawing as RXN, for the ELN (M3). */
  getRxn?(): Promise<string>
  /** Ketcher only (the lab-book scheme): the drawing as KET JSON, with its coordinates, arrow and texts */
  getKet?(): Promise<string>
  /** Load a structure in any format Ketcher reads (KET, SMILES, molfile); replaces the drawing */
  setStructure?(structure: string): Promise<void>
  /** The KET of one structure (e.g. a SMILES), laid out by the structure service */
  toKet?(structure: string): Promise<string>
  /** InChIKey of a structure (KET or SMILES): the same molecule whoever wrote it */
  toInchiKey?(structure: string): Promise<string>
  containsReaction?(): boolean
  isEmpty?(): boolean
  /** Called at every change of the drawing; returns the unsubscribe function */
  onChange?(listener: () => void): () => void
  destroy(): void
}

export type EditorFactory = (container: HTMLElement) => Promise<StructureEditor>

const registry = new Map<string, EditorFactory>()

export function registerEditor(kind: string, factory: EditorFactory): void {
  registry.set(kind, factory)
}

export function availableEditors(): string[] {
  return [...registry.keys()]
}

/** Create the editor the instance is configured for, falling back to Ketcher. */
export async function createEditor(
  kind: string,
  container: HTMLElement,
): Promise<StructureEditor> {
  const factory = registry.get(kind) ?? registry.get('ketcher')
  if (!factory) throw new Error(`No structure editor registered (wanted "${kind}")`)
  try {
    return await factory(container)
  } catch (err) {
    const fallback = registry.get('ketcher')
    if (kind === 'ketcher' || !fallback) throw err
    container.replaceChildren()
    return fallback(container)
  }
}

let defaultsRegistered = false

/** Register the built-in adapters. Both are code-split, so they load only when first used. */
export function registerDefaultEditors(): void {
  if (defaultsRegistered) return
  defaultsRegistered = true
  registerEditor('ketcher', async (el) => (await import('./ketcher')).createKetcher(el))
  registerEditor('marvinjs', async (el) => {
    const marvin = await import('./marvin')
    if (!(await marvin.marvinAvailable())) throw new Error('Marvin JS not installed')
    return marvin.createMarvin(el)
  })
}
