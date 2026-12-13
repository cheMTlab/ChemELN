import { describe, expect, it } from 'vitest'

import type { Me } from '../../api/client'
import { homeKind } from './RoleHome'

const me = (...roles: string[]) =>
  ({ is_staff: false, memberships: roles.map((role, i) => ({ id: `${i}`, group_id: `g${i}`, group_name: '', role })) }) as unknown as Me

describe('homeKind', () => {
  it('picks the home of each role', () => {
    expect(homeKind(me('pi'))).toBe('pi')
    expect(homeKind(me('phd', 'pi'))).toBe('pi')
    expect(homeKind(me('postdoc'))).toBe('researcher')
    expect(homeKind(me('student'))).toBe('student')
    expect(homeKind(me('student', 'phd'))).toBe('researcher')
    expect(homeKind(me('technician'))).toBeNull()
    expect(homeKind(undefined)).toBeNull()
  })
})
