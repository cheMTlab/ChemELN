import { ApiError, getCookie } from '../../../api/client'

/** Download the full record of experiments (`kind: 'experiments'`) or whole lab books
 * (`kind: 'notebooks'`) as one PDF file made by the server. */
export async function downloadPdf(kind: 'experiments' | 'notebooks', ids: string[]): Promise<void> {
  const res = await fetch(`/api/${kind}/pdf/`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': getCookie('csrftoken') ?? '' },
    body: JSON.stringify({ ids }),
  })
  if (!res.ok) {
    let body: unknown = { detail: `The server answered ${res.status} ${res.statusText}`.trim() }
    try { body = await res.json() } catch { /* not JSON */ }
    throw new ApiError(res.status, body)
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'experiments.pdf'
  const a = document.createElement('a')
  a.href = URL.createObjectURL(await res.blob())
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}
