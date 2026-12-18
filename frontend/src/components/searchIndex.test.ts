import { describe, expect, it } from 'vitest'

import type { Me } from '../api/client'
import { canSeeBackups, SECTIONS, visibleSections } from './nav'
import { findFunctions, score } from './searchIndex'
import { scheduleText, fmtSize } from '../pages/Backups'

const me = (over: Partial<Me> = {}): Me => ({
  id: 'u', email: 'a@b.c', first_name: '', last_name: '', display_name: 'A', initials: 'A', job_title: '', phone: '', orcid: '',
  is_staff: false, email_notifications: true, daily_digest: false, capabilities: [], memberships: [{ id: 'm', group_id: 'g', group_name: 'G', role: 'pi' }], ...over,
})

describe('function search', () => {
  it('finds budgets, the TS finder and backups by the words people use', () => {
    const labels = (q: string) => findFunctions(q, SECTIONS).map((h) => h.label)
    expect(labels('budgets')[0]).toBe('Budgets')
    expect(findFunctions('budgets', SECTIONS)[0].to).toBe('/orders?tab=budgets')
    expect(labels('ts finder')).toContain('TS finder')
    expect(labels('ts finder')).toContain('Comp-chem studio')
    expect(labels('backup')).toContain('Backups')
    expect(labels('bud')).toContain('Budgets')
    expect(labels('purchase')).toContain('Orders')
  })

  it('puts a label match before a synonym match, and needs every word', () => {
    expect(score('orders', 'Orders', '')).toBeGreaterThan(score('orders', 'Budgets', 'orders'))
    expect(score('lab zebra', 'Lab maps', 'benches')).toBe(0)
    expect(findFunctions('xyzzy', SECTIONS)).toEqual([])
  })

  it('offers only what the person can open', () => {
    const config = { features: {} } as never
    const student = me({ memberships: [{ id: 'm', group_id: 'g', group_name: 'G', role: 'student' }] })
    expect(findFunctions('backups', visibleSections(config, student)).map((h) => h.to)).not.toContain('/backups')
    expect(findFunctions('backups', visibleSections(config, me())).map((h) => h.to)).toContain('/backups')
  })
})

describe('backups page helpers', () => {
  it('says who sees backups', () => {
    expect(canSeeBackups(me())).toBe(true)
    expect(canSeeBackups(me({ memberships: [] }))).toBe(false)
    expect(canSeeBackups(me({ memberships: [], capabilities: ['lab_manager'] }))).toBe(true)
    expect(canSeeBackups(undefined)).toBe(false)
  })

  it('writes the schedule in words', () => {
    const base = { enabled: true, interval_days: 3, time_of_day: '02:00:00', weekday: 6, day_of_month: 1 }
    expect(scheduleText({ ...base, frequency: 'weekly' })).toBe('Every Sunday at 02:00')
    expect(scheduleText({ ...base, frequency: 'custom' })).toBe('Every 3 days at 02:00')
    expect(scheduleText({ ...base, frequency: 'daily', enabled: false })).toBe('No automatic backups')
    expect(fmtSize(2048)).toBe('2.0 kB')
  })
})
