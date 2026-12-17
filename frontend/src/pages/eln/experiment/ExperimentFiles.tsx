// Images and Attached files of an experiment (port of abspace ExperimentFiles.jsx + shared/UploadZone.jsx), on
// ChemELN's attachments (multipart upload, 20 MB). ChemELN: spectra (JCAMP-DX, CSV) open in the spectrum viewer;
// files linked from an instrument (not uploaded here) cannot be removed.
import { Modal as MantineModal } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'

import type { Attachment } from '../../../api/modules'
import SpectrumViewer, { isSpectrumFile } from '../../../components/SpectrumViewer'
import { formatDateTime } from '../../../eln/format'
import { ApiError } from '../../../api/client'
import { attachmentImageUrl, deleteAttachment, isUploaded, uploadAttachment } from './api'
import { messageOf, SectionCard } from './ui'

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

type Saved = (key: 'attachments', att: Attachment) => void
type Removed = (key: 'attachments', id: string) => void

export function formatSize(bytes: number | null | undefined): string | null {
  if (bytes == null) return null
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')

/** A file dropped next to a zone is not opened by the browser in place of the page */
function useRefuseStrayDrops() {
  useEffect(() => {
    function refuse(e: DragEvent) {
      if (e.defaultPrevented || !hasFiles(e)) return
      e.preventDefault()
      if (e.type === 'dragover' && e.dataTransfer) e.dataTransfer.dropEffect = 'none'
    }
    document.addEventListener('dragover', refuse)
    document.addEventListener('drop', refuse)
    return () => {
      document.removeEventListener('dragover', refuse)
      document.removeEventListener('drop', refuse)
    }
  }, [])
}

export function UploadZone({ label, accept, multiple = true, busy = false, busyText = 'Uploading…', onFiles }: {
  label: string
  accept?: string
  multiple?: boolean
  busy?: boolean
  busyText?: string
  onFiles: (files: File[]) => void
}) {
  const [dragging, setDragging] = useState(false)
  useRefuseStrayDrops()
  const take = (list: FileList | null | undefined) => {
    const files = [...(list ?? [])]
    if (files.length > 0) onFiles(multiple ? files : files.slice(0, 1))
  }
  return (
    <label className={`upload-zone${dragging ? ' dragging' : ''}${busy ? ' busy' : ''}`}
      onDragOver={(e) => { e.preventDefault(); if (!dragging) setDragging(true) }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false) }}
      onDrop={(e) => { e.preventDefault(); setDragging(false); take(e.dataTransfer?.files) }}>
      <input type="file" className="visually-hidden" accept={accept} multiple={multiple}
        onChange={(e) => { take(e.target.files); e.target.value = '' }} />
      <span aria-live="polite">{busy ? busyText : label}</span>
    </label>
  )
}

/** One file at a time; files added meanwhile join the queue */
function useUploads(experimentId: string, kind: 'image' | 'file', onSaved: Saved, onBusyChange?: (busy: boolean) => void) {
  const [progress, setProgress] = useState<string | null>(null)
  const [errors, setErrors] = useState<string[]>([])
  const queue = useRef<File[]>([])
  const running = useRef(false)
  const current = useRef<{ name: string; done: number } | null>(null)
  const gone = useRef(false)
  const busyChange = useRef(onBusyChange)
  busyChange.current = onBusyChange

  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      if (running.current) busyChange.current?.(false)
    }
  }, [])

  function showProgress() {
    if (!current.current) return
    const { name, done } = current.current
    const total = done + queue.current.length
    setProgress(total > 1 ? `Uploading ${name} (${done} of ${total})…` : `Uploading ${name}…`)
  }

  async function upload(files: File[]) {
    queue.current.push(...files)
    if (running.current) {
      showProgress()
      return
    }
    running.current = true
    busyChange.current?.(true)
    const problems: string[] = []
    let done = 0
    setErrors([])
    while (queue.current.length > 0 && !gone.current) {
      const file = queue.current.shift()!
      done += 1
      if (file.size > MAX_UPLOAD_BYTES) {
        problems.push(`${file.name}: larger than 20 MB`)
        continue
      }
      if (kind === 'image' && file.type && !IMAGE_TYPES.includes(file.type)) {
        problems.push(`${file.name}: only PNG, JPEG, GIF and WebP images (other files go in Attached files)`)
        continue
      }
      current.current = { name: file.name, done }
      showProgress()
      try {
        const saved = await uploadAttachment(experimentId, file, file.name, kind === 'image' ? 'Photo' : guessKind(file.name))
        if (!gone.current) onSaved('attachments', saved)
      } catch (err) {
        problems.push(`${file.name}: ${messageOf(err)}`)
      }
    }
    queue.current = []
    current.current = null
    running.current = false
    if (gone.current) return
    busyChange.current?.(false)
    setProgress(null)
    setErrors(problems)
  }
  return { upload, progress, errors }
}

/** ChemELN's attachment kind from the file name (NMR, MS, IR…), else Other */
function guessKind(name: string) {
  const n = name.toLowerCase()
  if (/nmr|\.fid|\.mnova/.test(n)) return 'NMR'
  if (/\bms\b|hrms|\.mzml/.test(n)) return 'MS'
  if (/\bir\b|ftir/.test(n)) return 'IR'
  if (/hplc/.test(n)) return 'HPLC'
  if (/\bgc\b/.test(n)) return 'GC'
  return 'Other'
}

function Problems({ errors }: { errors: string[] }) {
  if (!errors.length) return null
  return (
    <div className="error" role="alert">
      {errors.length === 1 ? errors[0] : <ul>{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
    </div>
  )
}

function provenance(att: Attachment) {
  if (!isUploaded(att)) return att.link ? `Folder: ${att.link}` : ''
  return `Uploaded${att.uploaded_by_name ? ` by ${att.uploaded_by_name}` : ''} on ${formatDateTime(att.created_at)} · ${formatSize(att.size)}`
}

function RemoveButton({ att, onRemoved, onError }: { att: Attachment; onRemoved: Removed; onError: (m: string | null) => void }) {
  const [removing, setRemoving] = useState(false)
  async function handleRemove() {
    if (removing || !window.confirm(`Remove "${att.name}" from the experiment?`)) return
    onError(null)
    setRemoving(true)
    try {
      await deleteAttachment(att.id)
      onRemoved('attachments', att.id)
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) onRemoved('attachments', att.id)
      else {
        setRemoving(false)
        onError(`${att.name} not removed: ${messageOf(err)}`)
      }
    }
  }
  return (
    <button type="button" className="link-button" style={{ color: '#ab091e' }} title={`Remove ${att.name}`} aria-label={`Remove ${att.name}`}
      disabled={removing} onClick={() => void handleRemove()}>
      <span aria-hidden="true">×</span>
    </button>
  )
}

export function ImagesSection({ experimentId, images, locked, defaultOpen = true, onSaved, onRemoved, onBusyChange }: {
  experimentId: string
  images: Attachment[]
  locked: boolean
  defaultOpen?: boolean
  onSaved: Saved
  onRemoved: Removed
  onBusyChange?: (busy: boolean) => void
}) {
  const { upload, progress, errors } = useUploads(experimentId, 'image', onSaved, onBusyChange)
  const [error, setError] = useState<string | null>(null)
  if (locked && images.length === 0) return null
  return (
    <SectionCard title="Images" defaultOpen={defaultOpen}>
      {images.length > 0 && (
        <ul className="image-grid">
          {images.map((att) => (
            <li key={att.id} title={provenance(att)}>
              <a href={attachmentImageUrl(att.id)} target="_blank" rel="noreferrer">
                <img src={attachmentImageUrl(att.id, 'thumb')} alt={att.name} loading="lazy" />
              </a>
              <span className="image-caption">{att.name}</span>
              {!locked && isUploaded(att) && <RemoveButton att={att} onRemoved={onRemoved} onError={setError} />}
            </li>
          ))}
        </ul>
      )}
      {!locked && (
        <UploadZone label="Add analysis images or drag images here to upload them to the experiment" accept={IMAGE_TYPES.join(',')}
          busy={Boolean(progress)} busyText={progress ?? undefined} onFiles={(files) => void upload(files)} />
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <Problems errors={errors} />
    </SectionCard>
  )
}

export function AttachedFilesSection({ experimentId, files, locked, defaultOpen = true, onSaved, onRemoved, onBusyChange }: {
  experimentId: string
  files: Attachment[]
  locked: boolean
  defaultOpen?: boolean
  onSaved: Saved
  onRemoved: Removed
  onBusyChange?: (busy: boolean) => void
}) {
  const { upload, progress, errors } = useUploads(experimentId, 'file', onSaved, onBusyChange)
  const [error, setError] = useState<string | null>(null)
  const [viewing, setViewing] = useState<Attachment | null>(null)
  return (
    <SectionCard title={`Attached files (${files.length})`} defaultOpen={defaultOpen}>
      {files.length > 0 && (
        <ul className="attachment-list">
          {files.map((att) => (
            <li key={att.id} title={provenance(att)}>
              <span aria-hidden="true">{/\.pdf$/i.test(att.name) ? '📄' : /\.cdx(ml)?$/i.test(att.name) ? '🧪' : '📎'}</span>{' '}
              <strong>{att.name}</strong>
              {att.kind && <span className="badge badge-info">{att.kind}</span>}
              {isUploaded(att) && <span className="muted"> {formatSize(att.size)}</span>}
              {!isUploaded(att) && att.link && <span className="mono" style={{ fontSize: '0.75rem' }}> Folder: {att.link}</span>}{' '}
              {att.file && (
                <a href={att.file} target="_blank" rel="noreferrer">
                  Open / Download ↗<span className="visually-hidden"> {att.name}</span>
                </a>
              )}
              {isSpectrumFile(att.name) && (
                <> {' · '}<button type="button" className="link-button" onClick={() => setViewing(att)}>View spectrum</button></>
              )}
              {!locked && isUploaded(att) && <> {' '}<RemoveButton att={att} onRemoved={onRemoved} onError={setError} /></>}
            </li>
          ))}
        </ul>
      )}
      {locked ? (files.length === 0 && <p className="muted">No files attached to the experiment.</p>) : (
        <UploadZone label="Drop files here or click to select" busy={Boolean(progress)} busyText={progress ?? undefined}
          onFiles={(list) => void upload(list)} />
      )}
      {!locked && <p className="muted" style={{ fontSize: '0.8rem' }}>Files from instruments named with the experiment code arrive here automatically.</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <Problems errors={errors} />
      <MantineModal opened={!!viewing} onClose={() => setViewing(null)} size="xl" title={viewing?.name}>
        {viewing && <SpectrumViewer attachmentId={viewing.id} />}
      </MantineModal>
    </SectionCard>
  )
}
