import { expect, test } from 'vitest'
import { movedOrder, type DragRow } from './rowDrag'

const rows = [
  { id: 1, step: 1 }, { id: 2, step: 1 }, { id: 3, step: 2 }, { id: 4, step: 2 },
]
const ids = (result: { order: DragRow[] } | null) => result!.order.map((r) => r.id)

test('a row dragged above or below another, also into another step (it takes that step)', () => {
  expect(ids(movedOrder(rows, 2, { id: 1, after: false }))).toEqual([2, 1, 3, 4])
  const down = movedOrder(rows, 1, { id: 3, after: true })!
  expect(ids(down)).toEqual([2, 3, 1, 4])
  expect(down.step).toBe(2)
  expect(down.order.find((r) => r.id === 1)!.step).toBe(2)
})

test('onto the title of a step: the first row of that step', () => {
  const result = movedOrder(rows, 4, { step: 1 })!
  expect(ids(result)).toEqual([4, 1, 2, 3])
  expect(result.step).toBe(1)
  // A step with no rows yet: at the end
  expect(ids(movedOrder(rows, 1, { step: 3 }))).toEqual([2, 3, 4, 1])
})

test('nothing moves: onto itself, or to the place it has', () => {
  expect(movedOrder(rows, 2, { id: 2, after: true })).toBeNull()
  expect(movedOrder(rows, 2, { id: 1, after: true })).toBeNull()
  expect(movedOrder(rows, 9, { id: 1 })).toBeNull()
})
