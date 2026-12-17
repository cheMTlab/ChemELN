// Only for the tests: fake users (abspace's roles mapped onto ChemELN's), a fake backend and the app's outlet context
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render } from '@testing-library/react'

import { type Location, MemoryRouter, type NavigateFunction, Outlet, type RouteObject, useLocation, useNavigate, useRoutes } from 'react-router-dom'
import { vi } from 'vitest'

import type { InstanceConfig, Me } from '../../../../api/client'
import { ElnUserContext } from '../context'

export type FakeRole = 'admin' | 'manager' | 'researcher' | 'student' | 'technician'

const MEMBER: Record<FakeRole, string | null> = { admin: null, manager: 'pi', researcher: 'phd', student: 'student', technician: 'technician' }
const IDS: Record<FakeRole, string> = { admin: 'u1', manager: 'u2', researcher: 'u3', student: 'u4', technician: 'u6' }

export function fakeUser(role: FakeRole = 'researcher', fields: Partial<Me> = {}): Me {
  const member = MEMBER[role]
  return {
    id: IDS[role],
    email: `${role}@example.org`,
    first_name: role,
    last_name: 'Test',
    display_name: `${role} Test`,
    initials: role.slice(0, 2).toUpperCase(),
    job_title: '',
    phone: '',
    orcid: '',
    is_staff: role === 'admin',
    email_notifications: false,
    daily_digest: false,
    capabilities: [],
    memberships: member ? [{ id: 'm1', group_id: 'g1', group_name: 'OCSA', role: member as Me['memberships'][number]['role'] }] : [],
    ...fields,
  }
}

const config = { instance_name: 'Test', structure_editor: 'ketcher' } as InstanceConfig

/** What the tests read and do on the router: where the page is, and navigate (as a data router's state/navigate) */
export interface TestRouter {
  state: { location: Location }
  navigate: (to: string) => Promise<void>
}

function Routes({ routes, probe }: { routes: RouteObject[]; probe: { location?: Location; navigate?: NavigateFunction } }) {
  probe.location = useLocation()
  probe.navigate = useNavigate()
  return useRoutes(routes)
}

/** The routes in a memory router whose top route gives the pages the app context (config, me), as Layout does */
export function renderRoutes(routes: RouteObject[], entries: string[], user: Me = fakeUser()) {
  const probe: { location?: Location; navigate?: NavigateFunction } = {}
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const result = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
        <ElnUserContext.Provider value={user}>
          <Routes probe={probe} routes={[{ element: <Outlet context={{ config, me: user }} />, children: routes }]} />
        </ElnUserContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const router: TestRouter = {
    state: { get location() { return probe.location! } },
    navigate: async (to: string) => { await act(async () => { probe.navigate!(to) }) },
  }
  return { router, ...result }
}

export const json = (body: unknown, status = 200) =>
  new Response(body == null ? '' : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

export const page = <T,>(items: T[], total = items.length) => ({ count: total, next: null, previous: null, results: items })

type Handler = (url: string, init: RequestInit & { method: string }) => Response | Promise<Response> | undefined | null

/** fetch answered by the handler (GET of anything else: an empty page) */
export function mockFetch(handler: Handler) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const method = (init.method ?? 'GET').toUpperCase()
    const answer = await handler(url, { ...init, method })
    if (answer) return answer
    return json(page([]))
  })
}

export const calls = (fetch: ReturnType<typeof mockFetch>) => fetch.mock.calls.map(([url]) => String(url))

