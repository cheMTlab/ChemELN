import { expect, test } from 'vitest'

import { elnCan, elnRole, type ElnUser } from './permissions'
import { experimentIdOf, isExperimentId } from './views'

const user = (roles: string[], is_staff = false): ElnUser => ({
  id: 'u', is_staff, memberships: roles.map((role, i) => ({ group_id: `g${i}`, group_name: `G${i}`, role })),
})

test("ChemELN roles play abspace's: staff admin, PI manager, PostDoc/PhD researcher, Student student", () => {
  expect(elnRole(user([], true))).toBe('admin')
  expect(elnRole(user(['student', 'pi']))).toBe('manager')
  expect(elnRole(user(['postdoc']))).toBe('researcher')
  expect(elnRole(user(['phd']))).toBe('researcher')
  expect(elnRole(user(['student']))).toBe('student')
  expect(elnRole(user(['technician', 'it']))).toBeNull()
  expect(elnRole(undefined)).toBeNull()
})

test('the matrix of abspace: export not for students, others_experiments and groups for professors, trash for admins', () => {
  expect(elnCan(user(['student']), 'edit_eln')).toBe(true)
  expect(elnCan(user(['student']), 'export')).toBe(false)
  expect(elnCan(user(['phd']), 'export')).toBe(true)
  expect(elnCan(user(['phd']), 'others_experiments')).toBe(false)
  expect(elnCan(user(['pi']), 'others_experiments')).toBe(true)
  expect(elnCan(user(['pi']), 'manage_group')).toBe(true)
  expect(elnCan(user(['pi']), 'delete_experiments')).toBe(false)
  expect(elnCan(user([], true), 'delete_experiments')).toBe(true)
  expect(elnCan(user(['technician']), 'read_eln')).toBe(false)
})

test('experiment addresses: UUIDs (and digits), not the other pages under /eln', () => {
  expect(experimentIdOf('/eln/0b1c2d3e-0000-4000-8000-000000000001')).toBe('0b1c2d3e-0000-4000-8000-000000000001')
  expect(experimentIdOf('/eln/12/')).toBe('12')
  expect(experimentIdOf('/eln/print')).toBeNull()
  expect(experimentIdOf('/eln/compare')).toBeNull()
  expect(experimentIdOf('/eln')).toBeNull()
  expect(isExperimentId('settings')).toBe(false)
})
