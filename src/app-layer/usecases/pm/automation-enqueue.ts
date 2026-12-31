/**
 * Queueing automation's jobs (Islestone modules A35b and A35d; Islestone's
 * `automation/bus-bootstrap.ts` and `enqueueChainedRule`, sub-phase 5.1a, same
 * licensor). Always after the commit of what they are about, and never throwing
 * into it: an event that could not be queued is still in the outbox, and the
 * quarter-hour sweep queues it.
 *
 * Job ids are colon-free. A first queueing carries the event's id, so a retry
 * of the same transaction's work queues nothing twice; the sweep's adds its
 * quarter hour, since a finished job keeps its id.
 */
import type { WaitingAutomationEvent } from '@/app-layer/repositories/pm/AutomationEventRepository';
import { logger } from '@/lib/observability/logger';

const asError = (err: unknown) => (err instanceof Error ? err : new Error(String(err)));

function eventJobId(eventId: string, bucket: number | undefined): string {
    return bucket === undefined ? `pm-automation-event-${eventId}` : `pm-automation-event-${eventId}-${bucket}`;
}

/** Queue the handling of recorded events, each at its time if it waits for one. Never throws. */
export async function enqueueAutomationEvents(tenantId: string, events: readonly WaitingAutomationEvent[], bucket?: number): Promise<number> {
    let queued = 0;
    try {
        const { enqueue } = await import('@/app-layer/jobs/queue');
        for (const { id: eventId, dueAt } of events) {
            const delay = dueAt ? dueAt.getTime() - Date.now() : 0;
            await enqueue('pm-automation-event-dispatch', { tenantId, eventId }, { jobId: eventJobId(eventId, bucket), ...(delay > 0 ? { delay } : {}) });
            queued += 1;
        }
    } catch (err) {
        logger.warn('automation events could not be queued; the sweep will queue them', { component: 'pm-automation', waiting: events.length - queued, err: asError(err) });
    }
    return queued;
}

/** Which of a rule's two followers runs: Next after a success, Otherwise after its conditions failed. */
export type ChainBranch = 'next' | 'otherwise';

function chainJobId(sourceExecutionId: string, branch: ChainBranch): string {
    return `pm-automation-chain-${sourceExecutionId}-${branch}`;
}

/**
 * Queue a Next or Otherwise rule, after its delay. Its key is the execution
 * it follows, so a repeated job runs it once. One that cannot be queued is
 * lost with a warning: nothing is waiting for it, as in the source.
 */
export async function enqueueChainedRule(tenantId: string, ruleId: string, sourceExecutionId: string, branch: ChainBranch, delayMinutes: number): Promise<void> {
    try {
        const { enqueue } = await import('@/app-layer/jobs/queue');
        await enqueue(
            'pm-automation-rule-chain-dispatch',
            { tenantId, ruleId, sourceExecutionId, branch },
            { jobId: chainJobId(sourceExecutionId, branch), ...(delayMinutes > 0 ? { delay: delayMinutes * 60_000 } : {}) },
        );
    } catch (err) {
        logger.error('an automation rule that follows another could not be queued', { component: 'pm-automation', ruleId, sourceExecutionId, err: asError(err) });
    }
}

function byHandJobId(executionId: string): string {
    return `pm-automation-execution-${executionId}`;
}

/** Queue an execution a person asked for (A35d). One that cannot be queued stays PENDING, and the sweep ends it `NEVER_STARTED`. Never throws. */
export async function enqueueExecutionByHand(tenantId: string, executionId: string): Promise<void> {
    try {
        const { enqueue } = await import('@/app-layer/jobs/queue');
        await enqueue('pm-automation-execution-run', { tenantId, executionId }, { jobId: byHandJobId(executionId) });
    } catch (err) {
        logger.error('an automation execution asked for by hand could not be queued', { component: 'pm-automation', executionId, err: asError(err) });
    }
}
