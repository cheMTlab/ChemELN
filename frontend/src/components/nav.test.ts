import { describe, expect, it } from 'vitest'

import type { InstanceConfig, Me } from '../api/client'
import { defaultQuick, MAX_QUICK, place, quickCatalogue, quickSlots, remove } from '../pages/homeQuick'
import { locate, sectionHome, SECTIONS, visibleSections } from './nav'

const config = { instance_name: 'CheMTlab', features: {} } as unknown as InstanceConfig
const me = (role: string, extra: Partial<Me> = {}) =>
  ({ id: 'u', is_staff: false, capabilities: [], memberships: [{ id: 'm', group_id: 'g', group_name: 'Lab', role }], ...extra }) as unknown as Me

describe('sections', () => {
  it('finds the section and page for a path', () => {
    expect(locate('/projects/today')?.page?.label).toBe('Daily work')
    expect(locate('/projects/123')?.page?.label).toBe('Dashboard project')
    expect(locate('/containers/abc')?.section.label).toBe('Inventory')
    expect(locate('/section/lab')?.section.label).toBe('Lab Management')
    expect(locate('/section/lab')?.page).toBeUndefined()
    expect(locate('/settings')).toBeNull()
    expect(locate('/eln/abc')?.page?.label).toBe('Experiment')
    expect(locate('/eln?view=labbooks')?.page?.label).toBe('Lab books')
    expect(locate('/labbooks/xyz')?.section.label).toBe('Lab book')
  })
  it('uses the new names', () => {
    expect(SECTIONS.map((s) => s.label)).toEqual(['Projects', 'Lab book', 'Chemistry', 'Biology', 'Inventory', 'Lab Management'])
  })
  it('opens each section on its home page, or the first page the person can open', () => {
    expect(SECTIONS.map(sectionHome)).toEqual(['/projects', '/eln', '/studio', '/bio', '/inventory', '/people'])
    const tech = visibleSections(config, me('technician'))
    expect(sectionHome(tech.find((s) => s.id === 'chemistry')!)).toBe('/search')
  })
  it('hides research sections from technicians', () => {
    const ids = visibleSections(config, me('technician')).map((s) => s.id)
    expect(ids).toContain('inventory')
    expect(ids).not.toContain('projects')
    expect(ids).not.toContain('notebooks')
  })
})

describe('home quick functions', () => {
  const cat = quickCatalogue(config, me('phd'))
  it('starts from the defaults, minus what the person cannot use', () => {
    expect(quickSlots(undefined, cat, defaultQuick('researcher'))).toEqual(defaultQuick('researcher'))
    const tech = quickCatalogue(config, me('technician'))
    expect(quickSlots(undefined, tech, defaultQuick(null))).toEqual(['scan', 'add-bottle', 'order', '/inventory'])
  })
  it('keeps an emptied place in the middle, drops empty places at the end', () => {
    let s = quickSlots(['scan', '/projects', '/inventory'], cat, [])
    s = remove(s, 1)
    expect(s).toEqual(['scan', null, '/inventory'])
    expect(remove(s, 2)).toEqual(['scan'])
    expect(place(s, 1, '/orders')).toEqual(['scan', '/orders', '/inventory'])
    expect(place(['scan'], 4, '/orders')).toEqual(['scan', null, null, null, '/orders'])
  })
  it('ignores unknown saved functions and stops at the maximum', () => {
    const many = Array.from({ length: 20 }, () => 'scan')
    expect(quickSlots(many, cat, []).length).toBe(MAX_QUICK)
    expect(quickSlots(['nope', 'scan'], cat, [])).toEqual([null, 'scan'])
  })
})
