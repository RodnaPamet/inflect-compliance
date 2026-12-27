/**
 * Whether work on client data has to stop now, and when it goes on (Infleqt
 * Audit 6c): the quiet hours, or this worker being replaced. Stopping for either
 * loses no line and counts as nothing.
 */
import { quietUntil } from '@/lib/audit-datasets/quiet-hours';
import { DATASET_ASK_AGAIN_MS } from '@/lib/audit-datasets/limits';
import { workerStopping } from '../jobs/worker-stopping';

/** When the work goes on, or null when it need not stop. `needMs` is how long it cannot stop for once it goes on. */
export function pausedUntil(needMs = 0): Date | null {
    const now = new Date();
    const quiet = quietUntil(now, needMs);
    if (quiet) return quiet;
    return workerStopping.aborted ? new Date(now.getTime() + DATASET_ASK_AGAIN_MS) : null;
}
