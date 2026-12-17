// Phone and tablet: photos into the experiment's Images (port of abspace PhotoUploader.jsx + shared/photo.js):
// prepared (EXIF orientation, long side ≤ 2560 px, JPEG when needed), sent one at a time with progress.
import { useEffect, useRef, useState } from 'react'

import { getCookie } from '../../../api/client'
import type { Attachment } from '../../../api/modules'
import { formatSize } from './ExperimentFiles'
import { getExperiment, isImage, isUploaded } from './api'

export const MAX_PHOTO_SIDE = 2560
const ACCEPTED = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024
const UPLOAD_IDLE_MS = 30000

type Decoded = { width: number; height: number; close?: () => void; revoke?: () => void } & CanvasImageSource

async function decodeImage(file: Blob): Promise<Decoded> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' }) as unknown as Decoded
    } catch {
      // the <img> way below
    }
  }
  const url = URL.createObjectURL(file)
  const img = new Image() as HTMLImageElement & { revoke?: () => void }
  img.src = url
  try {
    await img.decode()
  } catch (err) {
    URL.revokeObjectURL(url)
    throw err
  }
  img.revoke = () => URL.revokeObjectURL(url)
  return img as unknown as Decoded
}

const jpegName = (name: string) => `${(name || 'photo').replace(/\.[^./\\]+$/, '') || 'photo'}.jpg`

export async function preparePhoto(file: File) {
  let image: Decoded
  try {
    image = await decodeImage(file)
  } catch {
    throw new Error('this browser cannot read the photo (a HEIC photo?): set the camera to "Most compatible" (JPEG) or choose another photo')
  }
  try {
    const { width, height } = image
    const long = Math.max(width, height)
    if (ACCEPTED.includes(file.type) && long <= MAX_PHOTO_SIDE && file.size <= MAX_UPLOAD_BYTES) {
      return { blob: file as Blob, name: file.name || 'photo', width, height }
    }
    const scale = Math.min(1, MAX_PHOTO_SIDE / long)
    const size = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
    const canvas = document.createElement('canvas')
    canvas.width = size.width
    canvas.height = size.height
    canvas.getContext('2d')?.drawImage(image, 0, 0, size.width, size.height)
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('the photo could not be converted'))), 'image/jpeg', 0.85))
    return { blob, name: jpegName(file.name), ...size }
  } finally {
    image.close?.()
    image.revoke?.()
  }
}

class UploadError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

/** XHR multipart upload with progress; status 0 = the network, not the server */
function uploadWithProgress(experimentId: string, blob: Blob, name: string, onProgress: (f: number) => void): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const form = new FormData()
    form.append('experiment', experimentId)
    form.append('file', blob, name)
    form.append('kind', 'Photo')
    let idle: ReturnType<typeof setTimeout> | undefined
    const watch = () => {
      clearTimeout(idle)
      idle = setTimeout(() => { xhr.abort(); reject(new UploadError('no progress for 30 s: the connection stalled', 0)) }, UPLOAD_IDLE_MS)
    }
    xhr.open('POST', '/api/attachments/')
    xhr.setRequestHeader('Accept', 'application/json')
    const token = getCookie('csrftoken')
    if (token) xhr.setRequestHeader('X-CSRFToken', token)
    xhr.upload.onprogress = (e) => { watch(); if (e.lengthComputable) onProgress(e.loaded / e.total) }
    xhr.onerror = () => { clearTimeout(idle); reject(new UploadError('Backend unreachable. Check the connection or that the server is running.', 0)) }
    xhr.onload = () => {
      clearTimeout(idle)
      let body: unknown = null
      try { body = JSON.parse(xhr.responseText) } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) {
        if (body && typeof body === 'object') resolve(body as Attachment)
        else reject(new UploadError('unexpected answer from the network (not the server)', 0))
      } else {
        const detail = (body as { detail?: string; file?: string[] } | null)
        reject(new UploadError(detail?.detail ?? detail?.file?.join(' ') ?? `Request failed (error ${xhr.status})`, xhr.status))
      }
    }
    watch()
    xhr.send(form)
  })
}

interface Item {
  key: number
  name: string
  file: File
  status: 'preparing' | 'ready' | 'queued' | 'uploading' | 'failed' | 'error'
  preview?: string
  blob?: Blob
  width?: number
  height?: number
  progress?: number
  error?: string
  lost?: boolean
}

export default function PhotoUploader({ experimentId, imageIds, onSaved, onBusyChange }: {
  experimentId: string
  imageIds: string[]
  onSaved: (key: 'attachments', att: Attachment) => void
  onBusyChange?: (busy: boolean) => void
}) {
  const [items, setItems] = useState<Item[]>([])
  const counter = useRef(0)
  const known = useRef(imageIds)
  const busyChange = useRef(onBusyChange)
  busyChange.current = onBusyChange
  const itemsRef = useRef(items)
  itemsRef.current = items
  useEffect(() => { busyChange.current?.(items.length > 0) }, [items.length])
  useEffect(() => () => {
    busyChange.current?.(false)
    for (const item of itemsRef.current) if (item.preview) URL.revokeObjectURL(item.preview)
  }, [])

  const patchItem = (key: number, changes: Partial<Item>) => setItems((prev) => prev.map((i) => (i.key === key ? { ...i, ...changes } : i)))
  function discard(item: Item) {
    if (item.preview) URL.revokeObjectURL(item.preview)
    setItems((prev) => prev.filter((i) => i.key !== item.key))
  }

  async function add(files: FileList | null) {
    for (const file of [...(files ?? [])]) {
      counter.current += 1
      const key = counter.current
      setItems((prev) => [...prev, { key, name: file.name, file, status: 'preparing' }])
      try {
        const photo = await preparePhoto(file)
        patchItem(key, { status: 'ready', blob: photo.blob, name: photo.name, width: photo.width, height: photo.height, preview: URL.createObjectURL(photo.blob) })
      } catch (err) {
        patchItem(key, { status: 'error', error: (err as Error).message })
      }
    }
  }

  const queue = useRef<Promise<unknown>>(Promise.resolve())
  function send(item: Item) {
    patchItem(item.key, { status: 'queued', error: undefined })
    queue.current = queue.current.then(async () => {
      if (item.lost) {
        try {
          const exp = await getExperiment(experimentId)
          const arrived = exp.attachments.find((a) => isImage(a) && isUploaded(a) && !known.current.includes(a.id)
            && a.name === item.name && a.size === item.blob?.size)
          if (arrived) {
            onSaved('attachments', arrived)
            discard(item)
            return
          }
        } catch {
          // send it again
        }
      }
      patchItem(item.key, { status: 'uploading', progress: 0 })
      try {
        const saved = await uploadWithProgress(experimentId, item.blob!, item.name, (f) => patchItem(item.key, { progress: f }))
        onSaved('attachments', saved)
        discard(item)
      } catch (err) {
        patchItem(item.key, { status: 'failed', error: `Not uploaded: ${(err as Error).message}`, lost: (err as UploadError).status === 0 })
      }
    })
  }

  const ready = items.filter((i) => i.status === 'ready')
  return (
    <section aria-label="Photos" className="touch-photos">
      <div className="touch-photo-actions">
        <label className="btn-primary touch-btn">
          📷 Take photo
          <input type="file" accept="image/*" capture="environment" className="visually-hidden" onChange={(e) => { void add(e.target.files); e.target.value = '' }} />
        </label>
        <label className="btn-secondary touch-btn">
          Choose from gallery
          <input type="file" accept="image/*" multiple className="visually-hidden" onChange={(e) => { void add(e.target.files); e.target.value = '' }} />
        </label>
        {ready.length > 1 && <button type="button" className="btn-primary touch-btn" onClick={() => ready.forEach(send)}>Send all ({ready.length})</button>}
      </div>
      {items.length > 0 && (
        <ul aria-label="Photos to send" className="touch-photo-queue">
          {items.map((item) => (
            <li key={item.key}>
              {item.preview ? <img src={item.preview} alt={`Preview of ${item.name}`} /> : <span aria-hidden="true">📷</span>}
              <span>{item.name}</span>
              {item.status === 'preparing' && <span className="muted">Preparing…</span>}
              {item.status === 'ready' && <span className="muted">{item.width} × {item.height} px · {formatSize(item.blob?.size)}</span>}
              {item.status === 'queued' && <span className="muted">Waiting…</span>}
              {item.status === 'uploading' && (
                <>
                  <progress max={1} value={item.progress ?? 0} aria-label={`Uploading ${item.name}`} />
                  <span>{Math.round((item.progress ?? 0) * 100)}%</span>
                </>
              )}
              {item.error && <span className="error" role="alert">{item.error}</span>}
              {item.status === 'ready' && <button type="button" className="btn-primary btn-small" onClick={() => send(item)}>Send</button>}
              {item.status === 'failed' && <button type="button" className="btn-secondary btn-small" onClick={() => send(item)}>Retry</button>}
              {['ready', 'failed', 'error'].includes(item.status) && (
                <button type="button" className="link-button" aria-label={`Discard ${item.name}`} onClick={() => discard(item)}>Discard</button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
