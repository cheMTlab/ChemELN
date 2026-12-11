import {
  ActionIcon,
  Alert,
  AppShell,
  Avatar,
  Badge,
  Box,
  Burger,
  Center,
  Group,
  Loader,
  Menu,
  NavLink,
  ScrollArea,
  Text,
  TextInput,
  Tooltip,
  UnstyledButton,
} from '@mantine/core'
import { useDisclosure } from '@mantine/hooks'
import {
  IconAtom2,
  IconCube,
  IconBarcode,
  IconBook2,
  IconFolders,
  IconCalendarTime,
  IconBulb,
  IconMicroscope,
  IconShieldCheck,
  IconTool,
  IconFlask2,
  IconBox,
  IconBuildingWarehouse,
  IconChartDots3,
  IconDna2,
  IconFileImport,
  IconFlask,
  IconGridDots,
  IconHome,
  IconDeviceMobile,
  IconMenu2,
  IconInbox,
  IconLogout,
  IconNotebook,
  IconPlus,
  IconSearch,
  IconShoppingCart,
  IconUsers,
  IconWorld,
  IconShieldHalfFilled,
  IconHexagons,
  IconMessages,
  IconMap2,
  IconBrush,
  IconSpeakerphone,
  IconSparkles,
} from '@tabler/icons-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, Suspense, useEffect, useState } from 'react'
import { NavLink as RouterLink, Outlet, useLocation, useNavigate } from 'react-router-dom'

import { logout } from '../api/auth'
import { api, type InstanceConfig, type Me } from '../api/client'
import { hasResearchAccess, isStudentOnly } from './context'
import { AssistantFab } from './AssistantCard'
import NotificationBell from './NotificationBell'
import { NewcomerPrompt } from '../pages/LabMaps'
import CommandPalette from './CommandPalette'
import { askAssistant, looksLikeQuestion, openFinder } from './assistantBus'
import { looksLikeSmiles } from '../chem/smiles'

type Feature = keyof NonNullable<InstanceConfig['features']>
type Link = { to: string; label: string; icon: ReactNode; exact?: boolean; match?: string[]; feature?: Feature; show?: 'root' | 'research'; not?: string[] }
const I = { size: 18, stroke: 1.6 }

const SECTIONS: { title: string; links: Link[] }[] = [
  { title: '', links: [
    { to: '/', label: 'Home', icon: <IconHome {...I} />, exact: true },
    { to: '/messages', label: 'Messages', icon: <IconMessages {...I} />, feature: 'messages' },
  ] },
  {
    title: 'Projects',
    links: [
      { to: '/projects/today', label: 'Daily work', icon: <IconCalendarTime {...I} />, show: 'research' },
      { to: '/projects', label: 'Projects', icon: <IconFolders {...I} />, show: 'research', not: ['/projects/ideas', '/projects/today', '/projects/characterisation', '/projects/training'] },
      { to: '/projects/ideas', label: 'Ideas', icon: <IconBulb {...I} />, show: 'research' },
      { to: '/projects/characterisation', label: 'Characterisation', icon: <IconMicroscope {...I} />, show: 'research' },
      { to: '/projects/training', label: 'Training & safety', icon: <IconShieldCheck {...I} />, show: 'research' },
    ],
  },
  {
    title: 'Notebook',
    links: [
      { to: '/labbooks', label: 'Lab books', icon: <IconBook2 {...I} /> },
      { to: '/eln', label: 'All experiments', icon: <IconNotebook {...I} /> },
      { to: '/screening', label: 'Reaction screening', icon: <IconChartDots3 {...I} /> },
      { to: '/instruments', label: 'Instrument inbox', icon: <IconInbox {...I} /> },
    ],
  },
  {
    title: 'Chemistry',
    links: [
      { to: '/studio', label: 'Comp-chem studio', icon: <IconAtom2 {...I} /> },
      { to: '/viewer', label: '3D viewer', icon: <IconCube {...I} /> },
      { to: '/search', label: 'Structure search', icon: <IconHexagons {...I} /> },
      { to: '/tools', label: 'Lab tools', icon: <IconTool {...I} /> },
    ],
  },
  {
    title: 'Biology',
    links: [
      { to: '/bio', label: 'Plasmids, enzymes, strains', icon: <IconDna2 {...I} /> },
      { to: '/plates', label: 'Plates & assays', icon: <IconGridDots {...I} /> },
    ],
  },
  {
    title: 'Chemicals',
    links: [
      { to: '/inventory', label: 'Inventory', icon: <IconFlask {...I} />, match: ['/containers'] },
      { to: '/orders', label: 'Orders', icon: <IconShoppingCart {...I} /> },
      { to: '/stocktake', label: 'Scan & stock-take', icon: <IconBarcode {...I} /> },
      { to: '/locations', label: 'Locations', icon: <IconBuildingWarehouse {...I} /> },
      { to: '/import', label: 'Import', icon: <IconFileImport {...I} /> },
    ],
  },
  {
    title: 'Lab',
    links: [
      { to: '/labs', label: 'Lab maps', icon: <IconMap2 {...I} />, feature: 'lab_maps' },
      { to: '/people', label: 'People & permissions', icon: <IconUsers {...I} /> },
      { to: '/network', label: 'Partner network', icon: <IconWorld {...I} />, feature: 'partner_network' },
      { to: '/safety/cmr', label: 'CMR exposure record', icon: <IconShieldHalfFilled {...I} /> },
      { to: '/instance', label: 'Instance & branding', icon: <IconBrush {...I} />, show: 'root' },
    ],
  },
]

/** Research pages (projects, lab books, screening, studio, biology) are hidden from technicians
 * and IT technicians, who have no research role in any group. Inventory, tools and structure
 * search stay. */
const RESEARCH_SECTIONS = new Set(['Projects', 'Notebook', 'Biology'])
const RESEARCH_LINKS = new Set(['/studio'])
const NOT_FOR_STUDENTS = new Set(['/eln', '/screening', '/instruments', '/studio', '/viewer', '/bio', '/plates', '/locations', '/import', '/people', '/network', '/safety/cmr', '/instance'])
const LINK_SECTION = new Map(SECTIONS.flatMap((s) => s.links.map((l) => [l.to, s.title] as const)))

function showLink(l: Link, config: InstanceConfig, me: Me | undefined): boolean {
  if (l.feature && config.features?.[l.feature] === false) return false
  if (l.show === 'root' && !(me?.is_staff || me?.capabilities?.includes('root'))) return false
  const research = l.show === 'research' || RESEARCH_LINKS.has(l.to) || RESEARCH_SECTIONS.has(LINK_SECTION.get(l.to) ?? '')
  if (research && !hasResearchAccess(me)) return false
  // students get a simpler menu: their day, projects, lab book, chemicals
  return !(isStudentOnly(me) && NOT_FOR_STUDENTS.has(l.to))
}

export default function Layout({ config }: { config: InstanceConfig }) {
  const [opened, { toggle, close }] = useDisclosure()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [q, setQ] = useState('')
  useEffect(() => { document.title = config.instance_name || 'CheMTlab' }, [config.instance_name])
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/api/me/') })
  const orders = useQuery({
    queryKey: ['orders', 'summary'],
    queryFn: () => api<{ to_approve: number }>('/api/orders/summary/'),
    refetchInterval: 120_000,
  })

  async function onLogout() {
    await logout()
    queryClient.clear()
    window.location.assign('/login')
  }

  const isActive = (l: Link) =>
    l.exact
      ? pathname === l.to
      : !(l.not ?? []).some((m) => pathname.startsWith(m)) &&
        (pathname === l.to ||
          pathname.startsWith(l.to + '/') ||
          (l.match ?? []).some((m) => pathname.startsWith(m)))

  function search(e: React.FormEvent) {
    e.preventDefault()
    const s = q.trim()
    if (!s) return
    // Notebook codes (NMT-1, AB-0001) go to the ELN, SMILES to a structure search, questions to the
    // assistant, everything else to the inventory search.
    if (/^[A-Za-z][A-Za-z0-9]{0,7}-\d{1,6}$/.test(s)) navigate(`/eln?q=${encodeURIComponent(s)}`)
    else if (looksLikeSmiles(s)) navigate(`/inventory?substructure=${encodeURIComponent(s)}`)
    else if (looksLikeQuestion(s)) askAssistant(s)
    else navigate(`/inventory?q=${encodeURIComponent(s)}`)
    setQ('')
  }

  const initials = (me.data?.display_name ?? '?')
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()

  return (
    <AppShell
      header={{ height: 56 }}
      navbar={{ width: 248, breakpoint: 'sm', collapsed: { mobile: !opened } }}
      padding={0}
    >
      <AppShell.Header className="ct-header">
        <Group h="100%" px="lg" justify="space-between" wrap="nowrap">
          <Group gap="sm" wrap="nowrap">
            <Burger opened={opened} onClick={toggle} hiddenFrom="sm" size="sm" />
            <UnstyledButton onClick={() => navigate('/')}>
              <Group gap={8} wrap="nowrap">
                {config.logo_url ? (
                  <img src={config.logo_url} alt="" style={{ height: 28, maxWidth: 120, objectFit: 'contain' }} />
                ) : (
                  <Box
                    w={28}
                    h={28}
                    style={{
                      borderRadius: 8,
                      background: config.accent_color && config.accent_color !== '#0071e3' ? config.accent_color : 'linear-gradient(135deg,#0071e3,#34c759)',
                      display: 'grid',
                      placeItems: 'center',
                    }}
                  >
                    <IconFlask2 size={17} color="white" stroke={2} />
                  </Box>
                )}
                <Text fw={600} size="md" visibleFrom="xs">
                  {config.instance_name}
                </Text>
              </Group>
            </UnstyledButton>
          </Group>
          <form onSubmit={search} style={{ flex: 1, maxWidth: 520 }}>
            <TextInput
              radius="xl"
              leftSection={<IconSearch size={16} stroke={1.6} />}
              placeholder="Search compounds, CAS, SMILES, codes… or ask a question"
              rightSection={
                <Group gap={2} wrap="nowrap" pr={4}>
                  <Tooltip label="Search by structure: draw a molecule">
                    <ActionIcon type="button" variant="subtle" color="gray" radius="xl" aria-label="Draw a molecule to search" onClick={() => openFinder({ draw: true })}>
                      <IconHexagons size={17} stroke={1.6} />
                    </ActionIcon>
                  </Tooltip>
                  <Tooltip label="Ask the lab assistant">
                    <ActionIcon type="button" variant="subtle" color="grape" radius="xl" aria-label="Ask the lab assistant" onClick={() => askAssistant(q)}>
                      <IconSparkles size={17} stroke={1.6} />
                    </ActionIcon>
                  </Tooltip>
                  <span className="ct-kbd" style={{ cursor: 'pointer' }} onClick={() => openFinder({ q })} title="Quick finder">Ctrl K</span>
                </Group>
              }
              rightSectionWidth={128}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              styles={{ input: { background: '#f5f5f7', border: 'none' } }}
            />
          </form>
          <Group gap="xs" wrap="nowrap">
            <NotificationBell me={me.data} />
            <Tooltip label="Scan a barcode">
              <ActionIcon variant="subtle" color="gray" size="lg" onClick={() => navigate('/stocktake')}>
                <IconBarcode size={20} stroke={1.6} />
              </ActionIcon>
            </Tooltip>
            <Menu position="bottom-end" shadow="lg" width={220}>
              <Menu.Target>
                <ActionIcon variant="subtle" color="gray" size="lg" aria-label="Create">
                  <IconPlus size={20} stroke={1.8} />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>Create</Menu.Label>
                <Menu.Item leftSection={<IconNotebook size={16} />} onClick={() => navigate('/eln?new=1')}>
                  Experiment
                </Menu.Item>
                <Menu.Item leftSection={<IconBox size={16} />} onClick={() => navigate('/inventory/new')}>
                  Container
                </Menu.Item>
                <Menu.Item leftSection={<IconShoppingCart size={16} />} onClick={() => navigate('/orders?new=1')}>
                  Order
                </Menu.Item>
                <Menu.Item leftSection={<IconChartDots3 size={16} />} onClick={() => navigate('/screening?new=1')}>
                  Screening campaign
                </Menu.Item>
                <Menu.Item leftSection={<IconGridDots size={16} />} onClick={() => navigate('/plates?new=1')}>
                  Plate
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
            <Menu position="bottom-end" shadow="lg" width={240}>
              <Menu.Target>
                <UnstyledButton>
                  <Avatar radius="xl" size={32} color="apple">
                    {initials}
                  </Avatar>
                </UnstyledButton>
              </Menu.Target>
              <Menu.Dropdown>
                <Box px="sm" py={6}>
                  <Text size="sm" fw={600}>
                    {me.data?.display_name}
                  </Text>
                  <Text size="xs" c="dimmed">
                    {me.data?.email}
                  </Text>
                </Box>
                <Menu.Divider />
                {me.data?.is_staff && (
                  <Menu.Item onClick={() => navigate('/settings')}>Settings</Menu.Item>
                )}
                {me.data?.is_staff && (
                  <Menu.Item component="a" href="/admin/" target="_blank">
                    Django administration
                  </Menu.Item>
                )}
                <Menu.Item leftSection={<IconLogout size={16} />} onClick={onLogout} color="red">
                  Sign out
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        </Group>
      </AppShell.Header>
      <CommandPalette editorKind={config.structure_editor} />
      <NewcomerPrompt />
      <AppShell.Navbar p="sm" className="ct-navbar">
        <ScrollArea scrollbarSize={6}>
          {SECTIONS.filter((s) => s.links.some((l) => showLink(l, config, me.data))).map((s) => (
            <Box key={s.title} mb={6}>
              {s.title && (
                <Text size="11px" fw={600} c="dimmed" mt="md" mb={4} px={10} style={{ letterSpacing: '0.04em', textTransform: 'uppercase' }}>
                  {s.title}
                </Text>
              )}
              {s.links.filter((l) => showLink(l, config, me.data)).map((l) => (
                <NavLink
                  key={l.to}
                  className="ct-navlink"
                  component={RouterLink}
                  to={l.to}
                  label={l.label}
                  leftSection={l.icon}
                  active={isActive(l)}
                  onClick={close}
                  color="gray"
                  variant="subtle"
                  rightSection={
                    l.to === '/orders' && orders.data?.to_approve ? (
                      <Badge size="sm" color="orange" variant="filled" circle>
                        {orders.data.to_approve}
                      </Badge>
                    ) : null
                  }
                />
              ))}
            </Box>
          ))}
        </ScrollArea>
      </AppShell.Navbar>
      <AppShell.Main bg="white">
        <Box key={pathname.split('/').slice(0, 2).join('/')} className="ct-page" px={{ base: 'md', md: 40 }} py={{ base: 'md', md: 32 }} maw={1440} mx="auto">
          {config.announcement && (
            <Alert color={config.announcement_level === 'warning' ? 'orange' : 'blue'} variant="light" mb="md" icon={<IconSpeakerphone size={18} />}>
              {config.announcement}
            </Alert>
          )}
          <Suspense fallback={<Center py="xl"><Loader size="sm" /></Center>}>
            <Outlet context={{ config, me: me.data }} />
          </Suspense>
        </Box>
        <AssistantFab isStaff={!!me.data?.is_staff} />
      </AppShell.Main>
      {/* the phone app: tabs along the bottom of the screen */}
      <Box component="nav" hiddenFrom="sm" className="ct-tabbar ct-noprint" aria-label="Phone tabs">
        {[
          { to: '/phone', label: 'Home', icon: <IconDeviceMobile size={22} stroke={1.7} /> },
          { to: '/stocktake', label: 'Scan', icon: <IconBarcode size={22} stroke={1.7} /> },
          { to: '/inventory', label: 'Find', icon: <IconSearch size={22} stroke={1.7} />, match: ['/containers'] },
          ...(config.features?.lab_maps !== false ? [{ to: '/labs', label: 'Map', icon: <IconMap2 size={22} stroke={1.7} /> }] : []),
        ].map((t) => {
          const on = pathname === t.to || pathname.startsWith(t.to + '/') || (t.to === '/phone' && pathname.startsWith('/pick/')) || (t.match ?? []).some((m) => pathname.startsWith(m))
          return (
            <UnstyledButton key={t.to} component={RouterLink} to={t.to} onClick={close} className="ct-tab" data-active={on || undefined} aria-current={on ? 'page' : undefined}>
              {t.icon}
              <span>{t.label}</span>
            </UnstyledButton>
          )
        })}
        <UnstyledButton className="ct-tab" onClick={toggle} data-active={opened || undefined} aria-expanded={opened}>
          <IconMenu2 size={22} stroke={1.7} />
          <span>Menu</span>
        </UnstyledButton>
      </Box>
    </AppShell>
  )
}
