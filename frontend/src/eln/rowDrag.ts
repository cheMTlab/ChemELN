// Moving a row of a table by dragging its # cell (ported from abspace rowDrag.js): above or below another row, also
// of another step (the row takes that step), or onto the title of a step (first row of that step). No column of its
// own: the # is the handle.
import { useState, type DragEvent } from 'react'

import type { Id } from './types'

const stepOf = (row: { step?: number | null }) => row.step ?? 1

export interface DragRow {
  id?: Id | null
  step?: number | null
  [key: string]: unknown
}

/** A drop target: a row ({ id, after }) or the title of a step ({ step }) */
export interface DropTarget {
  id?: Id | null
  after?: boolean
  step?: number
}

/**
 * rows: the rows of the table in the order shown (by step); target: { id, after } (a row) or { step } (the title
 * of a step). Returns { order, step } with the rows in the new order and the step of the moved row, or null when
 * nothing moves.
 */
export function movedOrder<T extends DragRow>(rows: T[], dragId: T['id'], target: DropTarget): { order: T[]; step: number } | null {
  const moving = rows.find((r) => r.id === dragId)
  if (!moving || (target.id != null && target.id === dragId)) return null
  const rest = rows.filter((r) => r.id !== dragId)
  let index: number
  let step: number
  if (target.id != null) {
    const at = rest.findIndex((r) => r.id === target.id)
    if (at < 0) return null
    index = target.after ? at + 1 : at
    step = stepOf(rest[at])
  } else {
    step = target.step as number
    const first = rest.findIndex((r) => stepOf(r) >= step)
    index = first < 0 ? rest.length : first
  }
  const order = [...rest.slice(0, index), { ...moving, step }, ...rest.slice(index)]
  const same = order.every((r, i) => r.id === rows[i].id) && step === stepOf(moving)
  return same ? null : { order, step }
}

type DragProps = Record<string, unknown>

export interface RowDrag {
  dragging: Id | null
  handleProps: (row: DragRow) => DragProps
  rowProps: (row: DragRow, className?: string) => DragProps
  separatorProps: (step: number) => DragProps
}

/**
 * One per table. onMove(rowId, target) does the move (saves step and order). Returns the props of the # cell
 * (handle), of the rows and of the step titles; locked: nothing to drag. The class names (drag-handle, drop-before,
 * drop-after, drop-into, is-dragging, step-separator) are abspace's: the UI styles them.
 */
export function useRowDrag(onMove: (rowId: Id, target: DropTarget) => void, locked = false): RowDrag {
  const [dragging, setDragging] = useState<Id | null>(null) // id of the row being dragged
  const [over, setOver] = useState<DropTarget | null>(null) // { id, after } or { step }

  if (locked) {
    return { handleProps: () => ({}), rowProps: () => ({}), separatorProps: () => ({}), dragging: null }
  }

  const end = () => {
    setDragging(null)
    setOver(null)
  }

  const handleProps = (row: DragRow) => ({
    draggable: true,
    className: 'muted drag-handle',
    title: 'Drag to move the row (also to another step: drop it on a row or on the title of the step)',
    onDragStart: (e: DragEvent<HTMLElement>) => {
      setDragging(row.id ?? null)
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', String(row.id))
      }
    },
    onDragEnd: end,
  })

  const dropProps = (target: DropTarget, className: string) => ({
    className: [className, over && (over.id === target.id && over.step === target.step)
      ? (target.id == null ? 'drop-into' : over.after ? 'drop-after' : 'drop-before') : ''].filter(Boolean).join(' ') || undefined,
    onDragOver: (e: DragEvent<HTMLElement>) => {
      if (dragging == null) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
      let after = false
      if (target.id != null) {
        const box = e.currentTarget.getBoundingClientRect?.()
        after = box && box.height ? e.clientY > box.top + box.height / 2 : false
      }
      const next: DropTarget = target.id != null ? { id: target.id, after } : { step: target.step }
      if (!over || over.id !== next.id || over.after !== next.after || over.step !== next.step) setOver(next)
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      if (dragging == null) return
      e.preventDefault()
      const id = dragging
      const place: DropTarget = over && (over.id === target.id && over.step === target.step)
        ? over : (target.id != null ? { id: target.id, after: false } : { step: target.step })
      end()
      onMove(id, place)
    },
  })

  return {
    dragging,
    handleProps,
    rowProps: (row, className) => dropProps({ id: row.id }, [className, dragging === row.id ? 'is-dragging' : ''].filter(Boolean).join(' ')),
    separatorProps: (step) => dropProps({ step }, 'step-separator'),
  }
}
