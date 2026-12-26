/**
 * The PM module's nightly purge and sort-key rebalance for one workspace
 * (Islestone module A2d; Islestone's `work-item-purge.ts` and
 * `work-item-sortkey-rebalance.ts`, ADR 0002 §5 and §8, same licensor). Run by
 * the `pm-work-item-purge` and `pm-work-item-sortkey-rebalance` jobs as the
 * workspace's system user, only while the workspace holds the module.
 *
 * The purge hard-deletes items and projects deleted more than
 * `WORK_ITEM_PURGE_DAYS` ago, in batches of 500, each in a transaction of its
 * own; relations, labels, comments, watchers and links cascade from an item,
 * and a purged project's items go before it. The deletion is read again under
 * each batch's locks, so a record restored meanwhile is kept. What the knowledge
 * store has of the purged records goes in the same transactions (6.5b2;
 * `knowledge-records.ts`). Key prefixes, sequences and
 * aliases survive, so numbers and prefixes are never reused. One
 * `WORK_ITEM_PURGED` entry a run, counts only. An item's time entries outlive
 * it, and a project somebody recorded time in leaves a tombstone (Islestone's
 * owner decisions 281 and 305; `WorkItemRepository.tombstoneProject`): its
 * items and everything it holds go as for any purged project, and the row stays
 * with its name and key, marked `purgedAt`, so timesheets, totals and the
 * export keep the project the time was recorded in. A private project leaves one
 * too while the Platform still keeps a proposal or a run of an agent about it
 * (8.4c): who may see those is asked of the project, and of a project that is gone
 * nobody could say that it was private. The sample project (8.2)
 * brought a team of its own, which goes with it unless another project took it.
 *
 * The rebalance rewrites a project's keys, deleted items included, once any
 * passes `SORT_KEY_REBALANCE_LENGTH`, keeping their order, one project a
 * transaction under the project's sequence row.
 */
import { logEvent } from '@/app-layer/events/audit';
import { isOpenProject } from '@/app-layer/policies/pm/project-visibility';
import type { RequestContext } from '@/app-layer/types';
import { isModuleGroupNamed } from '@/app-layer/usecases/module-agent-proposals';
import { keysBetween, SORT_KEY_REBALANCE_LENGTH } from '@/app-layer/domain/pm/fractional-index';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { TimeEntryRepository } from '@/app-layer/repositories/pm/TimeEntryRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { isLocked } from '@/app-layer/repositories/pm/work-item-locks';
import type { CursorPayload } from '@/lib/pm/pagination';
import { runInPmContext } from '@/lib/pm/db-context';
import { DELETED_DAYS } from '@/lib/pm/work-items/deleted-projects';

import { deleteKnowledgeOf, purgeProjectKnowledge } from './knowledge-records';
import { deleteUnusedTeamInTx } from './team';

/** Days a deleted item or project is kept before the purge. The pages say the same number, so it stands where they can read it. */
export const WORK_ITEM_PURGE_DAYS = DELETED_DAYS;
export const PURGE_BATCH = 500;
const REBALANCE_PAGE = 1000;

export interface PurgeOutcome {
    items: number;
    /** Projects deleted outright or left as tombstones. */
    projects: number;
    /** Of `projects`, those left as tombstones: time entries name them, or they were private and an agent's proposal or run does. */
    tombstones: number;
}

export async function purgeWorkspaceWorkItems(ctx: RequestContext, now: Date = new Date()): Promise<PurgeOutcome> {
    const before = new Date(now.getTime() - WORK_ITEM_PURGE_DAYS * 86_400_000);
    let items = 0;
    let projects = 0;
    let tombstones = 0;
    for (;;) {
        // guardrail-allow: n+1 — a batched drain: each pass one bounded read and one delete, in its own transaction.
        const batch = await runInPmContext(ctx, async (db) => {
            const ids = await WorkItemRepository.purgeableIds(db, ctx, before, PURGE_BATCH);
            // The batch and the rows pointing at it, locked in id order.
            const { locked, due } = await WorkItemRepository.lockPurgeBatch(db, ctx, ids, { deletedBefore: before });
            await deleteKnowledgeOf(db, ctx, { workItemIds: due });
            return { read: ids.length, deleted: await WorkItemRepository.hardDelete(db, ctx, locked, due) };
        });
        items += batch.deleted;
        if (batch.read < PURGE_BATCH) break;
    }
    for (;;) {
        // guardrail-allow: n+1 — one deleted project per pass, drained in bounded batches.
        const [projectId] = await runInPmContext(ctx, (db) => WorkItemRepository.purgeableProjectIds(db, ctx, before, 1));
        if (!projectId) break;
        for (;;) {
            // guardrail-allow: n+1 — the project's items, a bounded batch per transaction.
            const batch = await runInPmContext(ctx, async (db) => {
                if (!(await WorkItemRepository.lockPurgeableProject(db, ctx, projectId, before))) return { read: 0, deleted: 0 };
                const ids = await WorkItemRepository.projectItemIds(db, ctx, projectId, PURGE_BATCH);
                const { locked, due } = await WorkItemRepository.lockPurgeBatch(db, ctx, ids, { projectId });
                await deleteKnowledgeOf(db, ctx, { workItemIds: due });
                return { read: ids.length, deleted: await WorkItemRepository.hardDelete(db, ctx, locked, due) };
            });
            items += batch.deleted;
            if (batch.read < PURGE_BATCH) break;
        }
        // guardrail-allow: n+1 — the project row itself, after its items; the choice and the write in one transaction.
        const done = await runInPmContext(ctx, async (db) => {
            const kept =
                (await TimeEntryRepository.anyInProject(db, ctx, projectId)) ||
                (!(await isOpenProject(db, ctx.tenantId, projectId)) && (await isModuleGroupNamed(db, ctx, 'PM', projectId)));
            const sampleTeamId = await ProjectRepository.sampleTeamOf(db, ctx, projectId);
            const removed = await purgeProjectKnowledge(db, ctx, projectId, () =>
                kept ? WorkItemRepository.tombstoneProject(db, ctx, projectId, before, new Date()) : WorkItemRepository.hardDeleteProject(db, ctx, projectId, before),
            );
            if (sampleTeamId && removed > 0) {
                if (!kept) await ProjectRepository.forgetSampleNumbers(db, ctx, projectId);
                const team = await TeamRepository.getById(db, ctx, sampleTeamId);
                if (team) await deleteUnusedTeamInTx(db, ctx, team);
            }
            return { removed, tombstones: kept ? removed : 0 };
        });
        projects += done.removed;
        tombstones += done.tombstones;
    }
    if (items > 0 || projects > 0) {
        await runInPmContext(ctx, (db) =>
            logEvent(db, ctx, {
                action: 'WORK_ITEM_PURGED',
                entityType: 'Tenant',
                entityId: ctx.tenantId,
                details: `Purged ${items} work item(s) and ${projects} project(s) (${tombstones} kept as tombstones for what still names them) deleted more than ${WORK_ITEM_PURGE_DAYS} days ago`,
                detailsJson: { category: 'data_lifecycle', operation: 'purged', recordCount: items + projects, model: 'WorkItem', reason: 'soft-delete window elapsed', graceDays: WORK_ITEM_PURGE_DAYS },
                metadata: { items, projects, tombstones, windowDays: WORK_ITEM_PURGE_DAYS },
            }),
        );
    }
    return { items, projects, tombstones };
}

export interface RebalanceOutcome {
    projects: number;
    items: number;
}

export async function rebalanceWorkspaceSortKeys(ctx: RequestContext): Promise<RebalanceOutcome> {
    const outcome: RebalanceOutcome = { projects: 0, items: 0 };
    const projectIds = await runInPmContext(ctx, (db) => WorkItemRepository.projectsNeedingRebalance(db, ctx, SORT_KEY_REBALANCE_LENGTH));
    for (const projectId of projectIds) {
        // guardrail-allow: n+1 — one project per transaction, bounded by the projects that need it.
        const rewritten = await runInPmContext(ctx, async (db) => {
            await ProjectRepository.lockSequences(db, ctx, [projectId]);
            // The whole order first, then the writes: a rewrite during the keyset walk would move rows behind the cursor.
            const ordered: string[] = [];
            let after: CursorPayload | undefined;
            for (;;) {
                // guardrail-allow: n+1 — the project's items in order, one bounded page per pass.
                const page = await WorkItemRepository.orderedPageIncludingDeleted(db, ctx, projectId, after, REBALANCE_PAGE);
                ordered.push(...page.map((r) => r.id));
                const last = page[page.length - 1];
                if (page.length < REBALANCE_PAGE || !last) break;
                after = { k: last.sortKey, id: last.id };
            }
            // Every row locked in id order before the first rewrite.
            const locked = await WorkItemRepository.lockForWrite(db, ctx, ordered);
            const present = ordered.filter((id) => isLocked(locked, id));
            const keys = keysBetween(null, null, present.length);
            for (const [i, id] of present.entries()) {
                // guardrail-allow: n+1 — one key per locked row, in order.
                await WorkItemRepository.rewriteSortKey(db, ctx, locked, id, keys[i]!);
            }
            return present.length;
        });
        outcome.projects += 1;
        outcome.items += rewritten;
    }
    return outcome;
}
