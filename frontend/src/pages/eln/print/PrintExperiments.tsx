/** Printing one or many experiments, short (two pages at most each) or long (everything).
 *
 * The printout is drawn in its own layer attached to <body>; while it is there, the print
 * stylesheet hides everything else on the page, so no app chrome ends up on paper. */
import { Button, Group, Loader, Modal, Progress, Stack, Text } from '@mantine/core'
import { useIsFetching } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

import { api } from '../../../api/client'
import type { Component, Experiment, ExperimentSummary, Notebook } from '../../../api/modules'
import type { Page } from '../../../api/types'
import { fmtDate, fmtDateTime } from '../../../components/pickers'
import { ReactionScheme } from '../../../components/SmilesImage'
import { siParagraph, useFormula } from '../Characterisation'
import { StatusDot } from '../status'
import { compoundNumbers, stepData, stepLabels } from '../Steps'
import { sig } from '../Stoichiometry'
import './print.css'

export type PrintMode = 'short' | 'long'
export type PrintJob = { mode: PrintMode; ids?: string[]; books?: string[] }

const ROLE: Record<string, string> = { reactant: 'Starting material', reagent: 'Reagent', catalyst: 'Catalyst', solvent: 'Solvent', product: 'Product' }

/** Fetch many things a few at a time, keeping their order. */
async function pool<T, R>(items: T[], fn: (x: T) => Promise<R>, onDone: () => void, width = 6): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i])
        onDone()
      }
    }),
  )
  return out
}

type Loaded = { book?: Notebook; exps: Experiment[] }[]

async function load(job: PrintJob, tick: (n: number, of: number) => void): Promise<Loaded> {
  const groups: { book?: Notebook; ids: string[] }[] = []
  if (job.books?.length) {
    for (const id of job.books) {
      const [book, list] = await Promise.all([
        api<Notebook>(`/api/notebooks/${id}/`),
        api<Page<ExperimentSummary>>(`/api/experiments/?notebook=${id}&page_size=1000`),
      ])
      groups.push({ book, ids: [...list.results].reverse().map((e) => e.id) }) // oldest first
    }
  } else groups.push({ ids: job.ids ?? [] })
  const all = groups.flatMap((g) => g.ids)
  let done = 0
  const exps = await pool(all, (id) => api<Experiment>(`/api/experiments/${id}/`), () => tick(++done, all.length))
  const byId = new Map(exps.map((e) => [e.id, e]))
  return groups.map((g) => ({ book: g.book, exps: g.ids.map((i) => byId.get(i)!).filter(Boolean) }))
}

export default function PrintExperiments({ job, onDone }: { job: PrintJob; onDone: () => void }) {
  const [data, setData] = useState<Loaded | null>(null)
  const [progress, setProgress] = useState({ n: 0, of: 0 })
  const [error, setError] = useState('')
  const fetching = useIsFetching() // structure drawings still on their way
  useEffect(() => {
    let live = true
    load(job, (n, of) => live && setProgress({ n, of }))
      .then((d) => live && setData(d))
      .catch(() => live && setError('Could not load the experiments to print.'))
    return () => { live = false }
  }, [job])
  useEffect(() => {
    document.body.classList.add('ct-printing')
    const after = () => onDone()
    window.addEventListener('afterprint', after)
    return () => {
      document.body.classList.remove('ct-printing')
      window.removeEventListener('afterprint', after)
    }
  }, [onDone])
  // Print once everything is drawn (structures come from the server): wait for quiet.
  const ready = !!data && fetching === 0
  useEffect(() => {
    if (!ready) return
    const t = window.setTimeout(() => window.print(), 400)
    return () => window.clearTimeout(t)
  }, [ready])
  const count = data?.reduce((s, g) => s + g.exps.length, 0) ?? 0
  return (
    <>
      <Modal opened onClose={onDone} title={job.mode === 'short' ? 'Print, short' : 'Print, full record'} centered>
        {error ? (
          <Text c="red" size="sm">{error}</Text>
        ) : (
          <Stack>
            <Group gap="sm"><Loader size="sm" /><Text size="sm">{data ? `Preparing ${count} experiment${count === 1 ? '' : 's'}…` : `Loading ${progress.n} of ${progress.of || '…'}`}</Text></Group>
            {progress.of > 0 && <Progress value={(100 * progress.n) / progress.of} />}
            <Text size="xs" c="dimmed">The print dialog opens by itself. Choose “Save as PDF” there to keep a file.</Text>
            <Group justify="flex-end">
              {ready && <Button variant="default" onClick={() => window.print()}>Open the print dialog again</Button>}
              <Button variant="subtle" onClick={onDone}>Close</Button>
            </Group>
          </Stack>
        )}
      </Modal>
      {data && createPortal(
        <div className={`ct-print-root ct-pr-${job.mode}`}>
          {data.map((g, i) =>
            g.book ? (
              <section key={g.book.id} className="ct-pr-book">
                <div className="ct-pr-cover">
                  <h1>{g.book.title}</h1>
                  <p>Lab book <span className="ct-pr-code">{g.book.prefix}</span> · {g.book.owner_name} · {g.book.group_name}{g.book.is_active ? '' : ' · archived'}</p>
                  <p className="ct-pr-small">{g.exps.length} entries · printed {new Date().toLocaleString()}</p>
                  {g.book.description && <p>{g.book.description}</p>}
                </div>
                {g.exps.map((e) => <PrintedExperiment key={e.id} e={e} mode={job.mode} />)}
              </section>
            ) : (
              <div key={i}>{g.exps.map((e) => <PrintedExperiment key={e.id} e={e} mode={job.mode} />)}</div>
            ),
          )}
        </div>,
        document.body,
      )}
    </>
  )
}

const amount = (c: Component) =>
  [c.mass_mg ? `${sig(c.mass_mg, 3)} mg` : '', c.volume_ml ? `${sig(c.volume_ml, 3)} mL` : ''].filter(Boolean).join(', ')

/** One experiment. Short: the essentials (scheme, amounts, procedure, yield, conclusion);
 * long: the full record, characterisation, files, comments and signatures included. */
export function PrintedExperiment({ e, mode }: { e: Experiment; mode: PrintMode }) {
  const long = mode === 'long'
  const nSteps = 1 + (e.steps?.length ?? 0)
  const numbers = compoundNumbers(e)
  const products = e.components.filter((c) => c.role === 'product')
  return (
    <article className="ct-pr-exp">
      <header className="ct-pr-head">
        <h1><span className="ct-pr-code">{e.code}</span> · {e.title || 'Untitled experiment'}</h1>
        <div className="ct-pr-meta">
          <StatusDot e={e} size="xs" />
          <span>{e.owner_name}</span>
          <span>{e.group_name}</span>
          {e.project_name && <span>Project: {e.project_name}</span>}
          {e.notebook_title && <span>Lab book: {e.notebook_title}</span>}
          <span>Created {fmtDate(e.created_at)}</span>
          {e.started_on && <span>Started {fmtDate(e.started_on)}</span>}
          {e.completed_on && <span>Completed {fmtDate(e.completed_on)}</span>}
          {e.reaction_type && <span>{e.reaction_type}</span>}
          {e.rating ? <span>Outcome {'★'.repeat(e.rating)}{'☆'.repeat(5 - e.rating)}</span> : null}
        </div>
      </header>
      {long && e.aim && (<><h2>Aim</h2><p>{e.aim}</p></>)}
      {Array.from({ length: nSteps }, (_, i) => i + 1).map((n) => {
        const d = stepData(e, n)
        const l = stepLabels(e, n)
        const rows = e.components.filter((c) => c.step === n && c.role !== 'product')
        const cond = [d.solvent && `Solvent: ${d.solvent}`, d.temperature, d.duration, d.atmosphere].filter(Boolean).join(' · ')
        return (
          <section key={n}>
            <h2>{nSteps === 1 ? 'Reaction' : `Step ${n}${d.title ? `: ${d.title}` : ''}`}</h2>
            {d.reaction_smiles && (
              <div className="ct-pr-scheme"><ReactionScheme smiles={d.reaction_smiles} names={l.names} numbers={numbers} above={l.above} below={l.below} /></div>
            )}
            {cond && <p className="ct-pr-small">{cond}</p>}
            {rows.length > 0 && (
              <table>
                <thead>
                  <tr>
                    {long && <th>Role</th>}
                    <th>Compound</th>
                    {long && <th className="ct-pr-num">MW</th>}
                    <th className="ct-pr-num">equiv</th>
                    <th className="ct-pr-num">mmol</th>
                    <th className="ct-pr-num">Amount</th>
                    {long && <th>Used</th>}
                    {long && <th>Bottle</th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((c) => (
                    <tr key={c.id}>
                      {long && <td>{ROLE[c.role] ?? c.role}</td>}
                      <td>{c.name}{c.is_limiting ? ' (limiting)' : ''}{c.molarity ? `, ${sig(c.molarity, 3)} M` : ''}</td>
                      {long && <td className="ct-pr-num">{sig(c.mw, 5)}</td>}
                      <td className="ct-pr-num">{c.role === 'solvent' ? '' : sig(c.equivalents, 3)}</td>
                      <td className="ct-pr-num">{sig(c.mmol, 3)}</td>
                      <td className="ct-pr-num">{amount(c)}</td>
                      {long && <td>{[c.used_mass_mg ? `${sig(c.used_mass_mg, 3)} mg` : '', c.used_volume_ml ? `${sig(c.used_volume_ml, 3)} mL` : '', c.addition].filter(Boolean).join(', ')}</td>}
                      {long && <td>{c.container_barcode}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {d.procedure && (<><h3>Procedure</h3><p className="ct-pr-clip">{d.procedure}</p></>)}
          </section>
        )
      })}
      {long && e.observations && (<><h2>Observations</h2><p>{e.observations}</p></>)}
      {long && e.workup && (<><h2>Work-up</h2><p>{e.workup}</p></>)}
      {products.length > 0 && (
        <>
          <h2>Product{products.length > 1 ? 's' : ''}</h2>
          <table>
            <thead>
              <tr><th>Product</th><th className="ct-pr-num">Theoretical</th><th className="ct-pr-num">Isolated</th>{long && <th className="ct-pr-num">Purity</th>}<th className="ct-pr-num">Yield</th>{long && <th>In inventory</th>}</tr>
            </thead>
            <tbody>
              {products.map((c) => (
                <tr key={c.id}>
                  <td>{c.smiles && numbers[c.smiles] ? <b>{numbers[c.smiles]} </b> : null}{c.name}{nSteps > 1 ? ` (step ${c.step})` : ''}</td>
                  <td className="ct-pr-num">{c.mass_mg ? `${sig(c.mass_mg, 3)} mg` : ''}</td>
                  <td className="ct-pr-num">{c.actual_mass_mg ? `${sig(c.actual_mass_mg, 3)} mg` : ''}</td>
                  {long && <td className="ct-pr-num">{c.product_purity ? `${sig(c.product_purity, 3)} %` : ''}</td>}
                  <td className="ct-pr-num ct-pr-yield">{c.yield_percent !== null ? `${Math.round(c.yield_percent)} %` : ''}</td>
                  {long && <td>{c.registered_barcode}</td>}
                </tr>
              ))}
            </tbody>
          </table>
          {long && products.map((c) => <ProductSI key={c.id} p={c} number={c.smiles ? numbers[c.smiles] : undefined} />)}
        </>
      )}
      {e.conclusion && (<><h2>Conclusion</h2><p className="ct-pr-clip">{e.conclusion}</p></>)}
      {long && e.literature?.length > 0 && (
        <><h2>Literature</h2>{e.literature.map((r, i) => <p key={i}>{[r.citation, r.doi, r.note].filter(Boolean).join(' · ')}</p>)}</>
      )}
      {long && e.attachments.length > 0 && (
        <>
          <h2>Files</h2>
          <table>
            <thead><tr><th>File</th><th>Kind</th><th>SHA-256</th></tr></thead>
            <tbody>{e.attachments.map((a) => <tr key={a.id}><td>{a.name}</td><td>{a.kind}</td><td className="ct-pr-hash">{a.sha256 || a.link}</td></tr>)}</tbody>
          </table>
        </>
      )}
      {long && e.comments.length > 0 && (
        <><h2>Comments and addenda</h2>{e.comments.map((c) => <p key={c.id}><b>{c.is_addendum ? 'Addendum' : 'Comment'}</b>, {c.author_name}, {fmtDateTime(c.created_at)}: {c.text}</p>)}</>
      )}
      <h2>Signatures</h2>
      {e.signatures.length ? (
        e.signatures.map((s) => (
          <div key={s.id}>
            <p>{s.kind === 'sign' ? 'Signed' : 'Witnessed'} by {s.user_name}, {fmtDateTime(s.created_at)}{s.meaning ? `. ${s.meaning}` : ''}</p>
            {long && <p className="ct-pr-hash">Content hash {s.content_hash} · ledger hash {s.hash}</p>}
          </div>
        ))
      ) : (
        <p className="ct-pr-small">Not signed yet.</p>
      )}
    </article>
  )
}

function ProductSI({ p, number }: { p: Component; number?: number }) {
  const formula = useFormula(p.smiles)
  const c = p.characterization ?? {}
  if (!Object.keys(c).length) return null
  const si = siParagraph(p, c, formula, number)
  return (
    <>
      <h3>Characterisation: {p.name}</h3>
      <p>{si.text}</p>
    </>
  )
}
