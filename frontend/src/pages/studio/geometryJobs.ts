/** Every finished calculation with a structure to start from (opt, hess, sp, freq, TS,
 * conformers; no scans), for the pickers "from a calculation". The server gives each one a
 * readable `label` (title, formula, atoms, what it is, when), so look-alike structures can be
 * told apart. */
import { useQuery } from '@tanstack/react-query'

import { api } from '../../api/client'
import type { ComputeJob } from '../../api/modules'
import type { Page } from '../../api/types'

type Labelled = ComputeJob & { label?: string }

export function useGeometryJobs(enabled = true) {
  const q = useQuery({
    queryKey: ['compute-jobs-geometry'],
    queryFn: () => api<Page<ComputeJob>>('/api/compute-jobs/?geometry=1&page_size=1000'),
    staleTime: 30_000,
    enabled,
  })
  // a server without the geometry filter returns every job: keep the finished ones with a structure
  return (q.data?.results ?? []).filter((j) => j.status === 'done' && (j.result_xyz || j.input_xyz) && j.kind !== 'xtb_scan')
}

/** The server's label when it has one, else the label built here. */
export const jobLabel = (j: ComputeJob, fallback: string) => (j as Labelled).label || fallback
