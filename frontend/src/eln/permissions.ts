// What a user may do in the Lab Book (port of abspace's role matrix, shared/testUtils.jsx and backend
// permissions.py), with ChemELN's roles mapped as in the port decisions: staff → admin, PI → manager (supervising
// professor), PostDoc and PhD → researcher, Student → student. Technicians and IT technicians have no lab book.

/** The abspace role a ChemELN user plays in the Lab Book (the highest of their memberships), or null */
export type ElnRole = 'admin' | 'manager' | 'researcher' | 'student'

export type ElnPermission =
  | 'read_eln'
  | 'edit_eln'
  | 'export'
  | 'others_experiments'
  | 'delete_experiments'
  | 'manage_group'

/** The part of /api/me/ the Lab Book needs */
export interface ElnUser {
  id: string
  is_staff: boolean
  memberships: { group_id: string; group_name: string; role: string }[]
  preferences?: { eln_settings?: Record<string, unknown> | null; [k: string]: unknown } | null
}

const RANK: Record<string, ElnRole> = { pi: 'manager', postdoc: 'researcher', phd: 'researcher', student: 'student' }
const ORDER: ElnRole[] = ['admin', 'manager', 'researcher', 'student']

export function elnRole(user: ElnUser | null | undefined): ElnRole | null {
  if (!user) return null
  if (user.is_staff) return 'admin'
  const roles = user.memberships.map((m) => RANK[m.role]).filter(Boolean)
  return ORDER.find((r) => roles.includes(r)) ?? null
}

const MATRIX: Record<ElnRole, ElnPermission[]> = {
  admin: ['read_eln', 'edit_eln', 'export', 'others_experiments', 'delete_experiments', 'manage_group'],
  manager: ['read_eln', 'edit_eln', 'export', 'others_experiments', 'manage_group'],
  researcher: ['read_eln', 'edit_eln', 'export'],
  student: ['read_eln', 'edit_eln'],
}

export function elnCan(user: ElnUser | null | undefined, permission: ElnPermission): boolean {
  const role = elnRole(user)
  return role != null && MATRIX[role].includes(permission)
}
