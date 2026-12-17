// The search of what is typed, SEARCH_DELAY ms after the last letter (port of abspace useReagentSearch): reagents =
// the compounds with a usable bottle and the products of other experiments; products = the whole inventory
import { useEffect, useState } from 'react'

import { type CompoundHit, type SearchResult, SEARCH_DELAY, searchFor } from '../../../eln/reagentSearch'
import { reagentApi } from './api'

export interface TypedResult extends Omit<SearchResult, 'error'> {
  typed: string
  label?: string | null
}

/** ChemELN keeps the internal (label) code on the bottles: a compound shows the code of its first bottle */
export function withCodes(hits: CompoundHit[]): CompoundHit[] {
  return hits.map((hit) => (hit.compound.internal_code ? hit : {
    ...hit,
    compound: { ...hit.compound, internal_code: (hit.bottles.find((b) => b.label_code)?.label_code as string | undefined) ?? null },
  }))
}

export function useReagentSearch(query: string, experimentId: string, { minLength = 1, role = 'reactant' } = {}) {
  const [result, setResult] = useState<TypedResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const q = query.trim()
  useEffect(() => {
    if (q.length < minLength) {
      setResult(null)
      setLoading(false)
      return undefined
    }
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      setLoading(true)
      const found = await searchFor(role)(reagentApi, q, experimentId, { signal: controller.signal })
      if (controller.signal.aborted) return
      setError(found.error)
      setResult({ compounds: withCodes(found.compounds), products: found.products, found: found.found, typed: q })
      setLoading(false)
    }, SEARCH_DELAY)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [q, experimentId, minLength, role])
  return { result, loading, error }
}
