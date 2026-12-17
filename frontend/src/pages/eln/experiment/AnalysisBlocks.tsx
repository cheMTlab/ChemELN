// Analyses as a list of blocks (port of abspace AnalysisBlocks.jsx). "+ Add Analysis" creates a block of the chosen
// technique; unless the experiment is locked each field saves when it is left. A technique has its own parameter
// fields, stored together in one text as "Key: value, Key: value" (the format of the imported analyses); keys the
// technique does not know stay in "Other parameters".
import { useEffect, useId, useRef, useState, type InputHTMLAttributes } from 'react'

import { addAnalysis, deleteAnalysis, updateAnalysis } from './api'
import BlurField from './BlurField'
import type { Analysis, Row } from './types'
import { messageOf } from './ui'

interface ParameterField { key: string; options?: string[]; placeholder?: string }

/** Technique (document_type), its parameter fields and their suggestions */
export const ANALYSIS_TYPES: { type: string; fields: ParameterField[] }[] = [
  {
    type: 'NMR',
    fields: [
      { key: 'Nucleus', options: ['1H', '13C', '19F', '31P', '11B', '15N'] },
      { key: 'MHz', options: ['300', '400', '500', '600'] },
      { key: 'Solvent', options: ['CDCl3', 'DMSO-d6', 'CD3OD', 'D2O', 'C6D6', 'acetone-d6', 'CD2Cl2'] },
    ],
  },
  {
    type: 'MS',
    fields: [
      { key: 'Ionization', options: ['ESI', 'APCI', 'EI', 'CI', 'MALDI'] },
      { key: 'Polarity', options: ['positive', 'negative'] },
      { key: 'Analyzer', options: ['Q-TOF', 'Orbitrap', 'quadrupole', 'ion trap'] },
    ],
  },
  {
    type: 'HPLC',
    fields: [
      { key: 'Column' },
      { key: 'Method', placeholder: 'eluent, gradient' },
      { key: 'Flow', placeholder: 'mL/min' },
      { key: 'Detector', placeholder: 'e.g. UV 254 nm' },
      { key: 'Retention time', placeholder: 'min' },
    ],
  },
  {
    type: 'GC',
    fields: [
      { key: 'Column' },
      { key: 'Method', placeholder: 'temperature program' },
      { key: 'Retention time', placeholder: 'min' },
    ],
  },
  { type: 'IR', fields: [{ key: 'Technique', options: ['ATR', 'KBr', 'film', 'solution'] }] },
  {
    type: 'TLC',
    fields: [
      { key: 'Eluent', placeholder: 'e.g. Hex/EtOAc 9:1' },
      { key: 'Rf' },
      { key: 'Stain', options: ['UV', 'KMnO4', 'anisaldehyde', 'CAM', 'PMA', 'ninhydrin', 'iodine'] },
    ],
  },
]

const OTHER = 'Other'
const RESULT_TYPES = ['Characterization', 'Purity', 'Reaction control', 'Reaction crude control', 'Yield']
const DELETE_STYLE = { color: '#ab091e' }

type Pair = [string | null, string]

const fieldsOf = (documentType: string | null | undefined) => ANALYSIS_TYPES.find((t) => t.type === documentType)?.fields ?? []

/**
 * "Key: value, Key: value" → [[key, value], …]. A comma splits only before another "Key: ", so values with commas or
 * ratios ("Hex/EtOAc 9:1") stay whole; a part without a key keeps key null.
 */
export function parseParameters(text: string | null | undefined): Pair[] {
  if (!text?.trim()) return []
  return text
    .split(/,\s*(?=[^,:]{1,40}:\s)/)
    .map((part): Pair => {
      const match = part.match(/^([^:]{1,40}):\s*([\s\S]*)$/)
      return match ? [match[1].trim(), match[2].trim()] : [null, part.trim()]
    })
    .filter(([key, value]) => key || value)
}

export function composeParameters(pairs: Pair[]): string | null {
  const text = pairs
    .filter(([, value]) => value)
    .map(([key, value]) => (key ? `${key}: ${value}` : value))
    .join(', ')
  return text || null
}

/**
 * The technique's fields (in its order) and the other pairs, matched by key whatever the case. A key written twice
 * fills the field once; the repeat stays among the others.
 */
export function splitParameters(text: string | null | undefined, documentType: string | null | undefined) {
  const pairs = parseParameters(text)
  const used = new Set<number>()
  const known: [string, string][] = fieldsOf(documentType).map(({ key }) => {
    const i = pairs.findIndex(([k]) => k?.toLowerCase() === key.toLowerCase())
    if (i < 0) return [key, '']
    used.add(i)
    return [key, pairs[i][1]]
  })
  const rest = pairs.filter((_, i) => !used.has(i))
  return { known, rest }
}

/** Text field with suggestions from a datalist (a new value can be typed) */
function SuggestField({ options, label, value, onSave, ...props }: {
  options?: string[]
  label: string
  value: string | null | undefined
  onSave: (value: string | null) => Promise<boolean>
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onBlur'>) {
  const listId = useId()
  return (
    <>
      <BlurField {...props} label={label} value={value} onSave={onSave} list={options?.length ? listId : undefined} />
      {options && options.length > 0 && (
        <datalist id={listId}>{options.map((o) => <option key={o} value={o} />)}</datalist>
      )}
    </>
  )
}

const productLabel = (c: Row) => (c.synthesis_code?.code ? `${c.name} (${c.synthesis_code.code})` : c.name ?? '')

function AnalysisBlock({ analysis, index, components, autoFocus, onSave, onRemove }: {
  analysis: Analysis
  index: number
  components: Row[]
  autoFocus: boolean
  onSave: (id: string, changes: Partial<Analysis>) => Promise<unknown>
  onRemove: (id: string) => Promise<unknown>
}) {
  const [error, setError] = useState<string | null>(null)
  const nameRef = useRef<HTMLSpanElement>(null)
  const n = index + 1
  const label = (what: string) => `Analysis ${n} ${what}`
  const { known, rest } = splitParameters(analysis.parameters, analysis.document_type)
  const linked = components.find((c) => c.id === analysis.component_id)
  const products = components.filter((c) => c.role === 'product' || c.id === linked?.id)
  const knownType = ANALYSIS_TYPES.some((t) => t.type === analysis.document_type)

  useEffect(() => {
    if (autoFocus) nameRef.current?.querySelector('input')?.select()
  }, [autoFocus])

  async function save(changes: Partial<Analysis>) {
    setError(null)
    try {
      await onSave(analysis.id, changes)
      return true
    } catch (err) {
      setError(`Not saved: ${messageOf(err)}`)
      return false
    }
  }

  function saveParameter(key: string, value: string | null) {
    const pairs = known.map(([k, v]): Pair => [k, k === key ? (value ?? '') : v])
    return save({ parameters: composeParameters([...pairs, ...rest]) })
  }

  const saveRest = (text: string | null) => save({ parameters: composeParameters([...known, ...parseParameters(text)]) })

  async function handleRemove() {
    if (!window.confirm(`Remove the analysis "${analysis.name}"?`)) return
    setError(null)
    try {
      await onRemove(analysis.id)
    } catch (err) {
      setError(`Not removed: ${messageOf(err)}`)
    }
  }

  return (
    <div className="analysis-block">
      <div className="analysis-head">
        <span className="analysis-name" ref={nameRef}>
          <BlurField className="inline-input inline-text" label={label('name')} value={analysis.name} required
            maxLength={200} onSave={(name) => save({ name: name ?? analysis.name })} />
        </span>
        <label className="analysis-select">
          <span>Technique</span>
          <select aria-label={label('technique')} value={analysis.document_type ?? OTHER}
            onChange={(e) => void save({ document_type: e.target.value === OTHER ? null : e.target.value })}>
            {ANALYSIS_TYPES.map((t) => <option key={t.type} value={t.type}>{t.type}</option>)}
            {analysis.document_type && !knownType && <option value={analysis.document_type}>{analysis.document_type}</option>}
            <option value={OTHER}>{OTHER}</option>
          </select>
        </label>
        <label className="analysis-select">
          <span>Product</span>
          <select aria-label={label('product')} value={linked?.id ?? ''}
            onChange={(e) => void save({ component_id: e.target.value || null })}>
            <option value="">—</option>
            {products.map((c) => <option key={c.id} value={c.id}>{productLabel(c)}</option>)}
          </select>
        </label>
        <button type="button" className="link-button analysis-remove" style={DELETE_STYLE}
          title={`Remove analysis ${n}`} aria-label={`Remove analysis ${n}`} onClick={() => void handleRemove()}>
          <span aria-hidden="true">×</span>
        </button>
      </div>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <div className="analysis-fields">
        {fieldsOf(analysis.document_type).map(({ key, options, placeholder }) => (
          <label key={key}>
            <span>{key}</span>
            <SuggestField className="inline-input inline-text" label={label(key)} options={options}
              placeholder={placeholder} value={known.find(([k]) => k === key)?.[1]}
              onSave={(value) => saveParameter(key, value)} />
          </label>
        ))}
        <label className="analysis-other">
          <span>{known.length ? 'Other parameters' : 'Parameters'}</span>
          <BlurField className="inline-input inline-text" label={label('other parameters')}
            placeholder="Key: value, Key: value" value={composeParameters(rest)} onSave={saveRest} />
        </label>
      </div>
      <div className="analysis-result">
        <label>
          <span>Result type</span>
          <SuggestField className="inline-input inline-text" label={label('result type')} options={RESULT_TYPES}
            maxLength={100} value={analysis.result_type} onSave={(result_type) => save({ result_type })} />
        </label>
        <label className="analysis-result-text">
          <span>Result</span>
          <BlurField className="reference-field" label={label('result')} multiline rows={3}
            placeholder="Peaks, m/z, purity, observations…" value={analysis.result_value}
            onSave={(result_value) => save({ result_value })} />
        </label>
      </div>
    </div>
  )
}

/** Read-only block (signed experiment, trash, no permission) */
function AnalysisView({ analysis, components }: { analysis: Analysis; components: Row[] }) {
  const product = components.find((c) => c.id === analysis.component_id)
  const pairs = parseParameters(analysis.parameters)
  return (
    <div className="analysis-block">
      <div className="analysis-head">
        <strong>{analysis.name}</strong>
        <span className="badge badge-info">{analysis.document_type || OTHER}</span>
        {product && <span className="muted">Product: {productLabel(product)}</span>}
      </div>
      {pairs.length > 0 && (
        <dl className="analysis-params-view">
          {pairs.map(([key, value], i) => (
            <div key={`${key}-${i}`}>
              {key && <dt>{key}</dt>}
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {analysis.result_type && <div className="muted">{analysis.result_type}</div>}
      {analysis.result_value && <div className="pre-wrap">{analysis.result_value}</div>}
    </div>
  )
}

/** "+ Add Analysis ▾": the technique of the new block */
function AddAnalysisMenu({ onChoose }: { onChoose: (type: string) => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return undefined
    const closeOutside = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const closeOnEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('mousedown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  return (
    <div className="analysis-add rich-menu-anchor" ref={ref}>
      <button type="button" className="link-button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        + Add Analysis <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="rich-menu" role="menu">
          {[...ANALYSIS_TYPES.map((t) => t.type), OTHER].map((type) => (
            <button key={type} type="button" role="menuitem" className="rich-menu-item"
              onClick={() => { setOpen(false); onChoose(type) }}>{type}</button>
          ))}
        </div>
      )}
    </div>
  )
}

/** track: the page counts the saves on their way (Print and leaving the page wait for them) */
export default function AnalysisBlocks({ experimentId, analyses, components, locked, onSaved, onRemoved, track = (request) => request }: {
  experimentId: string
  analyses: Analysis[]
  components: Row[]
  locked: boolean
  onSaved: (key: 'analyses', row: Analysis) => void
  onRemoved: (key: 'analyses', id: string) => void
  track?: <T>(request: Promise<T>) => Promise<T>
}) {
  const [created, setCreated] = useState<string | null>(null) // id of the block just added: its name is selected
  const [error, setError] = useState<string | null>(null)

  function shown(row: Analysis) {
    onSaved('analyses', row)
    return row
  }

  async function add(type: string) {
    setError(null)
    try {
      const row = await addAnalysis(experimentId, {
        name: type === OTHER ? 'Analysis' : type,
        document_type: type === OTHER ? null : type,
      })
      shown(row)
      setCreated(row.id)
    } catch (err) {
      setError(`Not added: ${messageOf(err)}`)
    }
  }

  const empty = <p className="muted">No analytical data attached.</p>
  if (locked) {
    return analyses.length === 0 ? empty : (
      <div className="analysis-list">
        {analyses.map((a) => <AnalysisView key={a.id} analysis={a} components={components} />)}
      </div>
    )
  }

  return (
    <div>
      {analyses.length === 0 ? empty : (
        <div className="analysis-list">
          {analyses.map((a, idx) => (
            <AnalysisBlock key={a.id} analysis={a} index={idx} components={components} autoFocus={a.id === created}
              onSave={async (id, changes) => shown(await track(updateAnalysis(experimentId, id, changes)))}
              onRemove={async (id) => {
                await deleteAnalysis(experimentId, id)
                onRemoved('analyses', id)
              }} />
          ))}
        </div>
      )}
      {error && <p className="inline-error" role="alert">{error}</p>}
      <AddAnalysisMenu onChoose={(type) => void add(type)} />
    </div>
  )
}
