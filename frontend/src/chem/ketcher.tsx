/** Ketcher (Apache-2.0) adapter, the default structure editor. Loaded lazily (it is large). */
import 'ketcher-react/dist/index.css'

import { ChemicalMimeType, type Ketcher } from 'ketcher-core'
import { Editor } from 'ketcher-react'
import { StandaloneStructServiceProvider } from 'ketcher-standalone'
import { createRoot, type Root } from 'react-dom/client'

import type { EditorFactory } from './editor'

/** The standalone Indigo service sometimes returns a JSON-encoded string (with quotes and
 *  escaped newlines); molfiles are positional, so that breaks every parser downstream. */
export function unquote(text: string): string {
  const s = (text ?? '').trim()
  if (s.length > 1 && s.startsWith('"') && s.endsWith('"')) {
    try {
      const v: unknown = JSON.parse(s)
      if (typeof v === 'string') return v
    } catch {
      /* not JSON */
    }
  }
  return text
}

const structServiceProvider = new StandaloneStructServiceProvider()

/**
 * Ketcher keeps global state, so two live instances break each other (a stuck loading
 * spinner). React StrictMode mounts effects twice in development, and modals unmount during
 * renders, so teardown must be deferred. We therefore serialise: a new editor is only created
 * after the previous one has been fully unmounted.
 */
let teardown: Promise<void> = Promise.resolve()

function unmountLater(root: Root, el: HTMLElement): Promise<void> {
  return new Promise((done) =>
    setTimeout(() => {
      try {
        root.unmount()
      } catch {
        // Ketcher may throw while tearing down its services; the next editor must still start.
      } finally {
        el.remove()
        done()
      }
    }, 0),
  )
}

export const createKetcher: EditorFactory = async (container) => {
  await teardown
  return new Promise((resolve, reject) => {
    // Each instance renders into its own child element, so teardown never touches another one.
    const el = document.createElement('div')
    el.style.width = '100%'
    el.style.height = '100%'
    container.appendChild(el)
    const root = createRoot(el)
    let destroyed = false
    root.render(
      <Editor
        staticResourcesUrl=""
        structServiceProvider={structServiceProvider}
        errorHandler={(message: string) => reject(new Error(message))}
        onInit={(ketcher: Ketcher) => {
          if (import.meta.env.DEV) (window as unknown as { ketcher?: Ketcher }).ketcher = ketcher
          resolve({
            getMolfile: () => ketcher.getMolfile().then(unquote),
            setMolfile: (molfile) => ketcher.setMolecule(unquote(molfile)),
            addMolfile: (molfile) => ketcher.addFragment(unquote(molfile)),
            getSmiles: () => ketcher.getSmiles().then(unquote),
            getRxn: () => ketcher.getRxn().then(unquote),
            getKet: () => ketcher.getKet().then(unquote),
            setStructure: (structure) => ketcher.setMolecule(structure),
            toKet: (structure) =>
              ketcher.indigo.convert(structure, { outputFormat: ChemicalMimeType.KET }).then((r) => unquote(r.struct)),
            toInchiKey: (structure) =>
              ketcher.indigo.convert(structure, { outputFormat: ChemicalMimeType.InChIKey }).then((r) => unquote(r.struct).trim()),
            containsReaction: () => ketcher.containsReaction(),
            isEmpty: () => ketcher.editor.struct().isBlank(),
            onChange: (listener) => {
              const handler = () => listener()
              const editor = ketcher.editor as unknown as { subscribe: (e: string, h: () => void) => unknown; unsubscribe: (e: string, s: unknown) => void }
              const subscription = editor.subscribe('change', handler)
              return () => {
                try {
                  editor.unsubscribe('change', subscription)
                } catch {
                  // the editor is gone already
                }
              }
            },
            destroy: () => {
              if (destroyed) return
              destroyed = true
              teardown = teardown.then(() => unmountLater(root, el))
            },
          })
        }}
      />,
    )
  })
}
