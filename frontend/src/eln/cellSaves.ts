// The cells of the experiment page's tables (stoichiometry, solvents and conditions, screening variants, header
// fields) tell the page about their saves, as the rich texts do (ported from abspace cellSaves.js; React only, no
// app dependency):
// - track(request): the save joins the page's saves on their way, so leaving the page, Duplicate, Save, Print and
//   the signature wait for it (and a failure counts as not saved); it gives back the same promise
// - dirty(key, isDirty): a cell holds a value typed and not left yet (leaving the page asks first)
// Outside the page (a table rendered on its own) nothing is tracked.
import { createContext, useContext, useEffect, useId, useState } from 'react'

export interface CellSaves {
  track: <T>(request: Promise<T>) => Promise<T>
  dirty: (key: string, isDirty: boolean) => void
}

const NOT_TRACKED: CellSaves = { track: (request) => request, dirty: () => {} }

export const CellSavesContext = createContext<CellSaves>(NOT_TRACKED)

export function useCellSaves(): CellSaves {
  return useContext(CellSavesContext)
}

/**
 * A cell being typed in: call it with true at each change and with false when the cell is left (its save, if any,
 * starts then and is tracked); a cell that goes away is no longer dirty
 */
export function useTypingCell(): (typing: boolean) => void {
  const { dirty } = useCellSaves()
  const key = useId()
  const [typing, setTyping] = useState(false)
  useEffect(() => { dirty(key, typing) }, [dirty, key, typing])
  useEffect(() => () => dirty(key, false), [dirty, key])
  return setTyping
}
