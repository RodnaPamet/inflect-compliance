/**
 * The rows read (Islestone module A28a; Islestone's
 * `usecases/work-item-rows.ts`, sub-phase 4.3a, same licensor; its owner
 * decision 430): the list rows of up to 100 changed items, in one read of
 * `WorkItem` with `deletedAt` and visibility, each id answered with its list
 * row or `{ id, access: 'none' }` alike for a missing, deleted or invisible
 * item. A change notice names ids only; this read is where a browser learns
 * what changed, under the reader's own key and visibility. Nothing is stored
 * or audited.
 *
 * A row carries its custom-field values, as a one-project list's rows do: a
 * changed value reaches the lists that show it, and how many files the item
 * holds (A31b).
 */
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { badRequest } from '@/lib/errors/types';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { WORK_ITEM_ROWS_MAX } from '@/lib/pm/work-items/rows';

import { toWorkItemDto, withAttachmentCounts, type WorkItemListDto } from './work-item-shared';

/** One answered id (the browser's shape is `WorkItemRowAnswer`). */
export type WorkItemRowsAnswer = (WorkItemListDto & { access: 'read' }) | { id: string; access: 'none' };

export async function getWorkItemRows(ctx: RequestContext, ids: readonly string[]): Promise<{ rows: WorkItemRowsAnswer[] }> {
    await assertCanReadWorkItems(ctx);
    const unique = [...new Set(ids)];
    if (unique.length > WORK_ITEM_ROWS_MAX) throw badRequest(`Name at most ${WORK_ITEM_ROWS_MAX} work items by id.`, { reason: 'TOO_MANY_ROWS' });
    if (unique.length === 0) return { rows: [] };
    const rows = await runInPmReadContext(ctx, async (db) => withAttachmentCounts(db, ctx, (await WorkItemRepository.rowsByIds(db, ctx, await visibleProjects(ctx, db), unique)).map(toWorkItemDto)));
    const byId = new Map(rows.map((r) => [r.id, r]));
    return {
        rows: unique.map((id): WorkItemRowsAnswer => {
            const row = byId.get(id);
            return row ? { ...row, access: 'read' } : { id, access: 'none' };
        }),
    };
}
