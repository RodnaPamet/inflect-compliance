/**
 * Keeping the knowledge index true of what the module's people write (Islestone
 * module 6.5b2): every repository method that writes a text of the module, or
 * the life or the place of a record that has one, says so here, beside its
 * change notice. `tests/guards/pm-knowledge-mark-seam.test.ts` holds that.
 *
 * What one transaction says is gathered and written in ONE statement at its end
 * (`deferBeforeCommit`): a bulk edit, a template or an import of a hundred items
 * costs one query, the rows of the table are locked for that statement alone,
 * and a change that rolls back marks nothing. Two people wait for each other
 * only over the same text.
 *
 * Because the writers say it, everything that writes through them is covered: a
 * person, an automation rule, an agent's approved proposal, the email intake, a
 * repeat, an import and its undo.
 *
 * ── While the index is closed ───────────────────────────────────────────
 *
 * `PM_KNOWLEDGE` off, the same statement marks the sources the table already
 * has, and adds none. So a text the index once had is due again after an edit
 * made meanwhile, whatever the switch says when it is made, and a text without a
 * row is found by the nightly upkeep once the index is open. Comparing the time
 * of a change with the time of the last run would have cost the write path
 * nothing, but can miss an edit: a transaction's time is taken before it
 * commits, so a run may read the old text and still be the later of the two, and
 * an item's `updatedAt` moves with every change of its state or its order.
 * A deployment that never opened the index has no row: the statement writes none.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { deferBeforeCommit } from '@/lib/pm/live/collector';
import { isPmKnowledgeOpen } from '@/lib/pm/search/knowledge-config';

import { KnowledgeSourceRepository, type KnowledgeMarks, type KnowledgeSourceRef } from './KnowledgeSourceRepository';

type Ctx = Pick<RequestContext, 'tenantId'>;

interface Gathered {
    sources: KnowledgeSourceRef[];
    workItemIds: Set<string>;
    pageIds: Set<string>;
}

/** What each open transaction has said so far, by its client. */
const GATHERED = new WeakMap<object, Gathered>();

/**
 * Say what the write just made changed: `sources`, texts written, each by
 * itself; `workItemIds` and `pageIds`, records deleted, restored or moved, with
 * every comment on them. Call it in the function that writes, after the write.
 */
export function markKnowledge(db: PrismaTx, ctx: Ctx, { sources = [], workItemIds = [], pageIds = [] }: KnowledgeMarks): void {
    if (sources.length + workItemIds.length + pageIds.length === 0) return;
    let gathered = GATHERED.get(db);
    if (!gathered) {
        const opened: Gathered = { sources: [], workItemIds: new Set(), pageIds: new Set() };
        deferBeforeCommit(db, ctx.tenantId, async () => {
            GATHERED.delete(db);
            await KnowledgeSourceRepository.markDue(
                db,
                ctx,
                { sources: opened.sources, workItemIds: [...opened.workItemIds], pageIds: [...opened.pageIds] },
                { addNew: isPmKnowledgeOpen() },
            );
        });
        GATHERED.set(db, opened);
        gathered = opened;
    }
    for (const source of sources) gathered.sources.push(source);
    for (const id of workItemIds) gathered.workItemIds.add(id);
    for (const id of pageIds) gathered.pageIds.add(id);
}

/** Items' own texts. */
export const itemTexts = (ids: readonly string[]): KnowledgeSourceRef[] => ids.map((workItemId) => ({ workItemId, commentId: null }));
/** Pages' own texts. */
export const pageTexts = (ids: readonly string[]): KnowledgeSourceRef[] => ids.map((pageId) => ({ pageId, commentId: null }));
