/**
 * The approval of a payment batch as a task in the shared engine (Inflect
 * Business P21.2). Every ERP reader may see an ERP task, so its title names
 * the batch's number and nothing else: not what kind it is, nor whom or how
 * much it pays.
 *
 * The task follows the batch and decides nothing. Closing it approves nothing,
 * and an approval is recorded whether or not there is one.
 *
 * @module usecases/erp/payment-tasks
 */
import type { RequestContext } from '@/app-layer/types';
import { createModuleTaskInTx, listModuleTasksInTx, changeModuleTaskInTx, moduleTasksChanged, moduleTaskFingerprint } from '@/app-layer/usecases/task-module';
import type { PrismaTx } from '@/lib/db-context';

const OPEN = ['OPEN', 'TRIAGED', 'IN_PROGRESS', 'IN_REVIEW', 'BLOCKED'] as const;

/** Ask one approver, once per revision. */
export async function openApprovalTaskInTx(
    db: PrismaTx, ctx: RequestContext, batch: { id: string; batchNumber: number; revision: number }, approverUserId: string,
): Promise<string> {
    const { task } = await createModuleTaskInTx(db, ctx, 'ERP', {
        title: `Approve payment batch ${batch.batchNumber}`, assigneeUserId: approverUserId, links: [{ entityType: 'PAYMENT_BATCH', entityId: batch.id }],
        createKey: `erp:payment-approval:${batch.id}:${batch.revision}`, createFingerprint: moduleTaskFingerprint([batch.id, batch.revision, approverUserId]),
        auditEvent: 'erp_payment_approval_task_created',
    });
    return task.id;
}

/**
 * Close the open approval tasks of a batch: done when it was decided, given up
 * when what it asked about is gone. `onlyFor` closes one approver's alone.
 * Answers how many moved.
 */
export async function closeApprovalTasksInTx(
    db: PrismaTx, ctx: RequestContext, batchId: string, how: 'CLOSED' | 'CANCELED', onlyFor?: string,
): Promise<number> {
    const open = await listModuleTasksInTx(db, ctx, 'ERP', {
        about: { entityType: 'PAYMENT_BATCH', entityId: batchId }, statuses: [...OPEN], ...(onlyFor ? { assigneeUserId: onlyFor } : {}),
    }, { take: 50 });
    let moved = 0;
    for (const task of open) {
        const now = await changeModuleTaskInTx(db, ctx, 'ERP', task.id, task.version, { status: how, ...(how === 'CLOSED' ? { completedAt: new Date() } : {}) });
        if (now) moved += 1;
    }
    return moved;
}

/** After commit: the shared task lists show what changed. */
export async function paymentTasksChanged(ctx: RequestContext, moved: number): Promise<void> {
    if (moved > 0) await moduleTasksChanged(ctx);
}
