// The reaction scheme of the experiment page (port of abspace ReactionScheme.jsx): one board built from the tables
// plus the drawing; the structure editor inline to change it. While the editor is open the tables follow the drawing
// (autosync every second) and the drawing follows the tables (rows added, removed, moved by their eye button).
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

import { isMultiStep } from '../../../eln/schemeChain'
import {
  type Board, type BoardItem, boardDiffersFromDrawing, buildBoard, buildSequentialBoard, conditionLabel, rowDrawn, rowLabel,
  type SchemeLabel, typedPieces,
} from '../../../eln/schemeBoard'
import type { BoardMolecule } from '../../../eln/schemeChain'
import type { ComponentRow } from '../../../eln/types'
import { experimentSchemeUrl, getExperiment, getExperimentScheme, updateExperiment } from './api'
import StructureEditor, { type StructureEditorHandle } from './StructureEditor'
import type { ElnExperiment, ExperimentScheme, Row, SchemeMolecule as Molecule } from './types'
import { messageOf, SectionCard, StructureImage } from './ui'

type Drawn = { smiles: string; role: string } | null
const drawnKey = (drawn: Drawn) => (drawn ? `${drawn.role}|${drawn.smiles}` : '')
const labelKey = (label: SchemeLabel | null) => (label ? `${label.place}|${label.text}` : '')
const rowShown = (c: ComponentRow) => ({ drawn: rowDrawn(c), label: rowLabel(c) })

const EDITOR_HEIGHT = 640
const AUTOSYNC_MS = 1000

/** The molecules of one side of a reaction SMILES: top-level dots split, a "(A.B)" group is one molecule */
export function partMolecules(part: string): string[] {
  const pieces: string[] = []
  let depth = 0
  let start = 0
  let inAtom = false
  for (let i = 0; i < part.length; i += 1) {
    const char = part[i]
    if (char === '[') inAtom = true
    else if (char === ']') inAtom = false
    else if (inAtom) continue
    else if (char === '(') depth += 1
    else if (char === ')') depth -= 1
    else if (char === '.' && depth === 0) {
      pieces.push(part.slice(start, i))
      start = i + 1
    }
  }
  pieces.push(part.slice(start))
  return pieces.map((p) => ungroup(p.trim())).filter(Boolean)
}

function ungroup(piece: string) {
  if (!piece.startsWith('(') || !piece.endsWith(')')) return piece
  let depth = 0
  for (let i = 0; i < piece.length; i += 1) {
    if (piece[i] === '(') depth += 1
    else if (piece[i] === ')') depth -= 1
    if (depth === 0) return i === piece.length - 1 ? piece.slice(1, -1) : piece
  }
  return piece
}

function reactionParts(reactionSmiles: string | null | undefined) {
  const parts = (reactionSmiles ?? '').split('>')
  if (parts.length !== 3) return []
  const roles = ['reactant', 'agent', 'product']
  return parts.flatMap((part, i) => partMolecules(part).map((smiles) => ({ role: roles[i], smiles })))
}

function previousMolecules(scheme: ExperimentScheme | null) {
  const raw = reactionParts(scheme?.reaction_smiles)
  const molecules = scheme?.molecules ?? []
  if (raw.length !== molecules.length) return []
  return molecules.map((molecule, i) => ({ molecule, role: molecule.role, raw: raw[i].smiles }))
}

/** The molecules of the drawing while the server's reading is on its way: names and links kept from before */
export function moleculesFromSmiles(reactionSmiles: string | null | undefined, components: Row[] = [], previous: ExperimentScheme | null = null): Molecule[] {
  const rowIds = new Set(components.map((c) => c.id))
  const before = previousMolecules(previous)
  const free = components.filter((c) => c.smiles || c.compound?.smiles)
  const take = <T,>(list: T[], item: T) => list.splice(list.indexOf(item), 1)
  return reactionParts(reactionSmiles).map(({ role, smiles }, index) => {
    const row = free.find((c) => c.smiles === smiles || c.compound?.smiles === smiles)
    const old = before.find((m) => m.raw === smiles && m.role === role)
    if (old) take(before, old)
    if (old && (old.molecule.component_id != null ? rowIds.has(old.molecule.component_id) : !row)) {
      const linked = free.find((c) => c.id === old.molecule.component_id)
      if (linked) take(free, linked)
      return { ...old.molecule, index }
    }
    if (row) take(free, row)
    return {
      index, role, smiles, valid: true, provisional: true, component_id: row?.id ?? null, component_name: row?.name ?? null,
      compound: null, source: null,
    }
  })
}

function moleculeName(m: Molecule | BoardMolecule) {
  const mol = m as Molecule
  return mol.component_name ?? mol.compound?.name ?? mol.formula ?? (m.role === 'product' ? 'Product' : 'Reactant')
}

function SchemeMoleculeTile({ molecule, component, locked, onLink, solvent = false }: {
  molecule: Molecule | BoardMolecule
  component: Row | null | undefined
  locked: boolean
  onLink: (row: Row) => void
  solvent?: boolean
}) {
  const m = molecule as Molecule
  const name = component?.scheme_label?.trim() || moleculeName(m)
  const compound = component?.compound ?? m.compound
  const code = compound?.internal_code ?? m.source?.experiment_code
  const body = (hint: string | null = null) => (
    <>
      {m.valid !== false ? <StructureImage smiles={m.smiles} /> : <span className="mono muted">{m.smiles}</span>}
      <span className="scheme-mol-name">{name}</span>
      {code && <span className="mono scheme-mol-code">{code}</span>}
      {hint && <span className="scheme-mol-hint">{hint}</span>}
    </>
  )
  if (solvent) return <div className="scheme-mol">{body()}</div>
  if (component?.compound_id) {
    return <Link to={`/inventory?compound=${component.compound_id}`} className="scheme-mol" title={`Record of ${compound?.name ?? name}`}>{body()}</Link>
  }
  if (m.source && m.source.experiment_id == null) return <div className="scheme-mol">{body('product of an experiment you cannot see')}</div>
  if (m.source) {
    return (
      <Link to={`/eln/${m.source.experiment_id}`} className="scheme-mol" title={`Product of ${m.source.experiment_code}`}>
        {body(`product of ${m.source.experiment_code}`)}
      </Link>
    )
  }
  if (component && !locked) {
    return (
      <button type="button" className="scheme-mol" onClick={() => onLink(component)} aria-label={`Link to inventory: ${name}`}>
        {body('Link to inventory')}
      </button>
    )
  }
  if (!component && m.compound) {
    return <Link to={`/inventory?compound=${m.compound.id}`} className="scheme-mol" title={`In inventory: ${m.compound.name}`}>{body('not in stoichiometry')}</Link>
  }
  return <div className="scheme-mol">{body(component || m.valid === false || m.provisional ? null : 'not in stoichiometry')}</div>
}

export default function ReactionScheme({
  exp, locked, onUpdated, send = (request) => request(), onLink, onDirtyChange, saveRef, autoEdit = false,
  autosyncMs = AUTOSYNC_MS, editorKind = 'ketcher',
}: {
  exp: ElnExperiment
  locked: boolean
  onUpdated: (e: ElnExperiment) => void
  send?: <T>(request: () => Promise<T>) => Promise<T>
  onLink: (row: Row) => void
  onDirtyChange?: (dirty: boolean) => void
  saveRef?: { current: (() => Promise<void>) | null }
  autoEdit?: boolean
  autosyncMs?: number
  editorKind?: string
}) {
  const editorRef = useRef<StructureEditorHandle>(null)
  const [editing, setEditing] = useState(() => Boolean(autoEdit) && !locked)
  const [changed, setChanged] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loaded, setLoaded] = useState<{ key: string | null; experimentId: string | null; scheme: ExperimentScheme | null }>(
    { key: null, experimentId: null, scheme: null })

  const components = exp.components
  const conditions = exp.conditions ?? []
  const solvents = exp.solvents ?? []

  // The server's reading of the drawing (names, links): read again when the drawing or a row's structure changes
  const schemeKey = `${exp.id}|${exp.reaction_smiles ?? ''}|${components
    .map((c) => `${c.id}:${c.smiles ?? ''}:${c.compound_id ?? ''}:${c.source?.component_id ?? ''}:${c.role}`).join(',')}`
  const wantsScheme = Boolean(exp.reaction_smiles) || (!locked && components.length > 0)
  useEffect(() => {
    if (!wantsScheme) return undefined
    const controller = new AbortController()
    getExperimentScheme(exp.id, { signal: controller.signal })
      .then((read) => setLoaded({ key: schemeKey, experimentId: exp.id, scheme: read }))
      .catch(() => {}) // the board shows the drawing's molecules anyway
    return () => controller.abort()
  }, [schemeKey, wantsScheme]) // eslint-disable-line react-hooks/exhaustive-deps
  const scheme = loaded.key === schemeKey ? loaded.scheme : null
  const previous = loaded.experimentId === exp.id ? loaded.scheme : null

  // Save at the top of the page: the scheme's own save while it is drawn and changed
  useEffect(() => {
    if (!saveRef) return undefined
    saveRef.current = editing && changed ? () => handleSave() : null
    return () => { saveRef.current = null }
  })

  useEffect(() => {
    onDirtyChange?.(editing && changed)
  }, [editing, changed, onDirtyChange])

  useEffect(() => {
    if (locked) setEditing(false)
  }, [locked])

  const molecules: Molecule[] = scheme?.molecules ?? moleculesFromSmiles(exp.reaction_smiles, components, previous)

  const syncTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const syncedSmiles = useRef<string | null>(null)
  const changes = useRef(0)
  const knownRows = useRef<Map<string, ReturnType<typeof rowShown>> | null>(null)
  useEffect(() => () => clearTimeout(syncTimer.current), [])

  function startEditing() {
    if (locked) return
    syncedSmiles.current = null
    setError(null)
    setChanged(false)
    setEditing(true)
  }

  function cancelEditing() {
    clearTimeout(syncTimer.current)
    setEditing(false)
    setChanged(false)
    setError(null)
  }

  /** Drawing → tables: the molecules (no arrow texts) sent a moment after the last change */
  async function syncNow() {
    if (!editorRef.current || locked) return
    const started = changes.current
    const result = await editorRef.current.read({ addPluses: false, withoutArrow: true })
    if (syncedSmiles.current === null) syncedSmiles.current = exp.reaction_smiles ?? ''
    const emptied = Boolean(result.error) && Boolean(syncedSmiles.current) && editorRef.current.isEmpty()
    if (!emptied && (result.error || !result.smiles)) return
    const smiles = emptied ? '' : result.smiles ?? ''
    if (smiles === syncedSmiles.current) return
    syncedSmiles.current = smiles
    try {
      const updated = await send(() => updateExperiment(exp.id, emptied
        ? { reaction_smiles: null, scheme_ket: null }
        : { reaction_smiles: result.smiles, scheme_ket: result.ket ?? null }))
      // the rows the answer created are known to the drawing already: not added again
      const kept = new Set((updated.components ?? []).map((c) => c.id))
      for (const id of [...(knownRows.current?.keys() ?? [])]) if (!kept.has(id)) knownRows.current?.delete(id)
      for (const c of updated.components ?? []) knownRows.current?.set(c.id, rowShown(c))
      onUpdated(updated)
      if (changes.current === started) setChanged(false)
    } catch (err) {
      syncedSmiles.current = null
      setError(`Table not updated from the drawing: ${messageOf(err)}`)
    }
  }

  function drawingChanged() {
    changes.current += 1
    setChanged(true)
    clearTimeout(syncTimer.current)
    syncTimer.current = setTimeout(() => { void syncNow() }, autosyncMs)
  }

  // Tables → open drawing: rows added, removed, given a structure, moved by their eye button
  useEffect(() => {
    if (!editing) {
      knownRows.current = null
      return
    }
    if (!knownRows.current) {
      knownRows.current = new Map(components.map((c) => [c.id, rowShown(c)]))
      return
    }
    const additions: { smiles: string; role: string }[] = []
    const removed: { id: string; smiles: string }[] = []
    const labels: SchemeLabel[] = []
    const unlabelled: string[] = []
    const ids = new Set(components.map((c) => c.id))
    for (const [id, before] of [...knownRows.current]) {
      if (ids.has(id)) continue
      knownRows.current.delete(id)
      if (before.drawn) removed.push({ id, smiles: before.drawn.smiles })
      if (before.label) unlabelled.push(before.label.text)
    }
    for (const c of components) {
      const now = rowShown(c)
      const before = knownRows.current.get(c.id) ?? { drawn: null, label: null }
      knownRows.current.set(c.id, now)
      if (drawnKey(now.drawn) !== drawnKey(before.drawn)) {
        if (before.drawn) removed.push({ id: c.id, smiles: before.drawn.smiles })
        if (now.drawn) additions.push(now.drawn)
      }
      if (labelKey(now.label) !== labelKey(before.label)) {
        if (before.label) unlabelled.push(before.label.text)
        if (now.label && now.label.text !== c.name && before.label?.text !== c.name) unlabelled.push(c.name)
        if (now.label) labels.push(now.label)
      }
    }
    const editor = editorRef.current
    if (!editor || (!removed.length && !additions.length && !labels.length && !unlabelled.length)) return
    void (async () => {
      if (removed.length) await editor.removeRows(removed)
      if (unlabelled.length) await editor.removeLabels(unlabelled)
      if (additions.length) await editor.addMolecules(additions)
      if (labels.length) await editor.addLabels(labels)
    })()
  }, [editing, components])

  // the conditions of the tables, live in the box under the arrow
  const typed = typedPieces(exp.scheme_above_text, exp.scheme_below_text)
  const conditionsLine = conditions.map((row) => conditionLabel(row)?.text).filter(Boolean).join(', ')
  useEffect(() => {
    if (editing && conditionsLine) editorRef.current?.setBelowText(conditionsLine)
  }, [editing, conditionsLine])
  const oldConditionTexts = conditions.flatMap((row) => [conditionLabel(row)?.text, conditionLabel(row, typed)?.text])
    .filter((t): t is string => Boolean(t))

  // texts an older drawing may hold: the full name of a row shown by its label, a row now drawn, old conditions
  const staleLabels = [...components.flatMap((c) => {
    const label = rowLabel(c)
    if (label) return label.text !== c.name ? [c.name] : []
    return rowDrawn(c) ? [c.name, c.scheme_label].filter((t): t is string => Boolean(t)) : []
  }), ...new Set(oldConditionTexts)]

  // nothing drawn yet: the rows' molecules (e.g. a Next step) so the editor does not open empty
  const rowsToDraw = !exp.scheme_ket && !exp.reaction_smiles
    ? components.map(rowDrawn).filter((d): d is { smiles: string; role: string } => Boolean(d)) : null

  async function handleSave() {
    if (saving || !editorRef.current) return
    clearTimeout(syncTimer.current)
    setSaving(true)
    setError(null)
    try {
      const result = await editorRef.current.read()
      if (result.error || !result.smiles) {
        setError(result.error ?? 'The scheme is empty: draw the reaction.')
        return
      }
      const above = result.texts?.above?.trim() ?? ''
      const below = result.texts?.below?.trim() ?? ''
      const updated = await send(() => updateExperiment(exp.id, {
        reaction_smiles: result.smiles,
        scheme_ket: result.ket ?? null,
        scheme_above_text: above || null,
        scheme_below_text: below && below !== conditionsLine ? below : null,
      }))
      onUpdated(updated)
      try {
        onUpdated(await getExperiment(exp.id))
      } catch (err) {
        setError(`Scheme saved; stoichiometry not reloaded (${messageOf(err)}): reload the page to see the roles`)
      }
      setEditing(false)
      setChanged(false)
    } catch (err) {
      setError(`Scheme not saved: ${messageOf(err)}`)
    } finally {
      setSaving(false)
    }
  }

  const multiStep = isMultiStep(components, solvents, conditions)
  const componentOf = (m: Molecule | BoardMolecule) => components.find((c) => c.id === m.component_id)
  const molecule = (m: Molecule | BoardMolecule, key: string | number, solvent = false) => (
    <SchemeMoleculeTile key={key} molecule={m} component={solvent ? null : componentOf(m)} locked={locked} onLink={onLink} solvent={solvent} />
  )
  const board: Board = buildBoard({
    components, solvents, conditions, molecules: molecules as unknown as BoardMolecule[],
    aboveText: exp.scheme_above_text ?? '', belowText: exp.scheme_below_text ?? '',
  })
  const hasBoard = Object.values(board).some((items) => (items as BoardItem[]).length > 0)
  if (!exp.reaction_smiles && locked && !multiStep && !hasBoard) return null
  const texts = (items: BoardItem[]) => items.filter((item) => item.kind === 'text').map((item) => (item as { text: string }).text)
  const printBoard = !exp.reaction_smiles || boardDiffersFromDrawing(board, molecules as unknown as BoardMolecule[])
    || texts(board.above).join(', ') !== (exp.scheme_above_text ?? '').trim()

  const itemNode = (item: BoardItem): ReactNode => (item.kind === 'molecule'
    ? molecule(item.molecule, item.key, Boolean((item as { solvent?: boolean }).solvent))
    : <span className="scheme-mol scheme-mol-text">{item.text}</span>)
  const sideItems = (items: BoardItem[]) => items.map((item, i) => (
    <Fragment key={item.key}>
      {i > 0 && <span className="reaction-plus" aria-hidden="true">+</span>}
      {itemNode(item)}
    </Fragment>
  ))
  const arrowItems = (items: BoardItem[], number: number | null = null) => {
    const line = texts(items).join(', ')
    return (
      <>
        {items.filter((item) => item.kind === 'molecule').map((item) => <Fragment key={item.key}>{itemNode(item)}</Fragment>)}
        {line && <span className="reaction-arrow-text">{number != null ? `${number}. ` : ''}{line}</span>}
      </>
    )
  }

  const schemeUrl = (format?: 'svg' | 'png' | 'pdf' | 'rxn') => experimentSchemeUrl(exp, { format }) ?? undefined
  const editButton = !locked && !editing && (
    <button type="button" className="btn-secondary btn-small" onClick={() => startEditing()}>
      {exp.reaction_smiles ? 'Edit scheme' : 'Draw the scheme'}
    </button>
  )

  return (
    <SectionCard title="Scheme" actions={editButton}>
      {multiStep && !editing ? (
        <>
          <div className="reaction-board reaction-chain" role="group" aria-label="Reaction scheme">
            {(() => {
              const chain = buildSequentialBoard(components, solvents, conditions)
              return (
                <>
                  {chain.left.length > 0 ? sideItems(chain.left)
                    : <span className="reaction-placeholder" title="No starting material in the table yet">?</span>}
                  <div className="reaction-arrow-box reaction-additions">
                    <div className="reaction-additions-above">
                      {chain.steps.filter((s) => s.above.length > 0).map((s) => (
                        <span key={s.step} className="reaction-addition" aria-label={`Addition ${s.step}`}>
                          <span className="reaction-step-number">{s.step}.</span>
                          {s.above.filter((item) => item.kind === 'molecule').map((item) => <Fragment key={item.key}>{itemNode(item)}</Fragment>)}
                          {texts(s.above).length > 0 && <span className="reaction-arrow-text">{texts(s.above).join(', ')}</span>}
                        </span>
                      ))}
                    </div>
                    <span className="reaction-arrow" aria-label="yields" />
                    {chain.steps.filter((s) => s.below.length > 0).map((s) => <Fragment key={s.step}>{arrowItems(s.below, s.step)}</Fragment>)}
                  </div>
                  {chain.right.length > 0 ? sideItems(chain.right)
                    : <span className="reaction-placeholder" title="No product in the table yet">?</span>}
                </>
              )
            })()}
          </div>
          {!locked && (
            <p className="muted no-print">
              Reaction in several additions: the scheme follows the tables (the number before a reagent is its step; the eye
              button of a row chooses how and where it is shown). <strong>Edit scheme</strong> still opens the drawing.
            </p>
          )}
        </>
      ) : editing ? (
        <>
          <StructureEditor
            ref={editorRef}
            mode="reaction"
            editorKind={editorKind}
            initial={exp.scheme_ket || exp.reaction_smiles || ''}
            addOnOpen={rowsToDraw?.length ? rowsToDraw : null}
            labelsOnOpen={components.map(rowLabel).filter((l): l is SchemeLabel => Boolean(l))}
            staleLabelsOnOpen={staleLabels}
            height={EDITOR_HEIGHT}
            texts={{ above: exp.scheme_above_text ?? '', below: conditionsLine || exp.scheme_below_text || '' }}
            onChange={drawingChanged}
          />
          <p className="muted scheme-editor-hint">
            While you draw, the tables follow: a molecule drawn here becomes a row a moment later (no &quot;+&quot; needed;
            a common solvent drawn over the arrow goes into Solvents), and a row added to the tables appears here.
            Solvents, temperature and time typed over or under the arrow go into Solvents and Conditions when you save.
          </p>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="scheme-actions">
            <button type="button" className="btn-secondary" onClick={cancelEditing} disabled={saving}>Cancel</button>
            <button type="button" className="btn-primary" onClick={() => void handleSave()} disabled={saving}>{saving ? 'Saving…' : 'Save scheme'}</button>
          </div>
        </>
      ) : exp.reaction_smiles || hasBoard ? (
        <>
          {!printBoard && schemeUrl() && <img className="reaction-print print-only" src={schemeUrl()} alt={`Reaction scheme of ${exp.code}`} />}
          <div className={`reaction-board${printBoard ? '' : ' no-print'}${locked ? '' : ' editable'}`} role="group" aria-label="Reaction scheme"
            title={locked ? undefined : 'Double-click to edit the scheme'}
            onDoubleClick={(e) => { if (!(e.target as HTMLElement).closest('a, button')) startEditing() }}>
            {sideItems(board.left)}
            <div className="reaction-arrow-box">
              {arrowItems(board.above)}
              <span className="reaction-arrow" aria-label="yields" />
              {arrowItems(board.below)}
            </div>
            {sideItems(board.right)}
          </div>
          {error && <p className="error" role="alert">{error}</p>}
          {exp.reaction_smiles && (
            <>
              <p className="mono muted wrap-anywhere no-print" style={{ fontSize: '0.8rem', marginTop: '0.75rem' }}>
                Reaction SMILES: {exp.reaction_smiles}
              </p>
              <p className="muted scheme-export no-print">
                Export the scheme:{' '}
                <a href={schemeUrl('svg')} download={`${exp.code}-scheme.svg`}>SVG</a>{' · '}
                <a href={schemeUrl('png')} download={`${exp.code}-scheme.png`}>PNG</a>{' · '}
                <a href={schemeUrl('pdf')} download={`${exp.code}-scheme.pdf`}>PDF</a>{' · '}
                <a href={schemeUrl('rxn')} download={`${exp.code}-scheme.rxn`}>RXN</a>
              </p>
            </>
          )}
        </>
      ) : (
        <p className="muted">No reaction scheme: draw it to link reactants and products to the stoichiometry.</p>
      )}
    </SectionCard>
  )
}
