// A text field saved when it is left (or with Enter on one line); a refused save puts the saved value back. While
// typing it marks the page dirty (port of the BlurField of abspace ExperimentHeaderFields.jsx).
import { type InputHTMLAttributes, type KeyboardEvent, type TextareaHTMLAttributes, useState } from 'react'

import { useTypingCell } from '../../../eln/cellSaves'
import { emptyToNull } from '../../../eln/format'

type Common = {
  value: string | null | undefined
  onSave: (value: string | null) => Promise<boolean>
  required?: boolean
  label: string
}
type Props =
  | (Common & { multiline?: false } & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onBlur'>)
  | (Common & { multiline: true } & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange' | 'onBlur'>)

export default function BlurField(props: Props) {
  const { value, onSave, required = false, label, multiline, ...inputProps } = props
  const saved = value ?? ''
  const [text, setText] = useState(saved)
  const [shownSaved, setShownSaved] = useState(saved)
  const [saving, setSaving] = useState(false)
  const setTyping = useTypingCell()
  if (saved !== shownSaved) {
    setShownSaved(saved)
    setText(saved)
  }

  async function commit() {
    setTyping(false)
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

  const common = {
    value: text,
    'aria-label': label,
    'aria-busy': saving || undefined,
    onChange: (e: { target: { value: string } }) => { setText(e.target.value); setTyping(true) },
    onBlur: () => void commit(),
  }
  if (multiline) return <textarea {...(inputProps as TextareaHTMLAttributes<HTMLTextAreaElement>)} {...common} />
  const enterCommits = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return
    if (document.activeElement === e.currentTarget) e.currentTarget.blur()
    else void commit()
  }
  return <input type="text" {...(inputProps as InputHTMLAttributes<HTMLInputElement>)} {...common} onKeyDown={enterCommits} />
}
