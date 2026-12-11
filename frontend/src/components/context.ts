import { useOutletContext } from 'react-router-dom'

import type { Capability, InstanceConfig, Me, Role } from '../api/client'

export interface AppContext {
  config: InstanceConfig
  me: Me | undefined
}

export const useApp = () => useOutletContext<AppContext>()

export const ROLE_LABELS: Record<Role, string> = {
  pi: 'PI',
  postdoc: 'PostDoc',
  phd: 'PhD student',
  student: 'Student',
  technician: 'Technician',
  it: 'IT technician',
}

/** The same sets as the backend (apps/orgs/models.py). Never compare roles by rank. */
const RESEARCH_READERS: Role[] = ['pi', 'postdoc', 'phd']
const CONTRIBUTORS: Role[] = [...RESEARCH_READERS, 'student']
const INVENTORY_USERS: Role[] = [...CONTRIBUTORS, 'technician']
const MEMBER_MANAGERS: Role[] = ['pi', 'it']

const roleIn = (me: Me | undefined, groupId: string | null | undefined) =>
  me?.memberships.find((m) => m.group_id === groupId)?.role

const holds = (roles: Role[]) => (me: Me | undefined, groupId: string | null | undefined) =>
  !!me && (me.is_staff || roles.includes(roleIn(me, groupId) as Role))

/** PI, PostDoc, PhD: read the group's research records. */
export const readsResearch = holds(RESEARCH_READERS)
/** PI, PostDoc, PhD, Student: create their own research records. */
export const canContribute = holds(CONTRIBUTORS)
/** Contributors and technicians: the group's chemicals and orders. */
export const canUseInventory = holds(INVENTORY_USERS)
export const isPi = holds(['pi'])
/** PI and IT technician: the group's members. */
export const canManageMembers = holds(MEMBER_MANAGERS)

const groupsWith = (roles: Role[]) => (me: Me | undefined) =>
  (me?.memberships ?? []).filter((m) => me?.is_staff || roles.includes(m.role))

/** Groups whose inventory the user may add to and use. */
export const writableGroups = groupsWith(INVENTORY_USERS)
/** Groups where the user may create research records (experiments, bio records…). */
export const contributorGroups = groupsWith(CONTRIBUTORS)

export function can(me: Me | undefined, capability: Capability): boolean {
  return !!me && (me.is_staff || me.capabilities?.includes(capability))
}

export const isPiAnywhere = (me: Me | undefined) =>
  !!me && (me.is_staff || me.memberships.some((m) => m.role === 'pi'))

/** Has some research role (sees projects, lab books…): staff or a contributor somewhere. */
export const hasResearchAccess = (me: Me | undefined) =>
  !!me && (me.is_staff || me.memberships.some((m) => CONTRIBUTORS.includes(m.role)))

/** Only a student in every group (the simplified interface). */
export const isStudentOnly = (me: Me | undefined) =>
  !!me && !me.is_staff && me.memberships.length > 0 && me.memberships.every((m) => m.role === 'student')

export const formatAmount = (amount: string, unit: string) =>
  `${Number(amount).toLocaleString(undefined, { maximumFractionDigits: 4 })} ${unit.replace('u', 'µ')}`
