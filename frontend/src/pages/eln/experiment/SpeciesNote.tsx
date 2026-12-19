// Under the name of a reagent-table row that is a salt or ion pair (several fragments drawn as one species, "A.B"):
// what it is made of, e.g. "[C6H8N]+ Cl−", and a warning when the charges do not balance (POST /api/chem/species/).
import { useQuery } from '@tanstack/react-query'

import { post } from '../../../api/client'

export interface SpeciesInfo {
  smiles: string
  display: string
  formula: string
  mw: number
  charge: number
  balanced: boolean
  warning: string
  is_salt: boolean
}

/** A species worth describing: more than one fragment (a dot outside brackets) */
export const isMultiFragment = (smiles: string | null | undefined) => !!smiles && smiles.replace(/\[[^\]]*\]/g, '').includes('.')

export function useSpecies(smiles: string | null | undefined) {
  return useQuery({
    queryKey: ['species', smiles],
    queryFn: () => post<SpeciesInfo>('/api/chem/species/', { structure: smiles }),
    enabled: isMultiFragment(smiles),
    staleTime: Infinity,
    retry: false,
  })
}

export default function SpeciesNote({ smiles }: { smiles: string | null | undefined }) {
  const species = useSpecies(smiles)
  const info = species.data
  if (!info) return null
  return (
    <div className="species-note">
      {info.display && <span className="species-display" title={`${info.formula}, MW ${info.mw}`}>{info.display}</span>}
      {!info.balanced && info.warning && (
        <span className="species-warning" role="note">⚠ {info.warning}</span>
      )}
    </div>
  )
}
