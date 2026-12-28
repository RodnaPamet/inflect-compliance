/**
 * The states of an imported dataset (Infleqt Audit 6a). The moves between them
 * are the trigger `audit_dataset_one_way`'s.
 *
 *     QUEUED → CHECKING → LOADING → COMPLETE → DELETED
 *                  ├→ REFUSED │
 *                  ├→ FAILED ←┤
 *                  └→ CANCELLED (also from QUEUED)
 *
 * Whoever reads lines or figures asks for `COMPLETE`. The rest are attempts.
 *
 * Pure.
 */
export const DATASET_STATUSES = ['QUEUED', 'CHECKING', 'LOADING', 'COMPLETE', 'REFUSED', 'FAILED', 'CANCELLED', 'DELETED'] as const;
export type DatasetStatus = (typeof DATASET_STATUSES)[number];

/** An import that has not ended. */
export const RUNNING_DATASET_STATUSES = ['QUEUED', 'CHECKING', 'LOADING'] as const satisfies readonly DatasetStatus[];

/** Ended, and not there to be read: its lines are cleared. */
export const CLEARED_DATASET_STATUSES = ['REFUSED', 'FAILED', 'CANCELLED', 'DELETED'] as const satisfies readonly DatasetStatus[];

export function isRunningDataset(status: string): boolean {
    return (RUNNING_DATASET_STATUSES as readonly string[]).includes(status);
}
