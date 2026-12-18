import {
  ActionIcon,
  Alert,
  AppShell,
  Badge,
  Box,
  Burger,
  Center,
  Drawer,
  Group,
  Indicator,
  Loader,
  Menu,
  NavLink,
  ScrollArea,
  Text,
  TextInput,
  Tooltip,
  UnstyledButton,
} from '@mantine/core'
import { useDisclosure, useMediaQuery } from '@mantine/hooks'
import {
  IconBarcode,
  IconBox,
  IconChartDots3,
  IconDeviceMobile,
  IconFlask2,
  IconGridDots,
  IconHexagons,
  IconHome,
  IconMap2,
  IconMenu2,
  IconMessages,
  IconNotebook,
  IconPlus,
  IconSearch,
  IconShoppingCart,
  IconSpeakerphone,
} from '@tabler/icons-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Suspense, useEffect, useMemo, useState } from 'react'
import { Link as RouterLink, Outlet, useLocation, useNavigate } from 'react-router-dom'

import { logout } from '../api/auth'
import { api, type InstanceConfig, type Me } from '../api/client'
import { NewcomerPrompt } from '../pages/LabMaps'
import CommandPalette from './CommandPalette'
import { openFinder } from './finderBus'
import { locate, pageMatches, sectionHome, visibleSections, type Section } from './nav'
import { alpha, applyAccent, applyTones, paletteOf, sectionColors } from './sectionColors'
import AccountMenu from './NotificationBell'

const I = { size: 18, stroke: 1.6 }

export default function Layout({ config }: { config: InstanceConfig }) {
  const [opened, { toggle, close }] = useDisclosure()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { pathname, search: query } = useLocation()
  const address = `${pathname}${query}` // with the query: Lab books is /eln?view=labbooks
  const [q, setQ] = useState('')
  const narrow = useMediaQuery('(max-width: 62em)')
  useEffect(() => { document.title = config.instance_name || 'CheMTlab' }, [config.instance_name])
  useEffect(close, [pathname, close]) // the menu drawer closes when a page opens
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/api/me/') })
  const orders = useQuery({
    queryKey: ['orders', 'summary'],
    queryFn: () => api<{ to_approve: number }>('/api/orders/summary/'),
    refetchInterval: 120_000,
  })
  const sections = useMemo(() => visibleSections(config, me.data), [config, me.data])
  const here = locate(address, sections)
  const colors = useMemo(() => sectionColors(me.data), [me.data])
  const accent = here ? colors[here.section.id] ?? null : null
  useEffect(() => applyAccent(accent), [accent]) // the open section's colour for every page in it
  // the palette's tones for every success, warning and danger colour (badges, alerts, buttons)
  const chosen = useMemo(() => paletteOf(me.data), [me.data])
  useEffect(() => applyTones(chosen), [chosen])
  const messages = config.features?.messages !== false
  const toApprove = orders.data?.to_approve ?? 0

  async function onLogout() {
    await logout()
    queryClient.clear()
    window.location.assign('/login')
  }

  function search(e: React.FormEvent) {
    e.preventDefault()
    const s = q.trim()
    if (!s) return
    // everything is searched at once: functions and pages first, then lab books, inventory,
    // projects, people and tools; the finder lets the person pick a group
    openFinder({ q: s })
    setQ('')
  }

  const pageBadge = (to: string) =>
    to === '/orders' && toApprove ? (
      <Badge size="sm" color="orange" variant="filled" circle>{toApprove}</Badge>
    ) : null

  return (
    <AppShell header={{ height: 56 }} padding={0}>
      <AppShell.Header className="ct-header">
        <Box h="100%" px={{ base: 'xs', sm: 'md' }} className="ct-header-grid">
          <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
            <Burger opened={opened} onClick={toggle} size="sm" aria-label="Menu" />
            <UnstyledButton onClick={() => navigate('/')} aria-label="Home" style={{ flexShrink: 0 }}>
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
                <Text fw={600} size="md" visibleFrom="xl" style={{ whiteSpace: 'nowrap' }}>
                  {config.instance_name}
                </Text>
              </Group>
            </UnstyledButton>
          </Group>
          <form onSubmit={search} className="ct-header-search">
              <TextInput
                radius="xl"
                size="sm"
                leftSection={<IconSearch size={16} stroke={1.6} />}
                placeholder={narrow ? 'Search…' : 'Search functions, lab books, chemicals…'}
                aria-label="Search"
                rightSection={
                  <Group gap={2} wrap="nowrap" pr={4}>
                    <Tooltip label="Search by structure: draw a molecule">
                      <ActionIcon type="button" variant="subtle" color="gray" radius="xl" aria-label="Draw a molecule to search" onClick={() => openFinder({ draw: true })}>
                        <IconHexagons size={17} stroke={1.6} />
                      </ActionIcon>
                    </Tooltip>
                    <Box component="span" visibleFrom="md" className="ct-kbd" style={{ cursor: 'pointer' }} onClick={() => openFinder({ q })} title="Quick finder">Ctrl K</Box>
                  </Group>
                }
                rightSectionWidth="auto"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                styles={{ input: { background: '#f5f5f7', border: 'none' } }}
              />
          </form>
          <Group gap={4} wrap="nowrap" justify="flex-end">
            <Group gap={2} wrap="nowrap" visibleFrom="sm" component="nav" aria-label="Sections" mr={4}>
              {sections.map((s) => (
                <SectionButton key={s.id} s={s} color={colors[s.id]} active={here?.section.id === s.id} dot={s.id === 'inventory' && toApprove > 0} />
              ))}
            </Group>
            <Tooltip label="Home" openDelay={150}>
              <ActionIcon variant={pathname === '/' ? 'light' : 'subtle'} color={pathname === '/' ? 'blue' : 'gray'} size="lg" aria-label="Home" onClick={() => navigate('/')}>
                <IconHome size={20} stroke={1.8} />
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
            <AccountMenu me={me.data} messages={messages} onLogout={onLogout} />
          </Group>
        </Box>
      </AppShell.Header>
      <CommandPalette editorKind={config.structure_editor} sections={sections} />
      <NewcomerPrompt />

      {/* the full menu: only when asked for, from the button next to the logo */}
      <Drawer opened={opened} onClose={close} size={280} padding="sm" title={<Text fw={600}>Menu</Text>} classNames={{ content: 'ct-navbar' }} scrollAreaComponent={ScrollArea.Autosize}>
        <Box component="nav" aria-label="Menu">
          <NavLink className="ct-navlink" component={RouterLink} to="/" label="Home" leftSection={<IconHome {...I} />} active={pathname === '/'} color="gray" variant="subtle" />
          {messages && (
            <NavLink className="ct-navlink" component={RouterLink} to="/messages" label="Messages" leftSection={<IconMessages {...I} />} active={pathname.startsWith('/messages')} color="gray" variant="subtle" />
          )}
          {sections.map((s) => (
            <Box key={s.id} mb={6}>
              <UnstyledButton component={RouterLink} to={sectionHome(s)} className="ct-drawer-title">
                <s.icon size={14} stroke={1.8} />
                {s.label}
              </UnstyledButton>
              {s.pages.map((p) => (
                <NavLink
                  key={p.to}
                  className="ct-navlink"
                  component={RouterLink}
                  to={p.to}
                  label={p.label}
                  leftSection={<p.icon {...I} />}
                  active={pageMatches(p, address)}
                  color="gray"
                  variant="subtle"
                  rightSection={pageBadge(p.to)}
                />
              ))}
            </Box>
          ))}
        </Box>
      </Drawer>

      <AppShell.Main bg="white">
        {here && <SubNav section={here.section} color={colors[here.section.id]} pathname={address} badge={pageBadge} />}
        <Box key={pathname.split('/').slice(0, 3).join('/')} className="ct-page" px={{ base: 'md', md: 40 }} py={{ base: 'md', md: 32 }} maw={1440} mx="auto">
          {config.announcement && (
            <Alert color={config.announcement_level === 'warning' ? 'orange' : 'blue'} variant="light" mb="md" icon={<IconSpeakerphone size={18} />}>
              {config.announcement}
            </Alert>
          )}
          <Suspense fallback={<Center py="xl"><Loader size="sm" /></Center>}>
            <Outlet context={{ config, me: me.data }} />
          </Suspense>
        </Box>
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
            <UnstyledButton key={t.to} component={RouterLink} to={t.to} className="ct-tab" data-active={on || undefined} aria-current={on ? 'page' : undefined}>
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

/** A major section in the top bar: its icon, its name on hover; opens the section's home page. */
function SectionButton({ s, color, active, dot }: { s: Section; color?: string; active: boolean; dot: boolean }) {
  return (
    <Tooltip label={s.label} openDelay={150}>
      <Indicator disabled={!dot} size={8} offset={6} color="orange">
        <ActionIcon
          component={RouterLink}
          to={sectionHome(s)}
          variant={active ? 'light' : 'subtle'}
          color={active ? (color ?? 'blue') : 'gray'}
          size={38}
          radius="md"
          aria-label={s.label}
          aria-current={active ? 'true' : undefined}
          className="ct-section-btn"
        >
          <s.icon size={21} stroke={1.6} />
        </ActionIcon>
      </Indicator>
    </Tooltip>
  )
}

/** Under the top bar, fixed while the page scrolls: the current section's pages as small tiles, the open one
 * highlighted. */
function SubNav({ section, color = '#0071e3', pathname, badge }: { section: Section; color?: string; pathname: string; badge: (to: string) => React.ReactNode }) {
  const colour = { '--ct-sec': color, '--ct-sec-light': alpha(color, 0.12) } as React.CSSProperties
  return (
    <Box component="nav" aria-label={`${section.label} pages`} className="ct-subnav ct-noprint" style={colour}>
      <Box className="ct-subnav-row">
        {section.pages.map((p) => {
          const on = pageMatches(p, pathname)
          const b = badge(p.to)
          return (
            <UnstyledButton key={p.to} component={RouterLink} to={p.to} className="ct-subnav-tile" data-active={on || undefined} aria-current={on ? 'page' : undefined}>
              <span className="ct-subnav-icon">
                <p.icon size={17} stroke={1.7} />
                {b && <span className="ct-subnav-badge">{b}</span>}
              </span>
              <span className="ct-subnav-label">{p.label}</span>
            </UnstyledButton>
          )
        })}
      </Box>
    </Box>
  )
}
