import { afterEach, describe, expect, it, vi } from 'vitest'

import { availableEditors, createEditor, registerEditor } from '../chem/editor'
import { api, ApiError, getCookie } from './client'

describe('getCookie', () => {
  it('reads a cookie by name', () => {
    expect(getCookie('csrftoken', 'sessionid=abc; csrftoken=xyz%3D1')).toBe('xyz=1')
  })
  it('returns null when missing', () => {
    expect(getCookie('csrftoken', 'sessionid=abc')).toBeNull()
  })
})

describe('structure editor registry', () => {
  it('falls back to ketcher when the configured editor is not available', async () => {
    const fake = {
      getMolfile: async () => '',
      setMolfile: async () => {},
      getSmiles: async () => 'c1ccccc1',
      destroy: () => {},
    }
    registerEditor('ketcher', async () => fake)
    expect(availableEditors()).toContain('ketcher')
    const editor = await createEditor('marvinjs', document.createElement('div'))
    expect(await editor.getSmiles()).toBe('c1ccccc1')
  })
})

describe('api', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('turns an HTML error page into an ApiError with the status', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>Bad Gateway</html>', { status: 502, statusText: 'Bad Gateway' }))
    const err = await api('/api/x/').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).status).toBe(502)
  })
  it('passes JSON error bodies through', async () => {
    vi.stubGlobal('fetch', async () => new Response('{"detail":"no"}', { status: 403 }))
    const err = (await api('/api/x/').catch((e: unknown) => e)) as ApiError
    expect(err.body).toEqual({ detail: 'no' })
  })
})
