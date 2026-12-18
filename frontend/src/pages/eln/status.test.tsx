import { MantineProvider } from '@mantine/core'
import { render } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'

import { StatusDot } from './status'

if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {} })) as unknown as typeof window.matchMedia
}

const dot = (e: Parameters<typeof StatusDot>[0]['e']) => {
  const { container } = render(<MantineProvider><StatusDot e={e} label={false} /></MantineProvider>)
  return container.querySelector('.ct-status-dot') as HTMLElement
}

afterEach(() => { delete document.documentElement.dataset.statusShapes })

test('status dots take their colour from the palette variables, with the defaults as fallback', () => {
  expect(dot({ status: 'in_progress' }).style.background).toContain('var(--ct-status-in_progress, #0a84ff)')
  expect(dot({ status: 'completed', outcome: 'failed' }).style.background).toContain('var(--ct-status-warning, #f08c00)')
  expect(dot({ status: 'completed', signed_at: '2026-12-01' }).style.background).toContain('var(--ct-status-signed')
})

test('a colour-blind palette adds a symbol to every dot; otherwise only signed has its tick', () => {
  expect(dot({ status: 'draft' }).querySelector('svg')).toBeNull()
  expect(dot({ status: 'completed', signed_at: '2026-12-01' }).querySelector('svg')).not.toBeNull()
  document.documentElement.dataset.statusShapes = 'on'
  for (const status of ['draft', 'in_progress', 'completed', 'discarded']) {
    expect(dot({ status }).querySelector('svg')).not.toBeNull()
  }
})
