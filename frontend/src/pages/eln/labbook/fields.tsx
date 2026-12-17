// Small pieces shared by the Lab Book views (ports of abspace shared/SearchBox.jsx, shared/textSearch.js and the
// BlurField of ExperimentHeaderFields.jsx)
import { IconSearch } from '@tabler/icons-react'
import { type InputHTMLAttributes, useState } from 'react'

import { emptyToNull } from '../../../eln/format'

/** Case and accents ignored ("nicolo" finds "Nicolò") */
export function foldText(text: unknown): string {
  return String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

/** Every word typed appears in one of the fields, in any order */
export function matchesText(query: string, fields: unknown[]): boolean {
  const words = foldText(query).split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const haystack = fields.filter((f) => f || f === 0).map(foldText).join('\n')
  return words.every((word) => haystack.includes(word))
}

// The field that filters a list on the page; the list filters as you type, so Enter does nothing
export function SearchBox({ value, onChange, label, placeholder }: {
  value: string
  onChange: (value: string) => void
  label: string
  placeholder?: string
}) {
  return (
    <div className="list-search">
      <span className="search-field">
        <IconSearch size={16} />
        <input type="search" className="search" aria-label={label} placeholder={placeholder}
          value={value} onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault() }} />
      </span>
    </div>
  )
}

// A text field saved when it is left (or with Enter); a refused save puts the saved value back
export function BlurField({ value, onSave, required = false, label, ...inputProps }: {
  value: string | null | undefined
  onSave: (value: string | null) => Promise<boolean>
  required?: boolean
  label: string
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onBlur'>) {
  const saved = value ?? ''
  const [text, setText] = useState(saved)
  const [shownSaved, setShownSaved] = useState(saved)
  const [saving, setSaving] = useState(false)
  if (saved !== shownSaved) {
    setShownSaved(saved)
    setText(saved)
  }

  async function commit() {
    if ((emptyToNull(text) ?? '') === (emptyToNull(saved) ?? '')) {
      setText(saved)
      return
    }
    if (required && !emptyToNull(text)) {
      setText(saved)
      return
    }
    setSaving(true)
    const ok = await onSave(emptyToNull(text))
    setSaving(false)
    if (!ok) setText(saved)
  }

  return (
    <input type="text" {...inputProps} value={text} aria-label={label} aria-busy={saving || undefined}
      onChange={(e) => setText(e.target.value)} onBlur={commit}
      onKeyDown={(e) => {
        if (e.key !== 'Enter') return
        if (document.activeElement === e.currentTarget) e.currentTarget.blur()
        else commit()
      }} />
  )
}
