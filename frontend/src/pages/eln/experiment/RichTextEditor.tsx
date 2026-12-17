// Rich text of Procedure, Notes and Reference (port of abspace shared/RichTextEditor.jsx on contentEditable: no new
// dependency): a box with the browser's own editing commands, saved when the focus leaves the editor and its toolbar.
// Toolbar: style, B I U S, sub/sup, text colour, highlight, lists, indent, alignment, link, table (grid, rows and
// columns), clear, undo/redo, "Insert reagent". A reagent of the tables goes in linked to its row
// (<span data-reagent="c<id>">text</span>) from the menu, by typing "@" and the start of its name, or with Ctrl+Space;
// its text follows the row. The server keeps only allowed HTML (eln/rich_text.py); pasted HTML is cleaned here too.
import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'

import type { Insertable } from '../../../eln/reagentText'
import { isBlankHtml, safeLink, sanitizeHtml } from '../../../eln/richText'

export { isBlankHtml, safeLink, sanitizeHtml }

const BLOCK_STYLES = [
  { tag: 'p', label: 'Normal' },
  { tag: 'h2', label: 'Heading 1' },
  { tag: 'h3', label: 'Heading 2' },
  { tag: 'h4', label: 'Heading 3' },
]
const TEXT_COLORS = [
  { value: '#333333', label: 'Black' }, { value: '#c0392b', label: 'Red' }, { value: '#d35400', label: 'Orange' },
  { value: '#1e8449', label: 'Green' }, { value: '#2e5fa3', label: 'Blue' }, { value: '#7d3c98', label: 'Purple' },
  { value: '#777777', label: 'Grey' },
]
const HIGHLIGHTS = [
  { value: '#fff3a3', label: 'Yellow' }, { value: '#d5f5d5', label: 'Green' }, { value: '#dbeafe', label: 'Blue' },
  { value: '#fde2e2', label: 'Pink' }, { value: 'transparent', label: 'None' },
]
const TOGGLES = ['bold', 'italic', 'underline', 'strikeThrough', 'subscript', 'superscript', 'insertUnorderedList', 'insertOrderedList']
const TABLE_ROWS = 6
const TABLE_COLS = 6
const EMAIL = /^[^\s@/:]+@[^\s@/]+\.[^\s@/]+$/
const MENTION = /(?:^|[\s(\u00a0])@([^\s@]{0,40})$/ // "@" and what follows it, before the cursor
const MAX_MENTIONS = 8

type Menu = 'block' | 'color' | 'highlight' | 'table' | 'insert'
type TableAction = 'addRow' | 'addColumn' | 'deleteRow' | 'deleteColumn' | 'deleteTable'
interface Mention {
  query: string
  all?: boolean
  node?: Node
  start?: number
  end?: number
  active: number
  x: number
  y: number
}

function protectReagents(el: HTMLElement) {
  for (const span of el.querySelectorAll('span[data-reagent]')) span.setAttribute('contenteditable', 'false')
}

function escapeHtml(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function cellOf(node: Node | null | undefined, editor: HTMLElement | null): HTMLElement | null {
  const el = node?.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node?.parentElement
  const cell = el?.closest('td, th') as HTMLElement | null | undefined
  return cell && editor?.contains(cell) ? cell : null
}

/** A rich text shown read-only (sanitised by the server; cleaned again here) */
export function RichText({ html }: { html: string | null | undefined }) {
  return <div className="rich-text" dangerouslySetInnerHTML={{ __html: sanitizeHtml(html ?? '') }} />
}

export interface TextSync {
  base: () => string | null
  saved: (stored: string | null | undefined) => void
}

// The editor's commands work on the selection: a press on the toolbar must not take the focus away
const keepFocus = (e: { preventDefault: () => void }) => e.preventDefault()

function ToolButton({ label, onClick, active, children, title, ...props }: {
  label: string
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void
  active?: boolean
  title?: string
  children: ReactNode
  'aria-haspopup'?: 'true'
  'aria-expanded'?: boolean
  'aria-controls'?: string
}) {
  return (
    <button type="button" className={`rich-tool${active ? ' active' : ''}`} title={title ?? label} aria-label={label}
      aria-pressed={active === undefined ? undefined : Boolean(active)} onMouseDown={keepFocus} onClick={onClick} {...props}>
      {children}
    </button>
  )
}

export default function RichTextEditor({ label, value, onSave, onDirtyChange, insertables = [], placeholder, minRows = 4, sync }: {
  label: string
  value: string | null | undefined
  onSave: (html: string | null) => Promise<boolean>
  onDirtyChange?: (dirty: boolean) => void
  insertables?: Insertable[]
  placeholder?: string
  minRows?: number
  /** the page's version tracking: base() = the server's text the content comes from (X-Text-Base) */
  sync?: { current: TextSync | null }
}) {
  const wrapperRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<HTMLDivElement>(null)
  const shown = useRef('') // the editor's HTML right after the saved value was loaded or sent to be saved
  const saved = useRef('') // the editor's HTML last known to be on the server: a failed save goes back to it
  const saving = useRef(0)
  const base = useRef<string | null>(value ?? null)
  if (sync) sync.current = { base: () => base.current, saved: (stored) => { base.current = stored ?? null } }
  const range = useRef<Range | null>(null) // last selection inside the editor, put back before each command
  const menuTrigger = useRef<HTMLElement | null>(null)
  const dirtyRef = useRef(false)
  const dirtyChange = useRef(onDirtyChange)
  dirtyChange.current = onDirtyChange
  const [menu, setMenu] = useState<Menu | null>(null)
  const [active, setActive] = useState<Record<string, boolean>>({})
  const [inTable, setInTable] = useState(false)
  const [empty, setEmpty] = useState(true)
  const [busy, setBusy] = useState(false)
  const [tableSize, setTableSize] = useState<[number, number]>([0, 0])
  const [mention, setMention] = useState<Mention | null>(null)
  const menuId = useId()
  const linked = useRef(new Map<string, string>())
  linked.current = new Map(insertables.map((i) => [i.key, i.text]))
  const linkedKey = insertables.map((i) => `${i.key}=${i.text}`).join('\n')

  function setDirty(dirty: boolean) {
    if (dirtyRef.current === dirty) return
    dirtyRef.current = dirty
    dirtyChange.current?.(dirty)
  }
  const refreshEmpty = () => setEmpty(isBlankHtml(editorRef.current?.innerHTML))

  // the saved value goes in unless someone is writing or a newer text is on its way; the same text is not written
  // again, so the cursor stays where it is
  useLayoutEffect(() => {
    const el = editorRef.current
    if (!el || saving.current > 0 || dirtyRef.current) return
    const html = sanitizeHtml(value ?? '')
    if (html !== sanitizeHtml(el.innerHTML)) el.innerHTML = html
    protectReagents(el)
    shown.current = el.innerHTML
    saved.current = el.innerHTML
    base.current = value ?? null
    refreshEmpty()
  }, [value])

  // the reagents written in the text follow their rows: changed in the table, the text is updated and saved
  useEffect(() => {
    const el = editorRef.current
    if (!el) return
    let updated = false
    for (const span of el.querySelectorAll('span[data-reagent]')) {
      const text = linked.current.get(span.getAttribute('data-reagent') ?? '')
      if (text != null && span.textContent !== text) {
        span.textContent = text
        updated = true
      }
    }
    if (!updated) return
    changed()
    if (!wrapperRef.current?.contains(document.activeElement)) void commit()
  }, [linkedKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // toolbar state follows the cursor
  useEffect(() => {
    function onSelection() {
      const el = editorRef.current
      const sel = document.getSelection()
      if (!el || !sel || sel.rangeCount === 0 || !el.contains(sel.anchorNode)) return
      range.current = sel.getRangeAt(0).cloneRange()
      const state: Record<string, boolean> = {}
      for (const command of TOGGLES) {
        try {
          state[command] = document.queryCommandState(command)
        } catch {
          state[command] = false
        }
      }
      setActive(state)
      setInTable(Boolean(cellOf(sel.anchorNode, el)))
    }
    document.addEventListener('selectionchange', onSelection)
    return () => document.removeEventListener('selectionchange', onSelection)
  }, [])

  useEffect(() => () => {
    if (dirtyRef.current) dirtyChange.current?.(false)
  }, [])

  function changed() {
    setDirty(true)
    refreshEmpty()
  }

  // the live selection, when it is in the editor (selectionchange may not have arrived yet)
  function captureSelection() {
    const el = editorRef.current
    const sel = document.getSelection()
    if (el && sel?.rangeCount && el.contains(sel.getRangeAt(0).startContainer)) range.current = sel.getRangeAt(0).cloneRange()
    return range.current
  }

  function toggleMenu(name: Menu, trigger: HTMLElement) {
    captureSelection()
    menuTrigger.current = trigger
    setTableSize([0, 0])
    setInTable(Boolean(cellOf(range.current?.startContainer, editorRef.current)))
    setMenu(menu === name ? null : name)
  }

  function restoreSelection() {
    captureSelection()
    const el = editorRef.current
    if (!el) return
    el.focus()
    const sel = document.getSelection()
    if (!sel) return
    if (range.current && el.contains(range.current.startContainer)) {
      sel.removeAllRanges()
      sel.addRange(range.current)
    } else {
      const end = document.createRange()
      end.selectNodeContents(el)
      end.collapse(false)
      sel.removeAllRanges()
      sel.addRange(end)
    }
  }

  function exec(command: string, arg: string | undefined = undefined, css = false) {
    restoreSelection()
    const before = editorRef.current?.innerHTML
    try {
      document.execCommand('styleWithCSS', false, String(css))
      document.execCommand(command, false, arg)
    } catch {
      // unknown commands do nothing
    }
    setMenu(null)
    if (editorRef.current?.innerHTML !== before) changed()
  }

  const insertHtml = (html: string) => exec('insertHTML', html)

  // the cursor goes to `caret`, in the text (also from the keyboard)
  function placeCaret(caret: Range) {
    range.current = caret
    editorRef.current?.focus()
    document.getSelection()?.removeAllRanges()
    document.getSelection()?.addRange(caret)
  }

  // a reagent of the tables, linked to its row, at the cursor (or in place of the "@…" typed: replace)
  function insertReagent(item: Insertable, replace: Range | null = null) {
    restoreSelection()
    const sel = document.getSelection()
    const r = replace ?? (sel?.rangeCount ? sel.getRangeAt(0) : null)
    if (!r) return
    r.deleteContents()
    const span = document.createElement('span')
    span.setAttribute('data-reagent', item.key)
    span.setAttribute('contenteditable', 'false')
    span.textContent = item.text
    const space = document.createTextNode('\u00a0') // the cursor goes after it, outside the reagent
    r.insertNode(space)
    r.insertNode(span)
    const caret = document.createRange()
    caret.setStartAfter(space)
    caret.collapse(true)
    placeCaret(caret)
    setMenu(null)
    setMention(null)
    changed()
  }

  function caretPosition(caret: Range) {
    const box = caret.getBoundingClientRect?.()
    const wrap = wrapperRef.current?.getBoundingClientRect()
    const placed = box && wrap && box.width + box.height
    return { x: placed ? box.left - wrap.left : 12, y: placed ? box.bottom - wrap.top + 4 : 48 }
  }

  // "@" and the start of a name before the cursor: the reagents that match it, in a small list under the cursor
  function findMention() {
    const sel = document.getSelection()
    const r = sel?.rangeCount ? sel.getRangeAt(0) : null
    const node = r?.startContainer
    if (!insertables.length || !r?.collapsed || !node || node.nodeType !== Node.TEXT_NODE || !editorRef.current?.contains(node)) {
      setMention(null)
      return
    }
    const match = (node.textContent ?? '').slice(0, r.startOffset).match(MENTION)
    if (!match) {
      setMention(null)
      return
    }
    const at = caretPosition(r)
    setMention((prev) => ({
      query: match[1], node, start: r.startOffset - match[1].length - 1, end: r.startOffset,
      active: prev?.query === match[1] ? prev.active : 0, ...at,
    }))
  }

  // Ctrl+Space: every reagent, solvent, product and condition of the tables in a list at the cursor
  function openAtCaret() {
    const sel = document.getSelection()
    const caret = sel?.rangeCount ? sel.getRangeAt(0) : null
    if (!insertables.length || !caret || !editorRef.current?.contains(caret.startContainer)) return
    range.current = caret.cloneRange()
    setMenu(null)
    setMention({ query: '', all: true, active: 0, ...caretPosition(caret) })
  }

  const mentionQuery = mention?.query.toLowerCase() ?? ''
  const mentions = !mention ? [] : mention.all ? insertables
    : insertables.filter((i) => i.label.toLowerCase().includes(mentionQuery) || i.text.toLowerCase().includes(mentionQuery))
      .slice(0, MAX_MENTIONS)

  function chooseMention(item: Insertable) {
    if (!mention) return
    if (mention.all || !mention.node) {
      insertReagent(item)
      return
    }
    const r = document.createRange()
    try {
      r.setStart(mention.node, mention.start ?? 0)
      r.setEnd(mention.node, mention.end ?? 0)
    } catch {
      setMention(null) // the text changed meanwhile
      return
    }
    insertReagent(item, r)
  }

  function addLink() {
    restoreSelection()
    const kept = range.current?.cloneRange() ?? null
    const typed = (window.prompt('Link address', 'https://') ?? '').trim()
    if (!typed || typed === 'https://') return
    // "name@unibo.it" is an email and "doi.org/10.1021/…" a web address; anything with its own scheme must be web or email
    const href = EMAIL.test(typed) ? safeLink(`mailto:${typed}`)
      : /^[a-z][a-z0-9+.-]*:/i.test(typed) ? safeLink(typed) : safeLink(`https://${typed}`)
    if (!href) {
      window.alert('Only web (https://…) and email (mailto:…) links')
      return
    }
    range.current = kept
    const shownText = href.replace(/^mailto:/i, '')
    if (!kept || kept.collapsed) insertHtml(`<a href="${escapeHtml(href)}">${escapeHtml(shownText)}</a>`)
    else exec('createLink', href)
  }

  function insertTable(rows: number, cols: number) {
    const el = editorRef.current
    if (!el) return
    const before = new Set(el.querySelectorAll('table'))
    const cells = `<tr>${'<td><br></td>'.repeat(cols)}</tr>`.repeat(rows)
    insertHtml(`<table><tbody>${cells}</tbody></table><p><br></p>`)
    const first = [...el.querySelectorAll('table')].find((t) => !before.has(t))?.querySelector('td, th')
    if (!first) return
    const caret = document.createRange()
    caret.selectNodeContents(first)
    caret.collapse(true)
    placeCaret(caret)
  }

  // Tab and Shift+Tab go to the next and previous cell of a table; from the last or the first they leave as usual
  function moveCell(e: ReactKeyboardEvent) {
    const cell = cellOf(document.getSelection()?.anchorNode, editorRef.current)
    if (!cell) return
    const cells = [...(cell.closest('table')?.querySelectorAll('td, th') ?? [])]
    const next = cells[cells.indexOf(cell) + (e.shiftKey ? -1 : 1)]
    if (!next) return
    e.preventDefault()
    const caret = document.createRange()
    caret.selectNodeContents(next)
    placeCaret(caret)
  }

  // rows and columns of the table under the cursor (plain DOM changes: the browser has no command for them)
  function editTable(action: TableAction) {
    const el = editorRef.current
    let caret = range.current?.cloneRange()
    const cell = cellOf(caret?.startContainer, el)
    if (!el || !cell) return
    const row = cell.parentElement as HTMLTableRowElement
    const table = cell.closest('table') as HTMLTableElement
    const rowIndex = [...table.querySelectorAll('tr')].indexOf(row)
    const index = [...row.children].indexOf(cell)
    if (action === 'addRow') {
      const copy = row.cloneNode(false) as HTMLElement
      for (const c of row.children) copy.appendChild(document.createElement(c.tagName.toLowerCase())).innerHTML = '<br>'
      row.after(copy)
    } else if (action === 'addColumn') {
      for (const r of table.querySelectorAll('tr')) {
        const ref = r.children[index]
        const created = document.createElement(ref?.tagName.toLowerCase() ?? 'td')
        created.innerHTML = '<br>'
        if (ref) ref.after(created)
        else r.appendChild(created)
      }
    } else if (action === 'deleteRow') {
      if (table.querySelectorAll('tr').length > 1) row.remove()
      else table.remove()
    } else if (action === 'deleteColumn') {
      if (row.children.length > 1) for (const r of table.querySelectorAll('tr')) r.children[index]?.remove()
      else table.remove()
    } else {
      table.remove()
    }
    setMenu(null)
    setInTable(false)
    if (!cell.isConnected) {
      const rows = table.isConnected ? [...table.querySelectorAll('tr')] : []
      const near = rows[Math.min(rowIndex, rows.length - 1)]?.children
      const target = near?.[Math.min(index, near.length - 1)]
      caret = document.createRange()
      caret.selectNodeContents(target ?? el)
      caret.collapse(Boolean(target))
    }
    if (caret) placeCaret(caret)
    changed()
  }

  async function commit() {
    setMenu(null)
    const el = editorRef.current
    if (!el) return
    const sent = el.innerHTML
    if (!dirtyRef.current && sent === shown.current) return
    setDirty(false) // saving: leaving the page now does not need to ask
    if (sent === shown.current) return
    const clean = sanitizeHtml(sent)
    if (isBlankHtml(clean) && isBlankHtml(shown.current)) return // still empty: nothing to save
    shown.current = sent
    saving.current += 1
    setBusy(true)
    const ok = await onSave(isBlankHtml(clean) ? null : clean)
    saving.current -= 1
    if (!saving.current) setBusy(false)
    if (ok) {
      saved.current = sent
    } else if (shown.current === sent) {
      // not saved (409: changed elsewhere) and nothing newer sent: the text stays as typed, the next exit retries
      shown.current = saved.current
      setDirty(true)
    }
  }

  function handlePaste(e: React.ClipboardEvent) {
    const data = e.clipboardData
    if (!data) return
    e.preventDefault() // only text goes in: pasted images and files never do
    const html = data.getData('text/html')
    const clean = html ? sanitizeHtml(html) : ''
    const text = data.getData('text/plain')
    if (!isBlankHtml(clean)) insertHtml(clean)
    else if (text) exec('insertText', text)
  }

  const groups = [...new Set(insertables.map((i) => i.group))]
  const opener = (name: Menu) => ({
    'aria-haspopup': 'true' as const, 'aria-expanded': menu === name, 'aria-controls': `${menuId}-${name}`,
    onClick: (e: React.MouseEvent<HTMLButtonElement>) => toggleMenu(name, e.currentTarget),
  })

  return (
    <div className="rich-editor" ref={wrapperRef}
      onBlur={(e) => {
        if (!wrapperRef.current?.contains(e.relatedTarget as Node | null)) {
          setMention(null)
          void commit()
        }
      }}
      onKeyDown={(e) => {
        const inText = e.target === editorRef.current
        if ((e.ctrlKey || e.metaKey) && (e.key === ' ' || e.code === 'Space') && inText) {
          e.preventDefault()
          openAtCaret()
          return
        }
        if (mention && mentions.length && inText) {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            const step = e.key === 'ArrowDown' ? 1 : -1
            setMention({ ...mention, active: (mention.active + step + mentions.length) % mentions.length })
            return
          }
          if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault()
            chooseMention(mentions[mention.active] ?? mentions[0])
            return
          }
          if (e.key === 'Escape') {
            e.stopPropagation()
            setMention(null)
            return
          }
        }
        if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey && inText) moveCell(e)
        if (e.key === 'Escape' && menu) {
          setMenu(null)
          e.stopPropagation()
          if ((e.target as HTMLElement).closest?.('.rich-menu')) menuTrigger.current?.focus()
        }
      }}>
      <div className="rich-toolbar" role="toolbar" aria-label={`${label} formatting`} onMouseDown={keepFocus}>
        <div className="rich-menu-anchor">
          <ToolButton label="Paragraph style" {...opener('block')}>
            <span className="rich-tool-text">Style ▾</span>
          </ToolButton>
          {menu === 'block' && (
            <div className="rich-menu" id={`${menuId}-block`} role="menu">
              {BLOCK_STYLES.map((b) => (
                <button key={b.tag} type="button" role="menuitem" className={`rich-menu-item rich-style-${b.tag}`}
                  onClick={() => exec('formatBlock', `<${b.tag}>`)}>{b.label}</button>
              ))}
            </div>
          )}
        </div>
        <span className="rich-sep" />
        <ToolButton label="Bold" active={active.bold} onClick={() => exec('bold')}><strong>B</strong></ToolButton>
        <ToolButton label="Italic" active={active.italic} onClick={() => exec('italic')}><em>I</em></ToolButton>
        <ToolButton label="Underline" active={active.underline} onClick={() => exec('underline')}><u>U</u></ToolButton>
        <ToolButton label="Strikethrough" active={active.strikeThrough} onClick={() => exec('strikeThrough')}><s>S</s></ToolButton>
        <ToolButton label="Subscript" active={active.subscript} onClick={() => exec('subscript')}><span className="rich-tool-text">x<sub>2</sub></span></ToolButton>
        <ToolButton label="Superscript" active={active.superscript} onClick={() => exec('superscript')}><span className="rich-tool-text">x<sup>2</sup></span></ToolButton>
        <div className="rich-menu-anchor">
          <ToolButton label="Text colour" {...opener('color')}><span className="rich-tool-text rich-color-a">A</span></ToolButton>
          {menu === 'color' && (
            <div className="rich-menu rich-swatches" id={`${menuId}-color`} role="menu">
              {TEXT_COLORS.map((c) => (
                <button key={c.value} type="button" role="menuitem" className="rich-swatch" title={c.label}
                  aria-label={`Text colour ${c.label}`} style={{ color: c.value }}
                  onClick={() => exec('foreColor', c.value, true)}>A</button>
              ))}
            </div>
          )}
        </div>
        <div className="rich-menu-anchor">
          <ToolButton label="Highlight" {...opener('highlight')}><span className="rich-tool-text rich-highlight-a">ab</span></ToolButton>
          {menu === 'highlight' && (
            <div className="rich-menu rich-swatches" id={`${menuId}-highlight`} role="menu">
              {HIGHLIGHTS.map((c) => (
                <button key={c.value} type="button" role="menuitem" className="rich-swatch" title={c.label}
                  aria-label={`Highlight ${c.label}`} style={{ background: c.value }}
                  onClick={() => exec('hiliteColor', c.value, true)}>{c.value === 'transparent' ? '∅' : ''}</button>
              ))}
            </div>
          )}
        </div>
        <span className="rich-sep" />
        <ToolButton label="Bulleted list" active={active.insertUnorderedList} onClick={() => exec('insertUnorderedList')}>•≡</ToolButton>
        <ToolButton label="Numbered list" active={active.insertOrderedList} onClick={() => exec('insertOrderedList')}>1≡</ToolButton>
        <ToolButton label="Decrease indent" onClick={() => exec('outdent')}>⇤</ToolButton>
        <ToolButton label="Increase indent" onClick={() => exec('indent')}>⇥</ToolButton>
        <ToolButton label="Align left" onClick={() => exec('justifyLeft')}>⫷</ToolButton>
        <ToolButton label="Align centre" onClick={() => exec('justifyCenter')}>≡</ToolButton>
        <ToolButton label="Align right" onClick={() => exec('justifyRight')}>⫸</ToolButton>
        <span className="rich-sep" />
        <ToolButton label="Insert link" onClick={addLink}>🔗</ToolButton>
        <ToolButton label="Remove link" onClick={() => exec('unlink')}>⛓̸</ToolButton>
        <div className="rich-menu-anchor">
          <ToolButton label="Table" {...opener('table')}>▦</ToolButton>
          {menu === 'table' && (
            <div className="rich-menu rich-table-menu" id={`${menuId}-table`} role="menu">
              <div className="rich-table-grid" onMouseLeave={() => setTableSize([0, 0])}>
                {Array.from({ length: TABLE_ROWS * TABLE_COLS }, (_, i) => {
                  const r = Math.floor(i / TABLE_COLS) + 1
                  const c = (i % TABLE_COLS) + 1
                  return (
                    <button key={i} type="button" role="menuitem" aria-label={`Insert a table of ${r} × ${c}`}
                      className={r <= tableSize[0] && c <= tableSize[1] ? 'on' : undefined}
                      onMouseEnter={() => setTableSize([r, c])} onFocus={() => setTableSize([r, c])}
                      onClick={() => insertTable(r, c)} />
                  )
                })}
              </div>
              <div className="rich-table-size muted">{tableSize[0] ? `${tableSize[0]} × ${tableSize[1]}` : 'Insert table'}</div>
              {inTable && ([['addRow', 'Add row below'], ['addColumn', 'Add column right'], ['deleteRow', 'Delete row'],
                ['deleteColumn', 'Delete column'], ['deleteTable', 'Delete table']] as [TableAction, string][]).map(([action, text]) => (
                <button key={action} type="button" role="menuitem" className="rich-menu-item" onClick={() => editTable(action)}>{text}</button>
              ))}
            </div>
          )}
        </div>
        <ToolButton label="Clear formatting" onClick={() => exec('removeFormat')}>T̸</ToolButton>
        <span className="rich-sep" />
        <ToolButton label="Undo" onClick={() => exec('undo')}>↶</ToolButton>
        <ToolButton label="Redo" onClick={() => exec('redo')}>↷</ToolButton>
        {insertables.length > 0 && (
          <div className="rich-menu-anchor rich-insert">
            <ToolButton label="Insert reagent" {...opener('insert')}
              title="Insert a reagent, solvent, product or condition of the tables, linked to its row (or type @, or Ctrl+Space, in the text)">
              <span className="rich-tool-text">Insert reagent ▾</span>
            </ToolButton>
            {menu === 'insert' && (
              <div className="rich-menu rich-insert-menu" id={`${menuId}-insert`} role="menu" aria-label="Reagents of the tables">
                {groups.map((group) => (
                  <div key={group} role="group" aria-label={group}>
                    <p className="rich-menu-group">{group}</p>
                    {insertables.filter((i) => i.group === group).map((i) => (
                      <button key={i.key} type="button" role="menuitem" className="rich-menu-item" title={i.text}
                        onClick={() => insertReagent(i)}>{i.label}</button>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        {busy && <span className="muted rich-saving" aria-live="polite">Saving…</span>}
      </div>
      <div ref={editorRef} className={`rich-editable rich-text${empty ? ' is-empty' : ''}`} contentEditable suppressContentEditableWarning
        role="textbox" aria-multiline="true" aria-label={label} aria-busy={busy || undefined} data-placeholder={placeholder}
        style={{ minHeight: `${minRows * 1.5}em` }}
        onFocus={() => { try { document.execCommand('defaultParagraphSeparator', false, 'p') } catch { /* old browsers */ } }}
        onInput={() => {
          changed()
          findMention()
        }}
        onMouseDown={() => setMention(null)}
        onPaste={handlePaste}
        onDrop={(e) => {
          if (e.dataTransfer?.files?.length) e.preventDefault() // files go in Images / Attached files
        }} />
      {mention && mentions.length > 0 && (
        <div className={`rich-menu rich-mention${mention.all ? ' is-all' : ''}`} role="listbox" aria-label="Reagents of the tables"
          style={{ left: `${mention.x}px`, top: `${mention.y}px` }} onMouseDown={keepFocus}>
          {mentions.map((i, index) => (
            <button key={i.key} type="button" role="option" aria-selected={index === mention.active}
              ref={index === mention.active ? (el) => el?.scrollIntoView?.({ block: 'nearest' }) : undefined}
              className={`rich-menu-item${index === mention.active ? ' active' : ''}`} title={i.text}
              onMouseEnter={() => setMention({ ...mention, active: index })} onClick={() => chooseMention(i)}>
              <span className="rich-mention-group">{i.group}</span> {i.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
