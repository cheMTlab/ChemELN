// The experiment page of the lab book (port of abspace ExperimentDetailPage.jsx): header with status and actions,
// scheme ↔ tables, stoichiometry, solvents and conditions, products, procedure and notes, analyses, reference,
// images and files, hazards, signature; plus ChemELN's own tools placed in that layout (project link, inventory and
// cost, safety assessment, characterisation, calculations, discussion and the signature ledger, RO-Crate, Zenodo,
// clone with changes / series, screening campaign).
import { useQueryClient, useQuery } from '@tanstack/react-query'
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'

import { ApiError } from '../../../api/client'
import type { Attachment, Experiment } from '../../../api/modules'
import { useApp } from '../../../components/context'
import { CellSavesContext, type CellSaves } from '../../../eln/cellSaves'
import { useLayout } from '../../../eln/device'
import { elnSettingsOf } from '../../../eln/elnSettings'
import { formatDate, formatNumber, isBlank, withUnit } from '../../../eln/format'
import { EXPERIMENT_STATUSES, STATUS_LABELS, statusChoices, statusLabel } from '../../../eln/labels'
import { addReagentRow, type ReagentBase } from '../../../eln/reagentSearch'
import { reagentInsertables } from '../../../eln/reagentText'
import { movedOrder, type DropTarget, useRowDrag } from '../../../eln/rowDrag'
import { rowSmiles } from '../../../eln/schemeBoard'
import {
  amountsFollowLimiting, changeLimiting, limitingByStep, limitingForCalc, limitingForStep, overallLimiting, productsFollow, rowMmol,
} from '../../../eln/stoichiometry'
import type { BatchItem, Id } from '../../../eln/types'
import { isExperimentId, TRASH_VIEW, VIEW_PARAM } from '../../../eln/views'
import { useFederationStatus, ZenodoDialog } from '../../Federation'
import { CloneDialog, ScreenDialog } from '../CloneScreen'
import { useCurrentExperiment, useDraftDeleted, useElnAuth } from '../labbook/context'
import Modal from '../labbook/Modal'
import { printUrl } from '../labbook/ExperimentsPrint'
import { downloadPdf } from '../print/pdf'
import { ScreeningVariants } from '../screening'
import { TasksAbout } from '../../projects/Linked'
import AddComponentDialog from './AddComponentDialog'
import {
  addComponent, deleteComponent, deleteCondition, deleteDraft, deleteSolvent, duplicateAsScreening, duplicateExperiment,
  getExperiment, isImage, reagentApi, reorderComponents, restoreExperiment, textBaseHeader, updateComponent,
  updateComponentsBatch, updateCondition, updateExperiment, updateSolvent,
} from './api'
import {
  CalculationsSection, DiscussionSection, InventorySection, ProductCharacterisation, RegisterProduct, SafetySection, VerifyDialog,
} from './ChemelnExtras'
import { AttachedFilesSection, ImagesSection } from './ExperimentFiles'
import ExperimentHeaderFields from './ExperimentHeaderFields'
import TemplatePicker from './TemplatePicker'
import { PathwayBar } from './ExperimentPathway'
import InventoryCell from './InventoryCell'
import LinkInventoryDialog from './LinkInventoryDialog'
import NewComponentRow from './NewComponentRow'
import PhotoUploader from './PhotoUploader'
import ProductOutcomes from './ProductOutcomes'
import QuickNote from './QuickNote'
import ReactionScheme from './ReactionScheme'
import ReagentSearchDialog from './ReagentSearchDialog'
import AnalysisBlocks from './AnalysisBlocks'
import RichTextEditor, { RichText, type TextSync } from './RichTextEditor'
import SchemeViewMenu from './SchemeViewMenu'
import SignatureDialog from './SignatureDialog'
import SolventConditionTables from './SolventConditionTables'
import { ProductRow, ReactantRow, YieldBadge } from './StoichiometryRows'
import SynthesisCodeCell from './SynthesisCodeCell'
import type { Analysis, Condition, ElnExperiment, Row, Solvent } from './types'
import { HazardBadges, messageOf, SectionCard, showToast, SpecialHazards } from './ui'
import './experiment.css'

export const UNSAVED_MESSAGE = 'You have unsaved changes (scheme, procedure, notes or a table cell). Leave anyway?'
const UPLOADING_MESSAGE = 'Files are still uploading: the ones not sent yet will be lost. Leave anyway?'
const PRINT_WAIT_MS = 5000
export const SAVE_WAIT_MS = 10000

const byStep = <T extends { step?: number | null }>(items: T[]) => [...items].sort((a, b) => (a.step ?? 1) - (b.step ?? 1))

/** "Step N" title of a group of rows; onRemove: the red × */
export function StepSeparator({ step, colSpan, dropProps = {}, onRemove = null }: {
  step: number
  colSpan: number
  dropProps?: Record<string, unknown>
  onRemove?: ((step: number) => void) | null
}) {
  return (
    <tr className="step-separator" {...dropProps}>
      <td colSpan={colSpan}>
        Step {step}
        {onRemove && (
          <button type="button" className="link-button step-remove" aria-label={`Remove step ${step}`}
            title={`Remove step ${step} and its rows; the steps after it move up`} onClick={() => onRemove(step)}>
            <span aria-hidden="true">×</span>
          </button>
        )}
      </td>
    </tr>
  )
}

/** Hazards of the reaction: pictograms, H statements and special hazards of the linked inventory compounds */
export function HazardSummary({ components }: { components: (Row | Solvent)[] }) {
  const linked = components.filter((c) => c.compound)
  const pictograms = [...new Set(linked.flatMap((c) => c.compound?.ghs_pictograms ?? []))].sort()
  const hazardCodes = [...new Set(linked.flatMap((c) => c.compound?.hazard_codes ?? []))].sort()
  const special = [...new Map(linked.flatMap((c) => (c.compound?.special_hazards ?? []).map(
    (h) => [`${c.compound!.id}-${h.code}`, { ...h, key: `${c.compound!.id}-${h.code}`, who: c.compound!.name }] as const,
  ))).values()]
  if (!pictograms.length && !special.length) return null
  const danger = linked.some((c) => String(c.compound?.signal_word ?? '').toLowerCase() === 'danger')
  const unlinked = components.filter((c) => !c.compound && (c as Row).role !== 'product').length
  return (
    <SectionCard title="Reaction hazards" className="hazard-summary no-print">
      <div className="hazard-body">
        {danger && <p className="hazard-signal"><span className="badge badge-special">Danger</span></p>}
        <HazardBadges pictograms={pictograms} />
        {special.length > 0 && (
          <ul>
            {special.map((h) => <li key={h.key}><SpecialHazards items={[h]} /> {h.who}</li>)}
          </ul>
        )}
        {hazardCodes.length > 0 && <p className="muted">H statements: {hazardCodes.join(', ')}</p>}
        <p className="muted">
          From the inventory: check them against the safety data sheets.
          {unlinked === 1 && ' One row is not linked to the inventory: its hazards are not shown here.'}
          {unlinked > 1 && ` ${unlinked} rows are not linked to the inventory: their hazards are not shown here.`}
        </p>
      </div>
    </SectionCard>
  )
}

const ROLE_BADGES: Record<string, string> = { catalyst: 'Catalyst', solvent: 'Solvent', reagent: 'Reagent' }

interface MenuItem {
  label: string
  shown: boolean
  onClick: () => void
  disabled?: boolean
  title?: string
  danger?: boolean
}

/** Print / PDF with a "▾" for the actions used less often (ChemELN's: RO-Crate, Zenodo, verify, clone, screen) */
function PrintMenu({ printButton, items }: { printButton: ReactNode; items: MenuItem[] }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return undefined
    const closeOutside = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const closeOnEscape = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('mousedown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])
  const shown = items.filter((item) => item.shown)
  return (
    <div className="split-button rich-menu-anchor" ref={ref}>
      {printButton}
      {shown.length > 0 && (
        <button type="button" className="btn-secondary split-button-toggle" aria-label="More actions" aria-haspopup="true"
          aria-expanded={open} onClick={() => setOpen(!open)}>▾</button>
      )}
      {open && shown.length > 0 && (
        <div className="rich-menu menu-end" role="menu">
          {shown.map((item) => (
            <button key={item.label} type="button" role="menuitem" className={item.danger ? 'rich-menu-item rich-menu-danger' : 'rich-menu-item'}
              disabled={item.disabled} title={item.title} onClick={() => { setOpen(false); item.onClick() }}>
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function SignReminder({ status, onSign, onClose }: { status: string; onSign: () => void; onClose: () => void }) {
  return (
    <Modal title="Remember to sign the experiment" onClose={onClose}>
      <p>
        The experiment is now <strong>{statusLabel(status)}</strong>. Remember to sign it: once signed it can no longer be
        changed. Signing is not mandatory now; <strong>✓ Sign Experiment</strong> is at the end of the page.
      </p>
      <div className="modal-actions">
        <button type="button" className="btn-secondary" onClick={onClose}>Later</button>
        <button type="button" className="btn-primary" onClick={onSign}>Sign now</button>
      </div>
    </Modal>
  )
}

/** While something is typed, the layout does not swap under it (a window narrowed below the phone width) */
function useHeld(value: boolean, hold: boolean) {
  const held = useRef(value)
  if (!hold) held.current = value
  return held.current
}

/** The browser's own question when the page is closed or reloaded with something unsaved */
function useUnsavedChanges(active: boolean, message: string) {
  useEffect(() => {
    if (!active) return undefined
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = message
      return message
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [active, message])
}

const queryKey = (id: string | undefined) => ['experiment', id]

export default function ExperimentPage() {
  const { id: rawId } = useParams()
  const validId = isExperimentId(rawId)
  const experimentId = validId ? rawId : ''
  const navigate = useNavigate()
  const location = useLocation()
  const { config } = useApp() ?? { config: { structure_editor: 'ketcher' } }
  const editorKind = config?.structure_editor ?? 'ketcher'
  const { user, can } = useElnAuth()
  const qc = useQueryClient()
  const closedSections = elnSettingsOf(user as never).closed_sections
  const startOpen = (section: string) => !closedSections.includes(section)

  const query = useQuery({
    queryKey: queryKey(rawId),
    queryFn: () => getExperiment(experimentId) as unknown as Promise<Experiment>,
    enabled: validId,
    retry: false,
  })
  const exp = (query.data as unknown as ElnExperiment | undefined) ?? null
  useCurrentExperiment(exp)
  const draftDeleted = useDraftDeleted()
  const [actionError, setActionError] = useState<string | null>(null)
  const [statusSaving, setStatusSaving] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [textDirty, setTextDirty] = useState<Record<string, boolean>>({})
  const textSync = useRef<Record<'procedure' | 'notes' | 'reference', { current: TextSync | null }>>({
    procedure: { current: null }, notes: { current: null }, reference: { current: null },
  })
  const pendingSaves = useRef(new Set<Promise<boolean>>())
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve())
  const [cellDirty, setCellDirty] = useState<Record<string, boolean>>({})
  const [cellSaves] = useState<CellSaves>(() => ({
    track: (request) => trackSave(request),
    dirty: (key, isDirty) => setCellDirty((prev) => (Boolean(prev[key]) === isDirty ? prev : { ...prev, [key]: isDirty })),
  }))
  const [showAddComp, setShowAddComp] = useState<false | true | 'product'>(false)
  const [linking, setLinking] = useState<Row | null>(null)
  const [editingComponent, setEditingComponent] = useState<Row | null>(null)
  const [signMode, setSignMode] = useState<'sign' | 'counter' | null>(null)
  const [duplicating, setDuplicating] = useState(false)
  const [savingAll, setSavingAll] = useState(false)
  const [signReminder, setSignReminder] = useState<string | null>(null)
  const schemeSave = useRef<(() => Promise<void>) | null>(null)
  const [schemeDirty, setSchemeDirty] = useState(false)
  const [uploading, setUploading] = useState<Record<string, boolean>>({})
  const [trashing, setTrashing] = useState(false)
  const [extraSteps, setExtraSteps] = useState(0)
  const componentsRef = useRef<Row[]>([])
  const [printing, setPrinting] = useState(false)
  const currentId = useRef(experimentId)
  const { touch } = useLayout()
  const moveRow = useRef<((kind: 'reactant' | 'product', id: Id, target: DropTarget) => Promise<void>) | null>(null)
  const reactantDrag = useRowDrag((id, target) => void moveRow.current?.('reactant', id, target))
  const productDrag = useRowDrag((id, target) => void moveRow.current?.('product', id, target))
  const [addStep, setAddStep] = useState<number | null>(null)
  // ChemELN tools
  const [registering, setRegistering] = useState<Row | null>(null)
  const [verifying, setVerifying] = useState(false)
  const [cloning, setCloning] = useState(false)
  const [screening, setScreening] = useState(false)
  const [zenodo, setZenodo] = useState(false)
  const federation = useFederationStatus()

  useEffect(() => {
    if (!printing) return undefined
    let cancelled = false
    const images = [...document.querySelectorAll<HTMLImageElement>('.experiment-detail img')]
    for (const img of images) img.loading = 'eager'
    const loaded = images.filter((img) => !img.complete).map((img) => new Promise((resolve) => {
      img.addEventListener('load', resolve, { once: true })
      img.addEventListener('error', resolve, { once: true })
    }))
    const late = new Promise((resolve) => { setTimeout(resolve, PRINT_WAIT_MS) })
    void Promise.race([Promise.all(loaded), late]).then(() => {
      if (cancelled) return
      window.print()
      setPrinting(false)
    })
    return () => { cancelled = true }
  }, [printing])

  // another experiment opened in the same page: everything local starts again
  useEffect(() => {
    currentId.current = experimentId
    setActionError(null)
    setTextDirty({})
    setCellDirty({})
    setShowAddComp(false)
    setLinking(null)
    setEditingComponent(null)
    setSignMode(null)
    setSchemeDirty(false)
    setPrinting(false)
    setExtraSteps(0)
  }, [experimentId])

  const textsDirty = Object.values(textDirty).some(Boolean)
  const cellsDirty = Object.values(cellDirty).some(Boolean)
  const dirty = schemeDirty || textsDirty || cellsDirty
  const touchView = useHeld(touch, dirty)
  const uploadsRunning = Object.values(uploading).some(Boolean)
  useUnsavedChanges(dirty || uploadsRunning, uploadsRunning && !dirty ? UPLOADING_MESSAGE : UNSAVED_MESSAGE)

  function handleBack(e: React.MouseEvent) {
    e.preventDefault()
    if (location.key !== 'default') navigate(-1)
    else navigate('/eln')
  }
  const backLink = <Link to="/eln" className="link-button" onClick={handleBack}>← Back to experiment list</Link>
  const back = <div className="no-print" style={{ marginBottom: '1rem' }}>{backLink}</div>

  if (!validId) {
    return (
      <article className="experiment-detail">
        {back}
        <p className="error" role="alert">Invalid experiment ID.</p>
      </article>
    )
  }
  if (query.error && !exp) {
    const err = query.error
    return (
      <article className="experiment-detail">
        {back}
        <p className="error" role="alert">
          {err instanceof ApiError && err.status === 404 ? 'Experiment not found.' : `Could not load the experiment: ${messageOf(err)}`}
        </p>
        <button type="button" className="btn-secondary" onClick={() => void query.refetch()}>Retry</button>
      </article>
    )
  }
  if (!exp) {
    return (
      <article className="experiment-detail">
        {back}
        <p className="status">Loading experiment…</p>
      </article>
    )
  }

  const signed = Boolean(exp.signed)
  const trashed = Boolean(exp.deleted_at)
  const isAuthor = exp.created_by_user_id != null && exp.created_by_user_id === user?.id
  const locked = signed || trashed || !exp.can_edit || printing || touchView
  const signedByMe = exp.signed_by_user_id != null
    ? exp.signed_by_user_id === user?.id
    : (exp.signed_by_name ?? '').trim().toLowerCase() === (user?.display_name ?? '').trim().toLowerCase()
  const canCountersign = signed && !exp.counter_signed && Boolean(exp.can_countersign)
  const awaitingCountersign = signed && !exp.counter_signed && !canCountersign && !trashed
  const isManager = can('others_experiments')
  const components = exp.components ?? []
  const solvents = exp.solvents ?? []
  const conditions = exp.conditions ?? []
  const attachments = exp.attachments ?? []

  const stepCount = Math.max(1 + extraSteps, ...[...components, ...solvents, ...conditions].map((x) => x.step ?? 1))
  const isScreening = exp.kind === 'screening'
  const multiStep = stepCount > 1
  componentsRef.current = components
  const reactants = byStep(components.filter((c) => c.role !== 'product'))
  const products = byStep(components.filter((c) => c.role === 'product'))
  const insertables = reagentInsertables({ reactants, products, solvents: byStep(solvents), conditions: byStep(conditions), multiStep })
  const limitingMap = limitingByStep(reactants)
  const reactantColumns = 11 + (locked ? 0 : 1)
  const productColumns = 10 + (locked ? 0 : 1)
  const stepList = Array.from({ length: stepCount }, (_, i) => i + 1)
  const overall = multiStep ? overallLimiting(reactants) : null
  const solventLimiting = Object.fromEntries(stepList.map((step) => [step, limitingForStep(limitingMap, step)]))
  const overallSelect = (label: string) => (
    <select aria-label={label} value={overall ? String(overall.id) : ''} onChange={(e) => void chooseOverallLimiting(e.target.value)}>
      <option value="">Limiting reactant of the step</option>
      {stepList.map((step) => (
        <optgroup key={step} label={`Step ${step}`}>
          {reactants.filter((r) => (r.step ?? 1) === step).map((r) => (
            <option key={r.id} value={String(r.id)}>{r.name}{r.is_substrate ? ' (limiting of the step)' : ''}</option>
          ))}
        </optgroup>
      ))}
    </select>
  )

  // --- the page's experiment (shared with the layout's query) ---------------------------------------------------
  function setExp(update: (prev: ElnExperiment) => ElnExperiment) {
    qc.setQueryData(queryKey(rawId), (prev: unknown) => (prev ? update(prev as ElnExperiment) : prev))
  }
  function showUpdated(updated: ElnExperiment) {
    setExp((prev) => (prev.id === updated.id ? updated : prev))
    void qc.invalidateQueries({ queryKey: ['experiments'] })
  }

  function queued<T>(request: () => Promise<T>): Promise<T> {
    const run = saveQueue.current.then(request)
    saveQueue.current = run.catch(() => {})
    return run
  }

  /** Header and text fields, one at a time in order; a rich text sends the version it started from (409 if changed) */
  function saveFields(changes: Record<string, unknown>, textField?: 'procedure' | 'notes' | 'reference'): Promise<boolean> {
    const id = experimentId
    const saving = queued(async () => {
      if (currentId.current === id) setActionError(null)
      try {
        const sync = textField ? textSync.current[textField].current : null
        const updated = await updateExperiment(id, changes, sync && textField ? textBaseHeader(textField, sync.base()) : undefined)
        if (sync && textField && updated.id === id) sync.saved(updated[textField] as string)
        showUpdated(updated)
        return true
      } catch (err) {
        if (currentId.current === id) setActionError(`Not saved: ${messageOf(err)}`)
        return false
      }
    })
    pendingSaves.current.add(saving)
    void saving.finally(() => pendingSaves.current.delete(saving))
    return saving
  }

  function trackSave<T>(request: Promise<T>): Promise<T> {
    const saving = request.then(() => true, () => false)
    pendingSaves.current.add(saving)
    void saving.finally(() => pendingSaves.current.delete(saving))
    return request
  }

  /** After the saves pending at the click (needsTexts: not if one failed); dropped after SAVE_WAIT_MS */
  function afterSaves<T>(request: () => Promise<T>, needsTexts = false): Promise<T> {
    const before = [...pendingSaves.current]
    let started = false
    let late = false
    const run = queued(async () => {
      if (late) return undefined as T
      if (needsTexts && !(await Promise.all(before)).every(Boolean)) throw new Error('a text of the experiment was not saved.')
      started = true
      return request()
    })
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (started) return
        late = true
        reject(new Error('a text is still being saved: try again in a moment.'))
      }, SAVE_WAIT_MS)
      run.then(resolve, reject).finally(() => clearTimeout(timer))
    })
  }

  function addComponents(added: Row[]) {
    setExp((prev) => {
      const mine = added.filter((c) => c.experiment_id === prev.id)
      return mine.length ? { ...prev, components: [...(prev.components ?? []), ...mine] } : prev
    })
  }

  function replaceComponent(updated: Row) {
    setExp((prev) => (prev.id === updated.experiment_id ? {
      ...prev,
      components: (prev.components ?? []).map((c) => (
        c.id === updated.id ? updated
          : updated.is_substrate && c.is_substrate && (c.step ?? 1) === (updated.step ?? 1) ? { ...c, is_substrate: false } : c
      )),
    } : prev))
  }

  function refreshScheme(id = experimentId) {
    getExperiment(id).then((fresh) => { if (currentId.current === id) showUpdated(fresh) }).catch(() => {})
  }

  function handleComponentAdded(component: Row) {
    addComponents([component])
    setShowAddComp(false)
    setAddStep(null)
    refreshScheme(component.experiment_id)
  }

  const gainedStructure = (updated: Row) => {
    const before = components.find((c) => c.id === updated.id)
    return Boolean(rowSmiles(updated)) && rowSmiles(updated) !== (before ? rowSmiles(before) : null)
  }
  function handleLinked(updated: Row) {
    const drawn = gainedStructure(updated)
    replaceComponent(updated)
    setLinking(null)
    if (drawn) refreshScheme()
  }

  function handleRowSaved(key: 'solvents' | 'conditions' | 'attachments' | 'analyses', row: Solvent | Condition | Attachment | Analysis) {
    setExp((prev) => {
      const owner = key === 'attachments' ? (row as Attachment & { experiment?: string }).experiment : (row as Solvent).experiment_id
      if (owner && owner !== prev.id) return prev
      const rows = (prev[key] ?? []) as { id: string }[]
      const next = rows.some((r) => r.id === row.id) ? rows.map((r) => (r.id === row.id ? row : r)) : [...rows, row]
      return { ...prev, [key]: next }
    })
    showToast('Saved')
  }
  const markTextDirty = (field: string) => (isDirty: boolean) => setTextDirty((prev) => ({ ...prev, [field]: isDirty }))
  function handleRowRemoved(key: 'solvents' | 'conditions' | 'attachments' | 'analyses', id: string) {
    setExp((prev) => ({ ...prev, [key]: ((prev[key] ?? []) as { id: string }[]).filter((r) => r.id !== id) }))
  }

  function handleInlineSave(row: Row, payload: Record<string, unknown>) {
    return trackSave(inlineSave(row, payload))
  }

  async function inlineSave(row: Row, payload: Record<string, unknown>) {
    const updated = await updateComponent(experimentId, row.id, payload)
    replaceComponent(updated)
    showToast('Saved')
    if (['role', 'scheme_place', 'scheme_display', 'is_internal_standard'].some((key) => key in payload)) refreshScheme()
    if (updated.is_substrate && updated.role !== 'product') await followLimiting(updated)
    else if (updated.is_overall_limiting && multiStep) await followLimiting(updated, { productsOnly: true })
    return updated
  }

  function withoutProducts(items: BatchItem[], rows: Row[]) {
    const productIds = new Set(rows.filter((c) => c.role === 'product').map((c) => c.id))
    return items.filter((item) => !productIds.has(item.component_id as string))
  }

  async function followLimiting(limitingRow: Row, { productsOnly = false } = {}) {
    const mmol = rowMmol(limitingRow)
    if (!mmol) return
    const rows = componentsRef.current.map((c) => (c.id === limitingRow.id ? limitingRow : c))
    let items = productsOnly ? [] : amountsFollowLimiting(rows, limitingRow, mmol)
    const whole = multiStep ? overallLimiting(rows.filter((c) => c.role !== 'product')) : null
    if (whole) {
      items = withoutProducts(items, rows)
      if (whole.id === limitingRow.id) items = [...items, ...productsFollow(rows, limitingRow, mmol)]
    }
    if (!items.length) return
    try {
      const updated = await updateComponentsBatch(experimentId, items)
      updated.forEach(replaceComponent)
      showToast('Amounts of the other rows updated')
    } catch (err) {
      setActionError(`The other rows of the step were not updated: ${messageOf(err)}`)
    }
  }

  async function removeStep(step: number) {
    const inStep = (row: { step?: number | null }) => (row.step ?? 1) === step
    const later = (row: { step?: number | null }) => (row.step ?? 1) > step
    const reagents = components.filter((c) => c.role !== 'product')
    const deletions = [
      ...reagents.filter(inStep).map((row) => () => deleteComponent(experimentId, row.id)),
      ...solvents.filter(inStep).map((row) => () => deleteSolvent(experimentId, row.id)),
      ...conditions.filter(inStep).map((row) => () => deleteCondition(experimentId, row.id)),
    ]
    const moves = [
      ...reagents.filter(later).map((row) => () => updateComponent(experimentId, row.id, { step: row.step - 1 })),
      ...solvents.filter(later).map((row) => () => updateSolvent(experimentId, row.id, { step: row.step - 1 })),
      ...conditions.filter(later).map((row) => () => updateCondition(experimentId, row.id, { step: row.step - 1 })),
    ]
    const n = deletions.length
    if (n && !window.confirm(`Remove step ${step}? Its ${n} row${n === 1 ? '' : 's'} (reactants, solvents, conditions) `
      + `${n === 1 ? 'is' : 'are'} deleted${step < stepCount ? '; the steps after it move up by one' : ''}.`)) return
    setActionError(null)
    try {
      for (const remove of deletions) await trackSave<unknown>(remove())
      for (const move of moves) await trackSave<unknown>(move())
    } catch (err) {
      setActionError(`Step ${step} not removed: ${messageOf(err)}`)
    }
    setExtraSteps(Math.max(0, stepCount - 2))
    refreshScheme()
  }

  async function handleUnsetLimiting(row: Row) {
    const others = components.some((c) => c.id !== row.id && c.is_substrate && c.role !== 'product')
    if (!others) {
      setActionError('The reactants table needs at least one limiting reactant: choose another one first.')
      return
    }
    try {
      const updated = await trackSave(updateComponent(experimentId, row.id, { is_substrate: false }))
      replaceComponent(updated)
      showToast(`${row.name} is no longer limiting: step ${row.step ?? 1} has no limiting reactant`)
    } catch (err) {
      setActionError(`Not saved: ${messageOf(err)}`)
    }
  }

  async function chooseOverallLimiting(id: string) {
    const rows = componentsRef.current
    const before = overallLimiting(rows.filter((c) => c.role !== 'product'))
    const chosen = id ? rows.find((c) => String(c.id) === String(id)) ?? null : null
    if ((before?.id ?? null) === (chosen?.id ?? null)) return
    setActionError(null)
    try {
      const saved = chosen
        ? await trackSave(updateComponent(experimentId, chosen.id, { is_overall_limiting: true }))
        : await trackSave(updateComponent(experimentId, before!.id, { is_overall_limiting: false }))
      const next = rows.map((c) => (c.id === saved.id ? saved : { ...c, is_overall_limiting: false }))
      replaceComponent(saved)
      if (before && before.id !== saved.id) replaceComponent({ ...before, is_overall_limiting: false })
      const productRows = next.filter((c) => c.role === 'product')
      const items = chosen
        ? productsFollow(next, saved)
        : productRows.flatMap((p) => productsFollow([p], limitingForStep(limitingByStep(next.filter((c) => c.role !== 'product')), p.step ?? 1)))
      if (items.length) (await trackSave(updateComponentsBatch(experimentId, items))).forEach(replaceComponent)
      showToast(chosen ? `Theoretical mmol of the products from ${chosen.name}` : 'Theoretical mmol of the products from the limiting reactant of their step')
    } catch (err) {
      setActionError(`Reactant of the theoretical mmol not saved: ${messageOf(err)}`)
    }
  }

  async function handleSetLimiting(row: Row) {
    const whole = multiStep ? overallLimiting(componentsRef.current.filter((c) => c.role !== 'product')) : null
    const change = changeLimiting(componentsRef.current, row)
    const items = whole && whole.id !== row.id ? withoutProducts(change, componentsRef.current) : change
    const updated = await trackSave(updateComponentsBatch(experimentId, items))
    updated.forEach(replaceComponent)
    showToast('Limiting reactant updated')
  }

  function handleComponentSaved(updated: Row) {
    const drawn = gainedStructure(updated)
    replaceComponent(updated)
    setEditingComponent(null)
    if (drawn) refreshScheme()
  }

  async function saveSchemeView(row: Row, payload: Record<string, unknown>) {
    const updated = await updateComponent(experimentId, row.id, payload)
    replaceComponent(updated)
    refreshScheme()
  }

  moveRow.current = async (kind, id, target) => {
    const rows = kind === 'product' ? products : reactants
    const moved = movedOrder<Row>(rows, id as string, target)
    if (!moved) return
    const others = components.filter((c) => !rows.some((r) => r.id === c.id))
    const order = kind === 'product' ? [...others, ...moved.order] : [...moved.order, ...others]
    const row = rows.find((r) => r.id === id)!
    setActionError(null)
    setExp((prev) => (prev.id === experimentId ? { ...prev, components: order } : prev))
    try {
      if ((row.step ?? 1) !== moved.step) await updateComponent(experimentId, String(id), { step: moved.step })
      showUpdated(await reorderComponents(experimentId, order.map((c) => c.id)))
    } catch (err) {
      setActionError(`Row not moved: ${messageOf(err)}`)
      refreshScheme()
    }
  }

  async function handleDeleteComponent(component: Row) {
    if (deletingId !== null) return
    if (!window.confirm(`Remove "${component.name}" from the stoichiometry table?`)) return
    setDeletingId(component.id)
    setActionError(null)
    try {
      await deleteComponent(experimentId, component.id)
      setExp((prev) => ({ ...prev, components: (prev.components ?? []).filter((c) => c.id !== component.id) }))
      refreshScheme()
    } catch (err) {
      setActionError(`Component not deleted: ${messageOf(err)}`)
    } finally {
      setDeletingId(null)
    }
  }

  async function handleDuplicate(asScreening = false) {
    if (duplicating) return
    if (dirty && !window.confirm(UNSAVED_MESSAGE)) return
    setDuplicating(true)
    setActionError(null)
    try {
      const copy = await afterSaves(() => (asScreening ? duplicateAsScreening : duplicateExperiment)(experimentId), true)
      showToast(asScreening ? `Created the screening ${copy.code} from ${exp!.code}` : `Created ${copy.code}, a copy of ${exp!.code}`)
      navigate(`/eln/${copy.id}`)
    } catch (err) {
      setActionError(`${asScreening ? 'Screening not created' : 'Experiment not duplicated'}: ${messageOf(err)}`)
    } finally {
      setDuplicating(false)
    }
  }

  async function handlePrint() {
    if (printing) return
    const id = experimentId
    setActionError(null)
    try {
      await afterSaves(async () => {}, true)
    } catch (err) {
      if (currentId.current === id) setActionError(`Not printed: ${messageOf(err)}`)
      return
    }
    if (currentId.current === id) setPrinting(true)
  }

  async function handleSaveAll() {
    if (savingAll) return
    setSavingAll(true)
    setActionError(null)
    try {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      if (schemeSave.current) await schemeSave.current()
      await afterSaves(async () => {}, true)
      showToast('Experiment saved')
    } catch (err) {
      setActionError(`Not saved: ${messageOf(err)}`)
    } finally {
      setSavingAll(false)
    }
  }

  async function addNamedRow(role: string, name: string, step = stepCount) {
    handleComponentAdded(await addComponent(experimentId, { name, role, step }))
  }

  async function addPickedRow(role: 'reactant' | 'product', base: ReagentBase, container: { id: Id; assign?: boolean } | null | undefined, step = stepCount) {
    const { created } = await addReagentRow(reagentApi, experimentId, { base, container: container ?? null, role, step, limiting: limitingForStep(limitingMap, step) })
    handleComponentAdded(created as Row)
  }

  function handleSigned(updated: ElnExperiment) {
    showUpdated(updated)
    setSignMode(null)
    setActionError(null)
  }

  async function handleStatusChange(newStatus: string) {
    if (newStatus === exp!.status || statusSaving) return
    if (newStatus === 'discarded' && !window.confirm('Mark the experiment as discarded?')) return
    setStatusSaving(true)
    setActionError(null)
    try {
      const updated = await afterSaves(() => updateExperiment(experimentId, { status: newStatus }))
      showUpdated(updated)
      if (updated.code !== exp!.code) {
        draftDeleted(updated, { keepTab: true })
        showToast(`${exp!.code} is now ${updated.code}: the codes of the started experiments stay in order`)
      }
      if ((newStatus === 'completed' || newStatus === 'discarded') && !updated.signed && updated.can_sign) setSignReminder(newStatus)
    } catch (err) {
      setActionError(`Status not updated: ${messageOf(err)}`)
    } finally {
      setStatusSaving(false)
    }
  }

  async function handleDeleteDraft() {
    if (trashing) return
    if (!window.confirm(`Delete the draft ${exp!.code} for good? It cannot be undone. Its code is freed: the later drafts of the `
      + 'lab book move down one number.')) return
    setTrashing(true)
    setActionError(null)
    try {
      await afterSaves(() => deleteDraft(experimentId))
      showToast(`${exp!.code} deleted`)
      draftDeleted(exp!)
      qc.removeQueries({ queryKey: queryKey(rawId) })
      navigate('/eln')
    } catch (err) {
      setActionError(`Draft not deleted: ${messageOf(err)}`)
      setTrashing(false)
    }
  }

  async function handleRestore() {
    if (trashing) return
    setTrashing(true)
    setActionError(null)
    try {
      showUpdated(await afterSaves(() => restoreExperiment(experimentId)))
      showToast(`${exp!.code} restored`)
    } catch (err) {
      setActionError(`Experiment not restored: ${messageOf(err)}`)
    } finally {
      setTrashing(false)
    }
  }

  function rowActions(c: Row) {
    return (
      <td className="row-actions">
        <SchemeViewMenu row={c} onSave={(payload) => saveSchemeView(c, payload)} />
        <button type="button" className="link-button" title={`Edit ${c.name}`} aria-label={`Edit ${c.name}`} onClick={() => setEditingComponent(c)}>
          <span aria-hidden="true">✎</span>
        </button>
        <button type="button" className="link-button" style={{ color: '#ab091e' }} title={`Delete ${c.name}`} aria-label={`Delete ${c.name}`}
          disabled={deletingId !== null} onClick={() => void handleDeleteComponent(c)}>
          <span aria-hidden="true">×</span>
        </button>
      </td>
    )
  }

  const refresh = () => refreshScheme()
  const canWrite = Boolean(exp.can_write ?? exp.can_edit)
  const moreItems: MenuItem[] = [
    { label: 'Print, short (2 pages at most)', shown: true, disabled: schemeDirty, onClick: () => navigate(printUrl([exp.id], 'short')) },
    { label: 'Print, full record', shown: true, disabled: schemeDirty, onClick: () => navigate(printUrl([exp.id], 'full')) },
    {
      label: 'Download PDF (full record)', shown: true, disabled: schemeDirty,
      onClick: () => { downloadPdf('experiments', [exp.id]).catch((err) => setActionError(`PDF not made: ${messageOf(err)}`)) },
    },
    { label: 'Export RO-Crate (FAIR)', shown: true, onClick: () => { window.location.href = `/api/experiments/${exp.id}/rocrate/` } },
    { label: 'Verify signatures', shown: true, onClick: () => setVerifying(true) },
    { label: 'Clone with changes or as a series…', shown: can('edit_eln') && !trashed, onClick: () => setCloning(true) },
    { label: 'Screen this reaction (campaign)…', shown: Boolean(exp.reaction_smiles) && can('edit_eln') && !trashed, onClick: () => setScreening(true) },
    { label: 'Deposit on Zenodo (DOI)', shown: signed && isAuthor && Boolean(federation.data?.publishing), onClick: () => setZenodo(true) },
  ]

  return (
    <CellSavesContext.Provider value={cellSaves}>
      <article className="experiment-detail">
        <header className="experiment-header">
          <div className="experiment-title-row">
            <div className="title-row">
              <h1>{exp.code}</h1>
              <span className="badge badge-notebook">{exp.notebook_code}</span>
              {isScreening && <span className="badge badge-info">Screening</span>}
              {locked ? (
                <span className={`badge badge-status-${exp.status}`}>{statusLabel(exp.status)}</span>
              ) : (
                <label className="status-select">
                  <span className={`status-dot status-dot-${exp.status}`} aria-hidden="true" />
                  <span className="visually-hidden">Status</span>
                  <select value={exp.status} disabled={statusSaving} onChange={(e) => void handleStatusChange(e.target.value)}>
                    {!(EXPERIMENT_STATUSES as readonly string[]).includes(exp.status) && (
                      <option value={exp.status} disabled>{statusLabel(exp.status)}</option>
                    )}
                    {statusChoices(exp.status).map((value) => <option key={value} value={value}>{STATUS_LABELS[value]}</option>)}
                  </select>
                </label>
              )}
              {exp.signed && <span className="badge badge-signed">Signed</span>}
              {trashed && <span className="badge badge-trash">In trash</span>}
            </div>
            {!touchView && (
              <div className="header-actions no-print">
                {!trashed && (
                  <button type="button" className="btn-primary" onClick={() => void handleSaveAll()} disabled={savingAll || locked}
                    title={locked ? 'Nothing to save: the experiment cannot be changed' : 'Save everything written in the experiment'}>
                    {savingAll ? 'Saving…' : 'Save'}
                  </button>
                )}
                {can('edit_eln') && !trashed && (
                  <button type="button" className="btn-secondary" onClick={() => void handleDuplicate()} disabled={duplicating}
                    title="New experiment in your lab book with scheme, stoichiometry, solvents and conditions">
                    {duplicating ? 'Duplicating…' : 'Duplicate'}
                  </button>
                )}
                {can('edit_eln') && !trashed && (
                  <button type="button" className="btn-secondary" onClick={() => void handleDuplicate(true)} disabled={duplicating || isScreening}
                    title={isScreening ? 'This is already a screening: use Duplicate'
                      : 'New screening with the reactants, products, scheme, procedure, notes and reference (not solvents and conditions)'}>
                    Duplicate as screening
                  </button>
                )}
                {can('edit_eln') && exp.status === 'draft' && !signed && !trashed && (
                  <button type="button" className="btn-danger" onClick={() => void handleDeleteDraft()} disabled={trashing} title="Delete this draft for good">
                    {trashing ? 'Deleting…' : 'Delete'}
                  </button>
                )}
                <PrintMenu
                  printButton={(
                    <button type="button" className="btn-secondary" onClick={() => void handlePrint()} disabled={printing || schemeDirty}
                      title={schemeDirty ? 'Save or cancel the scheme changes before printing' : 'Print the experiment, or save it as PDF from the print dialog'}>
                      Print / PDF
                    </button>
                  )}
                  items={moreItems}
                />
              </div>
            )}
          </div>
          <ExperimentHeaderFields exp={exp} locked={locked} onSave={saveFields}
            projectEditable={!trashed && Boolean(exp.can_write) && !printing && !touchView} />
          {!locked && can('edit_eln') && exp.status === 'draft' && components.length === 0 && !exp.reaction_smiles && (
            <TemplatePicker experimentId={String(exp.id)} onApplied={() => refreshScheme()} />
          )}
          {exp.project && <div className="experiment-tasks no-print"><TasksAbout experiment={String(exp.id)} /></div>}
          {!trashed && <PathwayBar exp={exp} locked={locked} onUpdated={showUpdated} />}
          <div className="experiment-nav no-print">{backLink}</div>
          {exp.signed && (
            <p className="signature">
              Signed by <strong>{exp.signed_by_name || '—'}</strong>{exp.signed_at && <> on {formatDate(exp.signed_at)}</>}
            </p>
          )}
          {exp.counter_signed && (
            <p className="signature">
              Countersigned by <strong>{exp.counter_signed_by || exp.witnessed_by_name || '—'}</strong>
              {exp.counter_signed_at && <> on {formatDate(exp.counter_signed_at)}</>}
            </p>
          )}
        </header>

        {trashed && (
          <div className="banner banner-trash" role="status">
            <strong>Experiment in trash.</strong>
            <p>
              Moved to trash by {exp.deleted_by_name ?? '—'} on {formatDate(exp.deleted_at)}. It does not appear in the list or
              searches and other users cannot see it; the code {exp.code} stays reserved. To edit it, it must be restored.
            </p>
            {can('delete_experiments') && (
              <div className="button-row" style={{ marginTop: '0.5rem', alignItems: 'center' }}>
                <button type="button" className="btn-secondary" onClick={() => void handleRestore()} disabled={trashing}>
                  {trashing ? 'Restoring…' : 'Restore'}
                </button>
                <Link to={`/eln?${VIEW_PARAM}=${TRASH_VIEW}`}>Go to trash</Link>
              </div>
            )}
          </div>
        )}
        {!signed && !trashed && !can('edit_eln') && <p className="muted">Read-only: your role does not allow editing experiments.</p>}
        {!signed && !trashed && can('edit_eln') && !exp.can_edit && (
          <p className="muted">
            Experiment by {exp.created_by_name ?? 'another user'}: only the author and the professor of their group can edit and sign
            it. You can duplicate it into your lab book.
          </p>
        )}
        {signed && (
          <div className="banner banner-locked" role="status">
            <strong>Experiment signed: the record is locked.</strong>
            <p>Text, stoichiometry and status can no longer be edited.</p>
          </div>
        )}
        {touchView && !signed && !trashed && exp.can_edit && (
          <p className="muted touch-readonly-note">
            Read-only on this device apart from photos and quick notes: to edit, sign or duplicate it use a computer, or Desktop
            layout in the user menu.
          </p>
        )}
        {touchView && !signed && !trashed && exp.can_edit && (
          <div className="touch-experiment-tools no-print">
            <PhotoUploader key={`photos-${exp.id}`} experimentId={exp.id} onSaved={handleRowSaved}
              imageIds={attachments.filter(isImage).map((a) => a.id)}
              onBusyChange={(busy) => setUploading((prev) => ({ ...prev, photos: busy }))} />
            <QuickNote key={`note-${exp.id}`} experimentId={exp.id} onDirtyChange={markTextDirty('quickNote')}
              values={{ notes: exp.notes, procedure: exp.procedure }}
              onSaved={(updated, field) => {
                showUpdated(updated)
                showToast(`Note added to ${field === 'procedure' ? 'Procedure' : 'Notes'}`)
              }} />
          </div>
        )}
        {actionError && <p className="error" role="alert">{actionError}</p>}

        <ReactionScheme key={exp.id} exp={exp} locked={locked} onUpdated={showUpdated} send={afterSaves} onLink={setLinking}
          onDirtyChange={setSchemeDirty} saveRef={schemeSave} editorKind={editorKind}
          autoEdit={exp.status === 'draft' && !exp.reaction_smiles && components.length === 0} />

        <SectionCard title="Tables" defaultOpen={startOpen('tables')}>
          <div className="table-block-header"><h4>Reactants and Substrates</h4></div>
          {reactants.length === 0 && locked ? (
            <p className="muted">No reactants specified for this experiment.</p>
          ) : (
            <div className="table-wrap">
              <table className={`table table-reactants${locked ? '' : ' table-inline'}`} style={{ marginTop: '0.5rem' }}>
                <thead>
                  <tr>
                    <th style={{ width: '30px' }}>#</th>
                    <th>Reactant / Substrate</th>
                    <th>Lot / Inventory</th>
                    <th className="num">Limiting</th>
                    <th className="num">MW (g/mol)</th>
                    <th className="num">Equiv</th>
                    <th className="num">Amount (mmol)</th>
                    <th className="num">Mass</th>
                    <th className="num">Volume</th>
                    <th className="num">Density (g/mL)</th>
                    <th>Purity / Conc.</th>
                    {!locked && <th style={{ width: '64px' }}><span className="visually-hidden">Actions</span></th>}
                  </tr>
                </thead>
                <tbody>
                  {stepList.map((step) => (
                    <Fragment key={`step-${step}`}>
                      {multiStep && (!locked || reactants.some((x) => (x.step ?? 1) === step)) && (
                        <StepSeparator step={step} colSpan={reactantColumns}
                          dropProps={locked ? {} : reactantDrag.separatorProps(step)}
                          onRemove={locked || isScreening ? null : (s) => void removeStep(s)} />
                      )}
                      {reactants.filter((x) => (x.step ?? 1) === step).map((r) => {
                        const idx = reactants.indexOf(r)
                        const nameCell = (
                          <>
                            <strong>{r.name}</strong>
                            {ROLE_BADGES[r.role] && (locked || r.role !== 'catalyst') && <span className="badge badge-info">{ROLE_BADGES[r.role]}</span>}
                          </>
                        )
                        const inventory = <InventoryCell component={r} locked={locked} onEdit={() => setLinking(r)} />
                        if (!locked) {
                          return (
                            <ReactantRow key={r.id} row={r} index={idx} limiting={limitingForStep(limitingMap, r.step ?? 1)}
                              nameCell={nameCell} inventory={inventory} actions={rowActions(r)} onSave={handleInlineSave}
                              onSetLimiting={handleSetLimiting} onUnsetLimiting={handleUnsetLimiting}
                              rowProps={reactantDrag.rowProps(r)} handleProps={reactantDrag.handleProps(r)} />
                          )
                        }
                        return (
                          <tr key={r.id}>
                            <td className="muted">{idx + 1}</td>
                            <td>{nameCell}</td>
                            <td>{inventory}</td>
                            <td className="num">{r.is_substrate && <span className="badge badge-warning" title="Limiting substrate">Limiting</span>}</td>
                            <td className="num">{formatNumber(r.molecular_weight) ?? '—'}</td>
                            <td className="num" style={{ fontWeight: r.is_substrate ? 600 : 400 }}>{isBlank(r.equivalents) ? '—' : Number(r.equivalents).toFixed(2)}</td>
                            <td className="num">{withUnit(r.mmol_value, 'mmol')}</td>
                            <td className="num">{withUnit(r.mass_value, r.mass_unit || 'mg')}</td>
                            <td className="num">{withUnit(r.volume_value, r.volume_unit || 'mL')}</td>
                            <td className="num">{formatNumber(r.density ?? r.compound?.density) ?? '—'}</td>
                            <td>{r.purity_or_concentration || '—'}</td>
                          </tr>
                        )
                      })}
                      {!locked && (
                        <NewComponentRow index={reactants.length} columns={reactantColumns} experimentId={experimentId}
                          label={multiStep ? `reactant (step ${step})` : 'reactant'}
                          onAdd={(name) => addNamedRow('reactant', name, step)}
                          onPick={(base, container) => addPickedRow('reactant', base, container, step)}
                          onDraw={() => { setAddStep(step); setShowAddComp(true) }} />
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!locked && (
            <div className="table-add-row">
              <button type="button" className="btn-secondary btn-small table-add" onClick={() => setShowAddComp(true)}>+ Add Reactant</button>
              {!isScreening && (
                <button type="button" className="link-button step-add" onClick={() => setExtraSteps(stepCount)}>+ Add step {stepCount + 1}</button>
              )}
            </div>
          )}

          {!isScreening && (
            <SolventConditionTables key={exp.id} experimentId={exp.id} solvents={solvents} conditions={conditions} multiStep={multiStep}
              newRowStep={stepCount} limitingByStep={solventLimiting} locked={locked} onSaved={handleRowSaved} onRemoved={handleRowRemoved} />
          )}

          <div className="table-block-header"><h4>Products and Yield</h4></div>
          {products.length === 0 && locked ? (
            <p className="muted">No isolated product recorded.</p>
          ) : (
            <div className="table-wrap">
              <table className={`table${locked ? '' : ' table-inline'}`} style={{ marginTop: '0.5rem' }}>
                <thead>
                  <tr>
                    <th style={{ width: '30px' }}>#</th>
                    <th>Product ID</th>
                    <th>Product Name</th>
                    <th title="The compound of the inventory with this structure: its code and where it is">Inventory code</th>
                    <th className="num">MW (g/mol)</th>
                    <th className="num">Theoretical mmol</th>
                    <th className="num">Theoretical Mass</th>
                    <th className="num">Obtained Mass</th>
                    <th className="num">Yield (%)</th>
                    <th title="ee, e.r., d.r., conversion… beside the yield">Other results</th>
                    {!locked && <th style={{ width: '64px' }}><span className="visually-hidden">Actions</span></th>}
                  </tr>
                </thead>
                <tbody>
                  {products.map((p) => {
                    const idx = products.indexOf(p)
                    const productLimiting = limitingForCalc(limitingMap, p.step ?? 1, overall)
                    const nameCell = (
                      <>
                        <strong>{p.name}</strong>
                        {multiStep && !isScreening && (locked ? productLimiting && (
                          <span className="product-limiting muted">Theoretical mmol from {productLimiting.name}</span>
                        ) : (
                          <label className="product-limiting">Theoretical mmol from: {overallSelect(`Theoretical mmol of ${p.name} from`)}</label>
                        ))}
                        {(p.used_in?.length ?? 0) > 0 && (
                          <span className="used-in">
                            Used in:{' '}
                            {p.used_in!.map((u, i) => (
                              <span key={u.experiment_id}>{i > 0 && ', '}<Link to={`/eln/${u.experiment_id}`}>{u.experiment_code}</Link></span>
                            ))}
                          </span>
                        )}
                      </>
                    )
                    const codeCell = (
                      <SynthesisCodeCell product={p} locked={locked} isAuthor={isAuthor} canEditInventory={Boolean(user?.is_staff)}
                        onChanged={(code) => replaceComponent({ ...p, synthesis_code: code })} onRegister={setRegistering} />
                    )
                    const inventory = p.compound_id ? <InventoryCell component={p} locked={locked} onEdit={() => setLinking(p)} /> : null
                    if (!locked) {
                      return (
                        <ProductRow key={p.id} inventory={inventory} row={p} index={idx} limiting={productLimiting} codeCell={codeCell}
                          nameCell={nameCell} actions={rowActions(p)} onSave={handleInlineSave}
                          rowProps={productDrag.rowProps(p)} handleProps={productDrag.handleProps(p)} />
                      )
                    }
                    return (
                      <tr key={p.id}>
                        <td className="muted">{idx + 1}</td>
                        {codeCell}
                        <td>{nameCell}</td>
                        <td>{inventory}</td>
                        <td className="num">{formatNumber(p.molecular_weight) ?? '—'}</td>
                        <td className="num">{withUnit(p.mmol_value, 'mmol')}</td>
                        <td className="num">{withUnit(p.mass_value, p.mass_unit || 'mg')}</td>
                        <td className="num">{withUnit(p.actual_mass_value, p.actual_mass_unit || 'mg')}</td>
                        <td className="num">{isBlank(p.yield_percent) ? '—' : <YieldBadge value={p.yield_percent} />}</td>
                        <td><ProductOutcomes row={p} locked /></td>
                      </tr>
                    )
                  })}
                  {!locked && (
                    <NewComponentRow index={products.length} columns={productColumns} experimentId={experimentId} label="product" role="product"
                      onAdd={(name) => addNamedRow('product', name, 1)}
                      onPick={(base, container) => addPickedRow('product', base, container, 1)}
                      onDraw={() => setShowAddComp('product')} />
                  )}
                </tbody>
              </table>
            </div>
          )}
          {!locked && (
            <button type="button" className="btn-secondary btn-small table-add" onClick={() => setShowAddComp('product')}>+ Add product</button>
          )}

          {isScreening && (
            <ScreeningVariants key={exp.id} experiment={exp as unknown as Experiment} editable={!locked} onChanged={refresh}
              onUpdated={(updated) => showUpdated(updated as unknown as ElnExperiment)} canExport={can('export')} />
          )}
        </SectionCard>

        <InventorySection exp={exp} canWrite={canWrite && !trashed} locked={locked} onChanged={refresh} />

        <SectionCard title="Procedure" defaultOpen={startOpen('procedure')}>
          {locked ? (
            <div style={{ marginTop: '0.75rem' }}>
              {exp.procedure ? <RichText html={exp.procedure} /> : <p className="muted">No procedure entered.</p>}
              {exp.notes && (
                <>
                  <h4 style={{ marginTop: '1rem' }}>Notes:</h4>
                  <RichText html={exp.notes} />
                </>
              )}
            </div>
          ) : (
            <div className="rich-fields">
              <RichTextEditor key={`procedure-${exp.id}`} label="Procedure" value={exp.procedure} minRows={8}
                placeholder="Describe the procedure…" insertables={insertables} sync={textSync.current.procedure}
                onSave={(procedure) => saveFields({ procedure }, 'procedure')} onDirtyChange={markTextDirty('procedure')} />
              <h4>Notes / Observations:</h4>
              <RichTextEditor key={`notes-${exp.id}`} label="Notes / Observations" value={exp.notes}
                placeholder="Observations, results, remarks…" insertables={insertables} sync={textSync.current.notes}
                onSave={(notes) => saveFields({ notes }, 'notes')} onDirtyChange={markTextDirty('notes')} />
            </div>
          )}
        </SectionCard>

        <SectionCard title="Analyses" defaultOpen={startOpen('analyses')}>
          <AnalysisBlocks key={exp.id} experimentId={exp.id} analyses={exp.analyses ?? []} components={components}
            locked={locked} onSaved={handleRowSaved} onRemoved={handleRowRemoved} track={trackSave} />
          <ProductCharacterisation exp={exp} editable={!locked} onSaved={replaceComponent} />
        </SectionCard>

        {(!locked || exp.reference) && (
          <SectionCard title="Reference" defaultOpen={startOpen('reference')}>
            {locked ? <RichText html={exp.reference} /> : (
              <RichTextEditor key={`reference-${exp.id}`} label="Reference" value={exp.reference} minRows={3}
                placeholder="Literature reference, DOI, link…" sync={textSync.current.reference}
                onSave={(reference) => saveFields({ reference }, 'reference')} onDirtyChange={markTextDirty('reference')} />
            )}
          </SectionCard>
        )}

        <ImagesSection key={`images-${exp.id}`} experimentId={exp.id} images={attachments.filter(isImage)} locked={locked}
          defaultOpen={startOpen('images')} onSaved={handleRowSaved} onRemoved={handleRowRemoved}
          onBusyChange={(busy) => setUploading((prev) => ({ ...prev, images: busy }))} />
        <AttachedFilesSection key={`files-${exp.id}`} experimentId={exp.id} files={attachments.filter((a) => !isImage(a))} locked={locked}
          defaultOpen={startOpen('files')} onSaved={handleRowSaved} onRemoved={handleRowRemoved}
          onBusyChange={(busy) => setUploading((prev) => ({ ...prev, files: busy }))} />

        <CalculationsSection exp={exp} />

        <HazardSummary components={[...components, ...solvents]} />
        <SafetySection exp={exp} />

        <DiscussionSection exp={exp} onChanged={refresh} />

        {!touchView && ((!locked && exp.can_sign) || canCountersign || awaitingCountersign
          || (!locked && exp.can_edit && !signed && (exp.status === 'draft' || exp.status === 'in_progress'))) && (
          <div className="experiment-sign-row no-print">
            {!locked && exp.can_sign && (
              <button type="button" className="btn-primary" onClick={() => setSignMode('sign')} disabled={textsDirty || schemeDirty}
                title={schemeDirty ? 'Save or cancel the scheme changes before signing' : textsDirty ? 'Leave the text field to save it before signing' : undefined}>
                ✓ Sign Experiment
              </button>
            )}
            {!locked && !exp.can_sign && exp.can_edit && !signed && (
              <span className="muted">Set the status to Completed or Discarded to sign the experiment.</span>
            )}
            {canCountersign && <button type="button" className="btn-secondary" onClick={() => setSignMode('counter')}>Countersign</button>}
            {awaitingCountersign && (
              <span className="muted">
                {isAuthor && isManager ? 'The author cannot countersign their own experiment'
                  : signedByMe && isManager ? 'The countersignature must come from another person'
                    : "Awaiting countersignature: by the author's group professor or an administrator"}
              </span>
            )}
          </div>
        )}

        {showAddComp === true && !locked && (
          <ReagentSearchDialog experimentId={experimentId} experimentCode={exp.code} group={exp.group} components={components}
            newRowStep={addStep ?? stepCount} startDrawing editorKind={editorKind} onAdded={handleComponentAdded}
            onClose={() => { setShowAddComp(false); setAddStep(null) }} />
        )}
        {showAddComp === 'product' && !locked && (
          <ReagentSearchDialog role="product" experimentId={experimentId} experimentCode={exp.code} group={exp.group} components={components}
            newRowStep={1} startDrawing editorKind={editorKind} onAdded={handleComponentAdded} onClose={() => setShowAddComp(false)} />
        )}
        {editingComponent && !locked && (
          <AddComponentDialog experimentId={experimentId} experimentCode={exp.code} group={exp.group} components={components}
            component={editingComponent} onSaved={handleComponentSaved} onClose={() => setEditingComponent(null)} />
        )}
        {linking && !locked && (
          <LinkInventoryDialog experimentId={experimentId} component={linking} onLinked={handleLinked} onClose={() => setLinking(null)} />
        )}
        {signReminder && (
          <SignReminder status={signReminder} onClose={() => setSignReminder(null)} onSign={() => { setSignReminder(null); setSignMode('sign') }} />
        )}
        {signMode && (
          <SignatureDialog mode={signMode} experiment={exp} send={(request) => afterSaves(request, true)} onDone={handleSigned}
            onClose={() => setSignMode(null)} />
        )}
        <RegisterProduct component={registering} onClose={() => setRegistering(null)} onDone={refresh} />
        {verifying && <VerifyDialog experimentId={exp.id} onClose={() => setVerifying(false)} />}
        <CloneDialog e={exp as unknown as Experiment} opened={cloning} onClose={() => setCloning(false)} />
        <ScreenDialog e={exp as unknown as Experiment} opened={screening} onClose={() => setScreening(false)} />
        <ZenodoDialog experimentId={exp.id} opened={zenodo} onClose={() => setZenodo(false)} />
      </article>
    </CellSavesContext.Provider>
  )
}
