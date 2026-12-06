/**
 * `a2a-push-delivery` — send the A2A push notifications that are due (#6123,
 * owner decision 2026-12-06: a trigger writes the outbox, this job delivers it
 * every minute).
 *
 * The work is `deliverDueA2aPushes` in `usecases/a2a-push.ts`: a bounded batch
 * per run, oldest first, each push re-checked against the peer's push URL,
 * kill switch and admission before it leaves, three attempts and then given
 * up. A batch that does not empty the outbox is not a failure; the next minute
 * carries on, and the count left behind is in the result.
 */
import { randomUUID } from 'node:crypto';

import { runJob } from '@/lib/observability/job-runner';
import { deliverDueA2aPushes, type A2aPushSweepResult } from '../usecases/a2a-push';
import type { JobRunResult } from './types';

const COMPONENT = 'a2a-push-delivery';

export async function runA2aPushDeliveryJob(options?: {
    tenantId?: string;
    now?: Date;
}): Promise<{ result: JobRunResult; outcome: A2aPushSweepResult }> {
    return runJob(COMPONENT, async () => {
        const startedAt = new Date().toISOString();
        const startMs = performance.now();
        const outcome = await deliverDueA2aPushes({ now: options?.now, tenantId: options?.tenantId });
        const result: JobRunResult = {
            jobName: COMPONENT,
            jobRunId: randomUUID(),
            success: true,
            startedAt,
            completedAt: new Date().toISOString(),
            durationMs: Math.round(performance.now() - startMs),
            itemsScanned: outcome.due,
            itemsActioned: outcome.delivered,
            itemsSkipped: outcome.retrying + outcome.failed,
        };
        return { result, outcome };
    });
}
