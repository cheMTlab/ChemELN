// Small pieces of the experiment page: section cards (abspace shared/SectionCard.jsx), toasts, structure images,
// hazard badges.
import { IconChevronDown, IconChevronLeft } from '@tabler/icons-react'
import { type ReactNode, useId, useState } from 'react'

import { notifyOk } from '../../../components/pickers'
import { SmilesImage } from '../../../components/SmilesImage'
import type { SpecialHazard } from './types'

/** Section card: title, actions on the right and a chevron that collapses it; the content stays mounted */
export function SectionCard({ title, actions, children, className, defaultOpen = true }: {
  title: string
  actions?: ReactNode
  children: ReactNode
  className?: string
  defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  const bodyId = useId()
  return (
    <section className={className ? `section-card ${className}` : 'section-card'} aria-label={title}>
      <div className="section-header">
        <h3>{title}</h3>
        <div className="section-actions">
          {open && actions}
          <button type="button" className="section-toggle" aria-expanded={open} aria-controls={bodyId}
            aria-label={open ? `Collapse ${title}` : `Expand ${title}`} onClick={() => setOpen(!open)}>
            {open ? <IconChevronDown size={16} /> : <IconChevronLeft size={16} />}
          </button>
        </div>
      </div>
      <div id={bodyId} hidden={!open}>{children}</div>
    </section>
  )
}

/** abspace's toast: a short confirmation (Mantine notification) */
export const showToast = (message: string) => notifyOk(message)

/** A structure drawn from its SMILES: thumb (list rows), natural (scheme tiles) */
export function StructureImage({ smiles, size = 'natural' }: { smiles: string; size?: 'thumb' | 'natural' | 'card' }) {
  const box = size === 'thumb' ? { width: 48, height: 36 } : size === 'card' ? { width: 190, height: 140 } : { width: 130, height: 96 }
  return <SmilesImage smiles={smiles} {...box} />
}

export const PICTOGRAM_LABELS: Record<string, string> = {
  GHS01: 'Explosive', GHS02: 'Flammable', GHS03: 'Oxidising', GHS04: 'Gas under pressure', GHS05: 'Corrosive',
  GHS06: 'Acute toxicity', GHS07: 'Harmful / irritant', GHS08: 'Health hazard', GHS09: 'Hazardous to the environment',
}

/** "GHS02 Flammable" badges, each once */
export function HazardBadges({ pictograms }: { pictograms: string[] }) {
  if (!pictograms.length) return null
  return (
    <p className="hazard-badges">
      {pictograms.map((code) => (
        <span key={code} className="badge badge-hazard" title={code}>{code} {PICTOGRAM_LABELS[code] ?? ''}</span>
      ))}
    </p>
  )
}

/** Special hazards (CMR…): "⚠ <label>", red when severe */
export function SpecialHazards({ items }: { items: SpecialHazard[] }) {
  return (
    <>
      {items.map((h) => (
        <span key={h.code} className={`badge ${h.severe ? 'badge-special' : 'badge-suspected'}`} title={h.code}>⚠ {h.label}</span>
      ))}
    </>
  )
}

/** A hidden error of a promise (React handlers ignore their result) */
export const quiet = (p: Promise<unknown> | undefined) => { p?.catch(() => {}) }

/** The message of an error, as abspace's err.message */
export { errorText as messageOf } from '../../../api/client'
