import type { Query } from '@tanstack/react-query'

import type { ComputeJob } from '../../api/modules'
import type { Page } from '../../api/types'

const BUSY = ['queued', 'running', 'waiting']

/** Poll the calculation list only while something is queued or running (the list is large;
 * polling it every few seconds for nothing made the studio sluggish). */
export const whileBusy = (ms: number) => (q: Query<Page<ComputeJob>, Error, Page<ComputeJob>, readonly unknown[]>) =>
  q.state.data?.results.some((j) => BUSY.includes(j.status)) ? ms : false
