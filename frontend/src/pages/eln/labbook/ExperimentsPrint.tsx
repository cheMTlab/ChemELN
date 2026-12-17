// /eln/print?ids=…&mode=short|full (Generate PDF from the dashboard, Print from the experiment): the experiments as
// read-only records, one per page, then the browser's print dialog, which also saves them as PDF (port of abspace
// ExperimentsPrint.jsx). Short: two pages at most each (scheme, tables, procedure, products); full: the whole record
// with analyses and signatures. "Download PDF" asks the server for the full record as one file.
import { type ReactNode, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'

import type { Experiment } from '../../../api/modules'
import { ReactionScheme } from '../../../components/SmilesImage'
import { formatDate, formatNumber, isBlank, withUnit } from '../../../eln/format'
import { statusLabel } from '../../../eln/labels'
import { isExperimentId } from '../../../eln/views'
import { downloadPdf } from '../print/pdf'
import { getExperiment, messageOf } from './api'

export const PRINT_MAX = 50 // experiments in one print
const PRINT_WAIT_MS = 5000 // images not loaded by then are printed as they are

export type PrintMode = 'short' | 'full'

export function printUrl(ids: string[], mode: PrintMode = 'full') {
  return `/eln/print?ids=${ids.slice(0, PRINT_MAX).join(',')}${mode === 'short' ? '&mode=short' : ''}`
}

/** The ids of the address: experiment ids only, each once, at most PRINT_MAX */
export function printIds(value: string | null): string[] {
  return [...new Set((value ?? '').split(',').map((s) => s.trim()).filter(isExperimentId))].slice(0, PRINT_MAX)
}

const text = (value: unknown) => (isBlank(value) ? '—' : String(value))
const IMAGE = /\.(png|jpe?g|gif|webp)$/i

function Rows({ title, head, rows }: { title: string; head: string[]; rows: ReactNode[][] }) {
  if (!rows.length) return null
  return (
    <>
      {title && <h4>{title}</h4>}
      <table className="table record-table">
        <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((cells, i) => <tr key={i}>{cells.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
      </table>
    </>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="record-section">
      <h3>{title}</h3>
      {children}
    </section>
  )
}

// Rows of the detail read loosely: the stoichiometry may come with abspace's fields (mass_value…) or ChemELN's (mass_mg…)
type Row = Record<string, unknown>
const num = (row: Row, ...keys: string[]) => {
  for (const key of keys) if (row[key] != null && row[key] !== '') return row[key]
  return null
}
const amount = (row: Row, valueKey: string, unitKey: string, fallback: string, fallbackUnit: string) =>
  row[valueKey] != null ? withUnit(row[valueKey], row[unitKey] as string) : withUnit(row[fallback], fallbackUnit)

// One experiment as it is saved, without anything to click: what goes on paper
export function ExperimentRecord({ exp, mode = 'full' }: { exp: Experiment; mode?: PrintMode }) {
  const full = mode === 'full'
  const loose = exp as unknown as Record<string, unknown>
  const analyses = full ? ((loose.analyses as Row[] | undefined) ?? []) : []
  const components = (exp.components ?? []) as unknown as Row[]
  const solvents = (loose.solvents as Row[] | undefined) ?? []
  const conditions = (loose.conditions as Row[] | undefined) ?? []
  const reactants = components.filter((c) => c.role !== 'product')
  const products = components.filter((c) => c.role === 'product')
  const images = (exp.attachments ?? []).filter((a) => IMAGE.test(a.name))
  const files = (exp.attachments ?? []).filter((a) => !IMAGE.test(a.name))
  const html = (value: string | undefined | null) => value ? <div className="rich-text" dangerouslySetInnerHTML={{ __html: value }} /> : null
  return (
    <article className={full ? 'experiment-record' : 'experiment-record record-short'} aria-label={exp.code}>
      <header>
        <h2>
          {exp.code} <span className="muted">{exp.notebook_code}</span>{' '}
          <span className={`badge badge-status-${exp.status}`}>{statusLabel(exp.status)}</span>
          {exp.is_final && <span className="badge badge-final">Final</span>}
        </h2>
        <dl className="record-fields">
          <dt>Title:</dt><dd>{text(exp.title)}</dd>
          {exp.goal && <><dt>Goal:</dt><dd>{exp.goal}</dd></>}
          <dt>Project:</dt><dd>{text(exp.project_name)}</dd>
          <dt>Type:</dt><dd>{text(exp.experiment_type)}</dd>
          <dt>Author:</dt><dd>{text(exp.created_by_name || exp.owner_name)}</dd>
          <dt>Started on:</dt><dd>{formatDate(exp.started_on) ?? '—'}</dd>
          {exp.finished_on && <><dt>Finished on:</dt><dd>{formatDate(exp.finished_on)}</dd></>}
          {exp.short_note && <><dt>Note:</dt><dd>{exp.short_note}</dd></>}
        </dl>
        {exp.signed && (
          <p className="signature">Signed by <strong>{exp.signed_by_name || '—'}</strong>
            {exp.signed_at && <> on {formatDate(exp.signed_at)}</>}</p>
        )}
        {exp.counter_signed && (
          <p className="signature">Countersigned by <strong>{exp.counter_signed_by || '—'}</strong>
            {exp.counter_signed_at && <> on {formatDate(exp.counter_signed_at)}</>}</p>
        )}
      </header>

      {exp.reaction_smiles && (
        <Section title="Scheme">
          <div className="record-scheme" role="img" aria-label={`Reaction scheme of ${exp.code}`}>
            <ReactionScheme smiles={exp.reaction_smiles} above={exp.scheme_above_text || undefined} below={exp.scheme_below_text || undefined} />
          </div>
        </Section>
      )}

      {(components.length > 0 || solvents.length > 0 || conditions.length > 0) && (
        <Section title="Tables">
          <Rows title="Reactants and Substrates" head={['Step', 'Name', 'Role', 'MW', 'Equiv', 'mmol', 'Mass', 'Volume']}
            rows={reactants.map((c) => [String(c.step ?? 1), String(c.name ?? ''),
              c.is_substrate || c.is_limiting ? `${c.role} (limiting)` : String(c.role ?? ''),
              formatNumber(num(c, 'molecular_weight', 'mw')) ?? '—', formatNumber(c.equivalents) ?? '—',
              formatNumber(num(c, 'mmol_value', 'mmol')) ?? '—',
              amount(c, 'mass_value', 'mass_unit', 'mass_mg', 'mg'), amount(c, 'volume_value', 'volume_unit', 'volume_ml', 'mL')])} />
          <Rows title="Solvents" head={['Step', 'Name', 'Volume', 'Ratio', 'Concentration']}
            rows={solvents.map((s) => [String(s.step ?? 1), String(s.name ?? ''),
              (s.volume_text as string) || withUnit(s.volume_value, s.volume_unit as string), text(s.ratio),
              s.concentration_value == null ? text(s.concentration) : withUnit(s.concentration_value, (s.concentration_unit as string) || 'M')])} />
          <Rows title="Reaction Conditions" head={['Step', 'Event', 'Temperature', 'Time', 'Source', 'Others']}
            rows={conditions.map((c) => [String(c.step ?? 1), text(c.event), text(c.temperature), text(c.duration),
              text(c.heat_cooling_source), text(c.info)])} />
          <Rows title="Products and Yield" head={['Step', 'Name', 'MW', 'mmol', 'Mass obtained', 'Yield']}
            rows={products.map((c) => [String(c.step ?? 1), String(c.name ?? ''), formatNumber(num(c, 'molecular_weight', 'mw')) ?? '—',
              formatNumber(num(c, 'mmol_value', 'mmol')) ?? '—', amount(c, 'actual_mass_value', 'actual_mass_unit', 'actual_mass_mg', 'mg'),
              c.yield_percent == null ? '—' : `${formatNumber(c.yield_percent, 1)} %`])} />
        </Section>
      )}

      {(full
        ? ([['Procedure', exp.procedure], ['Notes / Observations', exp.notes ?? exp.observations], ['Reference', exp.reference]] as const)
        : ([['Procedure', exp.procedure]] as const)
      ).map(([title, value]) => (
        value ? <Section key={title} title={title}>{html(value)}</Section> : null
      ))}

      {analyses.length > 0 && (
        <Section title="Analyses">
          <Rows title="" head={['Analysis', 'Type', 'Parameters', 'Result']}
            rows={analyses.map((a) => [text(a.name), text(a.document_type), text(a.parameters),
              [a.result_type, a.result_value].filter(Boolean).join(': ') || '—'])} />
        </Section>
      )}

      {full && images.length > 0 && (
        <Section title="Images">
          <div className="record-images">
            {images.map((img) => (
              <figure key={img.id}>
                <img src={`/api/attachments/${img.id}/image/?size=thumb`} alt={img.name} />
                <figcaption>{img.name}</figcaption>
              </figure>
            ))}
          </div>
        </Section>
      )}

      {full && files.length > 0 && (
        <Section title="Attached files">
          <ul>{files.map((f) => <li key={f.id}>{f.name}</li>)}</ul>
        </Section>
      )}

      {full && (exp.signatures ?? []).length > 0 && (
        <Section title="Signatures">
          <ul>
            {exp.signatures.map((sig) => (
              <li key={sig.id}>
                {sig.kind === 'sign' ? 'Signed' : 'Countersigned'} by {sig.user_name}, {formatDate(sig.created_at)}
                {sig.meaning ? `. ${sig.meaning}` : ''} <span className="muted">(content hash {sig.content_hash})</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </article>
  )
}

type PrintRecord = { id: string; exp?: Experiment; error?: string; aborted?: boolean }

export default function ExperimentsPrint() {
  const [params] = useSearchParams()
  const ids = printIds(params.get('ids'))
  const mode: PrintMode = params.get('mode') === 'short' ? 'short' : 'full'
  const key = ids.join(',')
  const [pdfBusy, setPdfBusy] = useState(false)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const [records, setRecords] = useState<PrintRecord[] | null>(null) // in the order asked
  const [printed, setPrinted] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setRecords(null)
    setPrinted(false)
    Promise.all(key.split(',').filter(Boolean).map((id) => getExperiment(id, { signal: controller.signal })
      .then((exp): PrintRecord => ({ id, exp }))
      .catch((err): PrintRecord => ({ id, error: messageOf(err), aborted: controller.signal.aborted }))))
      .then((result) => {
        if (!result.some((r) => r.aborted)) setRecords(result)
      })
    return () => controller.abort()
  }, [key])

  // Everything loaded: the images too (at most PRINT_WAIT_MS), then the print dialog, once
  useEffect(() => {
    if (!records || printed || !records.some((r) => r.exp)) return undefined
    let cancelled = false
    const pending = [...document.querySelectorAll<HTMLImageElement>('.experiment-record img')].filter((img) => !img.complete)
      .map((img) => new Promise((resolve) => {
        img.addEventListener('load', resolve, { once: true })
        img.addEventListener('error', resolve, { once: true })
      }))
    const late = new Promise((resolve) => { setTimeout(resolve, PRINT_WAIT_MS) })
    Promise.race([Promise.all(pending), late]).then(() => {
      if (cancelled) return
      setPrinted(true)
      window.print()
    })
    return () => { cancelled = true }
  }, [records, printed])

  const failed = (records ?? []).filter((r) => r.error)
  return (
    <div className="experiments-print">
      <div className="button-row no-print">
        <Link to="/eln" className="link-button">← Back to the dashboard</Link>
        <button type="button" className="btn-secondary" onClick={() => window.print()} disabled={!records}>
          Print / PDF
        </button>
        <button type="button" className="btn-secondary" disabled={!ids.length || pdfBusy}
          title="The full record of each experiment as one PDF file made by the server"
          onClick={() => {
            setPdfBusy(true)
            setPdfError(null)
            downloadPdf('experiments', ids).catch((err) => setPdfError(messageOf(err))).finally(() => setPdfBusy(false))
          }}>
          {pdfBusy ? 'Making the PDF…' : 'Download PDF (full record)'}
        </button>
        <span className="muted">{mode === 'short' ? 'Short: two pages at most each' : 'Full record'}</span>
      </div>
      {!ids.length && <p>No experiments chosen.</p>}
      {ids.length > 0 && !records && <p className="status">Preparing {ids.length} experiments…</p>}
      {pdfError && <p className="error no-print" role="alert">PDF not made: {pdfError}</p>}
      {failed.length > 0 && (
        <p className="error no-print" role="alert">
          Not included: {failed.map((r) => `#${r.id} (${r.error})`).join(', ')}
        </p>
      )}
      {(records ?? []).filter((r) => r.exp).map((r) => <ExperimentRecord key={r.id} exp={r.exp!} mode={mode} />)}
    </div>
  )
}
