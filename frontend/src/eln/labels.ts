// Readable labels for the experiment statuses (ported from abspace labels.js). Signing is not a status: it is the
// boolean field `signed` (with signed_by / signed_at).

// Four statuses (since 24/11): all can be changed until the experiment is signed, but an experiment that left Draft
// does not go back to it (its code is fixed). Only a draft can be deleted
export const EXPERIMENT_STATUSES = ['draft', 'in_progress', 'completed', 'discarded'] as const
export type ExperimentStatus = (typeof EXPERIMENT_STATUSES)[number]

/** The statuses an experiment can be given now: no Draft once it has left it */
export function statusChoices(current: string | null | undefined): ExperimentStatus[] {
  return current === 'draft' ? [...EXPERIMENT_STATUSES] : EXPERIMENT_STATUSES.filter((s) => s !== 'draft')
}

export const STATUS_LABELS: Record<ExperimentStatus, string> = {
  draft: 'Draft',
  in_progress: 'In progress',
  completed: 'Completed',
  discarded: 'Discarded',
}

export function statusLabel(status: string | null | undefined): string {
  return (status != null ? (STATUS_LABELS as Record<string, string>)[status] : undefined) ?? 'Unknown status'
}
