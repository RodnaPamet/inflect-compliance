/**
 * The PM module's nightly page purge and page sort-key rebalance, for one
 * workspace (Islestone module A24; Islestone's `page-purge.ts` and
 * `page-sortkey-rebalance.ts`, sub-phase 4.1a, same licensor; its owner
 * decision 344), run by the `pm-page-purge` and `pm-page-sortkey-rebalance`
 * jobs as the workspace's system user, only while the workspace holds the
 * module.
 *
 * The purge hard-deletes the page groups deleted more than `PAGE_PURGE_DAYS`
 * ago; their content rows cascade, and what the knowledge store has of them
 * and of their comments goes first (6.5b2). Each pass takes the page-tree lock first,
 * as every delete and restore does, then the groups' rows in id order, and
 * deletes whole groups only, so a parent is never purged without the rows
 * below it that its group holds (a row deleted earlier, in an older group,
 * went first: a live page's descendants that are not in its group were all
 * deleted before it). One counts-only `PAGES_PURGED` a run; never a title.
 *
 * The rebalance rewrites a sibling group (one parent in one tree) once any of
 * its keys passes `SORT_KEY_REBALANCE_LENGTH`, keeping its order, deleted rows
 * included, so a restore comes back where it was: one group a transaction,
 * under the same lock, the new keys in one statement.
 */
import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { keysBetween, SORT_KEY_REBALANCE_LENGTH } from '@/app-layer/domain/pm/fractional-index';
import { PageRepository, PAGE_SUBTREE_CAP } from '@/app-layer/repositories/pm/PageRepository';
import { runInPmContext } from '@/lib/pm/db-context';

import { deleteKnowledgeOf } from './knowledge-records';
import { inPageTreeQueue, lockPageTree } from './page-tree-lock';

/** Days a deleted page is kept before the purge (Islestone's owner decision 344). */
export const PAGE_PURGE_DAYS = 30;
/** Groups purged per transaction: each holds at most `PAGE_SUBTREE_CAP` rows. */
export const PAGE_PURGE_GROUPS = 10;
/** Sibling groups one run rewrites, and the most rows one group may hold. */
const REBALANCE_GROUPS_PER_RUN = 500;
const REBALANCE_GROUP_ROWS = 20_000;

export interface PagePurgeOutcome {
    pages: number;
    groups: number;
}

export async function purgeWorkspacePages(ctx: RequestContext, now: Date = new Date()): Promise<PagePurgeOutcome> {
    const before = new Date(now.getTime() - PAGE_PURGE_DAYS * 86_400_000);
    const out: PagePurgeOutcome = { pages: 0, groups: 0 };
    for (;;) {
        // guardrail-allow: n+1 — a batched drain: each pass is one bounded read and one delete, in its own transaction.
        const pass = await inPageTreeQueue(ctx.tenantId, () =>
            runInPmContext(ctx, async (db) => {
                await lockPageTree(db, ctx.tenantId);
                const groups = await PageRepository.purgeableGroups(db, ctx, before, PAGE_PURGE_GROUPS);
                const ids = await PageRepository.idsOfGroups(db, ctx, groups, PAGE_PURGE_GROUPS * PAGE_SUBTREE_CAP);
                const locked = await PageRepository.lockForWrite(db, ctx, ids);
                await deleteKnowledgeOf(db, ctx, { pageIds: locked });
                return { groups: groups.length, deleted: await PageRepository.purge(db, ctx, locked, before) };
            }),
        );
        out.groups += pass.groups;
        out.pages += pass.deleted;
        if (pass.groups < PAGE_PURGE_GROUPS || pass.deleted === 0) break;
    }
    if (out.pages > 0) {
        await runInPmContext(ctx, (db) =>
            logEvent(db, ctx, {
                action: 'PAGES_PURGED',
                entityType: 'Tenant',
                entityId: ctx.tenantId,
                details: `Purged ${out.pages} page(s) deleted more than ${PAGE_PURGE_DAYS} days ago`,
                detailsJson: { category: 'data_lifecycle', operation: 'purged', recordCount: out.pages, model: 'Page', reason: 'soft-delete window elapsed', graceDays: PAGE_PURGE_DAYS },
                metadata: { ...out, windowDays: PAGE_PURGE_DAYS },
            }),
        );
    }
    return out;
}

export interface PageRebalanceOutcome {
    groups: number;
    pages: number;
}

export async function rebalanceWorkspacePageSortKeys(ctx: RequestContext): Promise<PageRebalanceOutcome> {
    const out: PageRebalanceOutcome = { groups: 0, pages: 0 };
    const spots = await runInPmContext(ctx, (db) => PageRepository.siblingGroupsNeedingRebalance(db, ctx, SORT_KEY_REBALANCE_LENGTH, REBALANCE_GROUPS_PER_RUN));
    for (const spot of spots) {
        // guardrail-allow: n+1 — one sibling group per transaction, bounded by the groups that need it.
        out.pages += await inPageTreeQueue(ctx.tenantId, () =>
            runInPmContext(
                ctx,
                async (db) => {
                    await lockPageTree(db, ctx.tenantId);
                    const ordered = await PageRepository.siblingsInOrder(db, ctx, spot, REBALANCE_GROUP_ROWS);
                    const locked = await PageRepository.lockForWrite(db, ctx, ordered.map((r) => r.id));
                    const held = new Set(locked);
                    const present = ordered.filter((r) => held.has(r.id)).map((r) => r.id);
                    await PageRepository.rewriteSortKeys(db, ctx, locked, present, keysBetween(null, null, present.length));
                    return present.length;
                },
                { timeout: 120_000 },
            ),
        );
        out.groups += 1;
    }
    return out;
}
