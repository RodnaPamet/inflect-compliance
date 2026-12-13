/**
 * `agent-365-message-reply` — send the replies Teams and Outlook messages are
 * owed (#6341, Step 6c of docs/microsoft-agent-365-integration-design.md).
 *
 * The work is `sendDueAgent365Replies` in
 * `usecases/agent-365-message-replies.ts`: a bounded batch per run, oldest
 * first, each reply claimed, held while replies are switched off
 * (`AGENT365_REPLIES_ACTIVE`), re-checked, composed from stored rows, and sent
 * with the agent identity's own Bot Framework token. A batch that does not
 * empty the outbox is not a failure; the next sweep carries on.
 */
import { randomUUID } from 'node:crypto';

import { runJob } from '@/lib/observability/job-runner';
import { sendDueAgent365Replies, type Agent365ReplySweepResult } from '../usecases/agent-365-message-replies';
import type { JobRunResult } from './types';

const COMPONENT = 'agent-365-message-reply';

export async function runAgent365MessageReplyJob(options?: {
    tenantId?: string;
    now?: Date;
}): Promise<{ result: JobRunResult; outcome: Agent365ReplySweepResult }> {
    return runJob(COMPONENT, async () => {
        const startedAt = new Date().toISOString();
        const startMs = performance.now();
        const outcome = await sendDueAgent365Replies({ now: options?.now, tenantId: options?.tenantId });
        const result: JobRunResult = {
            jobName: COMPONENT,
            jobRunId: randomUUID(),
            success: true,
            startedAt,
            completedAt: new Date().toISOString(),
            durationMs: Math.round(performance.now() - startMs),
            itemsScanned: outcome.due,
            itemsActioned: outcome.sent,
            itemsSkipped: outcome.retrying + outcome.settledOther,
        };
        return { result, outcome };
    });
}
