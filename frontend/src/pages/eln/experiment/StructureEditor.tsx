// The structure editor of the experiment page: ChemELN's Ketcher (chem/ketcher) inline, with the bridge abspace's
// StructureEditor gave the page (port of the parts of shared/StructureEditor.jsx and ketcherBridge.js the lab book
// uses): read the drawing (reaction SMILES with salts grouped "(A.B)", and its KET), add the molecules of table rows
// where their role goes (schemeMerge), take molecules and text labels away, the text under the arrow.
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'

import { createEditor, registerDefaultEditors, type StructureEditor as Editor } from '../../../chem/editor'
import { extendedToGroupedSmiles, groupedToExtendedSmiles, ionsOnlyGroups } from '../../../eln/groupedReactionSmiles'
import { addToReactionKet, arrangeKet, type KetDoc, type KetNode, plusesBetweenMolecules, type SchemeAddition } from '../../../eln/schemeMerge'

export interface EditorRead {
  smiles?: string
  ket?: string | null
  texts?: { above: string; below: string }
  /** a family search (R, X, Ar drawn): the SMILES with its generic atoms */
  query?: string | null
  error?: string
}

export interface StructureEditorHandle {
  read(options?: { addPluses?: boolean; withoutArrow?: boolean }): Promise<EditorRead>
  isEmpty(): boolean
  addMolecules(items: { smiles: string; role: string }[]): Promise<void>
  removeRows(rows: { id: string; smiles: string | null }[]): Promise<void>
  addLabels(labels: { text: string; place: string }[]): Promise<void>
  removeLabels(texts: string[]): Promise<void>
  setBelowText(text: string): void
}

interface Props {
  mode?: 'molecule' | 'reaction'
  /** KET, reaction SMILES (server grouping) or SMILES / molfile */
  initial?: string
  height?: number
  editorKind?: string
  /** the text under the arrow (reaction): shown in a box under the editor, read with the drawing */
  texts?: { above?: string | null; below?: string | null }
  addOnOpen?: { smiles: string; role: string }[] | null
  labelsOnOpen?: { text: string; place: string }[] | null
  staleLabelsOnOpen?: string[] | null
  onChange?: () => void
  onReady?: () => void
  /** Enter in the drawing (the search of the molecule drawn) */
  onSubmit?: () => void
}

const READ_TIMEOUT_MS = 10000

function withTimeout<T>(promise: Promise<T>, ms = READ_TIMEOUT_MS): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the drawing did not answer in time')), ms)
    promise.then((v) => { clearTimeout(timer); resolve(v) }, (e) => { clearTimeout(timer); reject(e) })
  })
}

/** Draft.js raw content of a KET text node, as Ketcher writes it */
export function rawFromText(text: string): string {
  return JSON.stringify({ blocks: [{ key: 'lbl', text, type: 'unstyled', depth: 0, inlineStyleRanges: [], entityRanges: [], data: {} }], entityMap: {} })
}

export function textFromRaw(content: unknown): string {
  if (typeof content !== 'string') return ''
  try {
    const raw = JSON.parse(content) as { blocks?: { text?: string }[] }
    return (raw.blocks ?? []).map((b) => b.text ?? '').join('\n')
  } catch {
    return content
  }
}

type Doc = KetDoc & { root: { nodes: (KetNode & { type?: string; data?: Record<string, unknown> })[] } } & Record<string, unknown>
const parseKet = (ket: string | undefined | null): Doc | null => {
  if (!ket) return null
  try {
    const doc = JSON.parse(ket) as Doc
    return doc?.root ? doc : null
  } catch {
    return null
  }
}

/** Labels written beside, over or under the arrow (port of ketcherBridge.addLabels) */
export function withLabels(drawing: Doc | null, labels: { text: string; place: string }[]): Doc | null {
  const doc: Doc = drawing ? structuredClone(drawing) : ({ root: { nodes: [] } } as unknown as Doc)
  const present = new Set(doc.root.nodes.filter((n) => n.type === 'text').map((n) => textFromRaw(n.data?.content).trim()))
  const wanted = labels.filter((l) => l.text?.trim() && !present.has(l.text.trim()))
  if (!wanted.length) return null
  const arrow = doc.root.nodes.find((n) => n.type === 'arrow' && Array.isArray((n.data as { pos?: unknown[] })?.pos))
  let tail = 0
  let head = 4
  let axis = 0
  if (arrow) {
    const ends = (arrow.data as { pos: { x: number; y: number }[] }).pos
    tail = Math.min(ends[0].x, ends[1].x)
    head = Math.max(ends[0].x, ends[1].x)
    axis = (ends[0].y + ends[1].y) / 2
  }
  const count: Record<string, number> = { left: 0, right: 0, above: 0, below: 0 }
  const CHAR = 0.2
  for (const { text, place } of wanted) {
    const where = count[place] === undefined ? 'left' : place
    const i = count[where]
    count[where] += 1
    const width = CHAR * text.trim().length
    const [x, y] = ({
      left: [tail - 1 - width, axis + 0.2 - i * 0.7],
      right: [head + 1, axis + 0.2 - i * 0.7],
      above: [(tail + head) / 2 - width / 2, axis + 1.2 + i * 0.6],
      below: [(tail + head) / 2 - width / 2, axis - 0.5 - i * 0.6],
    } as Record<string, number[]>)[where]
    doc.root.nodes.push({
      type: 'text',
      data: {
        content: rawFromText(text.trim()),
        position: { x, y, z: 0 },
        pos: [{ x, y, z: 0 }, { x, y: y - 0.4, z: 0 }, { x: x + width, y: y - 0.4, z: 0 }, { x: x + width, y, z: 0 }],
      },
    } as unknown as KetNode)
  }
  return doc
}

export function withoutLabels(drawing: Doc | null, texts: string[]): Doc | null {
  const left = texts.map((t) => t?.trim()).filter(Boolean)
  if (!left.length || !drawing) return null
  const doc = structuredClone(drawing)
  const before = doc.root.nodes.length
  doc.root.nodes = doc.root.nodes.filter((node) => {
    if (node.type !== 'text') return true
    const index = left.indexOf(textFromRaw(node.data?.content).trim())
    if (index < 0) return true
    left.splice(index, 1)
    return false
  })
  return doc.root.nodes.length === before ? null : doc
}

const StructureEditor = forwardRef<StructureEditorHandle, Props>(function StructureEditor({
  mode = 'molecule', initial = '', height = 400, editorKind = 'ketcher', texts: initialTexts, addOnOpen = null,
  labelsOnOpen = null, staleLabelsOnOpen = null, onChange, onReady, onSubmit,
}, ref) {
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  const editorRef = useRef<Editor | null>(null)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [below, setBelow] = useState(initialTexts?.below ?? '')
  const above = initialTexts?.above ?? ''
  const belowRef = useRef(below)
  belowRef.current = below
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const onSubmitRef = useRef(onSubmit)
  onSubmitRef.current = onSubmit
  const startRef = useRef({ initial, onReady, add: addOnOpen, labels: labelsOnOpen, stale: staleLabelsOnOpen })
  startRef.current.onReady = onReady
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  // one change of the drawing at a time (a read never sees half a merge)
  const serial = <T,>(task: () => Promise<T>): Promise<T> => {
    const run = queue.current.then(task, task)
    queue.current = run.catch(() => {})
    return run
  }

  useEffect(() => {
    if (!host) return undefined
    let cancelled = false
    let unsubscribe: (() => void) | null = null
    registerDefaultEditors()
    setReady(false)
    setError(null)
    const timer = setTimeout(() => {
      createEditor(editorKind === 'marvinjs' ? 'ketcher' : editorKind, host)
        .then(async (editor) => {
          if (cancelled) return editor.destroy()
          editorRef.current = editor
          const start = startRef.current.initial?.trim() ?? ''
          if (start) {
            try {
              if (start.startsWith('{')) await (editor.setStructure ?? editor.setMolfile)(start)
              else if (editor.setStructure) await editor.setStructure(mode === 'reaction' ? groupedToExtendedSmiles(start) : start)
              else await editor.setMolfile(start)
            } catch {
              setError('Could not load the starting structure into the drawing: draw it again.')
            }
          }
          if (cancelled) return undefined
          unsubscribe = editor.onChange?.(() => onChangeRef.current?.()) ?? null
          setReady(true)
          startRef.current.onReady?.()
          if (startRef.current.add?.length) await addMolecules(startRef.current.add)
          if (startRef.current.stale?.length) await removeLabels(startRef.current.stale)
          if (startRef.current.labels?.length) await addLabels(startRef.current.labels)
          return undefined
        })
        .catch((e: Error) => !cancelled && setError(e.message))
    }, 0)
    return () => {
      cancelled = true
      clearTimeout(timer)
      unsubscribe?.()
      editorRef.current?.destroy()
      editorRef.current = null
    }
    // the starting structure counts only when the editor opens
  }, [host, editorKind, mode]) // eslint-disable-line react-hooks/exhaustive-deps

  async function currentDoc(editor: Editor): Promise<Doc | null> {
    if (editor.isEmpty?.() || !editor.getKet) return null
    return parseKet(await editor.getKet())
  }

  async function setDoc(editor: Editor, doc: Doc) {
    await editor.setStructure?.(JSON.stringify(doc))
  }

  function addMolecules(items: { smiles: string; role: string }[]): Promise<void> {
    return serial(async () => {
      const editor = editorRef.current
      if (!editor?.toKet || !items.length) return
      const additions: SchemeAddition[] = []
      const unread: string[] = []
      for (const { smiles, role } of items) {
        try {
          additions.push({ role, ket: parseKet(await withTimeout(editor.toKet(groupedToExtendedSmiles(smiles)))) })
        } catch {
          unread.push(smiles)
        }
      }
      if (additions.length) {
        try {
          const drawing = await currentDoc(editor)
          const merged = addToReactionKet(drawing, additions)
          await setDoc(editor, arrangeKet(merged) as Doc)
        } catch (err) {
          setError(`Not added to the scheme: ${(err as Error).message}`)
        }
      }
      if (unread.length) setError(`Not added to the scheme, structure not read: ${unread.join(', ')}`)
    })
  }

  function addLabels(labels: { text: string; place: string }[]): Promise<void> {
    return serial(async () => {
      const editor = editorRef.current
      if (!editor || !labels.length) return
      try {
        const doc = withLabels(await currentDoc(editor), labels)
        if (doc) await setDoc(editor, doc)
      } catch (err) {
        setError(`Text not written in the scheme: ${(err as Error).message}`)
      }
    })
  }

  function removeLabels(texts: string[]): Promise<void> {
    return serial(async () => {
      const editor = editorRef.current
      if (!editor || !texts.length) return
      try {
        const doc = withoutLabels(await currentDoc(editor), texts)
        if (doc) await setDoc(editor, doc)
      } catch {
        // the text stays: it can be deleted by hand
      }
    })
  }

  useImperativeHandle(ref, () => ({
    async read({ addPluses = true, withoutArrow = false } = {}) {
      const editor = editorRef.current
      if (!editor) return { error: 'The editor is not ready yet.' }
      return serial(async (): Promise<EditorRead> => {
        const reaction = editor.containsReaction?.() ?? false
        if (mode === 'molecule') {
          if (reaction) return { error: 'The drawing contains a reaction: a single molecule is required.' }
          const smiles = extendedToGroupedSmiles((await editor.getSmiles()).trim())
          if (!smiles) return { error: 'The drawing is empty: draw a structure.' }
          return { smiles, ket: null, query: smiles.includes('*') ? smiles : null }
        }
        const texts = { above, below: belowRef.current }
        if (!reaction && withoutArrow) {
          const raw = (await editor.getSmiles()).trim()
          if (!raw) return { error: 'The scheme is empty: draw the reaction.' }
          const [molecules, ...extended] = raw.split(' ')
          const smiles = extendedToGroupedSmiles(ionsOnlyGroups([`${molecules}>>`, ...extended].join(' ')))
          return { smiles, ket: (await editor.getKet?.()) ?? null, texts }
        }
        let plusesAdded = true
        if (reaction && addPluses) {
          try {
            const doc = await currentDoc(editor)
            const result = doc ? plusesBetweenMolecules(doc) : null
            if (result) await setDoc(editor, result.doc as Doc)
          } catch {
            plusesAdded = false
          }
        } else if (reaction) plusesAdded = false
        const raw = (await editor.getSmiles()).trim()
        const smiles = extendedToGroupedSmiles(plusesAdded ? raw : ionsOnlyGroups(raw))
        if (!smiles) return { error: 'The scheme is empty: draw the reaction.' }
        if (!reaction) return { error: 'The reaction arrow is missing: draw reactants → products.' }
        return { smiles, ket: (await editor.getKet?.()) ?? null, texts }
      })
    },
    isEmpty() {
      return Boolean(editorRef.current?.isEmpty?.())
    },
    addMolecules,
    async removeRows(rows) {
      const editor = editorRef.current
      if (!editor || !rows.length) return
      await serial(async () => {
        try {
          const doc = await currentDoc(editor)
          if (!doc) return
          const wanted = rows.map((row) => row.smiles).filter((s): s is string => Boolean(s))
          if (!wanted.length || !editor.toInchiKey) return
          const keys = new Set<string>()
          for (const smiles of wanted) {
            try {
              keys.add(await withTimeout(editor.toInchiKey(groupedToExtendedSmiles(smiles))))
            } catch {
              // a structure the editor cannot read: its molecule stays
            }
          }
          // a molecule of the drawing is the row's when its KET written as SMILES matches: removed by its node
          const nodes = doc.root.nodes
          const keep: typeof nodes = []
          const molecules = nodes.filter((n) => n.$ref)
          const refs = new Set<string>()
          for (const key of keys) {
            for (const node of molecules) {
              const ref = node.$ref as string
              if (refs.has(ref)) continue
              const mol = doc[ref]
              if (!mol) continue
              const single = { root: { nodes: [{ $ref: 'mol0' }] }, mol0: mol }
              try {
                const written = await withTimeout(editor.toInchiKey(JSON.stringify(single)))
                if (written && written === key) {
                  refs.add(ref)
                  break
                }
              } catch {
                // not readable: stays
              }
            }
          }
          if (!refs.size) return
          for (const node of nodes) if (!(node.$ref && refs.has(node.$ref as string))) keep.push(node)
          const next = { ...doc, root: { ...doc.root, nodes: keep } } as Doc
          for (const ref of refs) delete next[ref]
          await setDoc(editor, next)
        } catch (err) {
          setError(`Molecule not removed from the scheme: ${(err as Error).message}`)
        }
      })
    },
    addLabels,
    removeLabels,
    setBelowText(text: string) {
      setBelow((prev) => (prev === text ? prev : text))
    },
  }), [mode, above]) // eslint-disable-line react-hooks/exhaustive-deps

  // Enter in the drawing (not while typing in Ketcher's own fields): the page's submit (the structure search)
  useEffect(() => {
    if (!host || !ready) return undefined
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !onSubmitRef.current) return
      const target = e.target as HTMLElement
      if (target.closest('input, textarea, [contenteditable="true"]')) return
      e.preventDefault()
      onSubmitRef.current()
    }
    host.addEventListener('keydown', onKey)
    return () => host.removeEventListener('keydown', onKey)
  }, [host, ready])

  return (
    <div className="structure-editor">
      {error && <p className="error" role="alert">Structure editor: {error}</p>}
      <div className="structure-editor-frame" style={{ height, position: 'relative' }}>
        {!ready && !error && <p className="muted structure-editor-loading">Loading the structure editor…</p>}
        <div ref={setHost} style={{ width: '100%', height: '100%' }} />
      </div>
      {mode === 'reaction' && (
        <label className="scheme-below-text">
          Text below the arrow
          <input type="text" value={below} onChange={(e) => { setBelow(e.target.value); onChangeRef.current?.() }}
            placeholder="e.g. THF, 80 °C, 2 h" />
        </label>
      )}
    </div>
  )
})

export default StructureEditor
