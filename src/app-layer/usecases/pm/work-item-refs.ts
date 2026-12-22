/**
 * The work items PM pages name (Islestone module A26a; Islestone's
 * `usecases/work-item-refs.ts`, sub-phase 4.1c, same licensor; its owner
 * decision 353). Reads only: nothing is stored or audited.
 *
 *   - `getWorkItemRefs`: the chips' read, at most 100 ids in one statement
 *     under the caller's visibility, each id answered with its current key,
 *     title, state, assignee, due date and review mark, or
 *     `{ id, access: 'none' }` alike for a missing, deleted or invisible item.
 *   - `listPagesMentioningItem`: "Mentioned in pages": the live pages the
 *     caller may read that name the item, newest first, at most 50; empty,
 *     with `readsPages: false`, for a caller without `pm_pages.view`.
 */
import { reviewSummaryOf } from '@/app-layer/domain/pm/review-steps';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { mayReadPages } from '@/app-layer/policies/pm/page';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { PageItemMentionRepository } from '@/app-layer/repositories/pm/PageItemMentionRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { badRequest } from '@/lib/errors/types';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { MENTIONING_PAGES_MAX, WORK_ITEM_REFS_MAX, type MentioningPages, type WorkItemRef } from '@/lib/pm/work-items/refs';

import { dateOnly, loadVisibleItem } from './work-item-shared';

export async function getWorkItemRefs(ctx: RequestContext, ids: readonly string[]): Promise<{ refs: WorkItemRef[] }> {
    await assertCanReadWorkItems(ctx);
    const unique = [...new Set(ids)];
    if (unique.length > WORK_ITEM_REFS_MAX) throw badRequest(`Name at most ${WORK_ITEM_REFS_MAX} work items by id.`, { reason: 'TOO_MANY_REFS' });
    if (unique.length === 0) return { refs: [] };
    const rows = await runInPmReadContext(ctx, async (db) => WorkItemRepository.refsByIds(db, ctx, await visibleProjects(ctx, db), unique));
    const byId = new Map(rows.map((r) => [r.id, r]));
    return {
        refs: unique.map((id): WorkItemRef => {
            const r = byId.get(id);
            if (!r) return { id, access: 'none' };
            return {
                id,
                access: 'read',
                key: formatKey(r.project.keyPrefix, r.number),
                title: r.title,
                stateName: r.state.name,
                stateCategory: r.stateCategory,
                assigneeId: r.assigneeId,
                dueDate: dateOnly(r.dueDate),
                review: reviewSummaryOf(
                    r.reviewRounds.map((round) => ({
                        number: round.number,
                        status: round.status,
                        stepCount: round._count.steps,
                        steps: round.steps.map((s) => ({ name: s.name, dueOn: dateOnly(s.dueOn), pendingCount: s._count.reviewers })),
                    })),
                ),
            };
        }),
    };
}

export async function listPagesMentioningItem(ctx: RequestContext, workItemId: string): Promise<MentioningPages> {
    await assertCanReadWorkItems(ctx, workItemId);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        await loadVisibleItem(db, ctx, v, workItemId);
        if (!mayReadPages(ctx)) return { pages: [], readsPages: false };
        const rows = await PageItemMentionRepository.pagesNaming(db, ctx, v, workItemId, MENTIONING_PAGES_MAX);
        return {
            pages: rows.map((r) => ({ id: r.page.id, title: r.page.title, projectId: r.page.projectId, kind: r.page.kind, firstSeenAt: r.firstSeenAt.toISOString() })),
            readsPages: true,
        };
    });
}
