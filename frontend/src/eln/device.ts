// Phone, tablet or computer (port of abspace shared/device.js): the Lab Book shows a simple list on phones and
// tablets, the side panel and the open tabs on a computer.
import { useEffect, useState } from 'react'

export const PHONE_QUERY = '(max-width: 599.98px)'
export const TABLET_QUERY = '(min-width: 600px) and (hover: none) and (pointer: coarse)'
// A tablet from 720 px: the list beside the open experiment
export const SPLIT_QUERY = '(min-width: 720px)'
// The user chose the computer layout on a touch device
export const DESKTOP_KEY = 'layout.desktop'

function matches(query: string): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches
}

function desktopChosen(): boolean {
  try {
    return localStorage.getItem(DESKTOP_KEY) === '1'
  } catch {
    return false
  }
}

export interface DeviceLayout {
  phone: boolean
  tablet: boolean
  touch: boolean
  split: boolean
}

function read(): DeviceLayout {
  const phone = matches(PHONE_QUERY)
  const tablet = !phone && matches(TABLET_QUERY)
  const touch = (phone || tablet) && !desktopChosen()
  return { phone, tablet, touch, split: touch && matches(SPLIT_QUERY) }
}

export function useLayout(): DeviceLayout {
  const [layout, setLayout] = useState(read)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined
    const lists = [PHONE_QUERY, TABLET_QUERY, SPLIT_QUERY].map((q) => window.matchMedia(q))
    const update = () => setLayout(read())
    lists.forEach((l) => l.addEventListener?.('change', update))
    return () => lists.forEach((l) => l.removeEventListener?.('change', update))
  }, [])
  useEffect(() => {
    document.documentElement.classList.toggle('touch-layout', layout.touch)
    document.documentElement.classList.toggle('touch-split', layout.split)
  }, [layout.touch, layout.split])
  return layout
}
