/**
 * Which BullMQ queue a job goes to, and which queues a worker serves (Inflect
 * Business P27).
 *
 * There is one queue, `inflect-jobs`, unless the operator turns the second one
 * on: then jobs named `crm-…` or `erp-…` go to `inflect-module-jobs`, so a long
 * module job never holds a slot another product's job waits for, and a worker
 * may be started for one queue alone. Both settings are off by default, and off
 * means exactly the one queue as before. Read docs/deployment.md, "A queue of
 * their own for CRM and ERP jobs", before turning either on: the order matters.
 *
 * Pure: the caller passes the raw settings, because the worker's own files read
 * them before the env module can load.
 */
import { moduleOfJobName } from '@/lib/modules/gate';
import { QUEUE_NAME } from './types';

export const MODULE_QUEUE_NAME = 'inflect-module-jobs';
export type JobQueueName = typeof QUEUE_NAME | typeof MODULE_QUEUE_NAME;

export const WORKER_QUEUE_CHOICES = ['main', 'modules', 'all'] as const;

/** `1` or `true`; anything else is off. */
export function moduleQueueIsOn(setting: string | undefined): boolean {
    const value = setting?.trim().toLowerCase();
    return value === '1' || value === 'true';
}

export function jobQueueFor(jobName: string, moduleQueueOn: boolean): JobQueueName {
    const owner = moduleQueueOn ? moduleOfJobName(jobName) : null;
    return owner === 'CRM' || owner === 'ERP' ? MODULE_QUEUE_NAME : QUEUE_NAME;
}

/**
 * The queues one worker serves. Unset, a worker serves every queue in use. A
 * word this build does not know is refused: a worker that guessed would leave a
 * queue nobody serves.
 */
export function workerQueuesFor(setting: string | undefined, moduleQueueOn: boolean): readonly JobQueueName[] {
    const choice = setting?.trim().toLowerCase() || (moduleQueueOn ? 'all' : 'main');
    if (choice === 'main') return [QUEUE_NAME];
    if (choice === 'modules') return [MODULE_QUEUE_NAME];
    if (choice === 'all') return [QUEUE_NAME, MODULE_QUEUE_NAME];
    throw new Error(`WORKER_QUEUE is "${setting}"; it must be one of ${WORKER_QUEUE_CHOICES.join(', ')}, or unset.`);
}
